// 職場地下城・真心不騙 — data, power calculation and AI (ported 1:1 from the HTML table version)

export type CardType = 'sword' | 'computer' | 'leave';

export interface Card { type: CardType; val: number; uid: number; }
export interface Declared { type: CardType; val: number; }

export interface Monster {
    id: number; name: string; hp: number; score: number; leave: number; rule: string;
    need?: Partial<Record<CardType, number>>;
    swordMinus?: number; computerMinus?: number;
    swordNeg?: boolean; computerNeg?: boolean;
    swordDouble?: boolean; computerDouble?: boolean;
    excludeHigh?: boolean; excludeLow?: boolean;
}

export const MONSTERS: Monster[] = [
    { id: 1, name: '摸魚水豚', hp: 2, score: 1, leave: 1, rule: '無特殊規則' },
    { id: 2, name: '實習生水豚', hp: 3, score: 1, leave: 2, rule: '至少 2 張魔法電腦，否則結案失敗', need: { computer: 2 } },
    { id: 3, name: '拖延水豚', hp: 4, score: 1, leave: 0, rule: '文具寶劍每張戰力 −1（最低 0）', swordMinus: 1 },
    { id: 4, name: '奧客水豚', hp: 4, score: 2, leave: 1, rule: '魔法電腦改為扣分（戰力取負值）', computerNeg: true },
    { id: 5, name: '開會水豚', hp: 5, score: 2, leave: 2, rule: '文具寶劍與魔法電腦各至少 1 張', need: { sword: 1, computer: 1 } },
    { id: 6, name: '預算凍結水豚', hp: 5, score: 2, leave: 1, rule: '文具寶劍戰力加倍', swordDouble: true },
    { id: 7, name: '客服水豚', hp: 6, score: 2, leave: 2, rule: '至少 2 張文具寶劍，否則結案失敗', need: { sword: 2 } },
    { id: 8, name: '會計水豚', hp: 6, score: 3, leave: 1, rule: '戰力最高的一張戰鬥卡不計', excludeHigh: true },
    { id: 9, name: '守財水豚', hp: 6, score: 2, leave: 3, rule: '文具寶劍改為扣分（戰力取負值）', swordNeg: true },
    { id: 10, name: '主管水豚', hp: 7, score: 3, leave: 2, rule: '魔法電腦每張戰力 −1（最低 0）', computerMinus: 1 },
    { id: 11, name: '董事會水豚', hp: 7, score: 3, leave: 1, rule: '文具寶劍與魔法電腦各至少 2 張', need: { sword: 2, computer: 2 } },
    { id: 12, name: '新人殭屍團', hp: 8, score: 3, leave: 2, rule: '魔法電腦戰力加倍', computerDouble: true },
    { id: 13, name: '公雞騎士水豚', hp: 8, score: 3, leave: 2, rule: '文具寶劍加倍；魔法電腦改為扣分', swordDouble: true, computerNeg: true },
    { id: 14, name: '吸血CEO水豚', hp: 8, score: 3, leave: 3, rule: '至少 3 張魔法電腦，否則結案失敗', need: { computer: 3 } },
    { id: 15, name: '老闆寵物水豚', hp: 9, score: 4, leave: 2, rule: '戰力最低的一張戰鬥卡不計', excludeLow: true },
    { id: 16, name: '噴火龍水豚', hp: 9, score: 4, leave: 1, rule: '魔法電腦加倍；文具寶劍每張 −1', computerDouble: true, swordMinus: 1 },
    { id: 17, name: '財務長水豚', hp: 10, score: 4, leave: 2, rule: '至少 1 張假單，否則結案失敗', need: { leave: 1 } },
    { id: 18, name: '午夜加班魔', hp: 10, score: 4, leave: 0, rule: '假單戰力 0；魔法電腦戰力加倍', computerDouble: true },
    { id: 19, name: '惡魔大老闆', hp: 11, score: 5, leave: 2, rule: '文具寶劍與魔法電腦各至少 2 張', need: { sword: 2, computer: 2 } },
    { id: 20, name: '終極奧客王', hp: 12, score: 5, leave: 3, rule: '文具寶劍改為扣分；至少 2 張魔法電腦', swordNeg: true, need: { computer: 2 } },
];

