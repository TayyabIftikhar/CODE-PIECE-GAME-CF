/* Start screen and the buttons along the bottom. */
(function () {
  'use strict';
  const { $ , state: T, render } = window.Table;
  const Local = window.LocalGame, Online = window.OnlineGame;
  const hosted = location.protocol.startsWith('http');
  const busy = () => T.round !== null || Online.active;

  function open(id) {
    for (const d of ['modes', 'names', 'online']) if (d !== id && $(d).open) $(d).close();
    if (id && !$(id).open) $(id).showModal();
  }

  function setOnlineUI(on) {
    $('newBtn').hidden = on;
    $('modeBtn').textContent = on ? 'Leave room' : 'Mode';
  }

  function playLocal(options) {
    Online.leave();
    setOnlineUI(false);
    open(null);
    Local.start(options);
  }

  // Esc closes a start screen only when there is a game to go back to.
  for (const id of ['modes', 'names', 'online']) {
    $(id).addEventListener('cancel', e => {
      if (busy()) return;
      e.preventDefault();
      if (id !== 'modes') open('modes');
    });
  }
  document.querySelectorAll('.goBack').forEach(b => b.addEventListener('click', () => open('modes')));

  $('modes').addEventListener('click', e => {
    const choice = e.target.closest('button');
    if (!choice) return;
    if (choice.value === 'bots') playLocal({ shared: false, names: ['South', 'East', 'North', 'West'] });
    if (choice.value === 'shared') open('names');
    if (choice.value === 'online') {
      $('onlineError').textContent = '';
      open('online');
    }
  });

  $('namesForm').addEventListener('submit', e => {
    e.preventDefault();
    const names = ['South', 'East', 'North', 'West'].map((seat, i) => $('name' + i).value.trim() || seat);
    playLocal({ shared: true, names });
  });

  $('needServer').hidden = hosted;
  $('onlineForm').hidden = !hosted;
  try { $('myName').value = localStorage.getItem('rung-name') || ''; } catch (e) { /* storage blocked */ }

  $('onlineForm').addEventListener('submit', async e => {
    e.preventDefault();
    const join = e.submitter.value === 'join';
    const name = $('myName').value.trim(), code = $('roomCode').value.trim();
    const problem = !name ? 'Enter your name first.' : join && !code ? 'Enter the room code.' : '';
    $('onlineError').textContent = problem;
    if (problem) return;
    try { localStorage.setItem('rung-name', name); } catch (err) { /* storage blocked */ }
    e.submitter.disabled = true;
    try {
      Local.stop();
      T.round = null;
      render();
      await (join ? Online.join(name, code) : Online.create(name));
      setOnlineUI(true);
      open(null);
    } catch (err) {
      $('onlineError').textContent = err.message;
    } finally {
      e.submitter.disabled = false;
    }
  });
  // Enter in the code box should join, not create.
  $('roomCode').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('onlineForm').requestSubmit($('joinBtn')); }
  });

  Online.onClosed = message => {
    setOnlineUI(false);
    render();
    $('onlineError').textContent = message;
    open('online');
  };

  $('rulesBtn').addEventListener('click', () => $('rules').showModal());
  $('modeBtn').addEventListener('click', () => {
    if (!Online.active) return open('modes');
    $('confirmLeave').returnValue = 'no';
    $('confirmLeave').showModal();
  });
  $('confirmLeave').addEventListener('close', () => {
    if ($('confirmLeave').returnValue !== 'yes') return;
    Online.leave();
    setOnlineUI(false);
    render();
    open('modes');
  });
  $('newBtn').addEventListener('click', () => { $('confirmNew').returnValue = 'no'; $('confirmNew').showModal(); });
  $('confirmNew').addEventListener('close', () => { if ($('confirmNew').returnValue === 'yes') Local.start(); });

  render();
  const invited = hosted && (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  if (invited && Online.resume(invited)) setOnlineUI(true);     // refresh: straight back to the same seat
  else if (invited) { $('roomCode').value = invited; open('online'); $('myName').focus(); }
  else open('modes');
})();
