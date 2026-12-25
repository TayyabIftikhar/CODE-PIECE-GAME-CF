/* Online rooms. The server decides everything; this file shows its state and sends moves. */
(function () {
  'use strict';
  const R = window.Rung;
  const { state: T, $, esc, who, title, sortHand, render, say, showPanel, hidePanel, ...Table } = window.Table;
  const DECK = R.makeDeck();
  const cards = ids => ids.map(id => DECK[id]);
  const SEAT_NAMES = ['South', 'East', 'North', 'West'];

  let room = null;           // { code, token }
  let stream = null;
  let shown = null;          // game number currently on the table
  let inviteBase = location.origin;
  let onClosed = () => {};

  const tokenKey = code => 'rung-room-' + code;
  function recall(code) { try { return localStorage.getItem(tokenKey(code)); } catch (e) { return null; } }
  function remember({ code, token }) { try { localStorage.setItem(tokenKey(code), token); } catch (e) { /* blocked */ } }
  function forget(code) { try { localStorage.removeItem(tokenKey(code)); } catch (e) { /* blocked */ } }

  async function post(path, data) {
    let res, body;
    try {
      res = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
      });
      body = await res.json();
    } catch (e) {
      throw new Error("Can't reach the game server.");
    }
    if (!res.ok) throw new Error(body.error);
    return body;
  }

  async function act(type, data) {
    try {
      await post('/api/act', { room: room.code, token: room.token, type, ...data });
    } catch (e) {
      say(e.message);
      if (last) setTimeout(() => { if (room) show(last); }, 1500);
    }
  }

  /* ---------- Turning the server's view into a table ---------- */

  // Makes card `id` the one that leaves `from`, by trading it with a stand-in there.
  function bring(id, from, round) {
    if (!from.length || from.some(c => c.id === id)) return;
    const holder = [...round.hands, round.deck].find(list => list.some(c => c.id === id));
    if (!holder) return;
    const at = holder.findIndex(c => c.id === id);
    const mid = from.length >> 1;
    Table.swapCards(id, from[mid].id);
    [holder[at], from[mid]] = [from[mid], holder[at]];
  }

  function buildRound(s) {
    const r = s.round;
    let old = T.round;
    if (!old || shown !== s.game) {
      // New deal, or first look at this one: start from a full deck in the middle.
      Table.clearFaces();
      old = { hands: [[], [], [], []], deck: DECK.slice(), trick: [], pile: [], taken: [[], []] };
      T.round = { ...r, ...old, claims: [], captured: [0, 0] };
      Table.snapLayout();
      shown = s.game;
    }
    const own = s.you !== null ? s.you : r.handSeat;      // the hand we can see: ours, or the watched player's
    r.trick.forEach(p => { if (p.seat !== own) bring(p.id, old.hands[p.seat], old); });
    if (own !== null && own !== undefined) {
      const had = new Set(old.hands[own].map(c => c.id));
      r.hand.filter(id => !had.has(id)).forEach((id, i) => {
        const others = old.deck.filter(c => !r.hand.includes(c.id));
        if (!old.deck.some(c => c.id === id) && others.length) {
          const holder = old.hands.find(h => h.some(c => c.id === id));
          if (!holder) return;
          const spare = others[i % others.length];
          Table.swapCards(id, spare.id);
          old.deck[old.deck.indexOf(spare)] = DECK[id];
          holder[holder.findIndex(c => c.id === id)] = spare;
        }
      });
    }

    const known = new Set([...r.hand, ...r.trick.map(p => p.id), ...r.pile.flat(), ...r.taken.flat()]);
    const free = new Set(DECK.filter(c => !known.has(c.id)).map(c => c.id));
    const hands = r.counts.map((count, seat) => {
      if (seat === own) return sortHand(cards(r.hand));
      const keep = old.hands[seat].filter(c => free.has(c.id)).slice(0, count);
      keep.forEach(c => free.delete(c.id));
      return keep;
    });
    const spare = [...old.deck.filter(c => free.has(c.id)).map(c => c.id)];
    spare.push(...[...free].filter(id => !spare.includes(id)));
    hands.forEach((hand, seat) => {
      while (hand.length < r.counts[seat]) hand.push(DECK[spare.shift()]);
    });
    return {
      ...r, hands, deck: cards(spare),
      trick: r.trick.map(p => ({ seat: p.seat, card: DECK[p.id] })),
      pile: r.pile.map(cards), taken: r.taken.map(cards)
    };
  }

  /* ---------- Showing a state ---------- */

  let last = null;
  let watchSeat = 0;         // whose seat a watcher's table is turned to
  let seenLeft = null;       // game whose unplayed cards this player has finished looking at
  let peekSeen = null;       // id of the approved request this player has already opened

  function showPeekState(s) {
    const p = s.peek;
    const pending = p && !p.sars && p.refused === null;
    T.onPeek = s.you === null || pending ? null : () => act('peekAsk');
    if (s.you === null) Table.hidePeek();     // a player who now only watches
    T.peekNote = pending ? `${p.allowed.length} of 4 allowed`
      : p && p.refused !== null && p.refused !== p.by ? `${who(p.refused)} said no` : '';
    if (s.you === null) return;

    if (p && p.sars) {
      if (peekSeen === p.id) return;
      peekSeen = p.id;
      Table.showPeek(Table.sarsHTML(p.sars, 'Close'), Table.hidePeek);
    } else if (pending && p.by === s.you) {
      const waiting = [0, 1, 2, 3].filter(seat => !p.allowed.includes(seat)).map(who).join(', ');
      Table.showPeek(`<h2 id="peekTitle">Asking to see the last 2 Sars</h2>
        <p>Everyone must allow it. Waiting for ${esc(waiting)}.</p>
        <div class="row"><button type="button" value="cancel">Cancel request</button></div>`,
      () => act('peekAnswer', { id: p.id, allow: false }));
    } else if (pending && !p.allowed.includes(s.you)) {
      Table.showPeek(`<h2 id="peekTitle">${esc(who(p.by))} wants to see the last 2 Sars</h2>
        <p>The cards are shown to all four players, but only if everyone allows it.</p>
        <div class="row"><button type="button" value="no">Don't allow</button><button type="button" class="primary" value="yes">Allow</button></div>`,
      value => act('peekAnswer', { id: p.id, allow: value === 'yes' }));
    } else if (!$('peek').querySelector('.past')) {
      Table.hidePeek();      // answered, refused or cancelled; leave opened Sars for the reader to close
    }
  }

  function show(s) {
    last = s;
    T.self = s.you;
    // A watcher's table turns to whoever is to play, and shows that hand.
    if (s.you === null && s.round && s.round.handSeat !== null) watchSeat = s.round.handSeat;
    if (s.you !== null || s.phase === 'lobby') watchSeat = 0;
    T.view = s.you === null ? watchSeat : s.you;
    T.revealed = s.you !== null || !!(s.round && s.round.handSeat !== null);
    T.names = s.seats.map((p, i) => (p ? p.name : SEAT_NAMES[i]));
    T.offline = s.seats.map(p => !!p && !p.online);
    T.matches = s.matches;
    T.onPick = null;
    T.highlight = null;
    T.active = null;
    if (s.phase !== 'over') Table.hideLeft();
    T.round = s.round && s.phase !== 'lobby' ? buildRound(s) : null;
    showPeekState(s);
    showWatching(s.watching);

    if (s.phase === 'lobby') { showLobby(s); render(); return; }
    const round = T.round;
    const turnText = seat => (seat === s.you ? Table.turnHint() : `${who(seat)} ${round.trick.length ? 'to play' : 'leads'}.`);

    if (s.phase === 'calling') {
      T.active = round.caller;
      if (round.caller === s.you) {
        say('Your call.');
        showPanel(Table.trumpHTML(), b => { hidePanel(); act('trump', { suit: b.value }); });
      } else {
        hidePanel();
        say(`${who(round.caller)} is choosing the Rang.`);
      }
    } else if (s.phase === 'cut') {
      say(`${title(round.trump)} is the Rang.`);
      showPanel(Table.cutHTML(DECK[s.event.card], round.caller), () => {});
    } else if (s.phase === 'redeal') {
      say('This deal is cancelled.');
      showPanel(Table.redealHTML(s.event.seat, s.event.count, !!s.event.low), () => {});
    } else if (s.phase === 'playing') {
      hidePanel();
      T.active = round.turn;
      let text = turnText(round.turn);
      if (s.event.type === 'sar') text = `${Table.sarText(s.event)} ${text}`;
      if (s.event.type === 'trump') text = `${title(round.trump)} is the Rang. ${text}`;
      say(text);
      if (round.turn === s.you) {
        T.onPick = id => {
          T.onPick = null;      // one submission per turn; the server also rejects repeats
          render();
          act('play', { card: id, n: s.plays });
        };
      }
    } else if (s.phase === 'sar') {
      hidePanel();
      T.highlight = R.winningPlay(round.trick, round.trump);
      say(Table.wonText(T.highlight.seat));
    } else if (s.phase === 'settled') {
      say(Table.sarText(s.event));
    } else if (s.phase === 'decide') {
      const v = s.votes;
      say('The match is won. End here or play on?');
      showPanel(Table.decideHTML(
        `The first choice to get ${v.needed} votes is used. End: ${v.end}. Play on: ${v.play}.${v.mine ? ' You have chosen.' : ''}`,
        s.you === null || v.mine !== null), b => act('decide', { choice: b.value }));
    } else if (s.phase === 'over' && s.round.shown && seenLeft !== s.game) {
      // Each person looks for as long as they like, then presses Finish on their own screen.
      hidePanel();
      say('Match over. These cards were not played.');
      Table.showLeft(s.round.shown, () => { seenLeft = s.game; show(last); });
    } else if (s.phase === 'over') {
      say('Match over.');
      const ready = s.ready, wait = ready.needed.filter(seat => !ready.seats.includes(seat));
      const status = `<p class="note">${wait.length ? `Ready: ${ready.needed.length - wait.length} of ${ready.needed.length}. Waiting for ${wait.map(who).map(esc).join(', ')}.` : ''}</p>`;
      showPanel(Table.resultHTML(s.you === null ? `<p>The players choose what happens next.</p>${status}`
        : `<div class="after"><button type="button" class="primary" value="start"${ready.mine ? ' disabled' : ''}>${ready.mine ? 'Waiting for the others' : 'Deal the next match'}</button><button type="button" value="teams">Change teams</button></div>${status}`),
      b => act(b.value));
    }
    render();
  }

  const inviteLink = () => `${inviteBase}/?room=${room.code}`;

  function showWatching(names) {
    $('watching').hidden = !names.length || (last && last.phase === 'lobby');
    $('watching').textContent = `Watching ${names.length}`;
    $('watching').title = names.join(', ');
  }

  function showLobby(s) {
    const filled = s.seats.filter(Boolean).length;
    say(s.you === null ? (filled < 4 ? 'Pick a seat. Partners sit opposite each other.' : 'All seats are taken. You are watching.')
      : filled < 4 ? `Waiting for ${4 - filled} more.` : 'Everyone is seated.');
    const seat = i => {
      const p = s.seats[i];
      const mine = s.you === i;
      const label = p ? `<b>${esc(p.name)}</b><span>${mine ? 'You (stand up)' : p.online ? 'Seated' : 'Left. Seat is free'}</span>`
        : `<b>${SEAT_NAMES[i]}</b><span>Sit here</span>`;
      return `<button type="button" class="chair p${i} ${i % 2 ? 'them' : 'us'}${p ? ' full' : ''}" value="${mine ? 'stand' : i}"
        ${p && p.online && !mine ? 'disabled' : ''}>${label}</button>`;
    };
    showPanel(`<h2 id="panelTitle">Room ${s.code}</h2>
      <p>Send this link to the other players:</p>
      <div class="invite"><input id="inviteLink" readonly aria-label="Invitation link" value="${esc(inviteLink())}"><button type="button" value="copy">Copy</button></div>
      <div class="chairs">${[2, 3, 1, 0].map(seat).join('')}<span class="versus">Partners sit opposite</span></div>
      <p class="watchers"><b>Watching (${s.watching.length}):</b> ${s.watching.length ? s.watching.map(esc).join(', ') : 'nobody yet'}</p>
      ${s.matches[0] + s.matches[1] ? `<p>Matches won: ${s.matches[0]} to ${s.matches[1]}. Changing who sits where starts this again.</p>` : ''}
      <button type="button" class="primary" value="start" ${filled === 4 && s.you !== null ? '' : 'disabled'}>Start the game</button>`,
    b => {
      if (b.value === 'copy') {
        $('inviteLink').select();
        // The clipboard API is unavailable on plain http, which is what home networks use.
        document.execCommand('copy');
        b.textContent = 'Copied';
      } else if (b.value === 'start') act('start');
      else if (b.value === 'stand') act('stand');
      else act('sit', { seat: Number(b.value) });
    }, 'lobby');
  }

  /* ---------- Connecting ---------- */

  function connect(next) {
    leave(true);
    room = next;
    remember(room);
    history.replaceState(null, '', '?room=' + room.code);
    say('Joining the room.');
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
      fetch('/api/info').then(r => r.json()).then(info => {
        if (info.lan[0]) inviteBase = info.lan[0];
        if (last && last.phase === 'lobby') show(last);
      }).catch(() => {});
    }
    const mine = room;
    stream = new EventSource(`/api/events?room=${room.code}&token=${encodeURIComponent(room.token)}`);
    stream.onmessage = e => show(JSON.parse(e.data));
    stream.onerror = () => {
      if (room !== mine) return;
      T.onPick = null;
      render();
      say('Connection lost. Reconnecting.');
      // A closed stream may only mean the page is reloading, so never drop the seat on that alone.
      if (stream.readyState === EventSource.CLOSED) setTimeout(() => recheck(mine), 1500);
    };
  }

  async function recheck(mine) {
    if (room !== mine) return;
    let status = 0;
    try {
      status = (await fetch(`/api/seat?room=${mine.code}&token=${encodeURIComponent(mine.token)}`)).status;
    } catch (e) { /* server unreachable: try again below */ }
    if (room !== mine) return;
    if (status === 403 || status === 404) {
      forget(mine.code);
      leave(true);
      onClosed('That room is no longer available.');
    } else if (status === 200) connect(mine);
    else setTimeout(() => recheck(mine), 2500);
  }

  // Free hosts put a quiet site to sleep, which would end the room. A small request
  // every few minutes keeps it awake while anyone has the room open.
  setInterval(() => {
    if (room) fetch(`/api/seat?room=${room.code}&token=${encodeURIComponent(room.token)}`).catch(() => {});
  }, 4 * 60 * 1000);

  // quiet: only close the connection. Otherwise also give up a lobby seat.
  function leave(quiet) {
    if (!room) return;
    if (!quiet && last && last.phase === 'lobby' && last.you !== null) act('stand');
    stream.close();
    stream = room = last = shown = peekSeen = seenLeft = null;
    Table.hidePeek();
    T.onPeek = null;
    T.matches = [0, 0];
    T.peekNote = '';
    $('watching').hidden = true;
    T.round = null;
    Table.hideLeft();
    T.onPick = null;
    hidePanel();
    say('');
    history.replaceState(null, '', location.pathname);
  }

  window.OnlineGame = {
    create: async name => connect(await post('/api/create', { name })),
    join: async (name, code) => {
      code = code.trim().toUpperCase();
      const token = recall(code);
      // Already in this room: take the same seat. A place given up while away is joined afresh.
      if (token && (await fetch(`/api/seat?room=${code}&token=${encodeURIComponent(token)}`)).ok) return connect({ code, token });
      connect(await post('/api/join', { name, room: code }));
    },
    resume(code) {
      const token = recall(code);
      if (token) connect({ code, token });
      return !!token;
    },
    leave,
    get active() { return room !== null; },
    set onClosed(fn) { onClosed = fn; }
  };
})();