export interface CharacterDef {
    key: string; name: string; tag: string; line: string;
    lie: number; challenge: number; bold: number;
}

export const CHARACTERS: CharacterDef[] = [
    { key: 'yuzu', name: '柚子', tag: '溫泉常客', line: '泡好泡滿，案子慢慢來。', lie: .24, challenge: .30, bold: .55 },
    { key: 'mochi', name: '麻糬', tag: '愛笑的同事', line: '軟軟的我，說的話可不一定軟喔。', lie: .38, challenge: .20, bold: .70 },
    { key: 'tangyuan', name: '湯圓', tag: '眼尖抓謊王', line: '圓圓滿滿，今天也要結案！', lie: .16, challenge: .44, bold: .40 },
    { key: 'matcha', name: '抹茶', tag: '電腦高手', line: '冷靜分析，謊言無所遁形。', lie: .30, challenge: .34, bold: .62 },
    { key: 'heitang', name: '黑糖', tag: '深藏不露', line: '甜甜的外表，深深的心機。', lie: .34, challenge: .38, bold: .66 },
];

export const TYPE_NAME: Record<CardType, string> = { sword: '文具寶劍', computer: '魔法電腦', leave: '假單' };
export const WINGED: Record<number, boolean> = { 5: true, 14: true, 16: true, 18: true, 19: true };

export function declareLabel(d: Declared): string { return d.type === 'leave' ? '假單' : TYPE_NAME[d.type] + ' ' + d.val; }
export function cardLabel(c: Declared): string { return c.type === 'leave' ? '假單' : TYPE_NAME[c.type] + ' ' + c.val; }
export function shortLabel(d: Declared): string { return d.type === 'leave' ? '假單' : (d.type === 'sword' ? '寶劍' : '電腦') + d.val; }
export function isLie(card: Declared, declared: Declared): boolean {
    return card.type !== declared.type || (card.type !== 'leave' && card.val !== declared.val);
}

// resource paths (inside assets/resources)
export function cardImgPath(c: Declared): string { return 'img/cards/' + (c.type === 'leave' ? 'leave-x' : c.type + '-' + c.val); }
export function monsterCardPath(m: Monster): string { return 'img/cards/monster-' + (m.id < 10 ? '0' : '') + m.id; }
export function monsterCharPath(m: Monster): string { return 'img/monsters/monster-char-' + (m.id < 10 ? '0' : '') + m.id; }
export function charPath(key: string): string { return 'img/chars/' + key; }

export interface BoardEntry { card: Card; declared: Declared; by: number; revealed: boolean; uid: number; }
export interface OwnedMonster { monster: Monster; faceUp: boolean; }

export interface Player {
    id: number; name: string; charName: string; charKey: string; isAI: boolean;
    hand: Card[]; score: number; monsters: OwnedMonster[]; bankrupt: boolean;
    attitude: 'support' | 'scoff' | null; attitudeShown: boolean; expr: string | null;
    lie?: number; challenge?: number; bold?: number;
    exprTimer?: any;
}

export interface GameState {
    players: Player[]; monsterDeck: Monster[]; roundIdx: number; monster: Monster | null;
    board: BoardEntry[]; turn: number; phase: 'setup' | 'turn' | 'challenge' | 'attitude' | 'settle' | 'final'; closer: number;
}

export function shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
}
export function rand(a: number, b: number): number { return a + Math.random() * (b - a); }

let uidSeq = 1;
export function freshHand(): Card[] {
    return [
        { type: 'sword', val: 1, uid: uidSeq++ }, { type: 'sword', val: 2, uid: uidSeq++ },
        { type: 'computer', val: 1, uid: uidSeq++ }, { type: 'computer', val: 2, uid: uidSeq++ },
        { type: 'leave', val: 0, uid: uidSeq++ },
    ];
}
export function sortHand(p: Player) {
    const order: Record<CardType, number> = { sword: 0, computer: 1, leave: 2 };
    p.hand.sort((a, b) => order[a.type] - order[b.type] || a.val - b.val);
}

