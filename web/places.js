'use strict';
// The page's places and their addresses, the machines and each one's event stream.

// The page's places, each with an address, so back goes where the user came from: the rail's
// `#/`, a machine `#/m/<machine>` and a session `#/m/<machine>/s/<session>`.
function address(on, id) {
  if (on === undefined) return '#/';
  const place = '#/m/' + encodeURIComponent(on || homeName);
  return id ? place + '/s/' + encodeURIComponent(id) : place;
}

// The address shown as {machine, session}: machine '' for home, undefined for the rail's place;
// null when it names no place (none, a sign-in token, an unknown machine).
function route() {
  const parts = location.hash.split('/');
  if (parts[0] !== '#') return null;
  if (parts.length === 2 && !parts[1]) return {machine: undefined, session: null};
  if (parts[1] !== 'm' || !(parts.length === 3 || (parts.length === 5 && parts[3] === 's' && parts[4]))) return null;
  let name, id;
  try {
    name = decodeURIComponent(parts[2]);
    id = parts[4] ? decodeURIComponent(parts[4]) : null;
  } catch {
    return null;
  }
  if (name === homeName) return {machine: '', session: id};
  if (peers.some((peer) => peer.name === name)) return {machine: name, session: id};
  return null;
}

// The address made the shown one: pushed, so back returns, unless replacing where the page was.
function mark(hash, replace) {
  if (location.hash === hash) return;
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
}

function go(hash) {
  mark(hash);
  follow();
}

// The place the address names shown: its machine chosen first, whose start shows its session.
function follow() {
  const wanted = route();
  if (!wanted) return mark(atRail ? '#/' : address(machine, current), true);
  atRail = wanted.machine === undefined;
  if (!atRail && wanted.machine !== machine) return choose(wanted.machine);
  if (!wanted.session) return showList();
  if (!sessions.has(wanted.session)) return showList(true);
  select(wanted.session);
}

// Another machine: this one's sessions, requests and stream are dropped, that one's read.
async function choose(name) {
  clearTimeout(retry);
  if (source) source.close();
  closeAsk();
  leave();
  sessions.clear();
  asked.clear();
  current = null;
  seq = 0;
  machine = name;
  base = baseOf(name);
  localStorage.setItem('machine', name);
  $('cwd').value = '';
  $('transcript').replaceChildren();
  let state;
  try {
    state = await api('state');
  } catch {
    return;
  }
  if (machine !== name) return;
  if (state.error) return unreachable(state.error.message);
  start(state);
}

function unreachable(message) {
  starting = false;
  pending = null;
  document.body.classList.add('in');
  machineState = null;
  $('login').hidden = true;
  $('home').hidden = !atRail;
  $('view').hidden = true;
  $('sessions').hidden = atRail;
  document.body.classList.toggle('at-rail', atRail);
  document.body.classList.toggle('machine', !atRail);
  machineError = message;
  if (!atRail) renderMachine();
  $('link').className = 'down';
  $('saved').replaceChildren();
  nextAsk();
  gatherSoon();
  const name = machine;
  clearTimeout(retry);
  retry = setTimeout(() => { if (machine === name) choose(name); }, 5000);
}

function start(state) {
  document.body.classList.add('in');
  $('login').hidden = true;
  $('title').textContent = $('title').dataset.machine = machine || state.machine;
  machineState = state;
  machineError = null;
  project = state.project;
  agentInfo = state.agent || null;
  homeDir = state.home || null;
  displayed(state.display);
  if (!$('cwd').value) $('cwd').value = localStorage.getItem(keyed('cwd')) || project;
  const open = new Set(state.sessions.map((s) => s.sessionId));
  for (const id of [...sessions.keys()]) if (!open.has(id)) sessions.delete(id);
  for (const s of state.sessions) {
    const known = session(s.sessionId);
    Object.assign(known, {cwd: s.cwd, place: s.place || null, pull: s.pull || null, title: s.title, running: s.running, question: s.question || null,
      watched: s.watched ?? null, watchEnded: s.watchEnded || null, handed: s.running ? null : s.endedAt || null,
      exited: !!s.exited, exitCode: s.exitCode ?? null, reopening: !!s.reopening, saved: !!s.saved, named: s.named ?? null});
  }
  const before = new Map(asked);
  asked.clear();
  for (const message of state.asked) {
    const key = JSON.stringify(message.id);
    asked.set(key, {...message, received: before.has(key) ? before.get(key).received : Date.now()});
  }
  seq = state.seq;
  connect();
  renderList();
  refreshSaved();
  const wanted = route();
  const id = wanted && wanted.machine === machine ? wanted.session : null;
  if (id && sessions.has(id)) select(id, true);
  else showList(true);
  nextAsk();
}

async function resync() {
  for (const s of sessions.values()) s.built = false;
  try {
    const state = await api('state');
    if (state.error) unreachable(state.error.message);
    else start(state);
  } catch {
    // Signed out: the login shows.
  }
}

function connect() {
  if (source) source.close();
  source = new EventSource(base + '/stream?since=' + seq);
  source.onopen = () => {
    $('link').className = 'up';
    renderRail();
  };
  source.onerror = () => {
    $('link').className = 'down';
    renderRail();
    // Refused rather than dropped (a relayed machine gone): EventSource does not try again.
    if (source.readyState === EventSource.CLOSED) {
      clearTimeout(retry);
      retry = setTimeout(resync, 3000);
    }
  };
  source.onmessage = (message) => {
    const event = JSON.parse(message.data);
    if (typeof event.at === 'number') event.at = localTime(machine, event.at);
    seq = event.seq;
    live(event);
  };
  source.addEventListener('reset', () => {
    source.close();
    resync();
  });
}

function session(id) {
  let s = sessions.get(id);
  if (!s) {
    s = {id, cwd: '', title: null, named: null, running: false, configOptions: [], built: false, loading: false,
      pending: [], lastSeq: 0, view: el('div'), items: new Map(), status: '', usage: '', commands: [],
      bash: false, question: null, tokens: null, rate: null, queue: el('div', 'queue'), prompts: new Map(),
      watched: null, watchEnded: null, handed: null, banner: null, filed: null};
    viewGrown.observe(s.view);
    keepingWords(s.view);
    sessions.set(id, s);
  }
  return s;
}
