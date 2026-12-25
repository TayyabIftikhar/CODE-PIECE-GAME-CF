/* Games on this computer: you against three bots, or four people passing one laptop. */
(function () {
  'use strict';
  const R = window.Rung;
  const { state: T, esc, who, title, sortHand, render, say, showPanel, hidePanel, ...Table } = window.Table;

  const PACE = 700;          // ms between plays
  const DEAL_PACE = 130;     // ms between dealt batches
  const sleep = ms => new Promise(done => setTimeout(done, ms));

  let shared = false;
  let game = 0;              // bumped by stop(), so an older loop knows to end
  const isHuman = seat => shared || seat === 0;

  const ask = (html, cls) => new Promise(done => {
    showPanel(html, button => { hidePanel(); done(button.value); }, cls);
  });

  function pickCard() {
    return new Promise(done => {
      T.onPick = id => {
        const card = R.legalCards(T.round, T.view).find(c => c.id === id);
        if (!card) return;
        T.onPick = null;
        done(card);
      };
      render();
    });
  }

  // Shared laptop: turn the table to this seat, and wait until they ask to see their cards.
  async function handOver(seat, alive) {
    if (!shared || (seat === T.view && T.revealed)) return;
    if (seat !== T.view || !T.round.held) {
      T.revealed = false;
      T.view = seat;
      say(`${who(seat)}'s turn.`);
      render();
      await ask(`<h2 id="panelTitle">Pass the laptop to ${esc(who(seat))}</h2>
        <button type="button" class="primary">I'm ${esc(who(seat))}, show my cards</button>`, 'pass');
      if (!alive()) return;
    }
    T.round.held = true;
    T.revealed = true;
    render();
  }

  // Shared laptop: all four players press Allow, then the last two Sars are shown.
  function askPeek() {
    const wasRevealed = T.revealed, holder = T.view;
    const allowed = new Set();
    // The laptop is about to go round the table, so the open hand goes face-down first.
    T.revealed = false;
    render();
    const finish = () => {
      Table.hidePeek();
      T.revealed = wasRevealed;
      render();
    };
    const closeText = wasRevealed ? `I'm ${who(holder)}, back to my cards` : 'Close';
    const draw = () => Table.showPeek(
      `<h2 id="peekTitle">Show the last 2 Sars?</h2>
       <p>All four players must press their own button.</p>
       <div class="allow">${[0, 1, 2, 3].map(seat =>
        `<button type="button" value="${seat}" class="${seat % 2 ? 'them' : 'us'}" ${allowed.has(seat) ? 'disabled' : ''}><b>${esc(who(seat))}</b><span>${allowed.has(seat) ? 'Allowed' : 'Allow'}</span></button>`).join('')}</div>
       <div class="row"><button type="button" value="close">${wasRevealed ? `Don't show. ${esc(closeText)}` : "Don't show"}</button></div>`,
      value => {
        if (value === 'close') return finish();
        allowed.add(Number(value));
        if (allowed.size < 4) return draw();
        Table.showPeek(Table.sarsHTML(T.round.history.slice(-2), closeText), finish);
      });
    draw();
  }

  // Returns the last card the caller received, noted before their hand is sorted.
  async function dealBatch(size, alive) {
    const round = T.round;
    let seat = round.caller, last;
    for (let i = 0; i < 4; i++) {
      R.deal(round, seat, size);
      if (seat === round.caller) last = round.hands[seat].at(-1);
      if (isHuman(seat)) sortHand(round.hands[seat]);
      render();
      await sleep(DEAL_PACE);
      if (!alive()) return;
      seat = R.nextSeat(seat);
    }
    return last;
  }

  async function playGame(dealer, alive) {
    const round = R.createRound(dealer);
    round.taken = [[], []];
    Table.clearFaces();
    Object.assign(T, {
      round, active: null, highlight: null, onPick: null,
      view: shared ? round.caller : 0, revealed: !shared
    });
    say(`${who(dealer)} ${dealer === T.self ? 'deal' : 'deals'}.`);
    Table.snapLayout();
    render();
    await sleep(600);
    if (!alive()) return;

    await dealBatch(5, alive);
    if (!alive()) return;
    T.active = round.caller;
    let suit;
    if (isHuman(round.caller)) {
      await handOver(round.caller, alive);
      if (!alive()) return;
      say(shared ? `${who(round.caller)} calls the Rang.` : 'Your call.');
      render();
      suit = await ask(Table.trumpHTML());
    } else {
      say(`${who(round.caller)} is choosing the Rang.`);
      render();
      await sleep(1100);
      suit = R.chooseTrump(round.hands[round.caller]);
    }
    if (!alive()) return;
    const byCard = suit === 'last';
    T.active = null;
    if (!byCard) {
      round.trump = suit;
      say(`${title(suit)} is the Rang.`);
      render();
      await sleep(1000);
      if (!alive()) return;
    }
    await dealBatch(4, alive);
    if (!alive()) return;
    const card = await dealBatch(4, alive);
    if (!alive()) return;
    await sleep(400);
    if (!alive()) return;
    if (byCard) {
      round.trump = card.suit;
      say(`${title(card.suit)} is the Rang.`);
      render();
      showPanel(Table.cutHTML(card, round.caller), () => {});
      await sleep(3500);
      if (!alive()) return;
      hidePanel();
    }
    const heavy = R.heavySeat(round), low = heavy >= 0 ? -1 : R.lowSeat(round);
    if (heavy >= 0 || low >= 0) {
      if (shared) T.revealed = false;
      say('This deal is cancelled.');
      render();
      const count = heavy >= 0 ? round.hands[heavy].filter(c => c.suit === round.trump).length : 0;
      await ask(Table.redealHTML(heavy >= 0 ? heavy : low, count, heavy < 0) + '<button type="button" class="primary">Deal again</button>');
      return 'redeal';
    }

    while (!round.over) {
      for (let i = 0; i < 4; i++) {
        if (!alive()) return;
        const seat = round.turn;
        T.active = seat;
        let card;
        if (isHuman(seat)) {
          await handOver(seat, alive);
          if (!alive()) return;
          say(Table.turnHint());
          card = await pickCard();
        } else {
          say(`${who(seat)} ${round.trick.length ? 'to play' : 'leads'}.`);
          render();
          await sleep(PACE);
          if (alive()) card = R.chooseCard(round, seat);
        }
        if (!alive()) return;
        R.playCard(round, seat, card);
        T.active = null;
        if (shared) T.revealed = false;
        render();
        // Let everyone see the card land before the table turns.
        if (shared && i < 3) await sleep(PACE);
      }

      if (!alive()) return;
      T.highlight = R.winningPlay(round.trick, round.trump);
      say(Table.wonText(T.highlight.seat));
      render();
      await sleep(PACE + 450);     // the last card needs its flight time before the pause
      if (!alive()) return;

      const potCards = [...round.pile.flat(), ...round.trick.map(p => p.card)];
      const res = R.resolveSar(round);
      if (res.claimed) round.taken[res.team].push(...potCards);
      T.highlight = null;
      say(Table.sarText(res));
      render();
      await sleep(res.claimed || (res.ace && res.n > 1) || res.n === 12 ? PACE * 2.4 : PACE * 1.4);
      if (!alive()) return;
      if (R.needsDecision(round)) {
        say('The match is won. End here or play on?');
        const choice = await ask(Table.decideHTML(shared ? 'Decide together.' : ''));
        if (!alive()) return;
        R.decide(round, choice);
      }
    }

    if (!alive()) return;
    // Ended before Sar 13: show what everyone was still holding.
    if (round.hands.some(hand => hand.length)) {
      say('Match over. These cards were not played.');
      render();
      await new Promise(done => Table.showLeft(round.hands.map(hand => hand.map(c => c.id)), done));
      if (!alive()) return;
    }
    T.matches[round.winner]++;
    say('Match over.');
    render();
    await ask(Table.resultHTML('<button type="button" class="primary">Deal the next match</button>'));
  }

  async function start(options) {
    stop();
    const id = game;
    const alive = () => id === game;
    if (options) {
      shared = options.shared;
      T.names = options.names;
      T.matches = [0, 0];      // new players; New match keeps the count
    }
    T.self = shared ? null : 0;
    T.onPeek = shared ? askPeek : null;
    T.peekNote = '';
    T.offline = [false, false, false, false];
    let dealer = Math.floor(Math.random() * 4);
    while (alive()) {
      // A cancelled deal is repeated with the same dealer and caller.
      if (await playGame(dealer, alive) !== 'redeal') dealer = R.nextSeat(dealer);
    }
  }

  function stop() {
    game++;
    hidePanel();
    Table.hidePeek();
    Table.hideLeft();
    T.onPick = null;
    T.onPeek = null;
  }

  window.LocalGame = { start, stop, get playing() { return T.round !== null; } };
})();