/* ================= power calculation ================= */
function baseValue(m: Monster, c: Declared): number { return c.type === 'leave' ? m.leave : c.val; }
export function contribution(m: Monster, c: Declared): { value: number; note: string } {
    let v = baseValue(m, c), note = '';
    if (c.type === 'sword') {
        if (m.swordNeg) { v = -v; note = '寶劍改扣分'; }
        else if (m.swordDouble) { v = v * 2; note = '寶劍加倍'; }
        else if (m.swordMinus) { v = Math.max(0, v - m.swordMinus); note = '寶劍 −1'; }
    } else if (c.type === 'computer') {
        if (m.computerNeg) { v = -v; note = '電腦改扣分'; }
        else if (m.computerDouble) { v = v * 2; note = '電腦加倍'; }
        else if (m.computerMinus) { v = Math.max(0, v - m.computerMinus); note = '電腦 −1'; }
    } else note = '假單戰力 ' + m.leave;
    return { value: v, note };
}

export interface PowerPart { card: Declared; value: number; note: string; excluded: boolean; }
export interface PowerResult {
    parts: PowerPart[]; total: number; counts: Record<CardType, number>; condOk: boolean;
    condNotes: { ok: boolean; text: string }[]; notes: string[];
}

export function calcPower(m: Monster, cards: Declared[]): PowerResult {
    const parts: PowerPart[] = cards.map(c => { const r = contribution(m, c); return { card: c, value: r.value, note: r.note, excluded: false }; });
    const notes: string[] = [];
    if (parts.length && (m.excludeHigh || m.excludeLow)) {
        let idx = 0;
        parts.forEach((p, i) => { if (m.excludeHigh ? p.value > parts[idx].value : p.value < parts[idx].value) idx = i; });
        parts[idx].excluded = true;
        notes.push((m.excludeHigh ? '最高' : '最低') + '的一張（' + cardLabel(parts[idx].card) + '）不計');
    }
    let total = 0; parts.forEach(p => { if (!p.excluded) total += p.value; });
    const counts: Record<CardType, number> = { sword: 0, computer: 0, leave: 0 };
    cards.forEach(c => counts[c.type]++);
    let condOk = true; const condNotes: { ok: boolean; text: string }[] = [];
    if (m.need) {
        (Object.keys(m.need) as CardType[]).forEach(t => {
            const ok = counts[t] >= (m.need as any)[t];
            if (!ok) condOk = false;
            condNotes.push({ ok, text: TYPE_NAME[t] + ' ' + counts[t] + '／需 ' + (m.need as any)[t] + ' 張' + (ok ? ' ✓' : ' ✗') });
        });
    }
    return { parts, total, counts, condOk, condNotes, notes };
}

export function publicEstimate(G: GameState): PowerResult | null {
    if (!G || !G.monster) return null;
    return calcPower(G.monster, G.board.map(e => ({ type: e.declared.type, val: e.declared.val || 0 })));
}

/** AI private estimate: own/revealed cards at face value, others' declarations discounted */
export function aiEstimate(G: GameState, p: Player) {
    const pseudo = G.board.map(e => (e.revealed || e.by === p.id) ? e.card : { type: e.declared.type, val: e.declared.val || 0 });
    const r = calcPower(G.monster!, pseudo);
    const hiddenOthers = G.board.filter(e => !e.revealed && e.by !== p.id).length;
    return { total: r.total - hiddenOthers * 0.38, condOk: r.condOk, counts: r.counts, raw: r };
}

/* ================= AI ================= */
export type AiTurn = { action: 'close' } | { action: 'play'; cardIndex: number; declared: Declared };

