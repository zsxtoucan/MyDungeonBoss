// 職場地下城 online: talking to the room server (server/DungeonRoom.ts). Modeled on 逆時孤島's IslandNet.
import { sys } from 'cc';
import { PREVIEW } from 'cc/env';
import { DungeonAction, DungeonEvent, DungeonView } from './DungeonRules';

export type NetMember = { id: string; name: string; profile: number; connected: boolean; host: boolean; ready: boolean };
export type NetLobby = { code: string; title: string; members: NetMember[]; seats: number; started: boolean };
export type PublicRoom = { code: string; name: string; players: number; capacity: number; createdAt: number };

const tokenKey = (code: string) => 'capybara-dungeon.room-token.' + code;
const lastRoomKey = 'capybara-dungeon.last-room';
const seatMemory = 24 * 60 * 60 * 1000;
const serverKey = 'capybara-dungeon.server';

export const validRoomCode = (code: string) => /^[A-HJ-NP-Z2-9]{6}$/.test(code);

function storage(): Storage | null {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

function savedToken(code: string): string | undefined {
    try {
        const raw = storage()?.getItem(tokenKey(code));
        if (!raw) return undefined;
        const saved = JSON.parse(raw) as { token?: string; at?: number };
        return typeof saved.token === 'string' && Date.now() - (saved.at ?? 0) < seatMemory ? saved.token : undefined;
    } catch { return undefined; }
}

function saveToken(code: string, token: string) {
    try {
        const at = Date.now();
        storage()?.setItem(tokenKey(code), JSON.stringify({ token, at }));
        storage()?.setItem(lastRoomKey, JSON.stringify({ code, at }));
    } catch { /* storage blocked */ }
}

export function forgetSeatRoom(code: string) {
    try {
        storage()?.removeItem(tokenKey(code));
        const last = JSON.parse(storage()?.getItem(lastRoomKey) ?? '{}') as { code?: string };
        if (last.code === code) storage()?.removeItem(lastRoomKey);
    } catch { /* storage blocked */ }
}

/** The room this browser still holds a seat in (within a day), or empty. */
export function lastSeatRoom(): string {
    try {
        const saved = JSON.parse(storage()?.getItem(lastRoomKey) ?? '{}') as { code?: string; at?: number };
        const code = typeof saved.code === 'string' ? saved.code : '';
        return validRoomCode(code) && Date.now() - (saved.at ?? 0) < seatMemory && savedToken(code) ? code : '';
    } catch { return ''; }
}

export function invitedRoom() {
    if (typeof location === 'undefined') return '';
    const code = new URL(location.href).searchParams.get('room')?.toUpperCase() ?? '';
    return validRoomCode(code) ? code : '';
}

export function roomLink(code: string) {
    if (typeof location === 'undefined') return '';
    const url = new URL(location.href);
    if (code) url.searchParams.set('room', code); else url.searchParams.delete('room');
    return url.href;
}

export function rememberRoom(code: string) {
    if (typeof history === 'undefined') return;
    const link = roomLink(code);
    if (link) history.replaceState(history.state, '', link);
}

/** The page's own origin once published; the local room server (wrangler dev on 8787) in the editor preview. */
export function serverOrigin() {
    try {
        const saved = sys.localStorage.getItem(serverKey);
        if (saved) return saved.replace(/\/$/, '');
    } catch { /* defaults below */ }
    if (typeof location === 'undefined') return 'http://127.0.0.1:8787';
    if (PREVIEW) return 'http://' + location.hostname + ':8787';
    return location.origin;
}

const roomEndpoint = () => serverOrigin() + '/api/capybara-dungeon/rooms';

export async function fetchPublicRooms(): Promise<PublicRoom[]> {
    const reply = await fetch(roomEndpoint(), { cache: 'no-store' });
    if (!reply.ok) throw new Error('無法載入房間列表。');
    return (await reply.json()).rooms;
}

export async function createRoomCode(): Promise<string> {
    const reply = await fetch(roomEndpoint(), { method: 'POST' });
    const body = await reply.json() as { code?: string; error?: string };
    if (!reply.ok || !body.code) throw new Error(body.error || '建立房間失敗。');
    return body.code;
}

/** One room connection. Reconnects by itself after a drop and comes back as the same member. */
export class NetRoom {
    id = '';
    lobby: NetLobby | null = null;
    connected = false;
    onLobby: (lobby: NetLobby) => void = () => undefined;
    /** A full picture of the table (joining or coming back): show it as it is. */
    onGame: (view: DungeonView) => void = () => undefined;
    /** What just happened, and the table after it. */
    onStep: (events: DungeonEvent[], view: DungeonView) => void = () => undefined;
    onError: (message: string, fatal?: boolean) => void = () => undefined;
    onStatus: (connected: boolean) => void = () => undefined;
    private socket: WebSocket | null = null;
    private closed = false;
    private retry = 0;
    private everJoined = false;
    private token: string | undefined;
    private lastPong = 0;
    private handshake: any = null;
    private ping: any = null;

    constructor(readonly code: string, private name: string) {
        this.token = savedToken(code);
        this.open();
    }

    private open() {
        const url = roomEndpoint().replace(/^http/, 'ws') + '/' + this.code + '/ws';
        const socket = this.socket = new WebSocket(url);
        this.handshake = setTimeout(() => socket.close(), 10000);
        socket.onopen = () => this.send({ t: 'hello', token: this.token, name: this.name });
        socket.onmessage = event => {
            if (this.closed || this.socket !== socket) return;
            let msg: any;
            try { msg = JSON.parse(String(event.data)); } catch { return; }
            if (msg.t === 'welcome') {
                clearTimeout(this.handshake);
                this.everJoined = true;
                this.retry = 0;
                this.connected = true;
                this.id = String(msg.id);
                this.token = String(msg.token);
                saveToken(this.code, this.token);
                this.lastPong = Date.now();
                clearInterval(this.ping);
                this.ping = setInterval(() => {
                    if (Date.now() - this.lastPong >= 45000) socket.close();
                    else this.send({ t: 'ping' });
                }, 15000);
                this.onStatus(true);
            } else if (msg.t === 'lobby') {
                this.lobby = msg as NetLobby;
                this.onLobby(this.lobby);
            } else if (msg.t === 'game') {
                this.onGame(msg.view as DungeonView);
            } else if (msg.t === 'step') {
                this.onStep(msg.events as DungeonEvent[], msg.view as DungeonView);
            } else if (msg.t === 'pong') {
                this.lastPong = Date.now();
            } else if (msg.t === 'error') {
                if (msg.fatal) {
                    if (msg.message === '你已被室長移除。') this.forgetSeat();
                    this.close();
                }
                this.onError(String(msg.message), !!msg.fatal);
            }
        };
        socket.onclose = event => {
            if (this.socket !== socket || this.closed) return;
            clearTimeout(this.handshake);
            clearInterval(this.ping);
            this.connected = false;
            if (!this.everJoined || event.code === 4000 || event.code === 4001) {
                this.closed = true;
                this.onError(event.code === 4000 ? '這個座位已在另一個分頁連線。' : '連不上房間，請重新整理列表。', true);
                return;
            }
            this.onStatus(false);
            const delay = Math.min(5000, 500 * 2 ** this.retry++);
            setTimeout(() => { if (!this.closed && this.socket === socket) this.open(); }, delay);
        };
    }

    send(message: object) {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
    }

    get me() { return this.lobby?.members.find(m => m.id === this.id); }

    pick(profile: number) { this.send({ t: 'pick', profile }); }
    rename(name: string) { this.name = name; this.send({ t: 'rename', name }); }
    setTitle(title: string) { this.send({ t: 'title', title }); }
    setSeats(count: number) { this.send({ t: 'seats', count }); }
    ready(ready: boolean) { this.send({ t: 'ready', ready }); }
    kick(member: string) { this.send({ t: 'kick', member }); }
    start() { this.send({ t: 'start' }); }
    rematch() { this.send({ t: 'rematch' }); }
    sync() { this.send({ t: 'sync' }); }
    act(a: DungeonAction | { k: 'next' }) { this.send({ t: 'act', a }); }

    forgetSeat() {
        this.token = undefined;
        forgetSeatRoom(this.code);
    }

    leave() {
        if (this.lobby && !this.lobby.started) {
            this.send({ t: 'leave' });
            this.forgetSeat();
        }
        this.close();
    }

    close() {
        this.closed = true;
        this.connected = false;
        clearTimeout(this.handshake);
        clearInterval(this.ping);
        this.socket?.close();
        this.socket = null;
    }
}
