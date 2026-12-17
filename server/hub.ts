/**
 * The 水豚遊戲大廳 Worker hands /api/capybara-dungeon/* here (see tools/sync-hub.mjs, which copies this folder into
 * web-deploy/src/dungeon and wires it into src/worker.mjs).
 */
import { newRoomCode, validRoomCode } from './DungeonRoom';
export { DungeonRoom } from './DungeonRoom';

export const DUNGEON_PREFIX = '/api/capybara-dungeon/';

type Directory = {
    listRooms: (directory: any, game: string, inspect: (code: string) => Promise<Response>) => Promise<unknown[]>;
    registerRoom: (directory: any, game: string, code: string) => Promise<void>;
};

const noStore = { 'Cache-Control': 'no-store' };

export async function dungeonRoute(request: Request, env: { DUNGEON_ROOMS: any; ROOM_DIRECTORY: any }, directory: Directory): Promise<Response> {
    const url = new URL(request.url);
    const room = (code: string) => env.DUNGEON_ROOMS.get(env.DUNGEON_ROOMS.idFromName(code));
    if (url.pathname === DUNGEON_PREFIX + 'rooms' && request.method === 'GET') {
        const rooms = await directory.listRooms(env.ROOM_DIRECTORY, 'capybara-dungeon', code => room(code).fetch('https://room/listing'));
        return Response.json({ rooms }, { headers: noStore });
    }
    if (url.pathname === DUNGEON_PREFIX + 'rooms' && request.method === 'POST') {
        for (let attempt = 0; attempt < 5; attempt++) {
            const code = newRoomCode();
            const created = await room(code).fetch('https://room/create?code=' + code, { method: 'POST' });
            if (created.ok) {
                await directory.registerRoom(env.ROOM_DIRECTORY, 'capybara-dungeon', code);
                return Response.json({ code }, { headers: noStore });
            }
        }
        return Response.json({ error: '暫時無法建立房間，請再試一次。' }, { status: 503, headers: noStore });
    }
    const match = /^\/api\/capybara-dungeon\/rooms\/([A-Za-z0-9]{6})\/ws$/.exec(url.pathname);
    if (match && validRoomCode(match[1].toUpperCase())) {
        if (request.headers.get('Upgrade') !== 'websocket') return new Response('需要 WebSocket 連線', { status: 426 });
        return room(match[1].toUpperCase()).fetch(request);
    }
    return Response.json({ error: '找不到頁面' }, { status: 404, headers: noStore });
}
