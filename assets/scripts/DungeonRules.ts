// 職場地下城 online: the whole game as plain data the room server runs (no Cocos imports).
// The server holds the real state; each screen gets its own view (other hands and face-down cards hidden),
// turned so that the viewer always sits at index 0, the way the single-player table is drawn.

import {
    MONSTERS, CHARACTERS, Card, CardType, Declared, Monster, Player, GameState, BoardEntry,
    shuffle, freshHand, sortHand, calcPower, aiDecideTurn, aiDecideChallenge, aiDecideAttitude, finalTotal, isLie,
} from './GameData';

export const MIN_SEATS = 3;
export const MAX_SEATS = 5;
export const MONSTER_COUNT: Record<number, number> = { 3: 5, 4: 6, 5: 7 };

export type RosterSeat = { profile: number; name: string; human: boolean; member?: string };

export type DungeonAction =
    | { k: 'play'; uid: number; declared: Declared }
    | { k: 'close' }
    | { k: 'challenge'; yes: boolean }
    | { k: 'attitude'; v: 'support' | 'scoff' };

/** What happened, in order. Seats are absolute here; views turn them for each screen. */
export type DungeonEvent =
    | { e: 'monster'; round: number; monster: Monster; first: number }
    | { e: 'play'; by: number; declared: Declared; open: boolean; card: Card }
    | { e: 'window'; by: number; eligible: number[] }
    | { e: 'pass'; by: number }
    | { e: 'challenge'; by: number; target: number; card: Card; declared: Declared; lied: boolean }
    | { e: 'nochallenge'; by: number }
    | { e: 'clear'; seat: number }
    | { e: 'turn'; seat: number }
    | { e: 'close'; seat: number; bankrupt: boolean }
    | { e: 'attituded'; seat: number }
    | { e: 'attitudes'; list: { seat: number; v: 'support' | 'scoff' }[] }
    | { e: 'settle'; closer: number; monster: Monster; board: BoardEntry[]; success: boolean; total: number; penalty: number; changes: string[]; last: boolean }
    | { e: 'redeal'; from: number; counts: number[] }
    | { e: 'final' };

export type DungeonPhase = GameState['phase'];

/** The game state the server keeps (saved as JSON between requests). */
export interface MatchData {
    G: GameState;
    /** Who may still challenge the newest card, in seat order after its player, and what each answered. */
    window: { by: number; eligible: number[]; answers: Record<number, boolean> } | null;
    /** Secret stances while a close is pending. */
    stances: Record<number, 'support' | 'scoff'>;
    closerBankrupt: boolean;
    /** The player whose turn it was started this action bankrupt (discarded once the action is over). */
    actorBankrupt: boolean;
    over: boolean;
}

export function newMatch(roster: RosterSeat[]): MatchData {
    const n = roster.length;
    const players: Player[] = roster.map((seat, id) => {
        const c = CHARACTERS[seat.profile];
        return {
            id, name: seat.name || c.name, charName: c.name, charKey: c.key, isAI: !seat.human, hand: freshHand(), score: 0,
            monsters: [], bankrupt: false, attitude: null, attitudeShown: false, expr: null,
            lie: c.lie, challenge: c.challenge, bold: c.bold,
        };
    });
    players.forEach(sortHand);
    const deck = shuffle(MONSTERS.slice()).slice(0, MONSTER_COUNT[n] ?? 6).sort((a, b) => a.hp - b.hp);
    const G: GameState = { players, monsterDeck: deck, roundIdx: 0, monster: null, board: [], turn: Math.floor(Math.random() * n), phase: 'turn', closer: -1 };
    return { G, window: null, stances: {}, closerBankrupt: false, actorBankrupt: false, over: false };
}

/** Runs the rules on a saved match. Every method returns the events it caused. */
export class DungeonMatch {
    constructor(public d: MatchData) { }

    get G() { return this.d.G; }

    begin(): DungeonEvent[] {
        return this.openRound();
    }

    private openRound(): DungeonEvent[] {
        const G = this.G;
        G.monster = G.monsterDeck[G.roundIdx];
        G.board = [];
        G.closer = -1;
        G.phase = 'turn';
        G.players.forEach(p => { p.attitude = null; p.attitudeShown = false; });
        this.d.stances = {};
        this.d.window = null;
        this.d.actorBankrupt = G.players[G.turn].bankrupt;
        return [{ e: 'monster', round: G.roundIdx, monster: G.monster, first: G.turn }];
    }

