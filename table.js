/* The table: cards, layout, scoreboard and panels. Shared by every mode.
   It draws whatever is in Table.state and knows nothing about turn flow. */
(function () {
  'use strict';
  const R = window.Rung;
  const $ = id => document.getElementById(id);

  const T = {
    round: null,
    view: 0,                 // seat shown at the bottom
    self: 0,                 // seat called "You", or null when several people share the screen
    revealed: true,          // whether the bottom hand is face-up
    names: ['South', 'East', 'North', 'West'],
    offline: [false, false, false, false],
    matches: [0, 0],         // matches won per team since these players sat down
    active: null,            // seat whose turn it is
    onPick: null,            // set while waiting for a card to be clicked
    onPeek: null,            // set when players may ask to see the last two Sars
    peekNote: '',
    highlight: null          // the winning play while a finished Sar is on show
  };

  const RED = new Set(['hearts', 'diamonds']);
  const HAND_ORDER = { spades: 0, hearts: 1, clubs: 2, diamonds: 3 };
  const icon = suit => `<svg class="s" aria-hidden="true"><use href="#${suit}"/></svg>`;
  const colour = suit => (RED.has(suit) ? 'red' : 'black');
  const title = suit => suit[0].toUpperCase() + suit.slice(1);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  // Names are typed by players, so they are always escaped before going into HTML.
  const esc = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const sortHand = hand => hand.sort((a, b) => HAND_ORDER[a.suit] - HAND_ORDER[b.suit] || b.r - a.r);

  const who = seat => (seat === T.self ? 'You' : T.names[seat]);
  const verb = (seat, plain, s) => (seat === T.self ? plain : s);
  function teamName(team) {
    const first = T.self !== null && R.teamOf(T.self) === team ? T.self : team;
    return `${who(first)} & ${who((first + 2) % 4)}`;
  }

  /* ---------- Card elements: one per card, moved between places ---------- */

  const PIPS = {
    2: [[50, 20], [50, 80]],
    3: [[50, 20], [50, 50], [50, 80]],
    4: [[39, 20], [61, 20], [39, 80], [61, 80]],
    5: [[39, 20], [61, 20], [50, 50], [39, 80], [61, 80]],
    6: [[39, 20], [61, 20], [39, 50], [61, 50], [39, 80], [61, 80]],
    7: [[39, 20], [61, 20], [50, 35], [39, 50], [61, 50], [39, 80], [61, 80]],
    8: [[39, 20], [61, 20], [50, 35], [39, 50], [61, 50], [50, 65], [39, 80], [61, 80]],
    9: [[39, 18], [61, 18], [39, 39], [61, 39], [50, 50], [39, 61], [61, 61], [39, 82], [61, 82]],
    10: [[39, 18], [61, 18], [50, 28.5], [39, 39], [61, 39], [39, 61], [61, 61], [50, 71.5], [39, 82], [61, 82]]
  };

  function faceHTML(card) {
    const s = icon(card.suit);
    const label = R.rankLabel(card.r);
    let body;
    if (card.r === 14) body = `<span class="pip ace" style="left:50%;top:50%">${s}</span>`;
    else if (card.r > 10) body = `<span class="court">${label}${s}</span>`;
    else body = PIPS[card.r].map(([x, y]) =>
      `<span class="pip${y > 50 ? ' flipd' : ''}" style="left:${x}%;top:${y}%">${s}</span>`).join('');
    return `<span class="corner">${label}${s}</span>${body}<span class="corner br">${label}${s}</span>`;
  }

  const cardEls = R.makeDeck().map(card => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'card';
    el.innerHTML = '<span class="flip"><span class="back"></span><span class="front"></span></span>';
    el.cardId = card.id;
    el.addEventListener('click', () => {
      if (T.onPick && !justDragged && el.classList.contains('legal')) T.onPick(el.cardId);
    });
    $('cards').append(el);
    return el;
  });

  function clearFaces() {
    cardEls.forEach(el => {
      const front = el.querySelector('.front');
      front.innerHTML = '';
      front.className = 'front';
    });
  }

  // Online, face-down cards are stand-ins. When one turns out to be a particular card,
  // the two elements trade places so the right card moves from the right hand.
  function swapCards(a, b) {
    [cardEls[a], cardEls[b]] = [cardEls[b], cardEls[a]];
    cardEls[a].cardId = a;
    cardEls[b].cardId = b;
  }

  function snapLayout() {
    $('cards').classList.add('snap');
    layout();
    void $('cards').offsetWidth;
    $('cards').classList.remove('snap');
  }

  /* ---------- Arranging the hand: dragging a card moves its whole suit ---------- */

  const ORDER_KEY = 'rung-suit-order';
  const orders = {};         // seat -> suits from left to right
  let drag = null;           // { suit, startX, grab, x, moved } while a suit is being dragged
  let justDragged = false;   // a drag ends with a click, which must not play the card
  let fan = null;            // where layout() last put the bottom hand: { x0, step }

  const validOrder = o => Array.isArray(o) && o.length === 4 && R.SUITS.every(s => o.includes(s));
  // On a shared laptop each player keeps their own order; otherwise it is remembered on this device.
  function orderFor(seat) {
    const key = T.self === null ? seat : 'me';
    if (!orders[key]) {
      let saved = null;
      if (key === 'me') try { saved = JSON.parse(localStorage.getItem(ORDER_KEY)); } catch (e) { /* none */ }
      orders[key] = validOrder(saved) ? saved : ['spades', 'hearts', 'clubs', 'diamonds'];
    }
    return orders[key];
  }
  function arrange(seat, hand) {
    const order = orderFor(seat);
    return hand.slice().sort((a, b) => order.indexOf(a.suit) - order.indexOf(b.suit) || b.r - a.r);
  }
  // Middle of a suit's cards in the current fan.
  function suitCentre(hand, suit) {
    const first = hand.findIndex(c => c.suit === suit);
    const count = hand.filter(c => c.suit === suit).length;
    return fan.x0 + (first + (count - 1) / 2) * fan.step;
  }

  $('cards').addEventListener('pointerdown', e => {
    justDragged = false;
    const el = e.target.closest('.card.own');
    if (!el || e.button !== 0 || drag) return;
    const card = T.round.hands[T.view].find(c => c.id === el.cardId);
    if (!card) return;
    const grab = e.clientX - suitCentre(arrange(T.view, T.round.hands[T.view]), card.suit);
    drag = { suit: card.suit, pointer: e.pointerId, startX: e.clientX, grab, x: 0, moved: false };
  });

  window.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (!drag.moved && Math.abs(e.clientX - drag.startX) < 8) return;
    drag.moved = true;
    const hand = T.round && T.revealed ? T.round.hands[T.view] : [];
    if (!hand.some(c => c.suit === drag.suit)) { drag = null; layout(); return; }
    drag.x = e.clientX - drag.grab;
    const order = orderFor(T.view);
    // Trade places with a neighbouring suit once the dragged one passes its middle.
    for (let changed = true; changed;) {
      changed = false;
      const shown = arrange(T.view, hand);
      const held = order.filter(s => hand.some(c => c.suit === s));
      const at = held.indexOf(drag.suit);
      for (const side of [-1, 1]) {
        const other = held[at + side];
        if (!other || (drag.x - suitCentre(shown, other)) * side <= 0) continue;
        order.splice(order.indexOf(drag.suit), 1);
        order.splice(order.indexOf(other) + (side > 0 ? 1 : 0), 0, drag.suit);
        changed = true;
        break;
      }
    }
    layout();
  });

  function endDrag(e) {
    if (!drag || e.pointerId !== drag.pointer) return;
    justDragged = drag.moved;
    drag = null;
    if (!justDragged) return;
    if (T.self !== null) {
      try { localStorage.setItem(ORDER_KEY, JSON.stringify(orderFor(T.view))); } catch (err) { /* blocked */ }
    }
    layout();
    setTimeout(() => { justDragged = false; }, 0);
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // Fixed small tilt per card so stacks look handled rather than machine-placed.
  const tilt = id => ((id * 37) % 13) - 6;

  const place4 = seat => (seat - T.view + 4) % 4;   // seat -> screen position, 0 = bottom

  function layout() {
    const { round, view, revealed, onPick, highlight } = T;
    $('cards').hidden = !round;
    if (!round) return;
    const W = $('stage').clientWidth, H = $('stage').clientHeight;
    const narrow = W < 700;
    const ch = Math.max(74, Math.min(H * 0.235, W * 0.25, 190));
    const cw = ch * 0.7;
    document.documentElement.style.setProperty('--cw', cw + 'px');
    document.documentElement.style.setProperty('--ch', ch + 'px');

    const small = 0.62;
    const handY = H - ch * 0.56 - 6;
    const northY = narrow ? ch * 0.12 : ch * small / 2 + 8;
    const sideX = narrow ? 4 : ch * small / 2 + 12;
    const northEdge = northY + ch * small / 2;
    const cx = W / 2;
    const northX = narrow ? W * 0.36 : cx;   // leaves room for North's label on phones
    const cy = (northEdge + handY - ch * 0.66) / 2;
    const dy = Math.min(ch * 0.8, (handY - ch * 0.66 - northEdge) / 2 - ch / 2 - 2);
    const dx = cw * 1.2;

    const legal = onPick ? new Set(R.legalCards(round, view).map(c => c.id)) : null;
    const put = (card, o) => {
      const el = cardEls[card.id];
      const cls = ['card'];
      if (o.up) cls.push('up');
      if (o.mine) cls.push('own');
      if (o.held) cls.push('held');
      if (o.mine && legal) cls.push(legal.has(card.id) ? 'legal' : 'illegal');
      if (highlight && highlight.card === card) cls.push('win', R.teamOf(highlight.seat) ? 'them' : 'us');
      el.className = cls.join(' ');
      // Hidden cards carry no face in the page, so inspecting it gives nothing away.
      const front = el.querySelector('.front');
      if (o.up && !front.firstChild) {
        front.innerHTML = faceHTML(card);
        front.classList.add(colour(card.suit));
      }
      // Your own cards stay enabled so they can be dragged; only legal ones can be played.
      const playable = !!(o.mine && legal && legal.has(card.id));
      el.disabled = !o.mine;
      el.tabIndex = playable ? 0 : -1;
      el.setAttribute('aria-disabled', String(!playable));
      el.title = o.mine ? `Drag to move all your ${card.suit}` : '';
      if (o.up) {
        el.setAttribute('aria-label', `${R.rankLabel(card.r)} of ${card.suit}`);
        el.removeAttribute('aria-hidden');
      } else {
        el.removeAttribute('aria-label');
        el.setAttribute('aria-hidden', 'true');
      }
      el.style.zIndex = o.z;
      el.style.opacity = o.gone ? 0 : 1;
      el.style.transform =
        `translate(${o.x - cw / 2}px, ${o.y - ch / 2}px) rotate(${o.rot || 0}deg) scale(${o.scale || 1})`;
    };

    round.deck.forEach((c, i) => put(c, { x: cx - i * 0.15, y: cy - i * 0.15, z: 60 - i, scale: small }));

    round.hands.forEach((hand, owner) => {
      const seat = place4(owner);
      const n = hand.length, mid = (n - 1) / 2;
      if (seat === 0) {
        const step = Math.min(cw * 0.66, (W - cw - 20) / Math.max(1, n - 1));
        fan = { x0: cx - mid * step, step };
        const shown = arrange(owner, hand);
        const held = drag && drag.moved && revealed ? drag.suit : null;
        const shift = held && shown.some(c => c.suit === held) ? drag.x - suitCentre(shown, held) : 0;
        shown.forEach((c, i) => {
          const t = i - mid;
          const lifted = c.suit === held;
          put(c, {
            x: cx + t * step + (lifted ? shift : 0), y: handY + t * t * ch * 0.0016 - (lifted ? ch * 0.1 : 0),
            rot: t * 0.9, z: 200 + i + (lifted ? 50 : 0), up: revealed, mine: revealed, held: lifted
          });
        });
      } else if (seat === 2) {
        const step = Math.min(cw * 0.3, W * 0.5 / 13);
        hand.forEach((c, i) => put(c, { x: northX + (i - mid) * step, y: northY, rot: (mid - i) * 0.9, z: 10 + i, scale: small }));
      } else {
        const step = Math.min(cw * 0.24, H * 0.42 / 13);
        const x = seat === 1 ? W - sideX : sideX;
        hand.forEach((c, i) => put(c, { x, y: cy + (i - mid) * step, rot: 90, z: 10 + i, scale: small }));
      }
    });

    const slot = [[0, dy], [dx, 0], [0, -dy], [-dx, 0]];
    round.trick.forEach((p, i) => put(p.card, {
      x: cx + slot[place4(p.seat)][0], y: cy + slot[place4(p.seat)][1], rot: tilt(p.card.id) / 2, z: 100 + i, up: true
    }));

    round.pile.forEach((trick, t) => trick.forEach((c, i) => put(c, {
      x: cx + tilt(c.id) * 0.4, y: cy - t * 1.5, rot: tilt(c.id) * 2, z: 65 + (t * 4 + i) / 3 | 0, scale: 0.42
    })));

    // Captured tricks fly up to the scoreboard of the team that took them.
    round.taken.forEach((cards, team) => cards.forEach(c => put(c, {
      x: team ? W * 0.85 : W * 0.15, y: -ch, z: 250, scale: 0.4, gone: true
    })));

    const place = (seat, x, y) => { $('seat' + seat).style.left = x + 'px'; $('seat' + seat).style.top = y + 'px'; };
    const sideLen = Math.min(cw * 0.24, H * 0.42 / 13) * 6 + cw * small / 2;
    // Below the side cards on wide screens, because the seniors box is in the top-left corner.
    const nameY = narrow ? cy - sideLen - 20 : cy + sideLen + 20;
    const half = seat => $('seat' + seat).offsetWidth / 2 + 6;
    if (narrow) place(2, W - half(2), 20);
    else place(2, cx + Math.min(cw * 0.3, W * 0.5 / 13) * 6 + cw * small / 2 + half(2) + 12, northY);
    place(1, Math.min(W - sideX, W - half(1)), nameY);
    place(3, Math.max(sideX, half(3)), nameY);
  }

  /* ---------- Scoreboard ---------- */

  for (const t of [0, 1]) $('meter' + t).innerHTML = '<i></i>'.repeat(R.SARS);

  function potNote(round) {
    const n = R.sarNumber(round);
    if (round.over) return round.pile.length ? 'Left unclaimed' : 'All claimed';
    if (R.isCompulsoryPot(n)) return 'Opens after Sar 1';
    if (R.isNoClaimSar(n)) return 'No claim on Sar 12';
    if (R.isFinalSar(n)) return 'Sar 13 takes it all';
    const seat = round.streak.findIndex(s => s > 0);
    return seat < 0 ? 'No streak yet' : `${round.streak[seat]} of ${R.STREAK_TO_CLAIM}: ${who(seat)}`;
  }

  function render() {
    const round = T.round;
    for (const t of [0, 1]) {
      const claims = round ? round.claims.filter(c => c.team === t).length : 0;
      const captured = round ? round.captured[t] : 0;
      const wins = round ? round.wins[t] : 0;
      $('team' + t).textContent = teamName(t);
      $('cap' + t).textContent = captured;
      $('matches' + t).textContent = T.matches[t];
      [...$('meter' + t).children].forEach((el, i) => el.classList.toggle('on', i < captured));
      $('tally' + t).textContent = `${plural(wins, 'Sar')} won · ${plural(claims, 'pot')} claimed`;
    }

    const trump = round && round.trump;
    if (trump) {
      if ($('rang').dataset.suit !== trump) {
        $('rangDisc').innerHTML = icon(trump);
        $('rangDisc').className = 'rang-disc ' + colour(trump);
      }
      $('rang').dataset.suit = trump;
      $('rang').classList.add('called');
      $('rangName').textContent = title(trump);
      $('rangBy').textContent = `Rung, called by ${round.caller === T.self ? 'you' : who(round.caller)}`;
    } else {
      delete $('rang').dataset.suit;
      $('rang').classList.remove('called');
      $('rangDisc').className = 'rang-disc';
      $('rangDisc').innerHTML = '<span lang="ur">رنگ</span>';
      $('rangName').textContent = 'Rung';
      $('rangBy').textContent = 'Not called yet';
    }

    $('pileCount').textContent = round ? round.pile.length : 0;
    $('potTitle').textContent = round ? `Pot · Sar ${R.sarNumber(round)} of ${R.SARS}` : 'Pot';
    $('pileWho').textContent = round ? potNote(round) : 'Empty';
    const streaker = round ? round.streak.findIndex(s => s > 0) : -1;
    $('pile').className = 'pile' + (streaker < 0 ? '' : R.teamOf(streaker) ? ' them' : ' us');

    // The senior is whoever won the latest Sar; the previous one won the Sar before it.
    $('seniors').hidden = !round;
    [['seniorNow', -1], ['seniorBefore', -2]].forEach(([id, back]) => {
      const seat = round ? round.seniors.at(back) : undefined;
      $(id).textContent = seat === undefined ? 'None yet' : who(seat);
      $(id).className = seat === undefined ? '' : R.teamOf(seat) ? 'them' : 'us';
    });

    $('seniors').disabled = !(T.onPeek && round && round.seniors.length);
    $('seniors').title = $('seniors').disabled ? '' : 'Ask to see the last 2 Sars';
    $('peekNote').textContent = T.peekNote || ($('seniors').disabled ? '' : 'See last 2 Sars');

    for (let seat = 0; seat < 4; seat++) {
      const el = $('seat' + place4(seat));
      const roles = [];
      if (T.offline[seat]) roles.push('offline');
      if (round && seat === round.dealer) roles.push('dealer');
      if (round && seat === round.caller) roles.push('caller');
      el.innerHTML = round
        ? `<b>${esc(who(seat))}</b>${roles.length ? `<span class="role">${roles.join(', ')}</span>` : ''}` : '';
      el.className = 'seat' + (R.teamOf(seat) ? ' them' : '') + (round && T.active === seat ? ' turn' : '');
    }
    layout();
  }

  /* ---------- Messages ---------- */

  const say = text => { if ($('message').textContent !== text) $('message').textContent = text; };

  // What the player at the bottom may do now.
  function turnHint() {
    const { round, view } = T;
    const hand = round.hands[view];
    const mine = view === T.self;
    if (!round.trick.length) return `${mine ? 'You lead' : who(view) + ' leads'}. Play any card.`;
    const led = round.trick[0].card.suit;
    if (hand.some(c => c.suit === led)) return `${mine ? 'Your turn' : who(view) + "'s turn"}. Follow ${led}.`;
    if (led !== round.trump && hand.some(c => c.suit === round.trump)) {
      return `No ${led}. Cut with ${round.trump}, or throw any card.`;
    }
    return `No ${led}. Throw any card.`;
  }

  const wonText = seat => `${who(seat)} ${verb(seat, 'win', 'wins')} the Sar.`;

  function sarText(res) {
    const lead = `${who(res.seat)} ${verb(res.seat, 'win', 'wins')} Sar ${res.n}`;
    if (res.claimed) return `${lead}${R.isFinalSar(res.n) ? '' : ', two in a row'}. ${teamName(res.team)} claim the pot: ${plural(res.claimed, 'Sar')}.`;
    if (R.isCompulsoryPot(res.n)) return `${lead}. It goes in the pot.`;
    if (R.isNoClaimSar(res.n)) return `${lead}. Sar 12 can't claim the pot.`;
    if (res.ace) return `${lead} with an Ace. ${res.streak} of ${R.STREAK_TO_CLAIM}: the next win must not be an Ace.`;
    return `${lead}. ${res.streak} of ${R.STREAK_TO_CLAIM} for the pot.`;
  }

  /* ---------- Panels ---------- */

  let panelHTML = null;
  function hidePanel() { $('panel').hidden = true; panelHTML = null; }
  // onButton gets the clicked button. Showing identical content again changes nothing.
  function showPanel(html, onButton, cls = '') {
    if (html === panelHTML) return;
    panelHTML = html;
    $('panel').className = 'panel ' + cls;
    $('panel').innerHTML = html;
    $('panel').hidden = false;
    $('panel').onclick = e => {
      const button = e.target.closest('button');
      if (button) onButton(button);
    };
    // Focus the panel, not Spades: a focused suit would look already chosen.
    ($('panel').querySelector('.primary:enabled') || $('panel')).focus({ preventScroll: true });
  }

  const trumpHTML = () =>
    `<h2 id="panelTitle">Call the Rung</h2><p>Pick a trump suit from your first 5 cards.</p>
     <div class="suits">${['spades', 'hearts', 'clubs', 'diamonds'].map(s =>
      `<button type="button" value="${s}" class="${colour(s)}">${icon(s)}<span>${title(s)}</span></button>`).join('')}</div>
     <button type="button" class="lastCard" value="last">Use my 13th card</button>`;

  // The caller's 13th card, shown to everyone when it decides the Rung.
  const cutHTML = (card, caller) =>
    `<h2 id="panelTitle">The Rung is ${title(card.suit)}</h2>
     <p>${esc(who(caller))} ${verb(caller, 'let your', 'let their')} 13th card decide.</p>
     <div class="cut mini ${colour(card.suit)}" role="img" aria-label="${R.rankLabel(card.r)} of ${card.suit}">${faceHTML(card)}</div>`;

  const redealHTML = (seat, count) =>
    `<h2 id="panelTitle">New deal</h2>
     <p>${esc(who(seat))} ${verb(seat, 'have', 'has')} ${count} Rung cards. The cards are dealt again, with the same dealer and caller.</p>`;

  const score = () => {
    const { captured, winner } = T.round;
    return `${captured[winner]} to ${captured[1 - winner]}`;
  };

  // Shown when a team has claimed 7 Sars before Sar 13. `note` explains who gets to choose.
  function decideHTML(note, disabled = false) {
    const { winner, sarsPlayed } = T.round;
    const off = disabled ? 'disabled' : '';
    return `<h2 id="panelTitle">${esc(teamName(winner))} win the match</h2>
      <p>Sars claimed: ${score()} after Sar ${sarsPlayed}. End here, or play all 13 Sars for the full score?</p>
      <div class="choice"><button type="button" value="end" ${off}>End the match</button>
      <button type="button" value="play" ${off}>Play all 13 Sars</button></div>${note ? `<p>${note}</p>` : ''}`;
  }

  function resultHTML(button) {
    const { winner, captured, claims, sarsPlayed } = T.round;
    const pots = t => claims.filter(c => c.team === t).length;
    return `<h2 id="panelTitle">${esc(teamName(winner))} win the match</h2>
       <p>${sarsPlayed < R.SARS ? `Ended after Sar ${sarsPlayed}.` : 'All 13 Sars played.'}</p>
       <div class="result">${[0, 1].map(t =>
        `<div><b>${captured[t]}</b>${esc(teamName(t))}<span>Sars claimed, ${plural(pots(t), 'pot')}</span><span>Matches won: ${T.matches[t]}</span></div>`).join('')}</div>${button}`;
  }

  /* ---------- Looking back at the last two Sars ---------- */

  const DECK = R.makeDeck();
  $('seniors').addEventListener('click', () => { if (T.onPeek) T.onPeek(); });
  // Closing goes through a button, so an answer is never skipped by accident.
  $('peek').addEventListener('cancel', e => e.preventDefault());

  function showPeek(html, onButton) {
    $('peek').innerHTML = html;
    $('peek').onclick = e => {
      const button = e.target.closest('button');
      if (button) onButton(button.value);
    };
    if (!$('peek').open) $('peek').showModal();
  }
  function hidePeek() { if ($('peek').open) $('peek').close(); }

  const sarsHTML = (sars, closeText) =>
    `<h2 id="peekTitle">${sars.length > 1 ? 'Last 2 Sars' : 'Last Sar'}</h2>
     ${sars.slice().reverse().map(sar => `<section class="past">
       <h3>Sar ${sar.n}, won by ${esc(who(sar.seat))}</h3>
       <div class="minis">${sar.plays.map(p => {
        const card = DECK[p.id];
        const won = p.seat === sar.seat;
        return `<figure class="${won ? 'won' : ''}"><div class="mini ${colour(card.suit)}" role="img"
          aria-label="${R.rankLabel(card.r)} of ${card.suit}">${faceHTML(card)}</div><figcaption>${esc(who(p.seat))}</figcaption></figure>`;
      }).join('')}</div></section>`).join('')}
     <div class="row"><button type="button" class="primary" value="close">${esc(closeText)}</button></div>`;

  new ResizeObserver(layout).observe($('stage'));

  window.Table = {
    state: T, $, esc, who, teamName, title, sortHand, render, snapLayout, clearFaces, swapCards,
    say, turnHint, wonText, sarText, showPanel, hidePanel, showPeek, hidePeek, sarsHTML, trumpHTML, cutHTML, redealHTML, decideHTML, resultHTML
  };
})();
