/* Rang (Court Piece): the rules and the bots. Used by the browser and by server.js.
   Seats run anticlockwise: 0 South, 1 East, 2 North, 3 West.
   Teams: seat % 2, so 0 = South & North, 1 = East & West. */
(function (root) {
  'use strict';

  const SUITS = ['spades', 'hearts', 'clubs', 'diamonds'];
  const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const SARS = 13;

  /* ---------- Special Sar rules, one check each ---------- */

  // Sar 1 always goes into the pot and never counts toward a streak.
  const isCompulsoryPot = n => n === 1;
  // Sar 12 can't claim the pot, whatever the streak.
  const isNoClaimSar = n => n === 12;
  // Sar 13 gives its winner's team everything left in the pot, even with an Ace.
  const isFinalSar = n => n === SARS;
  const isStreakSar = n => !isCompulsoryPot(n) && !isNoClaimSar(n) && !isFinalSar(n);
  // An Ace can start a streak (0 to 1) but never complete one (1 stays 1).
  const isAceWin = card => card.r === 14;
  const streakAfterWin = (streak, card) => (isAceWin(card) ? Math.max(streak, 1) : streak + 1);
  // Only a win without an Ace can claim the pot.
  const canClaimWith = (n, card) => isStreakSar(n) && !isAceWin(card);
  // The same player, not just the same team, must win this many in a row to claim the pot.
  const STREAK_TO_CLAIM = 2;
  // The first team to claim this many Sars from the pot wins the match.
  // Sars still waiting in the pot count for nobody, whoever won them.
  const SARS_TO_WIN = 7;
  // After that win, play stops until the players choose to end or to play all 13 Sars.
  const needsDecision = round => round.winner !== null && !round.over && round.decision === null;

  // One player holding this many Rang cards cancels the deal.
  const REDEAL_TRUMPS = 7;
  // A hand with nothing above a 10 (no Jack, Queen, King or Ace) also cancels the deal.
  const lowSeat = round => round.hands.findIndex(h => h.length && h.every(c => c.r <= 10));
  const heavySeat = round => round.hands.findIndex(h => h.filter(c => c.suit === round.trump).length >= REDEAL_TRUMPS);

  const teamOf = seat => seat % 2;
  const nextSeat = seat => (seat + 1) % 4;
  const rankLabel = r => RANK_LABEL[r] || String(r);

  function makeDeck() {
    const deck = [];
    SUITS.forEach((suit, s) => {
      for (let r = 2; r <= 14; r++) deck.push({ id: s * 13 + r - 2, suit, r });
    });
    return deck;
  }

  function shuffle(cards, randomInt = n => Math.floor(Math.random() * n)) {
    for (let i = cards.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [cards[i], cards[j]] = [cards[j], cards[i]];
    }
    return cards;
  }

  function createRound(dealer, deck) {
    const caller = nextSeat(dealer);
    return {
      dealer, caller,
      deck: deck || shuffle(makeDeck()),
      hands: [[], [], [], []],
      trump: null,
      turn: caller,
      trick: [],            // [{ seat, card }]
      leader: caller,       // who leads the current Sar
      pile: [],             // Sars waiting in the pot, each an array of 4 cards
      wins: [0, 0],         // Sars won at the table, per team
      captured: [0, 0],     // Sars claimed from the pot, per team
      streak: [0, 0, 0, 0], // consecutive wins toward a claim, per player
      seniors: [],          // seat that won each Sar, in order
      history: [],          // [{ n, seat, plays: [{ seat, id }] }], every finished Sar
      claims: [],           // [{ sar, team, count }]
      sarsPlayed: 0,
      seen: new Set(),      // ids of every card played face-up
      voids: [new Set(), new Set(), new Set(), new Set()], // suits a seat has shown out of
      winner: null,         // set as soon as a team has claimed 7 Sars
      decision: null,       // 'end' or 'play', chosen after a win before Sar 13
      over: false
    };
  }

  function deal(round, seat, n) {
    round.hands[seat].push(...round.deck.splice(0, n));
  }

  function legalCards(round, seat) {
    const hand = round.hands[seat];
    if (!round.trick.length) return hand.slice();
    const led = round.trick[0].card.suit;
    const same = hand.filter(c => c.suit === led);
    return same.length ? same : hand.slice();
  }

  // Does card a beat card b, given that b is currently winning?
  function beats(a, b, trump) {
    if (a.suit === b.suit) return a.r > b.r;
    return a.suit === trump;
  }

  function winningPlay(trick, trump) {
    return trick.reduce((best, p) => (beats(p.card, best.card, trump) ? p : best));
  }

  function playCard(round, seat, card) {
    if (round.over || round.trump === null || seat !== round.turn || round.trick.length === 4) {
      throw new Error('Not this seat\'s turn');
    }
    if (needsDecision(round)) throw new Error('Waiting for the players to end or play on');
    if (!legalCards(round, seat).includes(card)) throw new Error('Illegal card');
    if (round.trick.length && card.suit !== round.trick[0].card.suit) {
      round.voids[seat].add(round.trick[0].card.suit);
    }
    round.hands[seat].splice(round.hands[seat].indexOf(card), 1);
    round.trick.push({ seat, card });
    round.seen.add(card.id);
    round.turn = nextSeat(seat);
  }

  const sarNumber = round => Math.min(round.sarsPlayed + 1, SARS);

  // Settles a finished Sar: winner, pot, streaks and any claim.
  function resolveSar(round) {
    if (round.trick.length !== 4) throw new Error('Sar is not complete');
    const n = round.sarsPlayed + 1;
    const { seat, card } = winningPlay(round.trick, round.trump);
    const team = teamOf(seat);
    round.pile.push(round.trick.map(p => p.card));
    round.history.push({ n, seat, plays: round.trick.map(p => ({ seat: p.seat, id: p.card.id })) });
    round.trick = [];
    round.sarsPlayed = n;
    round.wins[team]++;
    round.seniors.push(seat);
    round.turn = round.leader = seat;

    // Losing a Sar breaks a streak, whichever card won it. Only the winner's own can survive.
    round.streak = round.streak.map((s, i) => (i === seat ? s : 0));
    if (isStreakSar(n)) round.streak[seat] = streakAfterWin(round.streak[seat], card);
    let claimed = 0;
    if (isFinalSar(n) || (canClaimWith(n, card) && round.streak[seat] >= STREAK_TO_CLAIM)) {
      claimed = round.pile.length;
      round.pile = [];
      round.streak = [0, 0, 0, 0];
      round.captured[team] += claimed;
      round.claims.push({ sar: n, team, count: claimed });
    }
    // Sar 13 empties the pot, so one team always has 7 by then.
    if (round.winner === null && round.captured[team] >= SARS_TO_WIN) round.winner = team;
    if (isFinalSar(n)) round.over = true;
    return { n, seat, team, ace: isAceWin(card), claimed, streak: round.streak[seat] };
  }

  function decide(round, choice) {
    if (!needsDecision(round)) throw new Error('There is nothing to decide');
    if (choice !== 'end' && choice !== 'play') throw new Error('No such choice');
    round.decision = choice;
    if (choice === 'end') round.over = true;
  }

  /* ---------- Bots: they use only their own hand and what was played openly ---------- */

  const HONOUR = { 14: 6, 13: 4, 12: 3, 11: 2, 10: 1 };

  function chooseTrump(hand) {
    const score = suit => hand.filter(c => c.suit === suit)
      .reduce((sum, c) => sum + 3 + (HONOUR[c.r] || 0), 0);
    return SUITS.reduce((best, s) => (score(s) > score(best) ? s : best));
  }

  const lowest = cards => cards.reduce((a, b) => (b.r < a.r ? b : a));
  const highest = cards => cards.reduce((a, b) => (b.r > a.r ? b : a));

  function chooseCard(round, seat) {
    const hand = round.hands[seat];
    const { trump, trick, seen, voids } = round;
    const legal = legalCards(round, seat);
    if (legal.length === 1) return legal[0];

    const mine = new Set(hand.map(c => c.id));
    const unseen = makeDeck().filter(c => !seen.has(c.id) && !mine.has(c.id));
    const isMaster = card => !unseen.some(c => c.suit === card.suit && c.r > card.r);
    const trumpsOut = unseen.some(c => c.suit === trump);
    const count = suit => hand.filter(c => c.suit === suit).length;

    if (!trick.length) return chooseLead();

    const best = winningPlay(trick, trump);
    const partnerWinning = teamOf(best.seat) === teamOf(seat);
    const led = trick[0].card.suit;
    const winners = legal.filter(c => beats(c, best.card, trump));

    // One win from the pot: take a certain win personally, even over a partner.
    const claiming = winners.filter(c => canClaimWith(sarNumber(round), c) &&
      (trick.length === 3 || (isMaster(c) && (c.suit === trump || !trumpsOut))));
    if (round.streak[seat] === STREAK_TO_CLAIM - 1 && claiming.length) return lowest(claiming);

    if (legal[0].suit === led && count(led)) {
      if (partnerWinning || !winners.length) return lowest(legal);
      if (trick.length === 3) return lowest(winners);
      const top = highest(winners);
      if (top.r < 11 && !isMaster(top)) return lowest(legal);
      // Holding K-Q-J is the same as holding the K three times: spend the cheapest.
      let pick = top;
      for (const c of winners.slice().sort((a, b) => b.r - a.r)) {
        const gap = unseen.some(u => u.suit === c.suit && u.r > c.r && u.r < pick.r);
        if (gap) break;
        pick = c;
      }
      return pick;
    }
    if (!partnerWinning && winners.length) return lowest(winners); // cut
    return discard();

    function discard() {
      const plain = legal.filter(c => c.suit !== trump);
      if (!plain.length) return lowest(legal);
      return plain.reduce((a, b) =>
        (b.r < a.r || (b.r === a.r && count(b.suit) < count(a.suit)) ? b : a));
    }

    function chooseLead() {
      const plain = hand.filter(c => c.suit !== trump);
      const trumps = hand.filter(c => c.suit === trump);
      const rivals = [nextSeat(seat), (seat + 3) % 4];
      const partner = (seat + 2) % 4;
      const mayBeCut = suit => trumpsOut &&
        rivals.some(s => voids[s].has(suit) && !voids[s].has(trump));

      // An Ace starts a streak but can't claim: with one win already, lead a sure winner below it.
      const masters = plain.filter(c => c.r < 14 && isMaster(c) && !mayBeCut(c.suit));
      if (round.streak[seat] && isStreakSar(sarNumber(round)) && masters.length) return highest(masters);

      const aces = plain.filter(c => c.r === 14 && !mayBeCut(c.suit));
      if (aces.length) return aces.reduce((a, b) => (count(b.suit) < count(a.suit) ? b : a));

      const topTrump = trumps.length ? highest(trumps) : null;
      const highTrumps = trumps.filter(c => c.r >= 12).length;
      if (topTrump && trumpsOut && isMaster(topTrump) && (trumps.length >= 4 || highTrumps >= 2)) {
        return topTrump;
      }

      if (masters.length) return highest(masters);

      if (!plain.length) return isMaster(topTrump) ? topTrump : lowest(trumps);

      const partnerCuts = plain.filter(c =>
        voids[partner].has(c.suit) && !voids[partner].has(trump) && !mayBeCut(c.suit));
      const pool = trumpsOut && partnerCuts.length ? partnerCuts : plain;
      const suit = pool.reduce((a, b) => (count(b.suit) > count(a.suit) ? b : a)).suit;
      return lowest(pool.filter(c => c.suit === suit));
    }
  }

  root.Rung = {
    SUITS, SARS, SARS_TO_WIN, STREAK_TO_CLAIM, needsDecision, decide, isCompulsoryPot, isNoClaimSar, isFinalSar, sarNumber, teamOf, nextSeat, rankLabel, makeDeck, shuffle, createRound, deal,
    REDEAL_TRUMPS, heavySeat, lowSeat, legalCards, beats, winningPlay, playCard, resolveSar, chooseTrump, chooseCard
  };
})(typeof window !== 'undefined' ? window : globalThis);