    /** Seats whose answer the game is waiting for right now. */
    waitingOn(): number[] {
        const G = this.G;
        if (this.d.over) return [];
        if (G.phase === 'turn') return [G.turn];
        if (G.phase === 'challenge' && this.d.window) return this.d.window.eligible.filter(s => !(s in this.d.window!.answers));
        if (G.phase === 'attitude') return G.players.filter(p => p.id !== G.closer && !(p.id in this.d.stances)).map(p => p.id);
        return [];
    }

    /** Applies one player's move. Returns null when it isn't allowed now. */
    act(seat: number, a: DungeonAction): DungeonEvent[] | null {
        const G = this.G;
        if (this.d.over || !a || typeof a !== 'object') return null;
        if (a.k === 'play' && G.phase === 'turn' && G.turn === seat) return this.play(seat, a.uid, a.declared);
        if (a.k === 'close' && G.phase === 'turn' && G.turn === seat) return this.close(seat);
        if (a.k === 'challenge' && G.phase === 'challenge' && this.waitingOn().indexOf(seat) >= 0 && typeof a.yes === 'boolean') {
            this.d.window!.answers[seat] = a.yes;
            const out: DungeonEvent[] = a.yes ? [] : [{ e: 'pass', by: seat }];
            if (!this.waitingOn().length) out.push(...this.resolveWindow());
            return out;
        }
        if (a.k === 'attitude' && G.phase === 'attitude' && this.waitingOn().indexOf(seat) >= 0 && (a.v === 'support' || a.v === 'scoff')) {
            this.d.stances[seat] = a.v;
            G.players[seat].attitude = a.v;
            const out: DungeonEvent[] = [{ e: 'attituded', seat }];
            if (!this.waitingOn().length) out.push(...this.settle());
            return out;
        }
        return null;
    }

    /** What a computer player (or a stand-in for someone away) does for `seat` now. */
    botAction(seat: number): DungeonAction | null {
        const G = this.G, p = G.players[seat];
        if (this.waitingOn().indexOf(seat) < 0) return null;
        if (G.phase === 'turn') {
            const d = aiDecideTurn(G, p);
            if (d.action === 'close') return { k: 'close' };
            const card = p.hand[d.cardIndex];
            return { k: 'play', uid: card.uid, declared: p.bankrupt ? { type: card.type, val: card.val } : d.declared };
        }
        if (G.phase === 'challenge') {
            const entry = G.board[G.board.length - 1];
            return { k: 'challenge', yes: aiDecideChallenge(G, p, entry) };
        }
        if (G.phase === 'attitude') return { k: 'attitude', v: aiDecideAttitude(G, p, G.players[G.closer]) };
        return null;
    }

    private play(seat: number, uid: number, declared: Declared): DungeonEvent[] | null {
        const G = this.G, p = G.players[seat];
        const i = p.hand.findIndex(c => c.uid === uid);
        if (i < 0 || !declared || ['sword', 'computer', 'leave'].indexOf(declared.type) < 0) return null;
        const val = declared.type === 'leave' ? 0 : declared.val;
        if (declared.type !== 'leave' && val !== 1 && val !== 2) return null;
        const card = p.hand[i];
        const d: Declared = { type: declared.type as CardType, val };
        // Bankrupt players must play face up and say what it is.
        if (p.bankrupt && isLie(card, d)) return null;
        p.hand.splice(i, 1);
        const entry: BoardEntry = { card, declared: d, by: seat, revealed: p.bankrupt, uid: card.uid };
        G.board.push(entry);
        const out: DungeonEvent[] = [{ e: 'play', by: seat, declared: d, open: p.bankrupt, card }];
        if (p.bankrupt) {
            out.push(...this.endAction(seat));
            return out;
        }
        const eligible: number[] = [];
        for (let k = 1; k < G.players.length; k++) {
            const q = G.players[(seat + k) % G.players.length];
            if (!q.bankrupt) eligible.push(q.id);
        }
        if (!eligible.length) {
            out.push({ e: 'nochallenge', by: seat }, ...this.endAction(seat));
            return out;
        }
        G.phase = 'challenge';
        this.d.window = { by: seat, eligible, answers: {} };
        out.push({ e: 'window', by: seat, eligible });
        return out;
    }

