/* Rung online on Cloudflare. The page files are served as static assets (see wrangler.jsonc);
   this file handles /api/. Each room is one Durable Object, saved after every change, so it
   survives Cloudflare restarting it. The room rules are in rooms.js. */
import rooms from './rooms.js';

const { Refused } = rooms;
const ROOM_IDLE = 10 * 60 * 1000;   // delete a room 10 minutes after everyone has left
const CHECK = 60 * 1000;            // how often a room in use is noted as still in use
const GONE = 'That room does not exist any more.';

const json = (status, data) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});
const fail = err => {
  if (!(err instanceof Refused)) console.error(err);
  return json(err.status || 500, { error: err instanceof Refused ? err.message : 'Something went wrong.' });
};

async function readJson(request) {
  const body = await request.text();
  if (body.length > 2000) throw new Refused('Request too large.', 413);
  try {
    const data = JSON.parse(body);
    if (data && typeof data === 'object') return data;
  } catch (e) { /* reported below */ }
  throw new Refused('Bad request.');
}

// Sends a request on to the object holding that room.
function toRoom(env, code, request) {
  const name = String(code || '').toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(name)) throw new Refused(GONE, 404);
  return env.ROOMS.get(env.ROOMS.idFromName(name)).fetch(request);
}

async function route(request, env) {
  const url = new URL(request.url);
  if (request.method === 'GET') {
    if (url.pathname === '/api/info') return json(200, { lan: [] });
    if (url.pathname === '/api/events' || url.pathname === '/api/seat') {
      return toRoom(env, url.searchParams.get('room'), request);
    }
    throw new Refused('Not found.', 404);
  }
  if (request.method !== 'POST') throw new Refused('Not allowed.', 405);
  const data = await readJson(request);
  const forward = (code, body) => toRoom(env, code,
    new Request(url, { method: 'POST', body: JSON.stringify(body) }));
  if (url.pathname === '/api/create') {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = rooms.newCode();
      const response = await forward(code, { ...data, code });
      if (response.status !== 409) return response;   // 409: that code is in use
    }
    throw new Refused('The server is full. Try again later.', 503);
  }
  if (url.pathname === '/api/join' || url.pathname === '/api/act') return forward(data.room, data);
  throw new Refused('Not found.', 404);
}

export default {
  async fetch(request, env) {
    try { return await route(request, env); } catch (err) { return fail(err); }
  }
};

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    this.room = null;
    this.save = room => {
      // A late timer or connection must not bring back a room that was cleared.
      if (this.room !== room) return;
      ctx.storage.put('room', rooms.serialize(room));
      ctx.storage.setAlarm(rooms.isEmpty(room) ? room.touched + ROOM_IDLE : Date.now() + CHECK);
    };
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get('room');
      if (!saved) return;
      this.room = rooms.revive(saved, this.save);
      rooms.resume(this.room);
    });
  }

  async fetch(request) {
    try { return await this.handle(request); } catch (err) { return fail(err); }
  }

  get existing() {
    if (!this.room) throw new Refused(GONE, 404);
    return this.room;
  }

  async handle(request) {
    const url = new URL(request.url);
    if (url.pathname === '/api/events') return this.stream(request, url);
    if (url.pathname === '/api/seat') {
      rooms.getMember(this.existing, url.searchParams.get('token'));
      return json(200, { ok: true });
    }
    const data = await readJson(request);
    if (url.pathname === '/api/create') {
      if (this.room) return json(409, { error: 'Code in use.' });
      const { room, token } = rooms.createRoom(data.code, data.name, this.save);
      this.room = room;
      this.save(room);
      return json(200, { code: room.code, token });
    }
    if (url.pathname === '/api/join') {
      const room = this.existing;
      const token = rooms.joinRoom(room, data.name);
      this.save(room);
      return json(200, { code: room.code, token });
    }
    const room = this.existing;
    rooms.act(room, rooms.getMember(room, data.token), data.type, data);
    return json(200, { ok: true });
  }

  // Server-sent events: one open response per player, written to on every change.
  stream(request, url) {
    const room = this.existing;
    const me = rooms.getMember(room, url.searchParams.get('token'));
    const encoder = new TextEncoder();
    let controller, beat, disconnect, closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(beat);
      if (disconnect) disconnect();
    };
    const conn = {
      write(text) {
        if (closed) return;
        try { controller.enqueue(encoder.encode(text)); } catch (e) { close(); }
      }
    };
    const body = new ReadableStream({ start(c) { controller = c; }, cancel: close });
    request.signal.addEventListener('abort', close);
    conn.write('retry: 1500\n\n');
    disconnect = rooms.connect(room, me, conn);
    // Cloudflare only learns that a player has gone when a later write fails, so write often.
    beat = setInterval(() => conn.write(': beat\n\n'), 5000);
    return new Response(body, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }
    });
  }

  // Clear a room everyone has left, otherwise set the next check.
  async alarm() {
    const room = this.room;
    if (!room) return;
    if (rooms.isEmpty(room) && Date.now() - room.touched >= ROOM_IDLE) {
      this.room = null;
      await this.ctx.storage.deleteAll();
    } else {
      // Noting the time while players are here means a restart does not count against them.
      if (!rooms.isEmpty(room)) room.touched = Date.now();
      this.save(room);
    }
  }
}
