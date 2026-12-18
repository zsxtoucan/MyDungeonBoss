/**
 * 職場地下城 online rooms, run by the 水豚遊戲大廳 Worker (copied into web-deploy/src/dungeon by tools/sync-hub.mjs).
 *   GET  /api/capybara-dungeon/rooms            → { rooms } (open rooms for the room list)
 *   POST /api/capybara-dungeon/rooms            → { code }
 *   GET  /api/capybara-dungeon/rooms/:code/ws   → WebSocket into that room
 *
 * The room is the referee: it holds the real cards, checks every move, plays for computer seats (and for anyone
 * who stays away), and sends every screen only what that player may see.
 */
import { DurableObject } from 'cloudflare:workers';
import { CHARACTERS } from '../assets/scripts/GameData';
import {
    DungeonAction, DungeonEvent, DungeonMatch, MatchData, MAX_SEATS, MIN_SEATS, RosterSeat, eventsFor, newMatch, viewFor,
} from '../assets/scripts/DungeonRules';

type Member = { id: string; token: string; name: string; profile: number; host: boolean; ready?: boolean; awaySince?: number };
type Saved = {
    code: string;
    created: number;
    members: Member[];
    seats: number;
    title?: string;
    removedTokens?: string[];
    started: boolean;
    roster: RosterSeat[];
    match: MatchData | null;
    /** When the newest step went out, and when its animation will have finished on every screen. */
    stepAt: number;
    animUntil: number;
    /** Players who pressed "next" on the results. */
    acks: string[];
};

const roomLifetime = 12 * 60 * 60 * 1000;
const reconnectGrace = 8000;
/** How long the computer seats "think" after the table has finished showing the last step. */
const think = { turn: 1100, challenge: 700, attitude: 900 };
/** How long a person has before a stand-in answers for them. */
const limit = { turn: 90_000, challenge: 8_000, attitude: 30_000, next: 120_000 }; // next: results are flipped by hand now
/** Roughly how long each kind of step takes to show on screen (ms). */
const showTime: Partial<Record<DungeonEvent['e'], number>> = {
    monster: 2000, play: 1500, challenge: 4500, nochallenge: 450, clear: 300, close: 1400, attitudes: 1700, redeal: 900,
};
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const newRoomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => alphabet[byte % alphabet.length]).join('');
export const validRoomCode = (code: string) => /^[A-HJ-NP-Z2-9]{6}$/.test(code);