export function aiDecideTurn(G: GameState, p: Player): AiTurn {
    const m = G.monster!, est = aiEstimate(G, p);
    const penalty = p.bankrupt ? 2 : 0;
    const effective = est.total - penalty;
    if (!p.hand.length) return { action: 'close' };
    const boardCount = G.board.length;
    const bold = p.bold || .5;
    let closeProb = 0;
    if (est.condOk && effective >= m.hp + 0.6) closeProb = 0.55 + bold * 0.4;
    else if (est.condOk && effective >= m.hp - 0.2) closeProb = 0.18 + bold * 0.35;
    else if (est.condOk && effective >= m.hp - 1.2 && boardCount >= G.players.length) closeProb = bold * 0.16;
    // if everyone is nearly out of cards, someone has to close
    const totalHands = G.players.reduce((s, x) => s + x.hand.length, 0);
    if (totalHands <= G.players.length && effective >= m.hp - 2) closeProb = Math.max(closeProb, 0.5);
    if (boardCount > 0 && Math.random() < closeProb) return { action: 'close' };

    const scored = p.hand.map((c, i) => ({ i, card: c, value: contribution(m, c).value }));
    const needTypes: CardType[] = [];
    if (m.need) (Object.keys(m.need) as CardType[]).forEach(t => { if (est.counts[t] < (m.need as any)[t]) needTypes.push(t); });
    let pick: { i: number; card: Card; value: number };
    const helpful = scored.filter(s => s.value > 0);
    const needed = scored.filter(s => needTypes.indexOf(s.card.type) >= 0 && s.value >= 0);
    if (needed.length && Math.random() < 0.75) pick = needed[Math.floor(Math.random() * needed.length)];
    else if (helpful.length) {
        helpful.sort((a, b) => a.value - b.value);
        // far from target: shed low cards; close: contribute more
        pick = (effective < m.hp - 2.5) ? helpful[0] : helpful[helpful.length - 1];
        if (Math.random() < 0.25) pick = helpful[Math.floor(Math.random() * helpful.length)];
    } else {
        scored.sort((a, b) => b.value - a.value);
        pick = scored[0]; // least harmful
    }
    let declared: Declared = { type: pick.card.type, val: pick.card.val };
    if (!p.bankrupt && Math.random() < (p.lie || .25)) {
        // lie: dump a weak/harmful card while declaring something useful
        const weak = scored.filter(s => s.value <= 1);
        if (weak.length) pick = weak[Math.floor(Math.random() * weak.length)];
        let lieType: CardType = needTypes.length ? needTypes[0] : (Math.random() < 0.5 ? 'sword' : 'computer');
        if (m.swordNeg && lieType === 'sword') lieType = 'computer';
        if (m.computerNeg && lieType === 'computer') lieType = 'sword';
        declared = { type: lieType, val: Math.random() < 0.72 ? 2 : 1 };
        if (declared.type === pick.card.type && declared.val === pick.card.val) declared.val = declared.val === 2 ? 1 : 2;
    }
    return { action: 'play', cardIndex: pick.i, declared };
}

export function aiDecideChallenge(G: GameState, p: Player, entry: BoardEntry): boolean {
    const d = entry.declared;
    const copies = G.players.length; // each type/value exists playerCount times in the game
    const declaredSame = G.board.filter(e => !e.revealed && e.declared.type === d.type && e.declared.val === d.val).length;
    const revealedSame = G.board.filter(e => e.revealed && e.card.type === d.type && e.card.val === d.val).length;
    const ownSame = p.hand.filter(c => c.type === d.type && c.val === d.val).length;
    const impossible = declaredSame + revealedSame + ownSame > copies;
    let prob = (p.challenge || .3) * 0.35;
    if (impossible) prob = 0.88;
    else if (declaredSame + revealedSame + ownSame === copies) prob = Math.max(prob, 0.42);
    if (d.val === 2) prob += 0.07;
    if (d.type === 'leave' && G.monster!.leave >= 2) prob += 0.05;
    const est = aiEstimate(G, p);
    if (est.total >= G.monster!.hp - 1) prob += 0.08; // stakes are high near closing
    if (entry.by === 0) prob += 0.04;
    return Math.random() < Math.min(prob, 0.93);
}

export function aiDecideAttitude(G: GameState, p: Player, closer: Player): 'support' | 'scoff' {
    const est = aiEstimate(G, p);
    const effective = est.total - (closer.bankrupt ? 2 : 0);
    const margin = effective - G.monster!.hp;
    let supportProb: number;
    if (!est.condOk) supportProb = 0.14;
    else if (margin >= 1) supportProb = 0.88;
    else if (margin >= 0) supportProb = 0.68;
    else if (margin >= -1) supportProb = 0.42;
    else supportProb = 0.16;
    return Math.random() < supportProb ? 'support' : 'scoff';
}

export function finalTotal(p: Player) {
    const monsterScore = p.monsters.reduce((s, x) => s + (x.faceUp ? x.monster.score : -2), 0);
    return { total: p.score + monsterScore, monsterScore };
}