    /** Closes the window: the first player in seat order who wanted to challenge does. */
    resolveWindow(): DungeonEvent[] {
        const G = this.G, w = this.d.window;
        if (!w || G.phase !== 'challenge') return [];
        this.d.window = null;
        const entry = G.board[G.board.length - 1];
        const declarer = G.players[w.by];
        const who = w.eligible.find(s => w.answers[s] === true);
        const out: DungeonEvent[] = [];
        if (who === undefined) out.push({ e: 'nochallenge', by: w.by });
        else {
            const challenger = G.players[who];
            entry.revealed = true;
            const lied = isLie(entry.card, entry.declared);
            if (lied) { declarer.bankrupt = true; challenger.score += 1; }
            else { challenger.bankrupt = true; declarer.score += 1; }
            out.push({ e: 'challenge', by: who, target: w.by, card: entry.card, declared: entry.declared, lied });
        }
        out.push(...this.endAction(w.by));
        return out;
    }

    /** Times out everyone who still hasn't answered the challenge window (counted as no). */
    expireWindow(): DungeonEvent[] {
        const w = this.d.window;
        if (!w) return [];
        const out: DungeonEvent[] = [];
        for (const s of w.eligible) if (!(s in w.answers)) { w.answers[s] = false; out.push({ e: 'pass', by: s }); }
        out.push(...this.resolveWindow());
        return out;
    }

    /** After a play: drop the bankrupt card the player started with, and pass the turn. */
    private endAction(seat: number): DungeonEvent[] {
        const G = this.G, p = G.players[seat];
        const out: DungeonEvent[] = [];
        if (this.d.actorBankrupt && p.bankrupt) {
            p.bankrupt = false;
            out.push({ e: 'clear', seat });
        }
        G.phase = 'turn';
        G.turn = (seat + 1) % G.players.length;
        this.d.actorBankrupt = G.players[G.turn].bankrupt;
        out.push({ e: 'turn', seat: G.turn });
        return out;
    }

    private close(seat: number): DungeonEvent[] {
        const G = this.G;
        G.phase = 'attitude';
        G.closer = seat;
        this.d.closerBankrupt = G.players[seat].bankrupt;
        this.d.stances = {};
        return [{ e: 'close', seat, bankrupt: this.d.closerBankrupt }];
    }

    private settle(): DungeonEvent[] {
        const G = this.G, m = G.monster!, closer = G.players[G.closer];
        const list = G.players.filter(p => p.id !== closer.id).map(p => ({ seat: p.id, v: this.d.stances[p.id] }));
        G.players.forEach(p => { if (p.id !== closer.id) p.attitudeShown = true; });
        G.phase = 'settle';
        G.board.forEach(e => { e.revealed = true; });
        const result = calcPower(m, G.board.map(e => e.card));
        const penalty = this.d.closerBankrupt ? 2 : 0;
        const total = result.total - penalty;
        const success = total >= m.hp && result.condOk;
        const changes: string[] = [];
        if (success) {
            closer.score += 3; changes.push(closer.name + ' 結案成功 +3 分');
            G.players.forEach(p => { if (p.id !== closer.id && p.attitude === 'support') { p.score += 2; changes.push(p.name + ' 力挺猜中 +2 分'); } });
            closer.monsters.push({ monster: m, faceUp: true });
        } else {
            G.players.forEach(p => { if (p.id !== closer.id && p.attitude === 'scoff') { p.score += 2; changes.push(p.name + ' 訕笑猜中 +2 分'); } });
            if (!changes.length) changes.push('沒有人訕笑，無人得分');
            closer.monsters.push({ monster: m, faceUp: false });
        }
        const out: DungeonEvent[] = [
            { e: 'attitudes', list },
            { e: 'settle', closer: closer.id, monster: m, board: G.board.map(e => ({ ...e })), success, total, penalty, changes, last: G.roundIdx >= G.monsterDeck.length - 1 },
        ];
        if (this.d.closerBankrupt && closer.bankrupt) {
            closer.bankrupt = false;
            out.push({ e: 'clear', seat: closer.id });
        }
        return out;
    }

    /** After the results: deal the played cards out again and bring the next monster, or end the game. */
    nextRound(): DungeonEvent[] {
        const G = this.G;
        if (G.phase !== 'settle' || this.d.over) return [];
        if (G.roundIdx >= G.monsterDeck.length - 1) {
            this.d.over = true;
            G.phase = 'final';
            return [{ e: 'final' }];
        }
        const pool = shuffle(G.board.map(e => e.card));
        G.board = [];
        let idx = G.closer;
        pool.forEach(c => { G.players[idx].hand.push(c); idx = (idx + 1) % G.players.length; });
        G.players.forEach(sortHand);
        G.turn = G.closer;
        G.roundIdx++;
        const out: DungeonEvent[] = [{ e: 'redeal', from: G.closer, counts: G.players.map(p => p.hand.length) }];
        out.push(...this.openRound());
        return out;
    }