export function cleanNickname(name: unknown) {
    return (typeof name === 'string' ? name : '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 8);
}
export function cleanRoomTitle(title: unknown) {
    return (typeof title === 'string' ? title : '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16);
}

export class DungeonRoom extends DurableObject {
    private saved: Saved | null = null;
    private loading: Promise<void> | null = null;

    private load() {
        return this.loading ??= (async () => { this.saved = (await this.ctx.storage.get<Saved>('room')) ?? null; })();
    }

    async fetch(request: Request): Promise<Response> {
        await this.load();
        const url = new URL(request.url);
        if (url.pathname === '/create') {
            const code = url.searchParams.get('code') ?? '';
            if (this.saved && (this.saved.started || Date.now() - this.saved.created < roomLifetime)) return new Response('taken', { status: 409 });
            await this.ctx.storage.deleteAll();
            this.saved = { code, created: Date.now(), members: [], seats: 4, started: false, roster: [], match: null, stepAt: 0, animUntil: 0, acks: [] };
            await this.persist();
            return new Response('ok');
        }
        if (!this.saved || (!this.saved.started && Date.now() - this.saved.created >= roomLifetime)) {
            return new Response('沒有這個房間', { status: 404 });
        }
        if (url.pathname === '/listing') {
            const saved = this.saved;
            // A playing room is hidden but stays in the directory: 再玩一局 opens it to newcomers again.
            if (saved.started) return new Response(null, { status: 409 });
            if (!saved.members.some(m => m.host && this.isOnline(m.id))) return new Response(null, { status: 404 });
            return Response.json({ name: this.title(), players: saved.members.length, capacity: saved.seats });
        }
        if (request.headers.get('Upgrade') !== 'websocket') return new Response('需要 WebSocket 連線', { status: 426 });
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1]);
        return new Response(null, { status: 101, webSocket: pair[0] });
    }

    async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer) {
        await this.load();
        const saved = this.saved;
        if (!saved || typeof raw !== 'string' || raw.length > 4096) return;
        let msg: any;
        try { msg = JSON.parse(raw); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.t === 'ping') return this.send(socket, { t: 'pong' });
        if (msg.t === 'hello' && !this.memberOf(socket)) return this.hello(socket, msg.token, msg.name);
        const member = saved.members.find(m => m.id === this.memberOf(socket));
        if (!member) return this.send(socket, { t: 'error', message: '請先加入房間。' });
        if (msg.t === 'sync') return this.sendGame(socket, member.id);
        if (msg.t === 'leave' && !saved.started) {
            saved.members = saved.members.filter(m => m !== member);
            socket.close(1000, '已離開房間');
            this.assignHost();
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'kick') {
            if (!member.host || saved.started) return this.send(socket, { t: 'error', message: '只有室長能在等待時移除玩家。' });
            const removed = saved.members.find(m => m.id === msg.member && m !== member);
            if (!removed) return;
            saved.members = saved.members.filter(m => m !== removed);
            (saved.removedTokens ??= []).push(removed.token);
            for (const other of this.openSockets()) if (this.memberOf(other) === removed.id) this.reject(other, '你已被室長移除。');
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'ready' && !saved.started && typeof msg.ready === 'boolean') {
            member.ready = msg.ready;
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'rename' && !saved.started) {
            member.name = cleanNickname(msg.name);
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'title') {
            if (!member.host || saved.started) return;
            saved.title = cleanRoomTitle(msg.title);
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'pick') {
            const profile = msg.profile;
            if (saved.started || !Number.isInteger(profile) || !CHARACTERS[profile]) return;
            if (saved.members.some(m => m !== member && m.profile === profile)) return this.send(socket, { t: 'error', message: '這隻水豚已經有人選了。' });
            if (member.profile !== profile) member.ready = false;
            member.profile = profile;
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'seats') {
            if (!member.host || saved.started || !Number.isInteger(msg.count)) return;
            saved.seats = Math.max(MIN_SEATS, saved.members.length, Math.min(MAX_SEATS, msg.count));
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'rematch' && saved.started && member.host && saved.match?.over) {
            saved.started = false;
            saved.match = null;
            for (const m of saved.members) m.ready = false;
            await this.persist();
            return this.broadcastLobby();
        }
        if (msg.t === 'start' && member.host && !saved.started) {
            const present = saved.members.filter(m => this.isOnline(m.id));
            if (present.some(m => !m.host && !m.ready)) return this.send(socket, { t: 'error', message: '還有同事沒有準備好。' });
            saved.members = present;
            return this.start();
        }
        if (msg.t === 'act') {
            const match = this.match();
            const seat = saved.roster.findIndex(r => r.member === member.id);
            if (!saved.started || !match || seat < 0) return;
            if (msg.a && msg.a.k === 'next') {
                if (match.G.phase !== 'settle' || saved.acks.includes(member.id)) return;
                saved.acks.push(member.id);
                if (this.nextWaiting().length === 0) return this.step(match.nextRound());
                await this.persist();
                return this.broadcastGame([]);
            }
            const events = match.act(seat, msg.a as DungeonAction);
            if (!events) {
                this.send(socket, { t: 'error', message: '現在不能這樣做，已重新同步畫面。' });
                return this.sendGame(socket, member.id);
            }
            return this.step(events);
        }
    }

    async webSocketClose(socket: WebSocket, code: number) {
        if (socket.readyState !== WebSocket.CLOSED) socket.close(code === 1000 ? 1000 : 1011);
        await this.load();
        const id = this.memberOf(socket);
        const member = this.saved?.members.find(m => m.id === id);
        const gone = member && !this.isOnline(member.id);
        if (gone) member.awaySince ??= Date.now();
        if (this.assignHost() || gone) await this.persist();
        if (!this.saved) return;
        this.broadcastLobby();
        if (this.saved.started) {
            // Someone still on the results no longer holds the table up.
            if (this.saved.match && this.match()!.G.phase === 'settle' && this.nextWaiting().length === 0) return this.step(this.match()!.nextRound());
            await this.schedule();
        }
    }

    async webSocketError(socket: WebSocket) {
        await this.webSocketClose(socket, 1011);
    }

    /** Computer seats, stand-ins and timeouts take their turn. */
    async alarm() {
        await this.load();
        const saved = this.saved;
        const match = this.match();
        if (!saved?.started || !match || match.d.over) return;
        const now = Date.now();
        const due = this.dueAnswers(now);
        if (due.next) return this.step(match.nextRound());
        if (!due.seats.length) return this.schedule();
        const events: DungeonEvent[] = [];
        if (match.G.phase === 'challenge') {
            for (const seat of due.seats) {
                // A person who lets the countdown run out (or is away) doesn't challenge.
                const a: DungeonAction | null = saved.roster[seat].human ? { k: 'challenge', yes: false } : match.botAction(seat);
                const out = a && match.act(seat, a);
                if (out) events.push(...out);
                if (match.G.phase !== 'challenge') break;
            }
        } else {
            for (const seat of due.seats) {
                const a = match.botAction(seat);
                const out = a && match.act(seat, a);
                if (out) events.push(...out);
                if (match.G.phase === 'turn' && events.length) break;
            }
        }
        if (!events.length && match.G.phase === 'challenge') events.push(...match.expireWindow());
        if (events.length) return this.step(events);
        return this.schedule();
    }

    /** Which waiting seats should be answered for now, and whether the results screen should move on. */
    private dueAnswers(now: number) {
        const saved = this.saved!, match = this.match()!;
        const online = this.onlineSeats();
        const phase = match.G.phase;
        const seats: number[] = [];
        let next = false;
        let soonest = Infinity;
        const consider = (seat: number, at: number) => { if (at <= now) seats.push(seat); else soonest = Math.min(soonest, at); };
        if (phase === 'settle') {
            const at = saved.stepAt + limit.next;
            if (this.nextWaiting().length === 0 || at <= now) next = true; else soonest = at;
            return { seats, next, soonest };
        }
        const kind = phase === 'turn' ? 'turn' : phase === 'challenge' ? 'challenge' : 'attitude';
        for (const seat of match.waitingOn()) {
            const r = saved.roster[seat];
            const thinkAt = saved.animUntil + think[kind] + (kind === 'turn' ? Math.floor(Math.random() * 400) : 0);
            if (!r.human) consider(seat, thinkAt);
            else if (online.has(seat)) consider(seat, saved.animUntil + limit[kind]);
            else {
                const away = saved.members.find(m => m.id === r.member)?.awaySince ?? 0;
                consider(seat, Math.max(thinkAt, away + reconnectGrace));
            }
        }
        return { seats, next, soonest };
    }

    private async schedule() {
        const saved = this.saved;
        const match = this.match();
        if (!saved?.started || !match || match.d.over) return;
        // Nobody at the table: wait for someone to come back.
        if (this.onlineSeats().size === 0) return;
        const due = this.dueAnswers(Date.now());
        const at = due.next || due.seats.length ? Date.now() : due.soonest;
        if (at !== Infinity) await this.ctx.storage.setAlarm(at);
    }

    private async step(events: DungeonEvent[]) {
        const saved = this.saved!;
        const now = Date.now();
        saved.stepAt = now;
        saved.animUntil = now + events.reduce((sum, ev) => sum + (showTime[ev.e] ?? 0), 0);
        if (events.some(ev => ev.e === 'settle')) saved.acks = [];
        await this.persist();
        this.broadcastGame(events);
        await this.schedule();
    }

    private match() {
        return this.saved?.match ? new DungeonMatch(this.saved.match) : null;
    }

    private async hello(socket: WebSocket, token: unknown, name: unknown) {
        const saved = this.saved!;
        if (typeof token === 'string' && saved.removedTokens?.includes(token)) return this.reject(socket, '你已被室長移除。');
        let member = typeof token === 'string' ? saved.members.find(m => m.token === token) : undefined;
        if (!member) {
            if (saved.started) return this.reject(socket, '這個房間已經開始遊戲了。');
            if (saved.members.length >= saved.seats) {
                const absent = saved.members.find(m => !this.isOnline(m.id));
                if (!absent) return this.reject(socket, '房間已經滿了。');
                saved.members = saved.members.filter(m => m !== absent);
            }
            const taken = new Set(saved.members.map(m => m.profile));
            member = {
                id: crypto.randomUUID().slice(0, 8), token: crypto.randomUUID(), name: cleanNickname(name),
                profile: CHARACTERS.findIndex((_, i) => !taken.has(i)), host: saved.members.length === 0, ready: false,
            };
            saved.members.push(member);
        }
        delete member.awaySince;
        socket.serializeAttachment({ id: member.id });
        for (const other of this.ctx.getWebSockets()) {
            if (other !== socket && this.memberOf(other) === member.id) other.close(4000, '在其他地方重新連線了');
        }
        this.assignHost();
        await this.persist();
        this.send(socket, { t: 'welcome', token: member.token, id: member.id });
        this.broadcastLobby();
        this.sendGame(socket, member.id);
        await this.schedule();
    }

    private reject(socket: WebSocket, message: string) {
        this.send(socket, { t: 'error', message, fatal: true });
        socket.close(4001, '無法加入房間');
    }

    private assignHost() {
        const members = this.saved?.members;
        if (!members || members.some(m => m.host && this.isOnline(m.id))) return false;
        const next = members.find(m => this.isOnline(m.id));
        if (!next) return false;
        for (const m of members) m.host = m === next;
        return true;
    }

    private async start() {
        const saved = this.saved!;
        const seats = Math.max(saved.members.length, Math.max(MIN_SEATS, Math.min(MAX_SEATS, saved.seats)));
        const taken = new Set(saved.members.map(m => m.profile));
        const free = CHARACTERS.map((_, i) => i).filter(i => !taken.has(i));
        // Shuffle who sits where so the host isn't always first round the table.
        const people = saved.members.map(m => ({ profile: m.profile, name: m.name, human: true, member: m.id } as RosterSeat));
        const bots = free.slice(0, seats - people.length).map(profile => ({ profile, name: '', human: false } as RosterSeat));
        const roster = people.concat(bots);
        for (let i = roster.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [roster[i], roster[j]] = [roster[j], roster[i]]; }
        saved.roster = roster;
        saved.started = true;
        saved.acks = [];
        saved.match = newMatch(roster);
        const match = this.match()!;
        const events = match.begin();
        this.broadcastLobby();
        await this.step(events);
    }

    /** Online people who haven't pressed "next" on the results yet (absolute seats). */
    private nextWaiting() {
        const saved = this.saved!;
        const online = this.onlineSeats();
        return saved.roster.map((r, seat) => ({ r, seat }))
            .filter(({ r, seat }) => r.human && online.has(seat) && !saved.acks.includes(r.member!)).map(x => x.seat);
    }

    private viewOf(seat: number) {
        const saved = this.saved!, match = this.match()!;
        const G = match.G;
        const online = this.onlineSeats();
        const waiting = match.waitingOn();
        const nextWaiting = G.phase === 'settle' ? this.nextWaiting() : [];
        let ask: 'turn' | 'challenge' | 'attitude' | 'next' | null = null;
        let left = 0;
        const now = Date.now();
        if (waiting.indexOf(seat) >= 0) {
            ask = G.phase === 'turn' ? 'turn' : G.phase === 'challenge' ? 'challenge' : 'attitude';
            left = Math.max(0, saved.animUntil + limit[ask] - now);
        } else if (nextWaiting.indexOf(seat) >= 0) {
            ask = 'next';
            left = Math.max(0, saved.stepAt + limit.next - now);
        }
        const humans = saved.roster.map((r, s) => r.human ? s : -1).filter(s => s >= 0);
        const away = humans.filter(s => !online.has(s));
        return viewFor(match.d, seat, { ask, waiting, left, nextWaiting, humans, away });
    }

    private sendGame(socket: WebSocket, id: string) {
        const saved = this.saved!;
        if (!saved.started || !saved.match) return;
        const seat = saved.roster.findIndex(r => r.member === id);
        if (seat >= 0) this.send(socket, { t: 'game', view: this.viewOf(seat) });
    }

    private broadcastGame(events: DungeonEvent[]) {
        const saved = this.saved!;
        const n = saved.roster.length;
        for (const socket of this.openSockets()) {
            const id = this.memberOf(socket);
            const seat = saved.roster.findIndex(r => r.member === id);
            if (seat < 0) continue;
            this.send(socket, { t: 'step', events: eventsFor(events, seat, n), view: this.viewOf(seat) });
        }
    }

    private openSockets() {
        return this.ctx.getWebSockets().filter(s => s.readyState === WebSocket.OPEN);
    }

    private onlineSeats() {
        const ids = new Set(this.openSockets().map(s => this.memberOf(s)));
        return new Set(this.saved!.roster.map((r, seat) => r.member && ids.has(r.member) ? seat : -1).filter(s => s >= 0));
    }

    private isOnline(id: string) {
        return this.openSockets().some(s => this.memberOf(s) === id);
    }

    private memberOf(socket: WebSocket): string | undefined {
        return (socket.deserializeAttachment() as { id?: string } | null)?.id;
    }

    private title() {
        const saved = this.saved!;
        const host = saved.members.find(m => m.host);
        return saved.title || (host?.name || CHARACTERS[host?.profile ?? 0]?.name || '同事') + ' 的房間';
    }

    private async persist() {
        await this.ctx.storage.put('room', this.saved!);
    }

    private broadcastLobby() {
        const saved = this.saved!;
        const online = new Set(this.openSockets().map(s => this.memberOf(s)));
        const members = saved.members.map(({ id, name, profile, host, ready }) => ({ id, name, profile, host, ready: !!ready, connected: online.has(id) }));
        for (const socket of this.openSockets()) {
            if (this.memberOf(socket)) this.send(socket, { t: 'lobby', code: saved.code, title: this.title(), members, seats: saved.seats, started: saved.started });
        }
    }

    private send(socket: WebSocket, message: object) {
        try { socket.send(JSON.stringify(message)); } catch { /* reconnects later */ }
    }
}
