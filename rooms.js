/* Online rooms: who is seated, what each player may see and which moves are allowed.
   Shared by server.js (your computer) and worker.mjs (Cloudflare), so both behave the same.
   The server owns every deck. Each player is sent their own cards and nobody else's. */
'use strict';
require('./engine.js');
const R = globalThis.Rung;

const PEOPLE_LIMIT = 8;                  // four players and up to four watching
const VOTES_NEEDED = 2;                 // first choice to get this many decides end or play on
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no look-alikes
const config = { sarPause: 1400 };      // ms a finished Sar stays on the table

class Refused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// A fair random number from 0 to n - 1.
function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const box = new Uint32Array(1);
  do globalThis.crypto.getRandomValues(box); while (box[0] >= limit);
  return box[0] % n;
}

const newCode = () => Array.from({ length: 5 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
const newToken = () => btoa(String.fromCharCode(...globalThis.crypto.getRandomValues(new Uint8Array(18))))
  .replace(/\+/g, '-').replace(/\//g, '_');

function cleanName(name) {
  const text = String(name || '').replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!text) throw new Refused('Enter your name first.');
  return [...text].slice(0, 14).join('');
}

/* ---------- Rooms and players ---------- */

function addMember(room, name) {
  const token = newToken();
  room.members.set(token, { name: cleanName(name), seat: null, conns: new Set() });
  return token;
}

// onChange is called after every change, so a host can save the room.
function createRoom(code, name, onChange) {
  const room = {
    code, members: new Map(), phase: 'lobby', round: null, onChange,
    dealer: null, game: 0, matches: [0, 0], ready: {}, lineup: null, plays: 0, votes: {}, peek: null, peekCount: 0,
    event: null, touched: Date.now()
  };
  const token = addMember(room, name);
  return { room, token };
}

// Anyone may join at any time. Without a seat they watch.
function joinRoom(room, name) {
  if (room.members.size >= PEOPLE_LIMIT) {
    // Make space by dropping people who have left. During a match a player's seat is kept.
    for (const [t, m] of room.members) {
      if (!m.conns.size && (m.seat === null || room.phase === 'lobby')) room.members.delete(t);
    }
    if (room.members.size >= PEOPLE_LIMIT) throw new Refused('That room is full.');
  }
  return addMember(room, name);
}

function getMember(room, token) {
  const member = room.members.get(String(token || ''));
  if (!member) throw new Refused('You are not in this room.', 403);
  return member;
}

const isEmpty = room => [...room.members.values()].every(m => !m.conns.size);
const seated = (room, seat) => [...room.members.values()].find(m => m.seat === seat);
const count = (room, choice) => Object.values(room.votes).filter(v => v === choice).length;
// Seated players who are connected: the ones the next match waits for.
const onlineSeats = room => [0, 1, 2, 3].filter(s => { const m = seated(room, s); return m && m.conns.size; });
// A request to look at the last two Sars, still waiting for answers.
const peekPending = room => room.peek !== null && !room.peek.sars && room.peek.refused === null;

/* ---------- What one player is allowed to see ---------- */

function viewFor(room, member) {
  const r = room.round;
  const ids = cards => cards.map(c => c.id);
  return {
    code: room.code, phase: room.phase, you: member.seat, name: member.name,
    game: room.game, matches: room.matches, plays: room.plays, event: room.event,
    votes: room.phase === 'decide' ? {
      end: count(room, 'end'), play: count(room, 'play'), needed: VOTES_NEEDED,
      mine: member.seat === null ? null : room.votes[member.seat] || null
    } : null,
    ready: room.phase === 'over' ? {
      seats: Object.keys(room.ready || {}).map(Number), needed: onlineSeats(room),
      mine: member.seat !== null && !!(room.ready || {})[member.seat]
    } : null,
    peek: member.seat === null ? null : room.peek,      // only players hear about looking back
    watching: [...room.members.values()].filter(m => m.seat === null && m.conns.size).map(m => m.name),
    seats: [0, 1, 2, 3].map(s => {
      const m = seated(room, s);
      return m ? { name: m.name, online: m.conns.size > 0 } : null;
    }),
    round: r && {
      dealer: r.dealer, caller: r.caller, trump: r.trump, turn: r.turn, leader: r.leader,
      trick: r.trick.map(p => ({ seat: p.seat, id: p.card.id })),
      // Watchers see the hand of whoever is to play, and nobody else's.
      handSeat: member.seat === null && room.phase === 'playing' ? r.turn : null,
      hand: member.seat !== null ? ids(r.hands[member.seat])
        : room.phase === 'playing' ? ids(r.hands[r.turn]) : [],
      counts: r.hands.map(h => h.length),
      pile: r.pile.map(ids), taken: r.taken.map(ids),
      wins: r.wins, captured: r.captured, streak: r.streak, claims: r.claims, seniors: r.seniors,
      sarsPlayed: r.sarsPlayed, over: r.over, winner: r.winner, decision: r.decision,
      // Everyone's unplayed cards, only once a match has ended early.
      shown: room.phase === 'over' && r.hands.some(h => h.length) ? r.hands.map(ids) : null
    }
  };
}

function broadcast(room) {
  room.touched = Date.now();
  for (const m of room.members.values()) {
    if (!m.conns.size) continue;
    const data = `data: ${JSON.stringify(viewFor(room, m))}\n\n`;
    for (const conn of m.conns) conn.write(data);
  }
  if (room.onChange) room.onChange(room);
}

// conn is anything with write(text). Returns the function to call when it closes.
function connect(room, member, conn) {
  member.conns.add(conn);
  broadcast(room);
  return () => { if (member.conns.delete(conn)) { startIfReady(room); broadcast(room); } };
}

/* ---------- Moves ---------- */

// The next match starts once every seated player who is online has asked for it.
// Someone who clicked and then left still counts; someone who is away is not waited for.
function startIfReady(room) {
  if (room.phase !== 'over') return;
  const online = onlineSeats(room);
  if (online.length && online.every(s => (room.ready || {})[s])) startGame(room);
}

function dealTo(round, size) {
  let seat = round.caller;
  for (let i = 0; i < 4; i++) { R.deal(round, seat, size); seat = R.nextSeat(seat); }
}

// again: a cancelled deal is repeated with the same dealer and caller.
function startGame(room, again = false) {
  if (!again) room.dealer = room.dealer === null ? randomInt(4) : R.nextSeat(room.dealer);
  room.round = R.createRound(room.dealer, R.shuffle(R.makeDeck(), randomInt));
  room.round.taken = [[], []];
  room.game++;
  room.plays = 0;
  room.votes = {};
  room.ready = {};
  room.peek = null;
  // "Matches won" belongs to the people in the seats, so it starts again if they change.
  const lineup = [0, 1, 2, 3].map(s => [...room.members].find(([, m]) => m.seat === s)[0]);
  if (room.lineup && room.lineup.join() !== lineup.join()) room.matches = [0, 0];
  room.lineup = lineup;
  room.event = { type: 'deal' };
  dealTo(room.round, 5);
  room.phase = 'calling';
}

// Once every card is dealt, seven or more Rang cards in one hand cancels the deal.
function startPlay(room) {
  const heavy = R.heavySeat(room.round), low = heavy >= 0 ? -1 : R.lowSeat(room.round);
  if (heavy < 0 && low < 0) { room.phase = 'playing'; return; }
  const seat = heavy >= 0 ? heavy : low;
  const count = heavy >= 0 ? room.round.hands[heavy].filter(c => c.suit === room.round.trump).length : 0;
  room.event = { type: 'redeal', seat, count, low: heavy < 0 };
  room.phase = 'redeal';
  redealLater(room);
}

// Long enough to read a card or a notice.
const showPause = () => config.sarPause * 3;
const cutLater = room => setTimeout(() => { startPlay(room); broadcast(room); }, showPause());
const redealLater = room => setTimeout(() => { startGame(room, true); broadcast(room); }, showPause());

function settleSar(room) {
  const r = room.round;
  const potIds = [...r.pile.flat(), ...r.trick.map(p => p.card)];
  const result = R.resolveSar(r);
  if (result.claimed) r.taken[result.team].push(...potIds);
  room.event = { type: 'sar', ...result };
  if (r.over) room.matches[r.winner]++;
  const next = r.over ? 'over' : R.needsDecision(r) ? 'decide' : 'playing';
  room.phase = next === 'playing' ? next : 'settled';
  broadcast(room);
  if (next !== 'playing') showResultLater(room, next);
}

function showResultLater(room, next) {
  setTimeout(() => { room.phase = next; broadcast(room); }, config.sarPause);
}

// A host that reloads a saved room has lost its pauses, so start them again.
function resume(room) {
  if (room.phase === 'cut') cutLater(room);
  if (room.phase === 'redeal') redealLater(room);
  if (room.phase === 'sar') setTimeout(() => settleSar(room), config.sarPause);
  if (room.phase === 'settled') showResultLater(room, room.round.over ? 'over' : 'decide');
}

const ACTIONS = {
  sit(room, me, { seat }) {
    if (room.phase !== 'lobby') throw new Refused('Teams are fixed during a match.');
    if (![0, 1, 2, 3].includes(seat)) throw new Refused('No such seat.');
    const holder = seated(room, seat);
    if (holder && holder !== me) {
      if (holder.conns.size) throw new Refused('That seat is taken.');
      holder.seat = null;   // the holder left before the game began
    }
    me.seat = seat;
  },
  stand(room, me) {
    if (room.phase !== 'lobby') throw new Refused('Teams are fixed during a match.');
    me.seat = null;
  },
  start(room, me) {
    if (room.phase !== 'lobby' && room.phase !== 'over') throw new Refused('A game is already running.');
    if (me.seat === null) throw new Refused('Take a seat first.');
    if (![0, 1, 2, 3].every(s => seated(room, s))) throw new Refused('All four seats must be filled.');
    if (room.phase === 'lobby') return startGame(room);
    room.ready = { ...(room.ready || {}), [me.seat]: true };
    startIfReady(room);
  },
  // Between matches: back to the seats, so players and watchers can swap places.
  teams(room, me) {
    if (room.phase !== 'over') throw new Refused('Teams can change when the match is over.');
    if (me.seat === null) throw new Refused('Only the four players can do that.');
    room.phase = 'lobby';
    room.round = null;
    room.ready = {};
    room.votes = {};
    room.peek = null;
  },
  trump(room, me, { suit }) {
    const r = room.round;
    if (room.phase !== 'calling') throw new Refused('The Rang is already set.');
    if (me.seat !== r.caller) throw new Refused('Only the caller picks the Rang.');
    if (suit !== 'last' && !R.SUITS.includes(suit)) throw new Refused('No such suit.');
    dealTo(r, 4);
    dealTo(r, 4);
    if (suit !== 'last') {
      r.trump = suit;
      room.event = { type: 'trump' };
      return startPlay(room);
    }
    // The caller leaves it to their 13th card, which everyone is shown once.
    const card = r.hands[r.caller].at(-1);
    r.trump = card.suit;
    room.event = { type: 'trump', card: card.id };
    room.phase = 'cut';
    cutLater(room);
  },
  decide(room, me, { choice }) {
    if (room.phase !== 'decide') throw new Refused('There is nothing to decide now.');
    if (me.seat === null) throw new Refused('Only the four players can choose.');
    if (choice !== 'end' && choice !== 'play') throw new Refused('No such choice.');
    if (room.votes[me.seat]) throw new Refused('You have already chosen.');
    room.votes[me.seat] = choice;
    if (count(room, choice) < VOTES_NEEDED) return;
    R.decide(room.round, choice);
    if (room.round.over) room.matches[room.round.winner]++;
    room.event = { type: 'decide' };
    room.phase = room.round.over ? 'over' : 'playing';
  },
  // Looking back at the last two Sars needs a yes from all four players.
  peekAsk(room, me) {
    if (me.seat === null) throw new Refused('Only the four players can ask.');
    if (!room.round || !room.round.history.length) throw new Refused('No Sar has been played yet.');
    if (peekPending(room)) throw new Refused('Someone has already asked.');
    room.peek = { id: ++room.peekCount, by: me.seat, allowed: [me.seat], refused: null, sars: null };
  },
  peekAnswer(room, me, { id, allow }) {
    if (me.seat === null) throw new Refused('Only the four players can answer.');
    if (!peekPending(room) || room.peek.id !== id) throw new Refused('That request has ended.');
    if (allow !== true) { room.peek.refused = me.seat; return; }
    if (!room.peek.allowed.includes(me.seat)) room.peek.allowed.push(me.seat);
    if (room.peek.allowed.length === 4) room.peek.sars = room.round.history.slice(-2);
  },
  play(room, me, { card, n }) {
    const r = room.round;
    if (room.phase !== 'playing') throw new Refused('Wait for the next Sar.');
    if (me.seat === null || me.seat !== r.turn) throw new Refused('It is not your turn.');
    if (n !== room.plays) throw new Refused('That card was already played.');   // repeat or stale
    const held = r.hands[me.seat].find(c => c.id === card);
    if (!held) throw new Refused('You do not hold that card.');
    if (!R.legalCards(r, me.seat).includes(held)) throw new Refused('You must follow suit.');
    R.playCard(r, me.seat, held);
    room.plays++;
    if (room.peek && !peekPending(room)) room.peek = null;
    room.event = { type: 'play' };
    if (r.trick.length === 4) {
      room.phase = 'sar';
      setTimeout(() => settleSar(room), config.sarPause);
    }
  }
};

function act(room, me, type, data) {
  if (!Object.hasOwn(ACTIONS, type)) throw new Refused('Unknown move.');
  ACTIONS[type](room, me, data);
  broadcast(room);
}

/* ---------- Saving and reloading ---------- */

// Plain data only: open connections are dropped and Sets become arrays.
function serialize(room) {
  const { members, round, onChange, ...rest } = room;
  return {
    ...rest,
    members: [...members].map(([token, m]) => [token, { name: m.name, seat: m.seat }]),
    round: round && { ...round, seen: [...round.seen], voids: round.voids.map(v => [...v]) }
  };
}

function revive(saved, onChange) {
  const round = saved.round;
  return {
    ...saved, onChange,
    members: new Map(saved.members.map(([token, m]) => [token, { ...m, conns: new Set() }])),
    round: round && { ...round, seen: new Set(round.seen), voids: round.voids.map(v => new Set(v)) }
  };
}

module.exports = {
  Refused, config, newCode, createRoom, joinRoom, getMember, isEmpty,
  connect, act, resume, serialize, revive
};