    ranking() {
        return this.G.players.map(p => ({ seat: p.id, total: finalTotal(p).total, hand: p.hand.length }))
            .sort((a, b) => b.total - a.total || b.hand - a.hand);
    }
}

/* ================= what one screen may see ================= */

export interface DungeonView {
    /** The viewer's own seat (absolute), and how many seats there are. */
    seat: number;
    size: number;
    G: GameState;
    deckSize: number;
    /** What the viewer is asked to do now. */
    ask: 'turn' | 'challenge' | 'attitude' | 'next' | null;
    /** Seats (turned) the game still waits on, and ms left before a stand-in answers for the viewer. */
    waiting: number[];
    left: number;
    /** Seat (turned) of each player still to press "next" on the results; empty when nobody is waited for. */
    nextWaiting: number[];
    humans: number[];
    away: number[];
}

const hiddenCard = (k: number): Card => ({ type: 'leave', val: 0, uid: -1 - k });

/** Seat `s` as the viewer at `seat` sees it (themselves at 0). */
export const turnSeat = (s: number, seat: number, n: number) => s < 0 ? s : (s - seat + n) % n;

export function viewFor(d: MatchData, seat: number, extra: { ask: DungeonView['ask']; waiting: number[]; left: number; nextWaiting: number[]; humans: number[]; away: number[] }): DungeonView {
    const G = d.G, n = G.players.length;
    const t = (s: number) => turnSeat(s, seat, n);
    const players: Player[] = [];
    for (let k = 0; k < n; k++) {
        const p = G.players[(seat + k) % n];
        const mine = k === 0;
        players.push({
            id: k, name: p.name, charName: p.charName, charKey: p.charKey, isAI: p.isAI, score: p.score,
            hand: mine ? p.hand.map(c => ({ ...c })) : p.hand.map((_, i) => hiddenCard(i)),
            monsters: p.monsters.map(m => ({ ...m })), bankrupt: p.bankrupt,
            attitude: mine || p.attitudeShown ? p.attitude : (p.attitude ? 'support' : null),
            attitudeShown: p.attitudeShown, expr: null,
        });
    }
    const board = G.board.map(e => ({
        ...e, by: t(e.by),
        card: e.revealed || e.by === seat ? { ...e.card } : { type: e.declared.type, val: e.declared.val, uid: e.uid },
    }));
    return {
        seat, size: n, deckSize: G.monsterDeck.length,
        G: { players, monsterDeck: [], roundIdx: G.roundIdx, monster: G.monster, board, turn: t(G.turn), phase: G.phase, closer: t(G.closer) },
        ask: extra.ask, waiting: extra.waiting.map(t), left: extra.left, nextWaiting: extra.nextWaiting.map(t),
        humans: extra.humans.map(t), away: extra.away.map(t),
    };
}

/** The events as the viewer may see them: seats turned, and face-down cards hidden unless they were the viewer's. */
export function eventsFor(events: DungeonEvent[], seat: number, n: number): DungeonEvent[] {
    const t = (s: number) => turnSeat(s, seat, n);
    return events.map(ev => {
        switch (ev.e) {
            case 'monster': return { ...ev, first: t(ev.first) };
            case 'play': return { ...ev, by: t(ev.by), card: ev.open || ev.by === seat ? ev.card : { type: ev.declared.type, val: ev.declared.val, uid: ev.card.uid } };
            case 'window': return { ...ev, by: t(ev.by), eligible: ev.eligible.map(t) };
            case 'pass': return { ...ev, by: t(ev.by) };
            case 'challenge': return { ...ev, by: t(ev.by), target: t(ev.target) };
            case 'nochallenge': return { ...ev, by: t(ev.by) };
            case 'clear': case 'turn': case 'close': case 'attituded': return { ...ev, seat: t(ev.seat) };
            case 'attitudes': return { ...ev, list: ev.list.map(x => ({ seat: t(x.seat), v: x.v })) };
            case 'settle': return { ...ev, closer: t(ev.closer), board: ev.board.map(b => ({ ...b, by: t(b.by) })) };
            case 'redeal': {
                const counts: number[] = [];
                for (let k = 0; k < n; k++) counts.push(ev.counts[(seat + k) % n]);
                return { ...ev, from: t(ev.from), counts };
            }
            default: return ev;
        }
    });
}
