/* Rang online on your own computer. Needs only Node, no packages.
   The room rules are in rooms.js. */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const rooms = require('./rooms.js');
const { Refused } = rooms;

const PORT = Number(process.env.PORT) || 8420;
const HOST = process.env.HOST || '0.0.0.0';
const ROOM_LIMIT = 500;
const ROOM_IDLE = 10 * 60 * 1000;   // delete a room 10 minutes after everyone has left
rooms.config.sarPause = Number(process.env.SAR_PAUSE) || rooms.config.sarPause;

const FILES = {
  '/': 'index.html', '/index.html': 'index.html', '/style.css': 'style.css', '/engine.js': 'engine.js',
  '/table.js': 'table.js', '/local.js': 'local.js', '/online.js': 'online.js', '/main.js': 'main.js',
  '/card-back.svg': 'card-back.svg'
};
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

const open = new Map();

function createRoom(name) {
  if (open.size >= ROOM_LIMIT) throw new Refused('The server is full. Try again later.', 503);
  let code;
  do code = rooms.newCode(); while (open.has(code));
  const { room, token } = rooms.createRoom(code, name);
  open.set(code, room);
  return { code, token };
}

function getRoom(code) {
  const room = open.get(String(code || '').toUpperCase());
  if (!room) throw new Refused('That room does not exist any more.', 404);
  return room;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 2000) { reject(new Refused('Request too large.', 413)); req.destroy(); }
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (!data || typeof data !== 'object') throw new Error();
        resolve(data);
      } catch (e) { reject(new Refused('Bad request.')); }
    });
  });
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(a => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    // Home routers use 192.168.x or 10.x; list those ahead of virtual adapters.
    .sort((a, b) => /^(192\.168|10)\./.test(b.address) - /^(192\.168|10)\./.test(a.address))
    .map(a => `http://${a.address}:${PORT}`);
}

function openStream(req, res, url) {
  const room = getRoom(url.searchParams.get('room'));
  const me = rooms.getMember(room, url.searchParams.get('token'));
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store',
    Connection: 'keep-alive', 'X-Accel-Buffering': 'no'
  });
  res.write('retry: 1500\n\n');
  const close = rooms.connect(room, me, res);
  const beat = setInterval(() => res.write(': beat\n\n'), 20000);
  req.on('close', () => {
    clearInterval(beat);
    close();
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://server');
  if (req.method === 'GET') {
    if (url.pathname === '/api/events') return openStream(req, res, url);
    if (url.pathname === '/api/info') {
      // Only someone on this computer needs the network address for an invitation.
      const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '');
      return send(res, 200, { lan: local ? lanAddresses() : [] });
    }
    if (url.pathname === '/api/seat') {
      rooms.getMember(getRoom(url.searchParams.get('room')), url.searchParams.get('token'));
      return send(res, 200, { ok: true });
    }
    const file = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
    if (!file) throw new Refused('Not found.', 404);
    const body = await fs.promises.readFile(path.join(__dirname, file));
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(body);
  }
  if (req.method !== 'POST') throw new Refused('Not allowed.', 405);
  const data = await readJson(req);
  if (url.pathname === '/api/create') return send(res, 200, createRoom(data.name));
  if (url.pathname === '/api/join') {
    const room = getRoom(data.room);
    return send(res, 200, { code: room.code, token: rooms.joinRoom(room, data.name) });
  }
  if (url.pathname === '/api/act') {
    const room = getRoom(data.room);
    rooms.act(room, rooms.getMember(room, data.token), data.type, data);
    return send(res, 200, { ok: true });
  }
  throw new Refused('Not found.', 404);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    if (!(err instanceof Refused)) console.error(err);
    if (!res.headersSent) send(res, err.status || 500, { error: err instanceof Refused ? err.message : 'Something went wrong.' });
    else res.end();
  });
});

setInterval(() => {
  for (const [code, room] of open) {
    if (rooms.isEmpty(room) && Date.now() - room.touched > ROOM_IDLE) open.delete(code);
  }
}, 30 * 1000).unref();

server.on('error', err => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use. The Rang server may already be running: http://localhost:${PORT}`
    : err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Rang is running.\n\n  This computer:   http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') lanAddresses().forEach(a => console.log(`  Same Wi-Fi:      ${a}`));
  console.log('\n  Keep this window open while you play. Closing it ends every room.\n');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    require('child_process').spawn('cmd', ['/c', 'start', '', `http://localhost:${PORT}`], { windowsHide: true });
  }
});
