'use strict';
// Everything the agent says is shown as text (textContent), never as HTML.

const $ = (id) => document.getElementById(id);
const META = 'io.github.leanandmean.scramjet';
const EXT = '_' + META + '/';
// ACP's "authentication required": the session's model needs a sign-in first.
const AUTH_REQUIRED = -32000;
const NOT_FOUND = -32002;
const sessions = new Map();
const asked = new Map();
let current = null;
let seq = 0;
let source = null;
let showing = null;
let askTimer = null;
let project = '';
// The agent's name and version, as it told the shown machine.
let agentInfo = null;
// The shown machine's display settings (`look`, `bottom`, `banner`, `hideThinkingBlock`,
// `copyMarkdown`, `markdown.toolDisplay`) as its agent last told them, and its home directory.
let display = null;
let homeDir = null;
// The machine shown: '' for this one, else a peer's name, whose API home relays under base.
let machine = '';
let base = '/api';
let peers = [];
let retry = null;
let authMethods = [];
// The sign-ins `New code` stopped to start again.
const renewing = new Set();
// Home's own name, which its address uses; and whether the rail's own address `#/` is the one shown.
let homeName = '';
let atRail = false;
// Why the shown machine is not reached, for its place's line.
let machineError = null;
let previous = null;
let machineState = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The full screen breaks a row only at spaces (`Wrap` in Scramjet's `text.rs`), where a browser
// breaks after a hyphen too: a word with one inside is kept whole in a `.word`, which the page's
// CSS moves to the next row when it does not fit. The text itself is unchanged.
const HYPHENATED = /\S*[-?\u2010-\u2014]\S+/g;

function keepWords(text) {
  const parent = text.parentElement;
  if (!parent || parent.closest('.word, textarea, input, [contenteditable]')) return;
  const matches = [...text.data.matchAll(HYPHENATED)];
  if (!matches.length) return;
  const parts = [];
  let at = 0;
  for (const match of matches) {
    if (match.index > at) parts.push(text.data.slice(at, match.index));
    const word = el('span', 'word', match[0]);
    word.style.setProperty('--n', [...match[0]].length);
    parts.push(word);
    at = match.index + match[0].length;
  }
  if (at < text.data.length) parts.push(text.data.slice(at));
  text.replaceWith(...parts);
}

// Whether this engine moves a `.word` too wide for the rest of its row to the next, as app.css's
// `::before` asks; Playwright's WebKit (17.4) gives that `::before` no room and breaks the word inside.
function wordsMove() {
  const probe = el('div', '', 'aaaa ');
  Object.assign(probe.style, {position: 'absolute', visibility: 'hidden', width: '8ch', whiteSpace: 'pre-wrap'});
  const word = el('span', 'word', 'bb-cc');
  word.style.setProperty('--n', 5);
  probe.append(word);
  document.body.append(probe);
  const range = document.createRange();
  range.selectNodeContents(word);
  const moved = range.getClientRects()[0].top > probe.getBoundingClientRect().top + 1;
  probe.remove();
  return moved;
}
if (!wordsMove()) document.documentElement.classList.add('loose-words');

// A word split across Markdown's inline elements (`**a**-b`, `` `x`-like ``) or a code line's
// colors (`x-$HOME`) is kept whole the same way, a `.word` around each of its pieces, the first
// sized for all of them.
const INLINE = new Set(['STRONG', 'EM', 'CODE', 'A', 'DEL']);

function flowOf(text) {
  let node = text.parentElement;
  while (node && (INLINE.has(node.tagName) || /\bsyntax-/.test(node.className))) node = node.parentElement;
  return node;
}

function joinWords(texts) {
  texts = texts.filter((text) => text.data && text.parentElement && !text.parentElement.closest('.word, textarea, input, [contenteditable]'));
  const joins = (k) => /\S$/.test(texts[k].data) && /^\S/.test(texts[k + 1].data) && flowOf(texts[k]) === flowOf(texts[k + 1]);
  const words = [];
  for (let k = 0; k + 1 < texts.length; k++) {
    if (!joins(k)) continue;
    const pieces = [[texts[k], /\S+$/.exec(texts[k].data).index, texts[k].data.length]];
    for (k++; ; k++) {
      const data = texts[k].data, space = data.search(/\s/);
      pieces.push([texts[k], 0, space < 0 ? data.length : space]);
      if (space >= 0 || k + 1 >= texts.length || !joins(k)) break;
    }
    k--;
    const whole = pieces.map(([text, from, to]) => text.data.slice(from, to)).join('');
    if (/[-?\u2010-\u2014]\S/.test(whole)) words.push({pieces, length: [...whole].length});
  }
  // From the end, so a text split keeps the offsets of the pieces before it.
  for (const {pieces, length} of words.reverse()) {
    pieces.reverse().forEach(([text, from, to], at) => {
      if (to < text.data.length) text.splitText(to);
      const piece = from > 0 ? text.splitText(from) : text;
      const word = el('span', at === pieces.length - 1 ? 'word leads' : 'word joined');
      if (at === pieces.length - 1) word.style.setProperty('--n', length);
      piece.replaceWith(word);
      word.append(piece);
    });
  }
}

function textsIn(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  return texts;
}

const wording = new MutationObserver((records) => {
  for (const record of records) {
    if (record.type === 'characterData') keepWords(record.target);
    // Together, as one `replaceChildren` adds a colored line's pieces side by side.
    const added = [...record.addedNodes].filter((node) => node.nodeType === Node.TEXT_NODE
      || node.nodeType === Node.ELEMENT_NODE && !node.classList.contains('word'));
    const texts = () => added.flatMap((node) => node.nodeType === Node.TEXT_NODE ? [node] : textsIn(node));
    joinWords(texts());
    texts().forEach(keepWords);
  }
});

function keepingWords(node) {
  wording.observe(node, {childList: true, subtree: true, characterData: true});
}

// A path starting with '/' is home's own; others are the shown machine's API.
async function api(path, body) {
  if (!path.startsWith('/')) path = base + '/' + path;
  const options = body === undefined ? {} : {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  };
  const sent = Date.now();
  const response = await fetch(path, options);
  if (response.status === 401 && path !== '/api/login') {
    showLogin();
    throw new Error('Signed out');
  }
  const received = Date.now();
  const result = await response.json();
  const state = /^(?:\/m\/([^/]+))?\/api\/state$/.exec(path);
  if (state && typeof result.now === 'number') clocked(state[1] ? decodeURIComponent(state[1]) : '', result, sent, received);
  return result;
}

// Each machine's clock less the browser's, from its state reads (the quickest of the last twelve,
// so a slow answer does not move it), so what a machine stamps is timed by the browser's clock.
const clocks = new Map();

function clocked(on, state, sent, received) {
  const reads = (clocks.get(on) || {reads: []}).reads.concat({rtt: received - sent, offset: state.now - (sent + received) / 2});
  const best = reads.slice(-12).reduce((a, b) => (b.rtt < a.rtt ? b : a));
  clocks.set(on, {reads: reads.slice(-12), offset: best.offset});
  for (const s of state.sessions || []) {
    for (const key of ['updated', 'endedAt']) if (typeof s[key] === 'number') s[key] = localTime(on, s[key]);
    if (s.activity) for (const key of ['since', 'until']) if (typeof s.activity[key] === 'number') s.activity[key] = localTime(on, s.activity[key]);
  }
}

function localTime(on, at) {
  return at - (clocks.has(on) ? clocks.get(on).offset : 0);
}

async function rpc(method, params, extra) {
  const reply = await api('rpc', {method, params, ...extra});
  if (reply.error) {
    const error = new Error(reply.error.message || JSON.stringify(reply.error));
    error.code = reply.error.code;
    throw error;
  }
  return reply.result;
}

function showLogin() {
  document.body.classList.remove('in');
  $('login').hidden = false;
  $('sessions').hidden = true;
  $('view').hidden = true;
  $('home').hidden = true;
  if (source) source.close();
  $('token').focus();
}

// The cookie is `HttpOnly`, so only home can clear it; other browsers keep theirs.
async function logout() {
  await api('/api/logout', {});
  showLogin();
}

for (const button of document.querySelectorAll('button.signout')) button.onclick = () => logout().catch(report);

async function login(token) {
  const reply = await api('/api/login', {token});
  if (reply.error) {
    $('login-error').textContent = reply.error.message;
    return false;
  }
  return true;
}

async function boot() {
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (token) {
    history.replaceState(null, '', location.pathname);
    await login(token);
  }
  let home;
  try {
    home = await api('/api/state');
  } catch {
    return;
  }
  peers = home.peers || [];
  homeName = home.machine;
  document.body.classList.toggle('many', peers.length > 0);
  let wanted = route();
  if (!wanted) {
    // No address: on a desktop the session shown last in this browser, else the rail's place.
    const last = localStorage.getItem('machine') || '';
    const on = peers.some((peer) => peer.name === last) ? last : '';
    const id = localStorage.getItem(on ? 'current@' + on : 'current');
    history.replaceState(null, '', id && window.innerWidth >= 900 ? address(on, id) : '#/');
    wanted = route();
  }
  atRail = wanted.machine === undefined;
  if (wanted.machine) choose(wanted.machine);
  else start(home);
}

function baseOf(name) {
  return name ? '/m/' + encodeURIComponent(name) + '/api' : '/api';
}

function keyed(key) {
  return machine ? key + '@' + machine : key;
}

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

// A context file as the full screen's banner names it: relative to the project when in it, else
// with `~` for the home directory.
function contextName(path, cwd) {
  const under = (root) => {
    if (!root) return null;
    const trimmed = root.replace(/[\\/]+$/, '');
    if (!path.startsWith(trimmed) || !/^[\\/]/.test(path.slice(trimmed.length))) return null;
    return path.slice(trimmed.length + 1);
  };
  const inProject = under(cwd);
  if (inProject) return inProject;
  const inHome = under(homeDir);
  return inHome === null ? path : '~' + path.slice(homeDir.replace(/[\\/]+$/, '').length);
}

// A path as the full screen's `shortened` shows it: `~` for the home directory.
function homeShortened(path) {
  const home = homeDir && homeDir.replace(/[\\/]+$/, '');
  return home && path.startsWith(home) && /^([\\/]|$)/.test(path.slice(home.length)) ? '~' + path.slice(home.length) : path;
}

// The model as the session's banner says it when it opens (`interactive.rs`'s `model_line`).
function openingModel(s) {
  const models = option(s, 'model');
  if (!models) return null;
  const levels = option(s, 'thought_level');
  const level = levels && choices(levels).length > 1 && levels.currentValue !== 'default' ? levels.currentValue : null;
  return modelText(models) + (level ? ' \u00B7 thinking ' + (level === 'none' ? 'off' : level) : '');
}

// A flowing list, as the full screen's banner breaks one between its names.
function flowList(names, separator) {
  const flow = el('div');
  flow.style.setProperty('--sep', separator.length + 'ch');
  names.forEach((name, i) => {
    const item = el('span', 'listed');
    if (i) item.append(el('span', 'separator', separator));
    item.append(name);
    flow.append(item);
  });
  return flow;
}

// Scramjet's logo (`banner.rs`'s `LOGO`), its red "RS" past the `t`'s foot on the last row.
const LOGO = [
  '                                        \u2584',
  ' \u2584\u2584\u2584\u2584\u2584\u2584  \u2584\u2584\u2584\u2584\u2584\u2596 \u2597\u2584\u2584\u2584\u2596\u2597\u2584\u2584\u2584\u2584\u2584\u2596  \u2584\u2584\u2584\u2584\u2584\u2584\u2584\u2596  \u2584  \u2584\u2584\u2584\u2584\u2584  \u2588\u2584\u2584\u2584\u2584\u2596',
  '\u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u2590\u258c      \u2588     \u2584\u2584\u2584\u2584\u2584\u2588 \u2590\u258c  \u2588   \u2588  \u2588 \u2590\u2599\u2584\u2584\u2584\u259f\u258c \u2588',
  '\u2584\u2584\u2584\u2584\u2584\u2584\u259b \u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u2588    \u259d\u2599\u2584\u2584\u2584\u2584\u259b \u2590\u258c  \u2588   \u2588  \u2588 \u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u259c\u2584\u2584\u2584\u2596',
  '                                    \u2584\u2584\u2584\u2584\u259b',
];

// The full screen's banner as the user's `banner` setting picks it (`banner.rs`), `header` when
// not told, as Scramjet's settings default it: `plain`'s two lines; `header`'s name and version,
// keys, context files, command sets, Claude Code's commands and skills; `card`'s box of the model,
// project, context files and what was loaded (but the agents, which `scramjet acp` does not count);
// `logo`'s logo with the version, model and project beside it, under it below 90 columns, the name
// alone for it below 57. The keys are the page's own. A watched session's context files are not told.
function renderBanner(s, watched) {
  if (!s.banner) return;
  if (watched !== undefined) s.banner.dataset.watched = watched ? 'yes' : '';
  if (s.openingModel === undefined && s.configOptions.length) s.openingModel = openingModel(s);
  const form = ['plain', 'card', 'logo'].includes(display && display.banner) ? display.banner : 'header';
  s.banner.dataset.form = form;
  const agentName = (agentInfo && agentInfo.name) || 'scramjet';
  const version = agentInfo && agentInfo.version ? 'v' + agentInfo.version : '';
  if (form === 'plain') {
    const first = [agentName, s.openingModel, s.cwd].filter(Boolean).join(' \u00B7 ');
    s.banner.replaceChildren(el('div', 'said', first + (s.file ? '\nsession ' + s.file : '')));
    return;
  }
  const name = el('div', 'named');
  name.append(el('b', 'name', agentName));
  if (version) name.append(' ', el('span', 'version', version));
  const rows = [];
  const sets = new Set();
  const skills = [];
  const claude = [];
  let commands = 0;
  for (const command of s.commands) {
    const [first, rest] = command.name.split(/:(.*)/s);
    if (rest === undefined) continue;
    if (first === 'skill') skills.push(rest);
    // Scramjet names Claude Code's own commands `claude:…`; its banner lists them apart.
    else if (first === 'claude') claude.push('/' + command.name);
    else sets.add(first);
    if (first !== 'skill') commands++;
  }
  const context = (s.contextFiles || []).map((path) => contextName(path, s.cwd));
  if (form === 'card') {
    const card = el('fieldset', 'card');
    const legend = el('legend');
    legend.append(el('b', 'name', agentName), ...(version ? [' ', el('span', 'version', version)] : []));
    card.append(legend);
    const count = (n, what) => n + ' ' + what + (n === 1 ? '' : 's');
    const loaded = [[sets.size, 'command set'], [commands, 'command'], [skills.length, 'skill']]
      .filter(([n]) => n > 0).map(([n, what]) => count(n, what));
    const fields = [['model', [s.openingModel], ''], ['project', [homeShortened(s.cwd)], ''],
      ['context', context, ', '], ['loaded', loaded, ' \u00B7 ']];
    for (const [label, values, separator] of fields) {
      if (!values.filter(Boolean).length) continue;
      const value = el('div', 'value');
      value.append(flowList(values, separator));
      card.append(el('span', 'label', label), value);
    }
    rows.push(card);
  } else if (form === 'logo') {
    const logo = el('div', 'logo');
    const art = el('div', 'art');
    LOGO.forEach((row, i) => {
      const line = el('div', null, row);
      if (i === LOGO.length - 1) line.append(' '.repeat(55 - row.length), el('b', 'mark', 'RS'));
      art.append(line);
    });
    const said = el('div', 'said');
    said.append(el('div', 'version', version), el('div', null, s.openingModel || ''), el('div', 'project', homeShortened(s.cwd)));
    logo.append(art, name, said);
    rows.push(logo);
  } else {
    rows.push(name);
  }
  if (!s.banner.dataset.watched) {
    const keys = el('div', 'keys');
    [['/', 'commands'], ['!', 'bash'], ['@', 'files']].forEach(([key, action], i) => {
      if (i) keys.append(' \u00B7 ');
      keys.append(el('span', 'key', key), ' ' + action);
    });
    rows.push(keys);
  }
  if (form === 'header') {
    for (const [heading, names] of [['Context', context], ['Command sets', [...sets]], ['Commands', claude], ['Skills', skills]]) {
      if (!names.length) continue;
      const list = el('div', 'list');
      list.append(flowList(names, ', '));
      rows.push(el('div', 'heading', '[' + heading + ']'), list);
    }
  }
  s.banner.replaceChildren(...rows);
}

// Said once in a session the agent held when it exited, after what its view had then.
function noticeExited(s) {
  if (s.exitNoticed) return;
  s.exitNoticed = true;
  const code = typeof s.exitCode === 'number' ? ' (exit ' + s.exitCode + ')' : '';
  const kept = s.saved ? 'this session is saved.' : 'nothing was sent in this session, so nothing of it was saved.';
  s.view.append(el('div', 'item notice error', 'The agent on ' + (machine || machineState.machine) + ' exited' + code + '; ' + kept));
}

function idOf(event) {
  return event.sessionId || (event.message && event.message.params && event.message.params.sessionId);
}

// An event as it arrives: what every view shares, then the session's own view.
function live(event) {
  const id = idOf(event);
  if (event.kind === 'exited') {
    asked.clear();
    closeAsk();
    for (const s of sessions.values()) {
      Object.assign(s, {running: false, bash: false, question: null, handed: null, activity: null,
        exited: true, exitCode: event.code ?? null, reopening: false});
      delete s.shellBlock;
      s.queue.replaceChildren();
      if (s.built) noticeExited(s);
    }
    renderList();
    if (sessions.has(current)) {
      renderControls();
      scrollDown();
    }
    refreshSaved();
    gatherSoon();
    return;
  }
  if (event.kind === 'signed_in' || event.kind === 'signed_out') {
    if (event.kind === 'signed_in') signedIn(event);
    if ($('providers').offsetParent) readProviders();
    return;
  }
  if (event.kind === 'answered') {
    forget(JSON.stringify(event.id));
    return;
  }
  if (event.kind === 'acp') {
    const message = event.message;
    if (message.id !== undefined && message.method) {
      asked.set(JSON.stringify(message.id), {...message, received: Date.now()});
      const asking = sessions.get(id);
      if (asking) {
        notify(asking, message.method === 'session/request_permission' ? 'Waiting for your approval' : 'Waiting for your answer');
      }
      nextAsk();
    } else if (message.method === '$/cancel_request') {
      forget(JSON.stringify(message.params.requestId));
    } else if (message.method === 'elicitation/complete') {
      for (const [key, request] of asked) {
        if (request.params.elicitationId === message.params.elicitationId) forget(key);
      }
    } else if (message.method === EXT + 'display') {
      displayed(message.params.display);
      return;
    } else if (message.method === EXT + 'session_changed') {
      renamed(id, message.params.newSessionId);
      const next = sessions.get(message.params.newSessionId);
      if (next) next.named = false;
      return;
    }
  }
  if (event.kind === 'reopen_failed') {
    const s = sessions.get(id);
    if (s) s.reopening = false;
    drawSoon(false);
    return;
  }
  if (event.kind === 'closed') {
    sessions.delete(id);
    drafts.delete(draftKey(id));
    if (current === id) showList(true);
    renderList();
    return;
  }
  if (!id) return;
  const s = session(id);
  if (event.kind === 'opened') {
    s.watched = event.watched ?? null;
    s.watchEnded = null;
    if (event.cwd) s.cwd = event.cwd;
    if (event.saved) s.saved = true;
    // Reopened by another page: its view starts again with the load, and says it reopens meanwhile
    // (at once: Firefox runs the load's events before the timer of a redraw).
    if (event.reopening) s.reopening = true;
    if ('named' in event) s.named = event.named ?? null;
    renderList();
    if (event.reopening && id === current) renderControls();
  }
  if (event.kind === 'named') s.named = event.named ?? null;
  if (event.kind === 'loaded') Object.assign(s, {exited: false, exitCode: null, reopening: false, exitNoticed: false});
  if (event.kind === 'acp' && event.message.method === EXT + 'watch_ended') s.watchEnded = event.message.params.message;
  track(s, event);
  if (event.kind === 'prompt' || event.kind === 'job') {
    s.saved = true;
    s.running = true;
    s.question = null;
    s.handed = null;
  }
  if (event.kind === 'acp' && event.message.method === EXT + 'question') s.question = event.message.params.question;
  if (event.kind === 'turn') {
    s.running = !!event.running;
    if (!s.running) {
      s.handed = event.at || Date.now();
      turnEnded(s, event);
    }
  }
  if (event.kind === 'acp' && event.message.method === EXT + 'user_command') {
    const p = event.message.params;
    s.bash = p.result === undefined;
    if (s.bash) s.handed = null;
    // As the full screen's: a `!` command typed while no turn ran waits for the user once it ends.
    if (p.result !== undefined && p.entryId === undefined && !s.running) s.handed = event.at || Date.now();
  }
  if (event.kind === 'acp' && event.message.params && event.message.params.update) {
    const update = event.message.params.update;
    if (update.sessionUpdate === 'session_info_update' && update.title) s.title = update.title;
  }
  if (s.loading) s.pending.push(event);
  else if (s.built) apply(s, event);
  drawSoon(false);
}

// The list and the shown session's controls drawn at most once a frame, however many events came:
// a reopened session's history arrives as thousands, and drawing the footer lays out the page.
// Whether to follow the conversation down is measured before the frame's first event adds to it.
const redraw = {pending: false, follow: null};

function drawSoon(measure) {
  if (measure && redraw.follow === null) redraw.follow = nearBottom();
  if (redraw.pending) return;
  redraw.pending = true;
  // A hidden tab runs no frames, and its title still counts what waits.
  requestAnimationFrame(draw);
  setTimeout(draw, 250);
}

function draw() {
  if (!redraw.pending) return;
  const follow = redraw.follow;
  redraw.pending = false;
  redraw.follow = null;
  renderList();
  renderControls();
  if (follow) scrollDown();
}

// Session `id` goes on as `next`: a fork, or a fresh session from a next step. Its answer or the
// stream's word of it, whichever comes first; the other finds nothing left to do.
function renamed(id, next) {
  const old = sessions.get(id);
  if (old && !sessions.has(next)) {
    sessions.delete(id);
    old.id = next;
    sessions.set(next, old);
    if (drafts.has(draftKey(id))) {
      drafts.set(draftKey(next), drafts.get(draftKey(id)));
      drafts.delete(draftKey(id));
    }
    if (current === id) {
      current = next;
      localStorage.setItem(keyed('current'), next);
      mark(address(machine, next), true);
    }
  }
  renderList();
}

function forget(key) {
  asked.delete(key);
  if (showing === key) closeAsk();
  nextAsk();
}

// An event into the session's own view, live or from its history.
function apply(s, event) {
  if (event.seq <= s.lastSeq) return;
  s.lastSeq = event.seq;
  if (s.id === current) drawSoon(true);
  if (event.kind === 'job' || event.kind === 'prompt') s.compacting = event.job === 'compact';
  switch (event.kind) {
    case 'opened':
      // As the full screen's after a fork or a move in the tree: the conversation alone, no banner.
      s.banner = event.replaced ? null : el('div', 'item banner');
      s.earlier = event.saved ? el('div', 'earlier-sessions') : null;
      s.view.replaceChildren(...[s.banner, s.earlier].filter(Boolean));
      s.openingModel = undefined;
      if (event.configOptions) s.configOptions = event.configOptions;
      if (event.path) s.file = event.path;
      if (Array.isArray(event.contextFiles)) s.contextFiles = event.contextFiles;
      renderBanner(s, event.watched);
      s.queue.replaceChildren();
      renderQueued(s);
      s.items.clear();
      s.prompts.clear();
      s.filed = null;
      s.replaying = !!event.saved;
      if (s.id === current && !s.loading) {
        readFiled(s);
        readEarlier(s);
      }
      break;
    case 'loaded':
      forgetReplies(s);
      settled(s);
      s.replaying = false;
      // Sent only once its context is known: until then the full screen's `?`, the window unsent.
      if (!s.usage) s.usage = {used: null, size: null, cost: 0};
      if (event.configOptions) s.configOptions = event.configOptions;
      if (event.path) s.file = event.path;
      if (Array.isArray(event.contextFiles)) s.contextFiles = event.contextFiles;
      renderBanner(s);
      break;
    case 'prompt': {
      begun(s);
      const node = el('div', 'item user', blocks(event.prompt));
      node.typed = (event.prompt || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
      s.view.append(node);
      if (event.promptId !== undefined) s.prompts.set(event.promptId, {node, prompt: event.prompt});
      break;
    }
    case 'turn': {
      const takenBack = (((event.result || {})._meta || {})[META] || {}).takenBack;
      // Taken back, the context is again what it was before the prompt.
      if (typeof takenBack === 'string' && s.usage) delete s.usage.unreported;
      settled(s);
      unqueued(s, event);
      forgetReplies(s);
      if (event.job === 'compact') {
        s.compacting = false;
        if (event.error && event.error.code === -32800) s.view.append(el('div', 'item notice', '(cancelled)'));
        else if (event.error) s.view.append(failure({...event.error, message: 'Error: ' + event.error.message}));
        else if (event.result && !event.result.compacted) {
          s.view.append(el('div', 'item notice', 'Nothing to compact: the conversation is all recent.'));
        }
      } else if (event.job === 'summarize' && event.error) {
        if (event.error.code === -32800) s.view.append(el('div', 'item notice', 'Branch summarization cancelled'));
        else s.view.append(failure({...event.error, message: 'Error: ' + event.error.message}));
      } else if (event.error) s.view.append(failure(turnFailure(event.error)));
      else if (typeof takenBack === 'string') takeBack(s, event.promptId, takenBack);
      else if (event.result && event.result.stopReason && event.result.stopReason !== 'end_turn') {
        s.view.append(el('div', 'item notice', 'Stopped: ' + event.result.stopReason));
      }
      break;
    }
    case 'acp':
      message(s, event.message, event.at);
      break;
  }
}

// A prompt sent during a turn is held out of the conversation until the agent takes it
// (`queued`, then a `user_message_chunk` naming it in `promptIds`), listed under the status line.
function queued(s, p) {
  const sent = s.prompts.get(p.promptId);
  if (!sent) return;
  sent.node.classList.add('queued');
  sent.node.queue = p.queue;
  s.queue.append(sent.node);
  renderQueued(s);
}

// As the full screen's rows under its status line: steering first, each on one row, cut at its
// end. Its `Alt+Up to edit all queued messages` is left out: no call takes them back.
function renderQueued(s) {
  if (s.id !== current) return;
  const nodes = [...s.queue.children];
  const kinds = [['Steering', nodes.filter((node) => node.queue !== 'followUp')],
    ['Follow-up', nodes.filter((node) => node.queue === 'followUp')]];
  const rows = kinds.flatMap(([kind, list]) => list.map((node) =>
    el('div', '', kind + ': ' + (node.typed ?? node.textContent).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim())));
  $('queued').replaceChildren(...rows);
  $('queued').hidden = !rows.length || s.watched !== null || !!s.exited;
}

// The queued prompts `ids` that the agent took: moved into the conversation, where they went in.
function taken(s, ids) {
  let any = false;
  for (const id of ids || []) {
    const sent = s.prompts.get(id);
    if (!sent || !sent.node.classList.contains('queued')) continue;
    sent.node.classList.remove('queued');
    s.view.append(sent.node);
    any = true;
  }
  if (any) renderQueued(s);
  return any;
}

// A prompt's turn ended before the agent took it (the turn was stopped): back in the box.
function unqueued(s, event) {
  const sent = s.prompts.get(event.promptId);
  if (!sent || !sent.node.classList.contains('queued')) return;
  sent.node.remove();
  renderQueued(s);
  s.view.append(el('div', 'item notice', 'Not sent: the turn stopped before the agent took it.'));
  // Live only: a page replaying the history leaves the box as it is.
  if (!s.loading) putBack(s.id, blocks((sent.prompt || []).filter((block) => block.type === 'text')));
}

// Cancelled before any reply, the prompt leaves the conversation and goes before the box's text,
// as the full screen's (Scramjet 2.452.0).
function takeBack(s, promptId, text) {
  const sent = s.prompts.get(promptId);
  if (sent && sent.node.parentNode === s.view) {
    while (sent.node.nextSibling) sent.node.nextSibling.remove();
    sent.node.remove();
    for (const [key, node] of s.items) if (!s.view.contains(node)) s.items.delete(key);
  }
  s.prompts.delete(promptId);
  if (s.loading) return;
  const before = (draft) => [text, draft].filter((part) => part.trim()).join('\n\n');
  if (s.id === current) {
    if ($('prompt').value.trim()) putPrompt(text + '\n\n', 0, 0);
    else putPrompt(text);
    return;
  }
  const draft = drafts.get(draftKey(s.id)) || {text: '', images: []};
  drafts.set(draftKey(s.id), {...draft, text: before(draft.text)});
}

function message(s, m, at) {
  if (m.method === 'session/update') return update(s, m.params.update, at);
  if (m.method === EXT + 'queued') return queued(s, m.params);
  if (m.method === EXT + 'user_command') {
    const p = m.params;
    begun(s);
    // A replayed one comes once, with its result.
    if (p.result === undefined || p.entryId !== undefined || !s.shellBlock) {
      // As the full screen's block: between rules, in the `!` color or dim for `!!`.
      const node = el('div', 'item shell' + (p.include ? '' : ' excluded'));
      node.typed = (p.include ? '!' : '!!') + p.command;
      if (!p.include) node.title = 'Not sent to the model (!!)';
      node.append(el('div', 'command', p.command.split('\n').map((line) => '$ ' + line).join('\n')));
      s.view.append(node);
      s.shellBlock = node;
      if (p.result === undefined) return;
    }
    const node = s.shellBlock;
    delete s.shellBlock;
    if (!s.running) settled(s);
    const r = p.result;
    const [ended, how] = r.cancelled ? ['(cancelled)', 'cancelled'] : r.error ? ['(' + r.error + ')', 'failed']
      : r.exitCode ? ['(exit ' + r.exitCode + ')', 'failed'] : [];
    const output = el('pre', 'output');
    node.append(output);
    commandOutput(node, output, (r.output || '').replace(/\n+$/, ''), ended && el('span', 'ended ' + how, ended));
  }
  if (m.method === EXT + 'status' && m.params.state === 'retrying' && s.retried && m.params.delayMs) {
    // `retrying`'s rounding: up under a second, else to the nearest.
    const delay = m.params.delayMs / 1000;
    s.retried.retry(delay < 1 ? Math.ceil(delay) : Math.round(delay));
    s.retried = null;
  }
  if (m.method === EXT + 'context_files' && Array.isArray(m.params.contextFiles)) {
    s.contextFiles = m.params.contextFiles;
    renderBanner(s);
  }
  if (m.method === EXT + 'watch_ended') {
    s.view.append(el('div', 'item notice', 'No longer followed: ' + m.params.message + '.'));
  }
}

function blocks(prompt) {
  return (prompt || []).map((block) => block.type === 'text' ? block.text : '[' + block.type + ']').join('\n');
}

// `scramjet acp` may reuse the last reply's id for what a turn asks before its first request.
function forgetReplies(s) {
  for (const key of s.items.keys()) if (key[0] === 'a' || key[0] === 't') s.items.delete(key);
}

function item(s, key, make) {
  let node = s.items.get(key);
  if (!node) {
    node = make();
    s.items.set(key, node);
    s.view.append(node);
  }
  return node;
}

function chunkText(content) {
  if (!content) return '';
  return content.type === 'text' ? content.text : '[' + content.type + ']';
}

// Scramjet's context is 0 only for an empty conversation, unknown until a reply reports it, and
// `scramjet acp` sends nothing meanwhile. The full screen reads it as a turn or `!` command starts
// and ends, so its 0 stays while the first one runs and is `?` once it ends unreported.
function begun(s) {
  if (s.usage && s.usage.used === 0) s.usage.unreported = true;
}

function settled(s) {
  if (s.usage && s.usage.unreported) s.usage.used = null;
}

function update(s, u, at) {
  switch (u.sessionUpdate) {
    case 'user_message_chunk': {
      // What a command, a skill or an attachment sent in place of what was typed: folded.
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      if (meta.promptIds && taken(s, meta.promptIds)) break;
      begun(s);
      if (meta.expands === undefined) {
        item(s, 'u' + u.messageId, () => el('div', 'item user')).append(chunkText(u.content));
        break;
      }
      const node = item(s, 'u' + u.messageId, () => {
        const box = el('div', 'item sent');
        const top = el('div', 'top');
        top.append(el('span', 'label'));
        box.append(top, el('div', 'heading'), el('div', 'md'));
        box.raw = '';
        return box;
      });
      node.raw += chunkText(u.content);
      sentView(node);
      break;
    }
    case 'agent_message_chunk': {
      if (askedInCard(s, chunkText(u.content))) break;
      const text = chunkText(u.content);
      if (s.replaying && !s.items.has('a' + u.messageId) && text.startsWith(REPLAYED_FAILURE)) {
        s.view.append(failure({message: 'Error: ' + text.slice(REPLAYED_FAILURE.length)}));
        break;
      }
      const node = item(s, 'a' + u.messageId, () => Object.assign(el('div', 'item agent md'), {raw: ''}));
      node.raw += chunkText(u.content);
      later(node);
      break;
    }
    case 'agent_thought_chunk': {
      const node = item(s, 't' + u.messageId, () => Object.assign(el('div', 'item thought md'), {raw: ''}));
      node.raw += chunkText(u.content);
      later(node);
      break;
    }
    case 'tool_call':
      tool(s, u, at);
      break;
    case 'tool_call_update':
      tool(s, u, at);
      break;
    case 'compaction_update': {
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      // The full screen frames only a compaction or branch summary made: one failed or cancelled
      // is a line, the turn's own for `/compact` and a `/tree` move.
      if (u.status === 'failed' || u.status === 'cancelled') {
        const shown = s.items.get('k' + u.compactionId);
        if (shown) shown.remove();
        s.items.delete('k' + u.compactionId);
        if (!meta.branch && u.status === 'failed' && !s.compacting) {
          s.view.append(el('div', 'item notice error', 'Error: automatic compaction failed: ' + (u.error || 'unknown error')));
        }
        break;
      }
      // One running is the status line's alone, as there.
      if (u.status === 'in_progress') break;
      // As the full screen shows one: its label and heading, then the summary's first lines.
      const node = item(s, 'k' + u.compactionId, () => {
        // Its label on the frame's top rule, as the tinted look titles a message of the harness's own.
        const box = el('div', 'item compaction');
        const top = el('div', 'top');
        top.append(el('span', 'label'));
        box.append(top, el('div', 'heading'), el('div', 'md'));
        return box;
      });
      // As the full screen: a compaction made in its sight says the size before, what it kept and
      // why it ran unasked; one replayed from the session's file (an `entryId`) only that it is there.
      const live = meta.entryId === undefined && typeof meta.tokensBefore === 'number';
      const made = 'The context was about ' + tokens(meta.tokensBefore) + ' tokens' +
        (typeof meta.keptItems === 'number' ? '; kept the last ' + meta.keptItems + ' items' : '');
      const words = meta.branch
        ? {completed: 'The branch this conversation came back from is summarized'}
        : {completed: live ? made : 'The earlier conversation is summarized'};
      node.firstChild.firstChild.textContent = meta.branch ? 'branch' : 'compaction';
      const heading = [(words[u.status] || u.status) + (u.error ? ': ' + u.error : '')];
      if (live && !meta.branch && typeof meta.reason === 'string') heading.push(el('div', 'why', meta.reason));
      node.children[1].replaceChildren(...heading);
      if (Array.isArray(u.summary)) summaryView(node, u.summary.map(chunkText).join('\n'));
      // The full screen's footer does not know the context's size again until the next reply.
      if (u.status === 'completed' && typeof meta.tokensBefore === 'number' && s.usage) s.usage.used = null;
      break;
    }
    case 'notice': {
      const node = el('div', 'item notice ' + (u.severity || ''), u.title || '');
      // A next step's record comes as any message does; the full screen mutes it at the first column.
      if (u.severity === 'info' && /^(Next step \(from [^\n]*\)|Agent-suggested next step):\n/.test(u.title || '')) {
        node.classList.add('record');
        markdown.hang(node, (line) => outputIndent(line, Infinity));
      }
      // As the full screen's: the error, then the attempt and its wait, timed by the status after it.
      const retry = /^Retrying \((\d+\/\d+)\) in (\d+) s: ([\s\S]*)$/.exec(u.title || '');
      if (retry) {
        node.retry = (seconds) => { node.textContent = retry[3] + '\nRetrying (' + retry[1] + ') in ' + seconds + 's (Esc to cancel)'; };
        node.retry(retry[2]);
        s.retried = node;
      }
      s.view.append(node);
      break;
    }
    case 'usage_update': {
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      s.usage = {used: u.used, size: u.size, cost: u.cost && typeof u.cost.amount === 'number' ? u.cost.amount : 0,
        unpriced: meta.unpriced === true};
      if (meta.tokens) s.tokens = meta.tokens;
      s.rate = meta.outputRate || null;
      break;
    }
    case 'config_option_update':
      s.configOptions = u.configOptions || s.configOptions;
      break;
    case 'available_commands_update':
      s.commands = u.availableCommands || [];
      renderBanner(s);
      break;
    case 'session_info_update':
      if (u.title) s.title = u.title;
      break;
  }
}

// Messages re-rendered at most once a frame, however many chunks came: a reopened session's
// history arrives as thousands.
const dirty = new Set();

function later(node) {
  if (!dirty.size) requestAnimationFrame(renderDirty);
  dirty.add(node);
}

function renderDirty() {
  const follow = nearBottom();
  for (const node of dirty) {
    const made = markdown.render(node.raw);
    // What a selection copies is aligned with the markdown shown, not with chunks come since.
    node.source = {text: node.raw, spans: made.spans};
    node.replaceChildren(made);
    if (node.classList.contains('agent')) copyButtons(node);
    colorBlocks(node);
  }
  dirty.clear();
  if (follow) scrollDown();
}

// Code colored by home's highlighter, as the full screen colors it, once its block is closed:
// a block still streaming changes at every chunk. Runs come as text, each class from a fixed set.
const colored = new Map();
let colorFailed = false;

function colorBlocks(node) {
  for (const code of node.querySelectorAll('pre:not(.open) > code[data-info]')) colorCode(code, code.dataset.info, '');
}

async function colorCode(code, info, path) {
  const text = code.textContent;
  const key = JSON.stringify([info, path, text]);
  if (!colored.has(key)) {
    if (colored.size >= 500) colored.clear();
    colored.set(key, api('/api/highlight', {info, path, code: text}).then((reply) => reply.spans, (error) => {
      colored.delete(key);
      throw error;
    }));
  }
  let spans;
  try {
    spans = await colored.get(key);
    colorFailed = false;
  } catch (error) {
    // Once, not for every block of every frame, until one is colored again.
    if (!colorFailed) report(error);
    colorFailed = true;
    return;
  }
  if (!spans || !code.isConnected || code.textContent !== text) return;
  const lined = code.querySelector(':scope > .line');
  code.replaceChildren(...spans.map(([kind, run]) => SYNTAX.has(kind) ? el('span', 'syntax-' + kind, run) : run));
  if (lined) markdown.hang(code, code.indent);
}

const SYNTAX = new Set(['comment', 'string', 'number', 'keyword', 'function', 'type', 'variable', 'inserted', 'deleted']);

// A Copy button under each of the agent's messages (its Markdown) and on each code block.
function copyButtons(node) {
  for (const pre of node.querySelectorAll('pre')) {
    const block = el('div', pre.classList.contains('joined') ? 'code-block joined' : 'code-block');
    pre.classList.remove('joined');
    pre.replaceWith(block);
    block.append(pre, copyButton(pre.querySelector('code').textContent));
  }
  node.append(copyButton(node.raw));
}

function copyButton(text) {
  // Labelled by CSS, so that the label is in neither the message's text nor a selection of it.
  const button = el('button', 'small copy');
  button.type = 'button';
  button.dataset.label = 'Copy';
  button.ariaLabel = 'Copy';
  button.onclick = async () => {
    try {
      await copyText(text);
      button.dataset.label = 'Copied';
      setTimeout(() => { button.dataset.label = 'Copy'; }, 1500);
    } catch (error) {
      report(error);
    }
  };
  return button;
}

async function copyText(text) {
  if (!navigator.clipboard) throw new Error('The browser copies only from an https:// or 127.0.0.1 address.');
  await navigator.clipboard.writeText(text);
}

function tool(s, u, at) {
  const node = item(s, 'c' + u.toolCallId, () => {
    // Open, as the full screen shows every call's output under its heading.
    const details = el('details', 'item tool');
    details.open = true;
    const summary = el('summary');
    summary.append(el('span', 'tool-name'), el('span', 'name'), el('span', 'state'), el('span', 'took'), el('span', 'rest'));
    // The title already names what most calls do: their whole input waits behind its own toggle.
    const input = el('details', 'input-box');
    input.append(el('summary', '', 'Input'), el('pre', 'input'));
    input.hidden = true;
    const children = el('div', 'children');
    children.hidden = true;
    details.append(summary, input, el('pre', 'output'), children);
    return details;
  });
  const [toolName, name, state] = node.firstChild.children;
  const [input, output, children] = ['.input-box', 'pre.output', '.children'].map((part) => node.querySelector(':scope > ' + part));
  if (u.name) {
    toolName.textContent = u.name;
    node.firstChild.style.setProperty('--name', [...u.name].length + 'ch');
  }
  if (u.kind) node.dataset.kind = u.kind;
  // `scramjet acp` titles a call with no summary by its tool's name, which the heading shows already.
  if (u.title) titleView(name, toolName.textContent, u.title === toolName.textContent ? '' : u.title);
  if (u.status) {
    node.classList.remove('pending', 'in_progress', 'completed', 'failed');
    node.classList.add(u.status);
    markState(state, CALL_STATES[u.status] || ['', u.status]);
    // A replayed call as its session saved its run; a live one by when its server relayed the updates.
    const ran = ((u._meta || {})[META] || {}).ran;
    if (ran && typeof ran.durationMs === 'number') {
      node.started = Date.parse(ran.startedAt);
      node.took = ran.durationMs;
    } else if (typeof at === 'number') {
      if (u.status === 'in_progress' && node.started === undefined) node.started = at;
      if ((u.status === 'completed' || u.status === 'failed') && node.started !== undefined) node.took = at - node.started;
    }
    tookView(node);
  }
  if (u.rawInput !== undefined) {
    node.rawInput = u.rawInput;
    input.lastChild.textContent = JSON.stringify(u.rawInput, null, 2);
    input.hidden = false;
  }
  const delegated = (((u._meta || {})[META] || {}).children) || {};
  if (Array.isArray(delegated.runs)) {
    subagents(node, children, delegated);
    children.hidden = false;
    output.hidden = true;
  } else if (Array.isArray(u.content) && children.hidden) {
    showOutput(node, output, u.content);
  }
}

// The full screen's time at a shell call's heading's right, from a second on: whole seconds
// while it runs, tenths once done.
function tookView(node) {
  const took = node.firstChild.querySelector('.took');
  if (!['bash', 'powershell', 'cmd'].includes(node.firstChild.firstChild.textContent) || node.started === undefined) {
    took.textContent = '';
    return;
  }
  const running = node.classList.contains('in_progress') && node.took === undefined;
  const ms = running ? Date.now() - node.started : node.took;
  took.textContent = ms === undefined || ms < 1000 ? '' : running ? Math.floor(ms / 1000) + 's' : (ms / 1000).toFixed(1) + 's';
  // Its gap and its rule's 2ch with it, which the title leaves room for.
  node.firstChild.style.setProperty('--took', took.textContent ? took.textContent.length + 3 + 'ch' : '0ch');
}

// As the full screen's heading: a file tool's path in the accent, a read's lines after it apart.
function titleView(node, tool, title) {
  let [before, path, lines] = ['', title, ''];
  if (tool === 'grep' || tool === 'find') {
    const cut = title.lastIndexOf(' in ');
    [before, path] = cut < 0 ? [title, ''] : [title.slice(0, cut + 4), title.slice(cut + 4)];
  } else if (tool === 'read') {
    const range = /:\d+(-\d+)?$/.exec(title);
    if (range) [path, lines] = [title.slice(0, range.index), range[0]];
  } else if (!['edit', 'write', 'ls'].includes(tool)) {
    [before, path] = [title, ''];
  }
  // As the full screen's, the rule follows a title's first line; its later lines go on below.
  const cut = before.indexOf('\n');
  restView(node.parentNode.querySelector('.rest'), cut < 0 ? '' : before.slice(cut + 1));
  if (cut >= 0) before = before.slice(0, cut);
  const words = el('span', 'words');
  words.append(...(before ? [before] : []), ...(path ? [el('span', 'path', path)] : []), ...(lines ? [el('span', 'range', lines)] : []));
  node.replaceChildren(...(words.childNodes.length ? [words] : []));
}

// A title's later lines, each wrapped as the full screen's `Wrap` at the room they have.
function restView(rest, text) {
  if (text && !rest.watched) {
    rest.watched = true;
    titleColumns.observe(rest);
  }
  rest.text = text;
  rest.textContent = text;
  if (text) markdown.hang(rest, (line) => outputIndent(line, rest.columns || Infinity));
}

const titleColumns = new ResizeObserver((entries) => {
  for (const {target, contentRect} of entries) {
    const columns = Math.floor(contentRect.width / cellWidth(target));
    if (columns > 0 && columns !== target.columns) {
      target.columns = columns;
      restView(target, target.text);
    }
  }
});

// The full screen's glyphs for how a call and a subagent go; the word stays the accessible name.
const CALL_STATES = {pending: ['\u25cb', 'waiting'], in_progress: ['\u25cb', 'running'],
  completed: ['\u2713', 'done'], failed: ['\u2717', 'failed']};
const CHILD_STATES = {in_progress: ['\u23f3', 'running'], completed: ['\u2713', 'done'], failed: ['\u2717', 'failed']};

function markState(node, [glyph, word]) {
  node.textContent = glyph || word;
  node.title = word;
  node.setAttribute('aria-label', word);
}

const QUESTION = 'get_scramjet_user_input';

// As the full screen: what a call asks (a question's message, or what an approval or a choice
// shows first), which `scramjet acp` sends as a reply just after its call, under the call's heading.
// A saved session replays only a question's; live, nothing else replies while a call is unfinished.
function askedInCard(s, text) {
  const card = s.view.lastElementChild;
  if (!card || !card.matches('.item.tool') || card.asked !== undefined) return false;
  if (card.firstChild.firstChild.textContent === QUESTION) {
    if (text !== (card.rawInput || {}).message) return false;
  } else if (s.replaying || s.watched || card.matches('.completed, .failed')) {
    return false;
  }
  const message = text;
  const shown = Object.assign(el('div', 'asked md'), {raw: message});
  card.asked = message;
  card.insertBefore(shown, card.querySelector(':scope > pre.output'));
  later(shown);
  return true;
}

// Scramjet's `question::shown`: what an answered question's card says, from its input and result.
function answered(input, output) {
  let answer;
  try {
    answer = JSON.parse(output);
  } catch {
    return null;
  }
  if (!answer || typeof answer !== 'object' || typeof input.message !== 'string' || !input.message.trim()) return null;
  const options = input.type === 'select' && Array.isArray(input.options) ? input.options : [];
  const option = (o) => o.description ? o.label + ' \u2014 ' + o.description : o.label;
  if (!['select', 'confirm', 'freetext'].includes(input.type) || input.type === 'select' && !options.length) return null;
  if ('parked' in answer) return answer.parked === true ? 'Waiting for your reply' : 'Reply at the prompt';
  if (input.type === 'freetext') return null;
  if (answer.cancelled === true && input.type === 'select') {
    return ['Options:', ...options.map((o) => '- ' + option(o)), 'Cancelled'].join('\n');
  }
  if (answer.cancelled === true) return 'Cancelled';
  if (typeof answer.typed === 'string') {
    return [...options.map((o) => '  ' + option(o)), 'Answer: ' + answer.typed].join('\n');
  }
  if (input.type === 'confirm') return typeof answer.confirmed === 'boolean' ? 'Answer: ' + (answer.confirmed ? 'Yes' : 'No') : null;
  if (typeof answer.selected !== 'string') return null;
  return options.map((o) => (o.value === answer.selected ? '\u2192 ' : '  ') + option(o)).join('\n');
}

// As many lines as the full screen shows of a result before Ctrl+O: a command's last, others' first.
const PREVIEW = {read: 10, write: 10, grep: 15, find: 20, ls: 20, summary: 10};
// The full screen's Ctrl+O: every preview shown whole, until pressed again.
let wholeOutput = false;

function showOutput(node, output, content) {
  node.redraw = () => showOutput(node, output, content);
  const answer = node.firstChild.firstChild.textContent === QUESTION && node.rawInput
    && answered(node.rawInput, content.map((part) => part.type === 'content' ? chunkText(part.content) : '').join(''));
  output.classList.toggle('answer', !!answer);
  if (answer) {
    output.replaceChildren(answer);
    return;
  }
  const tool = node.firstChild.firstChild.textContent;
  const payload = PUBLICATIONS[tool] && /\b(completed|failed)\b/.test(node.className) && publication(tool, node.rawInput);
  if (payload) {
    publicationView(node, output, content, tool, payload);
    return;
  }
  const file = fileText(node, content);
  const source = display && display.markdown && display.markdown.toolDisplay === 'source';
  if (file && file.read && !source && MARKDOWN_FILE.test(file.path)) {
    documentView(node, output, file);
    return;
  }
  const shell = node.dataset.kind === 'execute';
  let nodes = file ? [file.text] : toolContent(content, node.columns);
  const diffs = nodes.filter((part) => part instanceof Element && part.classList.contains('diff'));
  const show = (lines) => file ? fileView(file, lines) : [lines.join('\n')];
  let text = nodes.every((part) => typeof part === 'string') && nodes.join('').replace(/\n+$/, '');
  if (shell && text) nodes = [text = shellShown(text, node.classList.contains('failed'))];
  const lines = text ? text.split('\n') : [];
  node.hangs = !!diffs.length || lines.some((line) => outputIndent(line, Infinity).indent > 0);
  if ((lines.length || diffs.length) && !node.measured) {
    node.measured = true;
    outputColumns.observe(node.firstChild);
  }
  const most = shell ? 5 : PUBLICATIONS[tool] ? Infinity : PREVIEW[tool] || 6;
  const last = shell && lastRows(lines, most, node.columns);
  const whole = () => output.replaceChildren(...(text ? hung(show(lines), node.columns) : nodes));
  const cut = !node.dataset.whole && !wholeOutput && cutDiff(diffs);
  if (cut) {
    const note = el('button', 'link more', '\u2026 (' + cut.more + ' more lines, ' + cut.total + ' total, show all)');
    note.type = 'button';
    note.title = 'Ctrl+O shows every output whole';
    note.onclick = () => {
      node.dataset.whole = '1';
      showOutput(node, output, content);
    };
    const noted = el('div', 'same');
    noted.append(note);
    cut.view.append(noted);
    output.replaceChildren(...nodes.slice(0, nodes.indexOf(cut.view) + 1));
    return;
  }
  if (node.dataset.whole || wholeOutput || (shell ? !last.more : lines.length <= most)) {
    whole();
    return;
  }
  const more = shell ? last.more : lines.length - most;
  const kept = shell ? last.kept : lines.slice(0, most);
  const note = el('button', 'link more', shell ? '\u2026 (' + more + ' earlier lines, show all)'
    : '\u2026 (' + more + ' more lines, ' + lines.length + ' total, show all)');
  note.type = 'button';
  note.title = 'Ctrl+O shows every output whole';
  note.onclick = () => {
    node.dataset.whole = '1';
    whole();
  };
  const noted = el('span', 'line');
  noted.append(note, shell ? '\n' : '');
  output.replaceChildren(...(shell ? [noted, ...hung(show(kept), node.columns)] : [...hung(show(kept), node.columns), noted]));
}

// An output's lines each in its own element, its later rows under where the full screen's start.
function hung(parts, columns) {
  const indent = (line) => outputIndent(line, columns || Infinity);
  const out = [];
  for (const part of parts) {
    if (typeof part === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += part;
    else out.push(part);
  }
  return out.map((part) => {
    const lines = typeof part === 'string' ? el('span', '', part) : part;
    lines.classList.add('hung');
    lines.indent = indent;
    markdown.hang(lines, indent);
    return lines;
  });
}

// Where the full screen's `Wrap` starts a line's later rows (`indent`), and the quote borders
// (`│`, each a word of its own ending in the first half of `width`) they start with (`lead`, as
// written): under the line's indentation, a list item's text or a task's box, if that is within
// the first half; else just after the borders.
function outputIndent(line, width) {
  const text = line.replace(/\t/g, '    ');
  let lead = '';
  for (const [border] of text.matchAll(/ *\u2502(?= |$)/gy)) {
    if (!(lead.length + border.length < width / 2)) break;
    lead += border;
  }
  const [, spaces, first, gap, second, gap2, third] = /^( *)(\S*)(?:( +)(\S+))?(?:( +)(\S+))?/
    .exec(text.slice(lead.length));
  const marker = /^([-*+\u2022\u25cf]|\d+[.)])$/.test(first);
  let indent = lead.length + spaces.length + (marker ? [...first].reduce((sum, c) => sum + cells(c), 0) + 1 : 0);
  if (!(indent < width / 2)) return {indent: lead ? lead.length + 1 : 0, lead};
  if (marker && gap === ' ' && indent + 4 < width / 2
    && (second === '[x]' || (second === '[' && gap2 === ' ' && third === ']'))) indent += 4;
  return {indent, lead};
}

// The columns a call's output has as laid out, for a preview's rows and where wrapped rows start:
// its heading's, but the output's margins (1ch a side). The heading is watched, as the output's
// height changes with it.
const outputColumns = new ResizeObserver((entries) => {
  const changed = [];
  for (const {target, contentRect} of entries) {
    const node = target.parentNode;
    const columns = Math.floor(contentRect.width / cellWidth(target)) - 2;
    if (columns > 0 && columns !== node.columns) changed.push([node, columns]);
  }
  for (const [node, columns] of changed) {
    node.columns = columns;
    if (node.redraw && (node.dataset.kind === 'execute' || node.hangs)) node.redraw();
  }
});

const cellWidths = new Map();
function cellWidth(node) {
  const font = getComputedStyle(node).font;
  if (!cellWidths.has(font)) {
    const context = document.createElement('canvas').getContext('2d');
    context.font = font;
    cellWidths.set(font, context.measureText('0'.repeat(100)).width / 100);
  }
  return cellWidths.get(font);
}

// As the full screen's `preview_shown` keeps a command's last `rows` rows at `columns` (unknown:
// a line a row): the whole lines that fit in them, or the last rows of one that does not.
function lastRows(lines, rows, columns) {
  let kept = [];
  let used = 0;
  let from = lines.length;
  for (const line of lines.slice(Math.max(0, lines.length - rows)).reverse()) {
    const wrapped = wrapRows(line, columns);
    if (used + wrapped.length > rows) {
      if (!kept.length) {
        kept = wrapped.slice(wrapped.length - rows);
        from -= 1;
      }
      break;
    }
    kept.unshift(line);
    used += wrapped.length;
    from -= 1;
  }
  return {kept, more: from};
}

// One line's rows as Scramjet's `Wrap` breaks it at `width` columns: between words, a word wider
// than a row cut at the edge, later rows under the line's indentation or a list item's text when
// that is within the first half.
function wrapRows(line, width) {
  if (!(width > 0) || !isFinite(width)) return [line];
  const rows = [];
  let row = '';
  let column = 0;
  const {indent, lead} = outputIndent(line, width);
  const breakRow = () => {
    rows.push(row);
    row = lead + ' '.repeat(indent - lead.length);
    column = indent;
  };
  const parts = line.replace(/\t/g, '    ').split(/( +)/);
  for (let i = 0; i < parts.length; i += 2) {
    const spaces = i ? parts[i - 1].length : 0;
    const word = parts[i];
    if (!word) continue;
    const wide = [...word].reduce((sum, c) => sum + cells(c), 0);
    if (column > indent && column + spaces + wide > width) breakRow();
    else {
      row += ' '.repeat(spaces);
      column += spaces;
    }
    for (const c of word) {
      if (column > indent && column + cells(c) > width) breakRow();
      row += c;
      column += cells(c);
    }
  }
  rows.push(row);
  return rows;
}

function cells(c) {
  const code = c.codePointAt(0);
  if (/[\u0300-\u036f\u200b-\u200f\ufe00-\ufe0f]/.test(c)) return 0;
  return (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3)
    || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) || (code >= 0x20000 && code <= 0x3fffd) ? 2 : 1;
}

// A command's output as the full screen's `bash_shown`: no blank lines at its start or end, and a
// failure's ending on the line after the output rather than after a blank one.
function shellShown(text, failed) {
  const end = text.trimEnd();
  const lead = end.length - end.trimStart().length;
  const trimmed = end.slice(end.slice(0, lead).lastIndexOf('\n') + 1);
  const at = trimmed.lastIndexOf('\n\n');
  return failed && at >= 0 ? trimmed.slice(0, at) + '\n' + trimmed.slice(at + 2) : trimmed;
}

// A `!` command's output as the full screen's block shows it before Ctrl+O: its last lines, each
// cut at the edge with `…`; whole, wrapped under their indentation.
const COMMAND_LINES = 20;

function commandOutput(node, output, text, ended) {
  node.redraw = () => commandOutput(node, output, text, ended);
  const lines = text ? text.replace(/\t/g, '    ').split('\n') : [];
  const whole = node.dataset.whole || wholeOutput;
  node.hangs = whole && lines.some((line) => outputIndent(line, Infinity).indent > 0);
  if (node.hangs && !node.measured) {
    node.measured = true;
    outputColumns.observe(node.firstChild);
  }
  const more = whole ? 0 : Math.max(0, lines.length - COMMAND_LINES);
  const status = [];
  if (more) {
    const note = el('button', 'link more', '\u2026 ' + more + ' earlier lines, show all');
    note.type = 'button';
    note.title = 'Ctrl+O shows every output whole';
    note.onclick = () => {
      node.dataset.whole = '1';
      commandOutput(node, output, text, ended);
    };
    status.push(note);
  }
  if (ended) status.push(ended);
  const shown = !lines.length ? [] : whole ? hung([lines.join('\n')], node.columns + 1)
    : lines.slice(more).map((line) => el('span', 'row clip', line));
  if (shown.length && status.length) shown.push(el('span', 'row'));
  for (const part of status) {
    const row = el('span', 'row');
    row.append(part);
    shown.push(row);
  }
  output.replaceChildren(...shown);
  output.onclick = whole ? null : (event) => {
    const row = event.target.closest('.clip');
    if (!row || row.scrollWidth <= row.clientWidth || !getSelection().isCollapsed) return;
    node.dataset.whole = '1';
    commandOutput(node, output, text, ended);
  };
}

// As the full screen shows a file `read` or `write` did: its text in the language of the file's
// name (`code`, the lines `text` starts with), a write's in place of what it answered.
function fileText(node, content) {
  const input = node.rawInput;
  if (!node.classList.contains('completed') || !input || typeof input.path !== 'string') return null;
  const name = node.firstChild.firstChild.textContent;
  if (name === 'write' && typeof input.content === 'string') {
    const code = input.content.replace(/[\r\n]+$/, '');
    return {path: input.path, code, text: code};
  }
  if (name !== 'read' || content.length !== 1 || content[0].type !== 'content' ||
    (content[0].content || {}).type !== 'text') return null;
  const text = content[0].content.text;
  // Scramjet's note that a line is too long to show, and the one after a cut read, are not code.
  if (text.startsWith('[Line ') && !text.includes('\n')) return null;
  const more = text.lastIndexOf('\n[Showing lines ');
  return {path: input.path, code: more < 0 ? text : text.slice(0, more), text, read: true,
    note: more < 0 ? '' : text.slice(more + 1)};
}

// What a publication would publish, as Scramjet's `Proposal::payload` gives it: each field's exact
// text fenced under its heading; null for arguments Scramjet refuses, whose result says why.
const PUBLICATIONS = {create_issue: 'the issue', create_pr: 'the pull request',
  add_issue_comment: 'the comment', add_pr_comment: 'the comment'};

function publication(tool, input) {
  if (!input || typeof input !== 'object') return null;
  const text = (key, line) => typeof input[key] === 'string' && !(line && input[key] === '');
  const fields = [];
  if ('repository' in input) {
    if (!text('repository')) return null;
    fields.push(['Repository', input.repository]);
  }
  if (tool === 'create_issue') {
    if (!text('title', true) || !text('body')) return null;
    fields.push(['Title', input.title], ['Body', input.body]);
  } else if (tool === 'create_pr') {
    if (!text('title', true) || !text('body') || !text('head', true) || !text('base', true)
      || typeof input.draft !== 'boolean') return null;
    fields.push(['Title', input.title], ['Head', input.head], ['Base', input.base], ['Draft', String(input.draft)], ['Body', input.body]);
  } else {
    if (!Number.isInteger(input.number) || input.number < 1 || !text('body')) return null;
    fields.push(['Target', '#' + input.number], ['Comment', input.body]);
  }
  return fields.map(([label, value]) => {
    const fence = '`'.repeat(Math.max(2, ...value.split(/[^`]+/).map((run) => run.length)) + 1);
    return '## ' + label + '\n\n' + fence + '\n' + value + '\n' + fence;
  }).join('\n\n');
}

// A publication's result as the full screen's: how it went, then what it published, whole once
// expanded and above it.
function publicationView(node, output, content, tool, payload) {
  const said = toolContent(content, node.columns).filter((part) => typeof part === 'string').join('').replace(/\n+$/, '');
  const shown = hung([said], node.columns);
  if (node.dataset.whole || wholeOutput) {
    const doc = el('div', 'md');
    doc.append(markdown.render(payload));
    colorBlocks(doc);
    output.replaceChildren(doc, '\n', ...shown);
    return;
  }
  const count = payload.split('\n').length;
  const note = el('button', 'link more', '\u2026 (' + PUBLICATIONS[tool] + ', ' + count + (count === 1 ? ' line' : ' lines') + ', show all)');
  note.type = 'button';
  note.title = 'Ctrl+O shows every output whole';
  note.onclick = () => {
    node.dataset.whole = '1';
    publicationView(node, output, content, tool, payload);
  };
  const noted = el('span', 'line');
  noted.append(note);
  output.replaceChildren(...shown, noted);
}

// As the full screen shows a Markdown file read: its first source lines rendered as a document.
const MARKDOWN_FILE = /\.(md|mdown|markdown|markdn)$/i;

function documentView(node, output, file) {
  const lines = file.code.split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const kept = node.dataset.whole || wholeOutput ? lines : lines.slice(0, PREVIEW.read);
  const doc = el('div', 'md');
  doc.append(markdown.render(kept.join('\n')));
  colorBlocks(doc);
  const shown = [doc];
  if (kept.length < lines.length) {
    const note = el('button', 'link more', '\u2026 (' + (lines.length - kept.length) + ' more source lines, ' +
      lines.length + ' total, show all)');
    note.type = 'button';
    note.title = 'Ctrl+O shows every output whole';
    note.onclick = () => {
      node.dataset.whole = '1';
      documentView(node, output, file);
    };
    shown.push(note);
  }
  if (file.note) shown.push((shown.length > 1 ? '\n\n' : '\n') + file.note);
  output.replaceChildren(...shown);
}

// A summary as the full screen's `summary_block` shows it before Ctrl+O: rendered, its first rows
// as laid out.
function summaryView(node, summary) {
  node.redraw = () => summaryView(node, summary);
  const doc = node.querySelector(':scope > .md');
  doc.replaceChildren(markdown.render(summary.replace(/\s+$/, '')));
  colorBlocks(doc);
  summaryRows(node);
  if (!node.measured) {
    node.measured = true;
    summaryWidths.observe(node.firstChild);
  }
}

// Rows are counted from the drawn height, every block's margin being a row.
function summaryRows(node) {
  const doc = node.querySelector(':scope > .md');
  node.querySelector(':scope > .md + .more')?.remove();
  doc.classList.remove('cut');
  doc.style.maxHeight = '';
  const row = parseFloat(getComputedStyle(doc).lineHeight);
  const rows = Math.round(doc.scrollHeight / row);
  if (node.dataset.whole || wholeOutput || !(rows > PREVIEW.summary)) return;
  doc.classList.add('cut');
  doc.style.maxHeight = PREVIEW.summary * row + 'px';
  const note = el('button', 'link more', '\u2026 (' + (rows - PREVIEW.summary) + ' more lines, ' +
    rows + ' total, show all)');
  note.type = 'button';
  note.title = 'Ctrl+O shows every output whole';
  note.onclick = () => {
    node.dataset.whole = '1';
    summaryRows(node);
  };
  node.append(note);
}

const summaryWidths = new ResizeObserver((entries) => {
  for (const {target} of entries) summaryRows(target.parentNode);
});

// What a command or skill sent, as the full screen frames it (`command_prompt`): labeled as its
// kind, its name and how many lines it sent until Ctrl+O, then its text rendered.
function sentView(node) {
  node.redraw = () => sentView(node);
  const raw = node.raw;
  const tag = /^<(scramjet-command|skill) name="([^"]*)"[^>]*>\n/.exec(raw);
  let body = raw;
  if (tag) {
    body = raw.slice(tag[0].length);
    const close = '\n</' + tag[1] + '>';
    if (tag[1] === 'skill' && body.includes(close)) body = body.slice(0, body.indexOf(close));
    else if (body.trimEnd().endsWith(close.slice(1))) body = body.trimEnd().slice(0, -close.length + 1);
  } else {
    body = body.replace(/^<scramjet-command[^>]*>\n/, '').trimEnd().replace(/<\/scramjet-command>$/, '');
  }
  body = body.trimEnd();
  const count = body.split('\n').length;
  const sent = 'sent as ' + count + (count === 1 ? ' line' : ' lines');
  const whole = node.dataset.whole || wholeOutput;
  const [, heading, doc] = node.children;
  node.firstChild.firstChild.textContent = tag ? tag[1] === 'skill' ? 'skill' : 'command' : '';
  heading.replaceChildren();
  doc.replaceChildren();
  if (tag) heading.append(tag[2] + (whole ? '' : ', ' + sent));
  if (whole) {
    doc.append(markdown.render(body));
    colorBlocks(doc);
    return;
  }
  const note = el('button', 'link more', tag ? ' (show all)' : '\u2026 (' + sent + ', show all)');
  note.type = 'button';
  note.title = 'Ctrl+O shows every output whole';
  note.onclick = () => {
    node.dataset.whole = '1';
    sentView(node);
  };
  heading.append(note);
}

function fileView(file, lines) {
  const count = file.code.split('\n').length;
  const rest = lines.slice(count);
  const code = el('code', '', lines.slice(0, count).join('\n') + (rest.length ? '\n' : ''));
  colorCode(code, '', file.path);
  return rest.length ? [code, rest.join('\n')] : [code];
}

// A subagent call's children as the full screen's `children.rs` draws them: a parallel call's or a
// chain's state, then each child's heading, its latest items and usage; whole after Ctrl+O.
const CHILD_ITEMS = 10, EACH_ITEMS = 5, CHILD_TEXT_LINES = 3;

function subagents(node, list, children) {
  node.redraw = () => subagents(node, list, children);
  const runs = children.runs;
  const whole = !!(node.dataset.whole || wholeOutput);
  const rows = [];
  const row = (cls, ...parts) => {
    const line = el('div', cls);
    line.append(...parts);
    rows.push(line);
  };
  const blank = () => row('blank');
  const span = (cls, text) => el('span', cls, text);
  const more = (text) => {
    const note = el('button', 'link more', '\u2026 (' + text + ', show all)');
    note.type = 'button';
    note.title = 'Ctrl+O shows every output whole';
    note.onclick = () => {
      node.dataset.whole = '1';
      node.redraw();
    };
    row('note', note);
  };
  const text = (cls, value) => {
    for (const line of value.replace(/\s+$/, '').split('\n')) row(cls, line);
  };
  const failure = (run) => run.state && typeof run.state === 'object' && run.state.failed ? run.state.failed : null;
  const status = (run) => failure(run) ? 'failed' : run.state === 'done' ? 'completed' : 'in_progress';
  const glyph = (state) => {
    const mark = span('state ' + state);
    markState(mark, CHILD_STATES[state]);
    return mark;
  };
  const header = (run, before, single) => {
    const parts = single ? [glyph(status(run)), ' ', span('subagent', run.agent), span('muted', ' (' + run.source + ')')]
      : [span('muted', before), span('subagent', run.agent), ' ', glyph(status(run))];
    if (run.model) parts.push(' ', span('muted', run.model));
    if (run.effort) parts.push(' ', span('muted', '[Effort:' + run.effort + ']'));
    const failed = failure(run);
    if (single && failed && failed.reason) parts.push(' ', span('state failed', '[' + failed.reason + ']'));
    row('head', ...parts);
  };
  const usage = (used, model, prefix) => {
    if (!childUsage(used, null)) return;
    row('usage', prefix + childUsage(used, model || null));
  };
  const items = (run) => run.items || [];
  const latest = (run, limit) => {
    const skipped = Math.max(0, items(run).length - limit);
    if (skipped) more(skipped + ' earlier items');
    for (const item of items(run).slice(skipped)) {
      if (item.call) row('said clip', '\u2192 ' + childCall(item.call));
      else if (typeof item.text === 'string') {
        const lines = item.text.replace(/\s+$/, '').split('\n');
        for (const line of lines.slice(0, CHILD_TEXT_LINES)) row('said clip', line);
        if (lines.length > CHILD_TEXT_LINES) more(lines.length - CHILD_TEXT_LINES + ' more lines');
      }
    }
  };
  const output = (run) => {
    const texts = items(run).filter((item) => typeof item.text === 'string');
    return texts.length ? texts[texts.length - 1].text : null;
  };
  const everyItem = (run) => {
    const last = items(run).map((item) => typeof item.text === 'string').lastIndexOf(true);
    items(run).forEach((item, index) => {
      if (item.call) text('said', '\u2192 ' + childCall(item.call));
      else if (typeof item.text === 'string' && index !== last) text('said', item.text);
    });
  };
  const result = (value) => {
    const md = el('div', 'md');
    md.append(markdown.render(value.replace(/\s+$/, '')));
    colorBlocks(md);
    rows.push(md);
  };
  const warnings = (run) => {
    if ((run.warnings || []).length) text('warning', ['Agent invocation warnings:', ...run.warnings.map((w) => '- ' + w)].join('\n'));
  };
  const worktree = (run) => {
    if (run.worktree) text('warning', run.worktree);
  };
  const quiet = (run) => row('muted', status(run) === 'in_progress' ? '(running...)' : '(no output)');
  if (runs.length === 1 && children.mode === 'single') {
    const run = runs[0];
    const failed = failure(run);
    header(run, '', true);
    if (!whole) {
      warnings(run);
      if (failed) text('error', 'Error: ' + failed.message);
      else if (!items(run).length) quiet(run);
      else latest(run, CHILD_ITEMS);
      worktree(run);
      usage(run.usage, run.model, '');
    } else {
      if (failed) text('error', 'Error: ' + failed.message);
      warnings(run);
      blank();
      row('muted', '\u2500\u2500\u2500 Task \u2500\u2500\u2500');
      text('muted', run.task || '');
      blank();
      row('muted', '\u2500\u2500\u2500 Output \u2500\u2500\u2500');
      const out = output(run);
      if (out == null && !items(run).length && !failed) quiet(run);
      else if (items(run).length) {
        everyItem(run);
        if (out != null) {
          blank();
          result(out);
        }
      }
      if (run.worktree) {
        blank();
        worktree(run);
      }
      if (childUsage(run.usage, null)) blank();
      usage(run.usage, run.model, '');
    }
  } else if (runs.length) {
    const chain = children.mode === 'chain';
    const running = runs.filter((run) => status(run) === 'in_progress').length;
    const failed = runs.filter((run) => status(run) === 'failed').length;
    const done = runs.length - running - failed;
    const state = running ? 'in_progress' : !failed ? 'completed' : chain ? 'failed' : 'partly';
    const mark = span('state ' + state, {in_progress: '\u23f3', completed: '\u2713', failed: '\u2717', partly: '\u25d0'}[state]);
    const counted = chain ? done + '/' + runs.length + ' steps'
      : running ? done + failed + '/' + runs.length + ' done, ' + running + ' running' : done + '/' + runs.length + ' tasks';
    row('head', mark, ' ', span('subagent', chain ? 'chain' : 'parallel'), ' ' + counted);
    const total = {turns: 0, input_tokens: 0, cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 0, cost: 0};
    runs.forEach((run, index) => {
      const used = run.usage || {};
      for (const key of ['turns', 'input_tokens', 'cached_input_tokens', 'cache_write_tokens', 'output_tokens']) total[key] += used[key] || 0;
      if (typeof total.cost === 'number' && typeof used.cost === 'number') total.cost += used.cost;
      else if (used.turns) total.cost = null;
      blank();
      header(run, chain ? '\u2500\u2500\u2500 Step ' + (index + 1) + ': ' : '\u2500\u2500\u2500 ', false);
      const fail = failure(run);
      if (!whole) {
        warnings(run);
        if (fail) text('error', fail.message);
        else if (!items(run).length) quiet(run);
        else latest(run, EACH_ITEMS);
        worktree(run);
        usage(run.usage, null, '');
        return;
      }
      text('muted', 'Task: ' + (run.task || ''));
      warnings(run);
      everyItem(run);
      const out = output(run);
      if (fail) {
        blank();
        text('error', fail.message);
        if (out != null && out.trim() !== fail.message.trim()) {
          row('muted', 'Pre-error child output:');
          text('said', out);
        }
      } else if (out != null) {
        blank();
        result(out);
      }
      worktree(run);
      usage(run.usage, run.model, '');
    });
    if (childUsage(total, null)) {
      blank();
      usage(total, null, 'Total: ');
    }
  }
  list.replaceChildren(...rows);
}

// A child's call as Scramjet lists it: a command after `$`, else the tool and what it acts on.
function childCall(call) {
  const first = (call.summary || '').split('\n')[0];
  return call.name === 'bash' ? '$ ' + first : call.name + ' ' + first;
}

// As Scramjet's `usage_line`: turns, input neither read from the cache nor written to it, output,
// cache reads and writes, a known cost and the model.
function childUsage(used, model) {
  used = used || {};
  const count = (n) => n < 1000 ? String(n) : n < 1e4 ? (n / 1e3).toFixed(1) + 'k'
    : n < 1e6 ? Math.round(n / 1e3) + 'k' : (n / 1e6).toFixed(1) + 'M';
  const parts = [];
  if (used.turns > 0) parts.push(used.turns + ' turn' + (used.turns > 1 ? 's' : ''));
  const uncached = Math.max(0, (used.input_tokens || 0) - (used.cached_input_tokens || 0) - (used.cache_write_tokens || 0));
  if (uncached > 0) parts.push('\u2191' + count(uncached));
  if (used.output_tokens > 0) parts.push('\u2193' + count(used.output_tokens));
  if (used.cached_input_tokens > 0) parts.push('R' + count(used.cached_input_tokens));
  if (used.cache_write_tokens > 0) parts.push('W' + count(used.cache_write_tokens));
  if (typeof used.cost === 'number' && used.cost > 0) parts.push('$' + used.cost.toFixed(4));
  if (model) parts.push(model);
  return parts.join(' ');
}

// Scramjet's own diff of an edit, numbered with context, stands for ACP's diff blocks of it.
const FENCED_DIFF = /^```diff\n([\s\S]*?)\n?```$/;

function toolContent(content, columns) {
  const numbered = content.some((part) => part.type === 'content' && FENCED_DIFF.test(chunkText(part.content)));
  const nodes = [];
  for (const part of content) {
    if (nodes.length) nodes.push('\n');
    if (part.type === 'diff') {
      if (numbered) {
        nodes.pop();
        continue;
      }
      nodes.push(diffView(part.path, lineDiff(part.oldText == null ? [] : part.oldText.split('\n'),
        part.newText.split('\n')), false, columns));
    } else if (part.type === 'content') {
      const text = chunkText(part.content);
      const fenced = FENCED_DIFF.exec(text);
      // Every line of Scramjet's diff has its mark and number: an empty one is the text's end.
      nodes.push(fenced ? diffView(null, fenced[1].split('\n').filter((line) => line !== '')
        .map((line) => [line[0], line.slice(1)]), true, columns) : text);
    } else {
      nodes.push('[' + part.type + ']');
    }
  }
  return nodes;
}

// Lines marked ' ' unchanged, '-' removed or '+' added (`numbered`: each text after its line's
// number), under the file's path when given, as the full screen's `diff::rows` at `columns`: a
// changed line wrapped under its text, context cut at the edge, and a lone removed and added
// pair's changed words marked. Each row's `rows` is how many the full screen gives it.
function diffView(path, lines, numbered, columns) {
  const view = el('div', 'diff');
  if (path) view.append(Object.assign(el('div', 'path', path), {rows: 1}));
  let paired = null;
  lines.forEach(([mark, text], i) => {
    if (mark !== '-' && mark !== '+') {
      view.append(Object.assign(el('div', 'same', (mark || ' ') + text), {rows: 1}));
      return;
    }
    const gutter = mark + (numbered ? /^ *\d* ?/.exec(text)[0] : '');
    const body = text.slice(gutter.length - 1);
    const room = Math.max(10, (columns || Infinity) - gutter.length);
    const row = el('div', mark === '-' ? 'del' : 'add', gutter);
    row.style.setProperty('--hang', gutter.length + outputIndent(body, room).indent + 'ch');
    row.rows = wrapRows(body, room).length;
    const lone = mark === '-' && lines[i - 1]?.[0] !== '-' && lines[i + 1]?.[0] === '+' && lines[i + 2]?.[0] !== '+';
    let words = paired;
    paired = null;
    if (lone) [words, paired] = changedWords(body, lines[i + 1][1].slice(gutter.length - 1));
    if (words) row.append(...words.map(([word, changed]) => changed ? el('span', 'changed', word) : word));
    else row.append(body);
    view.append(row);
  });
  return view;
}

// The full screen's `diff::highlighted`: each side's words, those not in the other marked, a
// space between two marked words marked too, but not one the line starts with.
function changedWords(old, now) {
  const words = (text) => text.match(/[\p{L}\p{N}_]+|\s+|[^]/gu) || [];
  const ops = lineDiff(words(old), words(now));
  const side = (changed) => {
    const kept = ops.filter(([mark]) => mark === ' ' || mark === changed).map(([mark, word]) => [word, mark === changed]);
    for (let k = 1; k < kept.length - 1; k++) {
      if (!kept[k][0].trim() && kept[k - 1][1] && kept[k + 1][1]) kept[k][1] = true;
    }
    if (kept.length && !kept[0][0].trim()) kept[0][1] = false;
    return kept;
  };
  return [side('-'), side('+')];
}

// As the full screen's `diff::rows` keeps an edit's diff to DIFF_ROWS rows: the rows of `views`
// that fit, and how many of the diff's lines and of all its lines were left out, if any were.
const DIFF_ROWS = 40;

function cutDiff(views) {
  let used = 0;
  for (const view of views) {
    const rows = [...view.children];
    for (let at = 0; at < rows.length; at++) {
      if (used && used + rows[at].rows > DIFF_ROWS) {
        rows.slice(at).forEach((row) => row.remove());
        return {view, more: rows.length - at, total: rows.filter((row) => !row.classList.contains('path')).length};
      }
      used += rows[at].rows;
    }
  }
  return null;
}

// The longest common subsequence's diff of two line lists, removals before additions; past
// DIFF_CELLS compared pairs, every old line removed and every new one added.
const DIFF_CELLS = 1 << 20;

function lineDiff(old, now) {
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let end = 0;
  while (end < old.length - start && end < now.length - start &&
    old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = old.slice(start, old.length - end);
  const b = now.slice(start, now.length - end);
  const ops = old.slice(0, start).map((line) => [' ', line]);
  if (a.length * b.length > DIFF_CELLS) {
    ops.push(...a.map((line) => ['-', line]), ...b.map((line) => ['+', line]));
  } else {
    const columns = b.length + 1;
    const common = new Uint32Array((a.length + 1) * columns);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        common[i * columns + j] = a[i] === b[j] ? common[(i + 1) * columns + j + 1] + 1 :
          Math.max(common[(i + 1) * columns + j], common[i * columns + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        ops.push([' ', a[i++]]);
        j++;
      } else if (j === b.length || (i < a.length && common[(i + 1) * columns + j] >= common[i * columns + j + 1])) {
        ops.push(['-', a[i++]]);
      } else {
        ops.push(['+', b[j++]]);
      }
    }
  }
  return ops.concat(old.slice(old.length - end).map((line) => [' ', line]));
}

function nearBottom() {
  const view = $('transcript');
  return view.scrollHeight - view.scrollTop - view.clientHeight < 80;
}

function scrollDown() {
  const view = $('transcript');
  view.scrollTop = view.scrollHeight;
  scrolledTo = view.scrollTop;
  scrolledAt = view.clientHeight;
  following = true;
}

// An item out of sight counts as `contain-intrinsic-size` until drawn (app.css), so one just added
// grows after the scroll down: following the end goes on once the browser has drawn it.
// The scroll event of scrollDown's own scroll can come after the view shrank again: only the
// user's scrolls decide whether the end is followed. Firefox scrolls a view that shrinks, before
// its ResizeObserver scrolls it down again.
let following = true;
let scrolledTo = null;
let scrolledAt = null;
$('transcript').addEventListener('scroll', () => {
  const view = $('transcript');
  following = nearBottom() || (following && (view.scrollTop === scrolledTo || view.clientHeight !== scrolledAt));
});
// The transcript itself shrinks too, when a prompt taller than the message box takes its place.
const viewGrown = new ResizeObserver((entries) => {
  const view = $('transcript');
  if (following && entries.some((entry) => entry.target === view || entry.target.parentNode === view)) scrollDown();
});
viewGrown.observe($('transcript'));

// The session list: those open on this machine's agent, then the saved ones.
function name(s) {
  return s.title || (s.cwd ? s.cwd.split(/[\\/]/).pop() : s.id);
}

// A saved session's row: a mark's room, the name and an action on one line, then where it is,
// cut from its start so the project's own name stays in sight.
function sessionRow(title, cwd, when, chain) {
  const row = el('li', 'session');
  row.append(el('span', 'mark', ''), el('div', 'name', title));
  row.lastChild.title = title;
  const where = el('div', 'where');
  const at = Date.parse(when);
  where.append(el('bdi', '', [cwd, chain, when && age(Number.isNaN(at) ? when : localTime(machine, at))].filter(Boolean).join(' · ')));
  where.title = cwd + (when ? '\n' + new Date(when).toLocaleString() : '');
  row.append(where);
  return row;
}

function renderList() {
  renderSaved();
  const s = sessions.get(current);
  $('title').textContent = s ? name(s) : atRail ? 'Flightdeck' : $('title').dataset.machine || $('title').textContent;
  renderCrumbs(s);
  renderPanel();
  renderRail();
  badge();
  gatherSoon();
}

// The line atop a session from 900px: its machine (pressed, its place), its project and its name.
function renderCrumbs(s) {
  const line = $('crumbs-text');
  if (!s) return line.replaceChildren();
  const place = el('button', 'link', machine || homeName);
  place.type = 'button';
  place.onclick = () => go(address(machine));
  const where = el('bdi', 'dim', s.cwd);
  where.title = s.cwd;
  line.replaceChildren(place, ' ', where, el('span', 'dim', ' \u203A '), el('b', '', name(s)));
}

// Every machine reached through home and its open sessions, read from each one's state every 5
// seconds for the rail.
const gathered = {timer: 0, soon: 0, reading: 0, machines: null};

function gatherSoon() {
  clearTimeout(gathered.soon);
  gathered.soon = setTimeout(gather, 300);
}

async function gather() {
  clearTimeout(gathered.soon);
  clearTimeout(gathered.timer);
  gathered.timer = setTimeout(gather, 5000);
  if (document.hidden || !document.body.classList.contains('in')) return;
  const reading = ++gathered.reading;
  const names = [''].concat(peers.map((peer) => peer.name));
  const states = await Promise.all(names.map((on) =>
    api(baseOf(on) + '/state').catch((error) => ({error: {message: error.message}}))));
  if (reading !== gathered.reading) return;
  gathered.machines = names.map((on, i) => ({name: on, state: states[i]}));
  for (const m of gathered.machines) if (!m.state.error) readRecent(m.name, m.state);
  placed(states[names.indexOf(machine)]);
  renderRail();
  if (atRail) renderStart();
}

// The shown machine's state as its stream has it now, so the rail need not wait for the next read.
function liveState(state) {
  const read = new Map(state.sessions.map((s) => [s.sessionId, s]));
  const now = [...sessions.values()].map((s) => ({...read.get(s.id), sessionId: s.id, cwd: s.cwd || (read.get(s.id) || {}).cwd, title: s.title,
    running: s.running, question: s.question, watched: s.watched, reopening: !!s.reopening,
    ...(s.exited ? {ended: 'agent_exited', exited: true} : {})}));
  return {...state, sessions: now, asked: [...asked.values()]};
}

// Each machine's newest saved sessions, the first page of its `session/list` (50, newest first):
// read once a minute and when its open sessions change, as every page costs it a read of its files.
const recent = new Map();

function readRecent(on, state) {
  const open = state.sessions.map((s) => s.sessionId).concat((state.terminals || []).map((t) => t.sessionId)).sort().join(' ');
  const known = recent.get(on);
  if (known && (known.reading || (known.open === open && Date.now() - known.at < 60000))) return;
  const entry = {rows: known ? known.rows : null, more: known ? known.more : false, open, at: Date.now(), reading: true};
  recent.set(on, entry);
  api(baseOf(on) + '/rpc', {method: 'session/list', params: {}}).then((reply) => {
    if (reply.error) throw new Error(reply.error.message);
    entry.rows = reply.result.sessions;
    entry.more = !!reply.result.nextCursor;
  }).catch(() => {
    // The rail then shows that machine's open sessions alone; its place's Saved says why.
    entry.rows = null;
  }).finally(() => {
    entry.reading = false;
    renderRail();
    renderEverywhere();
  });
}

// What to do once another machine is shown: reopening one of its saved sessions there.
let pending = null;

function onMachine(on, run) {
  if (on === machine) return run();
  pending = {machine: on, run};
  go(address(on));
}

// A session started in a project on any machine, then shown, What's new over it once shown.
let started = null;

async function startIn(on, cwd) {
  if (on === machine) return newSession(cwd);
  const reply = await api(baseOf(on) + '/rpc', {method: 'session/new', params: {cwd, mcpServers: []}});
  if (reply.error) throw new Error(reply.error.message || JSON.stringify(reply.error));
  started = reply.result.sessionId;
  go(address(on, reply.result.sessionId));
}

const projectName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;

// A machine's sessions by project: those with open sessions first, the newest first, then those
// only saved ones are in, up to five projects in all; under each its open sessions, then its
// newest saved ones (one where some are open, else two).
function projects(on, rows) {
  const groups = new Map();
  const group = (cwd) => {
    if (!groups.has(cwd)) groups.set(cwd, {cwd, rows: [], saved: [], branch: null, pull: null, newest: 0});
    return groups.get(cwd);
  };
  for (const row of rows) {
    const g = group(row.s.cwd);
    g.rows.push(row);
    g.newest = Math.max(g.newest, Number(new Date(row.s.updated)) || 0);
    g.branch = g.branch || row.s.branch || null;
    g.pull = g.pull || row.s.pull || null;
  }
  const ordered = [...groups.values()].sort((a, b) => b.newest - a.newest);
  const known = recent.get(on);
  const open = new Set(rows.map((row) => row.s.sessionId));
  for (const r of (known && known.rows) || []) {
    if (open.has(r.sessionId)) continue;
    if (!groups.has(r.cwd)) {
      if (groups.size >= 5) continue;
      ordered.push(group(r.cwd));
    }
    const g = groups.get(r.cwd);
    if (g.saved.length < (g.rows.length ? 1 : 2)) g.saved.push(r);
  }
  return ordered;
}

function projectLine(on, g, label) {
  const line = el('li', 'project');
  line.append(el('bdi', 'pname', projectName(g.cwd)));
  line.title = g.cwd;
  if (g.branch) line.append(el('span', 'branch', g.branch));
  if (g.pull) line.append(el('span', 'pull', 'PR #' + g.pull));
  const add = el('button', 'action new', '+');
  add.type = 'button';
  add.title = 'New session in ' + g.cwd + ' on ' + label;
  add.onclick = () => startIn(on, g.cwd).catch(report);
  line.append(add);
  return line;
}

// How a listed session ended, its last reply's first line: `session/list`'s and `live_sessions`'
// `outcome` (Scramjet 2.451.0).
// Whether a listed session's title is a name given: `session/list`'s `named`, null from older Scramjets.
function namedOf(r) {
  const named = ((r._meta || {})[META] || {}).named;
  return typeof named === 'boolean' ? named : null;
}

function savedOutcome(r) {
  const outcome = ((r._meta || {})[META] || {}).outcome;
  return typeof outcome === 'string' ? plainLine(outcome) : '';
}

// A saved session under its project, dimmed; pressed, it is reopened on its machine.
function savedRailRow(on, r) {
  const title = name({id: r.sessionId, title: r.title, cwd: r.cwd});
  const item = el('li', 'session saved');
  const at = Date.parse(r.updatedAt);
  item.append(el('span', 'mark', ''), el('div', 'name', title),
    el('span', 'age', r.updatedAt ? age(Number.isNaN(at) ? r.updatedAt : localTime(on, at)) : ''));
  const outcome = savedOutcome(r);
  if (outcome) item.append(el('div', 'outcome', outcome));
  item.title = 'Reopen ' + title;
  item.onclick = () => onMachine(on, () => reopen(r));
  return item;
}

// The rail beside every place from 900px: what waits on any machine first, with what it asks;
// then each machine under its name, its sessions by project, or why it is not reached.
function renderRail() {
  // Until every machine is read, the shown one alone.
  const machines = gathered.machines || (machineState ? [{name: machine, state: machineState}] : null);
  if (!machines) return;
  const several = machines.length > 1;
  const waiting = [];
  const blocks = machines.map((m) => {
    const label = m.name || m.state.machine || homeName;
    const shown = m.name === machine && !atRail;
    const state = m.name === machine && machineState && !m.state.error ? liveState(m.state) : m.state;
    const block = el('section', 'machine');
    const head = el('h2');
    const to = el('button', 'link mname' + (shown && !current ? ' current' : ''), label);
    to.type = 'button';
    to.onclick = () => go(address(m.name));
    const up = state.error ? 'down' : m.name === machine && $('link').className === 'down' ? 'down' : 'up';
    head.append(to, el('span', up, '\u25CF'));
    if (!state.error && state.update) {
      const update = el('span', 'update', '\u2191 ' + state.update);
      update.title = updateText(state, label);
      head.append(update);
    }
    block.append(head);
    if (state.error) {
      block.append(el('p', 'reason', 'Not reached: ' + state.error.message + '. Trying again.'));
      return block;
    }
    const add = el('button', 'action new', '+');
    add.type = 'button';
    add.title = 'New session on ' + label;
    add.onclick = () => {
      starting = true;
      go(address(m.name));
      if (m.name === machine) focusStart();
    };
    head.append(add);
    const rows = sessionRows({name: m.name, state});
    rows.sort((a, b) => (b.s.updated || 0) - (a.s.updated || 0));
    const list = el('ul');
    const watched = new Set(state.sessions.filter((s) => s.watched !== null && s.watched !== undefined).map((s) => s.sessionId));
    for (const row of rows) {
      row.watching = !!row.terminal && watched.has(row.s.sessionId);
      if (row.state.key === 'waiting') waiting.push(row);
    }
    for (const g of projects(m.name, rows)) {
      list.append(projectLine(m.name, g, label));
      for (const row of g.rows) list.append(railRow(row, null));
      for (const r of g.saved) list.append(savedRailRow(m.name, r));
    }
    if (!list.children.length) list.append(el('li', 'empty', 'None open.'));
    block.append(list);
    const known = recent.get(m.name);
    if (known && known.rows && known.rows.length) {
      const all = el('button', 'link all', 'All ' + known.rows.length + (known.more ? '+' : '') + ' saved \u203A');
      all.type = 'button';
      all.title = 'Every saved session on ' + label;
      all.onclick = () => go(address(m.name));
      block.append(all);
    }
    return block;
  });
  waiting.sort((a, b) => (b.s.updated || 0) - (a.s.updated || 0));
  $('rail-waiting').replaceChildren(...waiting.map((row) =>
    railRow(row, (several ? row.label + ' \u00B7 ' : '') + row.state.asks)));
  $('rail-waiting-count').textContent = waiting.length ? String(waiting.length) : '';
  $('rail-machines').replaceChildren(...blocks);
  renderBar(waiting, several);
}

// The phone's bar, and in a session the first wait elsewhere above its status line.
function renderBar(waiting, several) {
  const s = sessions.get(current);
  $('back').hidden = atRail;
  $('more').hidden = !s;
  $('where-machine').hidden = !s || !several;
  $('where-machine').textContent = machine || homeName;
  $('waits').hidden = !waiting.length;
  $('waits').textContent = '? ' + waiting.length;
  const others = s ? waiting.filter((row) => row.machine !== machine || row.s.sessionId !== s.id) : [];
  const line = $('elsewhere');
  line.hidden = !others.length;
  if (!others.length) return;
  const first = others[0];
  const title = name({id: first.s.sessionId, title: first.s.title, cwd: first.s.cwd});
  line.textContent = '? ' + (several ? first.label + ' \u00B7 ' : '') + title + ': ' + first.state.asks
    + (others.length > 1 ? ' (and ' + (others.length - 1) + ' more)' : '');
  line.title = line.textContent;
  line.onclick = first.terminal ? () => watchTerminal(first.machine, first.terminal).catch(report)
    : () => opened({machine: first.machine, session: first.s.sessionId});
}

// A row of the rail: a waiting one says what it asks (`asks`), a machine's where it is.
function railRow(row, asks) {
  const s = row.s;
  const title = name({id: s.sessionId, title: s.title, cwd: s.cwd});
  const item = el('li', 'session ' + row.state.key);
  item.append(el('span', 'mark', row.state.mark), el('div', 'name', title));
  item.children[1].title = title;
  if (row.terminal) item.classList.add('terminal');
  if (row.watching) item.classList.add('watched');
  if (asks === null && (!row.terminal || row.watching)) {
    const close = el('button', 'action', 'Close');
    close.type = 'button';
    close.onclick = (event) => {
      event.stopPropagation();
      const method = row.watching ? EXT + 'unwatch' : 'session/close';
      api(baseOf(row.machine) + '/rpc', {method, params: {sessionId: s.sessionId}}).then((reply) => {
        if (reply.error) throw new Error(reply.error.message);
        gatherSoon();
      }).catch(report);
    };
    item.append(close);
  }
  item.append(el('span', 'age', s.updated ? age(s.updated) : ''));
  const a = s.activity;
  if (asks === null && row.state.key === 'running' && a) {
    const left = a.until ? ' ' + Math.max(0, Math.ceil((a.until - Date.now()) / 1000)) + 's' : elapsed(a.since);
    item.append(el('div', 'doing', a.what + left));
    item.lastChild.title = a.what;
  } else if (asks === null && (row.terminal || row.state.word === 'agent exited' || row.state.word === 'reopening')) {
    const where = el('div', 'where');
    if (row.terminal) where.append(el('span', 'tag', heldBy(row.terminal, 'terminal')));
    // Words that ask for something: an exited agent's session to reopen, or one reopening.
    if (row.state.word === 'agent exited' || row.state.word === 'reopening') where.append(el('span', 'state', row.state.word));
    if (row.terminal && row.state.key === 'idle' && s.outcome) {
      const outcome = plainLine(s.outcome);
      where.append(el('span', 'outcome', outcome));
      where.title = outcome;
    }
    item.append(where);
  } else if (asks === null && s.outcome && row.state.key !== 'running' && row.state.key !== 'waiting') {
    // How its last turn came out: its last reply's first line.
    const outcome = plainLine(s.outcome);
    item.append(el('div', 'outcome', outcome));
    item.lastChild.title = outcome;
  } else if (asks !== null) {
    item.append(el('div', 'asks', asks));
    item.lastChild.title = asks;
  }
  if (row.machine === machine && s.sessionId === current) item.classList.add('current');
  item.onclick = row.terminal ? () => watchTerminal(row.machine, row.terminal).catch(report)
    : () => opened({machine: row.machine, session: s.sessionId});
  return item;
}

// The rail's `+`: the machine's place, its project field ready.
let starting = false;

function focusStart() {
  starting = false;
  $('cwd').focus();
  $('cwd').select();
}

const firstLine = (text) => (typeof text === 'string' ? text.trim().split('\n')[0] : '');

// A Markdown message's first line as plain text, its marks gone: `**file**` reads `file`, `# Notes`
// `Notes`, a table's row `| a | b |` its cells.
function plainLine(text) {
  const line = firstLine(text);
  const cells = /^\|(.*)\|$/.exec(line);
  const made = markdown.render(cells ? cells[1].split('|').map((cell) => cell.trim()).join('  ') : line);
  const leaf = made.querySelector('h1, h2, h3, h4, h5, h6, p, code');
  return firstLine(leaf ? leaf.textContent : '');
}

// What a request waits for, in a word, and what it asks: the command or call to allow, the question.
function asking(request) {
  const p = request.params || {};
  if (request.method === 'session/request_permission') {
    const call = p.toolCall || {};
    const input = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
    const what = typeof input.command === 'string' ? input.command : call.title;
    if (what) return {word: 'approval', asks: 'Allow: ' + firstLine(what)};
    // Asked under no call of its own: the question is what it asks, its command if it shows one.
    const part = (call.content || []).find((part) => part.type === 'content');
    const text = part ? chunkText(part.content) : '';
    const fenced = /^```[^\n]*\n([^\n]+)/m.exec(text);
    if (fenced) return {word: 'approval', asks: 'Allow: ' + fenced[1].trim()};
    return {word: 'approval', asks: plainLine(text) || 'Allow a tool call'};
  }
  if (request.method === 'elicitation/create') return {word: 'question', asks: plainLine(p.message) || 'Waiting for your answer'};
  if (request.method === EXT + 'next_step') return {word: 'next step', asks: 'Choose the next step'};
  return {word: 'request', asks: request.method};
}

function stateOf(s, request) {
  if (request) return {key: 'waiting', mark: '?', ...asking(request)};
  if (s.reopening) return {key: 'idle', mark: '\u00B7', word: 'reopening'};
  if (s.question && !s.running) return {key: 'waiting', mark: '?', word: 'question', asks: plainLine(s.question)};
  if (s.running) return {key: 'running', mark: '\u25CF', word: 'working'};
  if (s.ended === 'failed') return {key: 'failed', mark: '\u2717', word: 'failed'};
  if (s.ended === 'end_turn') return {key: 'done', mark: '\u2713', word: 'done'};
  if (s.ended) return {key: 'stopped', mark: '\u25A0', word: s.ended === 'cancelled' ? 'stopped' : s.ended.replace(/_/g, ' ')};
  return {key: 'idle', mark: '\u00B7', word: 'open'};
}

// What holds a session followed read-only: an ACP client by name (Zed, another Flightdeck), else `terminal`.
function heldBy(holder, terminal) {
  return (holder && holder.client) || terminal;
}

// A session a terminal or another ACP client holds, as its process records it: Scramjet's `live_sessions`.
function terminalState(t) {
  if (t.state === 'waiting') return {key: 'waiting', mark: '?', word: 'waiting', asks: 'Waiting in ' + heldBy(t, 'its terminal')};
  if (t.state === 'running') return {key: 'running', mark: '\u25CF', word: 'working'};
  return {key: 'idle', mark: '\u00B7', word: 'open'};
}

// Each machine's open sessions as the rail's rows: Flightdeck's, then its terminals' and other clients'.
function sessionRows(m) {
  const rows = [];
  const label = m.name || m.state.machine;
  for (const s of m.state.sessions) {
    // A terminal's session followed here shows as the terminal's row.
    if (s.watched !== null && s.watched !== undefined) continue;
    const request = m.state.asked.find((asking) => asking.params && asking.params.sessionId === s.sessionId);
    rows.push({machine: m.name, label, s, state: stateOf(s, request)});
  }
  for (const t of m.state.terminals || []) {
    const stamped = Math.max(Date.parse(t.updatedAt) || 0, Date.parse(t.since) || 0);
    const updated = stamped ? localTime(m.name, stamped) : null;
    // Its last reply's first line: as followed here, else as its file has it.
    const followed = m.state.sessions.find((x) => x.sessionId === t.sessionId && x.watched !== null && x.watched !== undefined);
    const s = {sessionId: t.sessionId, cwd: t.cwd, title: t.title, updated, branch: t.branch || null,
      outcome: followed && followed.outcome ? followed.outcome : ((t._meta || {})[META] || {}).outcome || null};
    rows.push({machine: m.name, label, s, terminal: t, state: terminalState(t)});
  }
  return rows;
}

function stateOn(on) {
  const m = gathered.machines && gathered.machines.find((known) => known.name === on);
  return m && !m.state.error ? m.state : null;
}

// The start form's machines, the one shown first chosen; its projects, the chosen machine's.
function renderStart() {
  if (!gathered.machines) return;
  const picker = $('start-machine');
  const reached = gathered.machines.filter((m) => !m.state.error);
  const names = reached.map((m) => m.name);
  if (picker.dataset.names !== JSON.stringify(names)) {
    const chosen = picker.dataset.names ? picker.value : machine;
    picker.replaceChildren(...reached.map((m) => choiceOf({value: m.name, name: m.name || m.state.machine})));
    picker.dataset.names = JSON.stringify(names);
    picker.value = names.includes(chosen) ? chosen : names.includes(machine) ? machine : names[0] || '';
    $('start-cwd').value = '';
  }
  picker.hidden = names.length < 2;
  const on = picker.value;
  const state = stateOn(on);
  if (!state) return;
  const last = localStorage.getItem(on ? 'cwd@' + on : 'cwd');
  if (!$('start-cwd').value) $('start-cwd').value = last || state.project;
  const known = [last, state.project, ...state.sessions.map((s) => s.cwd), ...(state.terminals || []).map((t) => t.cwd),
    ...(on === machine ? saved.rows.map((row) => row.cwd) : [])];
  chips($('start-projects'), known, $('start-cwd'), renderStart);
  renderEverywhere();
}

// Every page of each machine's `session/list`, read when a search on `#/` first needs it and again
// after a minute, where the rail's first pages hold the newest 50 of each.
const everyPage = new Map();

async function readEveryPage(on) {
  const known = everyPage.get(on);
  if (known && (known.reading || Date.now() - known.at < 60000)) return;
  const entry = {rows: known ? known.rows : null, at: Date.now(), reading: true, error: null};
  everyPage.set(on, entry);
  try {
    let rows = [], cursor = null;
    do {
      const reply = await api(baseOf(on) + '/rpc', {method: 'session/list', params: cursor ? {cursor} : {}});
      if (reply.error) throw new Error(reply.error.message);
      rows = rows.concat(reply.result.sessions);
      cursor = reply.result.nextCursor || null;
    } while (cursor);
    entry.rows = rows;
  } catch (error) {
    entry.error = error.message;
  } finally {
    entry.reading = false;
    entry.at = Date.now();
    renderEverywhere();
  }
}

// `#/`'s saved sessions from 900px: every machine's together under their projects (by folder
// name, so one kept on several machines is one), each tagged with its machine where there are
// several; searched as the machine place's Saved, over the name, id, project and machine too.
const EVERYWHERE_SHOWN = 100;
let everywhereDrawn = '';

function renderEverywhere() {
  if (!atRail || !gathered.machines) return;
  const query = $('everywhere-filter').value;
  const tokens = searchTokens(query);
  const reached = gathered.machines.filter((m) => !m.state.error);
  const several = gathered.machines.length > 1;
  if (tokens.length) for (const m of reached) if ((recent.get(m.name) || {}).more) readEveryPage(m.name);
  const all = [], reading = [], partial = [];
  for (const m of reached) {
    const label = m.name || m.state.machine || homeName;
    const first = recent.get(m.name);
    const every = everyPage.get(m.name);
    let rows = (first && first.rows) || [];
    if (tokens.length && first && first.more) {
      if (every && every.rows) {
        const newer = new Set(rows.map((r) => r.sessionId));
        rows = rows.concat(every.rows.filter((r) => !newer.has(r.sessionId)));
      }
      if (every && every.reading) reading.push(label);
      else if (!every || every.error) partial.push(label);
    }
    const open = new Set(m.state.sessions.map((s) => s.sessionId));
    const held = new Map((m.state.terminals || []).map((t) => [t.sessionId, t]));
    for (const item of listed(rows, 'flat', new Set())) {
      const id = item.row.sessionId;
      all.push({on: m.name, label, row: item.row, chain: item.label, open: open.has(id) || held.has(id), terminal: held.get(id) || null});
    }
  }
  const newest = all.map((_, index) => index)
    .sort((a, b) => (Date.parse(all[b].row.updatedAt) || 0) - (Date.parse(all[a].row.updatedAt) || 0));
  const rank = [];
  newest.forEach((index, order) => { rank[index] = order; });
  const order = tokens.length
    ? searchRows(tokens, all.map((item, index) => haystack([item.row.sessionId, item.row.title || '',
      projectName(item.row.cwd || ''), item.label].join(' '), rank[index])))
    : newest;
  const shown = order.slice(0, EVERYWHERE_SHOWN).map((index) => all[index]);
  const note = [];
  if (order.length > shown.length) note.push('The first ' + shown.length + ' of ' + order.length + (tokens.length ? ' matches' : '') + ' shown.');
  if (reading.length) note.push('Reading every saved session on ' + reading.join(', ') + '\u2026');
  if (partial.length) note.push('Only the newest 50 searched on ' + partial.join(', ') + ': the rest could not be read.');
  if (!tokens.length && reached.some((m) => (recent.get(m.name) || {}).more)) note.push('The newest 50 of each machine; a search looks through all of them.');
  const drawn = JSON.stringify([query, several, note, shown.map((item) => [item.on, item.row.sessionId, item.row.updatedAt, item.row.title, item.chain, item.open, !!item.terminal, savedOutcome(item.row)]),
    Math.floor(Date.now() / 60000)]);
  if (drawn === everywhereDrawn) return;
  everywhereDrawn = drawn;
  $('everywhere-count').textContent = tokens.length ? String(order.length) : '';
  $('everywhere-note').textContent = note.join(' ');
  const groups = new Map();
  for (const item of shown) {
    const key = projectName(item.row.cwd || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const list = $('everywhere');
  list.replaceChildren();
  for (const [key, items] of groups) {
    const line = el('li', 'project');
    line.append(el('bdi', 'pname', key));
    line.title = [...new Set(items.map((item) => (several ? item.label + ': ' : '') + item.row.cwd))].join('\n');
    list.append(line);
    for (const item of items) {
      const r = item.row;
      const title = name({id: r.sessionId, title: r.title, cwd: r.cwd});
      const row = el('li', 'session');
      const at = Date.parse(r.updatedAt);
      row.append(el('span', 'mark', ''), el('div', 'name', title),
        el('span', 'age', r.updatedAt ? age(Number.isNaN(at) ? r.updatedAt : localTime(item.on, at)) : ''));
      row.children[1].title = title;
      const where = el('div', 'where');
      if (several) where.append(el('span', 'tag', item.label));
      if (item.open) where.append(el('span', 'tag', item.terminal ? 'open in ' + heldBy(item.terminal, 'a terminal') : 'open'));
      const path = el('span', 'path');
      path.append(el('bdi', '', [r.cwd, item.chain].filter(Boolean).join(' \u00B7 ')));
      where.append(path);
      where.title = r.cwd;
      row.append(where);
      const outcome = savedOutcome(r);
      if (outcome) {
        row.append(el('div', 'outcome', outcome));
        row.lastChild.title = outcome;
      }
      row.onclick = item.terminal ? () => watchTerminal(item.on, item.terminal).catch(report)
        : () => onMachine(item.on, () => reopen(r));
      list.append(row);
    }
  }
  if (!shown.length) list.append(el('li', 'empty', all.length ? 'None matches.' : 'None.'));
}

// The saved sessions, a page of the agent's list at a time; the filter looks through those read.
let saved = {rows: [], cursor: null, reading: 0};

async function refreshSaved(more) {
  const reading = ++saved.reading;
  let result;
  try {
    result = await rpc('session/list', more === true && saved.cursor ? {cursor: saved.cursor} : {});
  } catch (error) {
    if (reading === saved.reading) $('saved').replaceChildren(el('li', 'error', error.message));
    return;
  }
  if (reading !== saved.reading) return;
  saved.rows = (more === true ? saved.rows : []).concat(result.sessions);
  saved.cursor = result.nextCursor || null;
  renderSaved();
}

// Scramjet's `/resume` ages: now, 5m, 3h, 2d, 1w, 4mo, 1y.
function age(when) {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(when)) / 60000));
  const days = Math.floor(minutes / 1440);
  if (Number.isNaN(minutes)) return when;
  if (minutes < 1) return 'now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  if (days < 7) return days + 'd';
  if (days < 30) return Math.floor(days / 7) + 'w';
  if (days < 365) return Math.floor(days / 30) + 'mo';
  return Math.floor(days / 365) + 'y';
}

// `/resume`'s forms of a next steps' chain (`parentSession`), `resumeChains`: each step a row
// where its age puts it, each step under the one before, or one row per chain that opens into
// its steps. Kept in this browser, `scramjet acp` not sending the user's; flat by default, as there.
const CHAIN_FORMS = ['flat', 'threaded', 'folded'];
// The first steps of the folded chains opened.
const openChains = new Set();
// `/resume`'s Ctrl+S: `threaded` forks under what they came from (`forkedFrom`), a query's
// matches best first; `recent` newest first, a query's matches too; `relevance` newest first, a
// query's matches best first.
const SORTS = ['threaded', 'recent', 'relevance'];
let savedSort = 'threaded';
// `/resume`'s Ctrl+N: only the sessions given a name (`named`), chains and forks linked among them.
let savedNamed = false;
// The saved row being renamed: its session and the box typed in, kept as the list is drawn again.
let renaming = null;

// The saved rows (newest first) as `/resume` lists them in `form`, as Scramjet's `listed`: each
// `{row, label, tree, head}`, `label` `chain N/M` for a step, `chain of M` for a chain's row
// (`head`, its newest step's `row`), `tree` the lines before it (`thread`); with `sort`
// `threaded`, forks under the sessions they came from. Chains and forks are linked among the
// rows read, so one cut by a page's end counts short until More; a chain with one step read is none.
function listed(rows, form, open, sort) {
  const at = new Map(rows.map((row, index) => [row.sessionId, index]));
  const find = (key) => rows.map((row, index) => {
    const found = at.get((((row._meta || {})[META] || {})[key]));
    return found === index ? undefined : found;
  });
  const before = find('parentSession');
  const forks = find('forkedFrom');
  const first = [], place = [], length = [], size = [];
  rows.forEach((_, index) => {
    let step = index;
    place[index] = 1;
    while (before[step] !== undefined && place[index] <= rows.length) {
      step = before[step];
      place[index] += 1;
    }
    first[index] = step;
  });
  rows.forEach((_, index) => {
    length[first[index]] = Math.max(length[first[index]] || 0, place[index]);
    size[first[index]] = (size[first[index]] || 0) + 1;
  });
  const chained = (index) => size[first[index]] > 1;
  const steps = (chain) => rows.map((_, index) => index).filter((index) => chained(index) && first[index] === chain);
  const nodes = [], rowOf = [], chainRow = [];
  rows.forEach((row, index) => {
    if (form !== 'folded' || !chained(index)) {
      rowOf[index] = nodes.length;
      nodes.push({session: index});
    } else if (chainRow[first[index]] === undefined) {
      chainRow[first[index]] = nodes.length;
      nodes.push({chain: first[index]});
      if (open.has(rows[first[index]].sessionId)) {
        for (const step of steps(first[index])) {
          rowOf[step] = nodes.length;
          nodes.push({session: step});
        }
      }
    }
  });
  const rowFor = (index) => rowOf[index] !== undefined ? rowOf[index] : chainRow[first[index]];
  const parents = nodes.map((node) => {
    if (node.session !== undefined && form === 'folded' && chained(node.session)) return chainRow[first[node.session]];
    if (node.session !== undefined && form === 'threaded' && before[node.session] !== undefined) return rowFor(before[node.session]);
    const index = node.session !== undefined ? node.session : node.chain;
    const fork = forks[index];
    if (sort !== 'threaded' || fork === undefined) return null;
    if (chained(index) && chained(fork) && first[fork] === first[index]) return null;
    const row = rowFor(fork);
    return row === undefined ? null : row;
  });
  // A threaded chain sits where its newest step is.
  const ranks = nodes.map((node, index) => node.session !== undefined && form === 'threaded' && chained(node.session)
    ? rowFor(steps(first[node.session])[0]) : index);
  return thread(parents, ranks).map(({at: index, tree}) => {
    const node = nodes[index];
    if (node.chain !== undefined) {
      const newest = rows[steps(node.chain)[0]];
      const all = steps(node.chain).map((step) => rows[step]);
      return {row: newest, label: 'chain of ' + length[node.chain], tree,
        head: {first: rows[node.chain].sessionId, open: open.has(rows[node.chain].sessionId), steps: all}};
    }
    const label = chained(node.session) ? 'chain ' + place[node.session] + '/' + length[first[node.session]] : '';
    return {row: rows[node.session], label, tree, head: null};
  });
}

// The order of rows whose `parents` are given, as Scramjet's `thread`: every row under its
// parent in their order, the top level by `ranks`; each `{at, tree}`, `tree` its lines' parts,
// `pipe` and `blank` for each level above, then `tee` or `elbow` (`├─`, `└─`) for its own.
function thread(parents, ranks) {
  const children = (parent) => parents.map((_, index) => index).filter((index) => parents[index] === parent);
  const order = [], seen = [];
  const roots = children(null).sort((a, b) => ranks[a] - ranks[b] || a - b);
  const unreached = parents.map((_, index) => index).filter((index) => parents[index] !== null);
  for (const root of roots.concat(unreached)) {
    if (seen[root]) continue;
    const stack = [[root, [], true]];
    while (stack.length) {
      const [index, continues, last] = stack.pop();
      if (seen[index]) continue;
      seen[index] = true;
      const tree = continues.map((on) => on ? 'pipe' : 'blank');
      if (continues.length) tree.push(last ? 'elbow' : 'tee');
      order.push({at: index, tree});
      const below = children(index).filter((child) => !seen[child]);
      for (let rank = below.length - 1; rank >= 0; rank--) {
        // As in Scramjet, a root's own line does not continue past its children.
        stack.push([below[rank], continues.concat(continues.length > 0 && !last), rank + 1 === below.length]);
      }
    }
  }
  return order;
}

function chainForm() {
  const form = localStorage.getItem('chains');
  return CHAIN_FORMS.includes(form) ? form : 'flat';
}

function renderSaved() {
  const list = $('saved');
  const form = chainForm();
  const isNamed = (row) => ((row._meta || {})[META] || {}).named === true;
  const kept = savedNamed ? saved.rows.filter(isNamed) : saved.rows;
  const rows = listed(kept, form, openChains, savedSort);
  const chained = rows.some((item) => item.label);
  const forms = $('saved-chains');
  forms.hidden = !chained;
  forms.replaceChildren(el('span', '', 'Chains'));
  for (const each of CHAIN_FORMS) {
    const button = el('button', 'small' + (each === form ? ' chosen' : ''), each);
    button.type = 'button';
    button.onclick = () => {
      localStorage.setItem('chains', each);
      renderSaved();
    };
    forms.append(button);
  }
  const tokens = searchTokens($('saved-filter').value);
  const sorts = $('saved-sort');
  const forked = saved.rows.some((row) => ((row._meta || {})[META] || {}).forkedFrom);
  sorts.hidden = !tokens.length && !forked;
  sorts.replaceChildren(el('span', '', 'Sort'));
  for (const each of SORTS) {
    const button = el('button', 'small' + (each === savedSort ? ' chosen' : ''), each);
    button.type = 'button';
    button.onclick = () => {
      savedSort = each;
      renderSaved();
    };
    sorts.append(button);
  }
  const show = $('saved-named');
  show.hidden = !savedNamed && !saved.rows.some(isNamed);
  show.replaceChildren(el('span', '', 'Show'));
  for (const [label, only] of [['all', false], ['named', true]]) {
    const button = el('button', 'small' + (only === savedNamed ? ' chosen' : ''), label);
    button.type = 'button';
    button.onclick = () => {
      savedNamed = only;
      renderSaved();
    };
    show.append(button);
  }
  // As `/resume` searches a session: its id and name (here the name or first prompt), a chain's
  // row by all its steps'; a query's matches best first, the newest first among equals (`recent`:
  // in the list's order), without their tree lines.
  const text = (row) => row.sessionId + ' ' + (row.title || '');
  const newest = rows.map((_, index) => index)
    .sort((a, b) => (Date.parse(rows[b].row.updatedAt) || 0) - (Date.parse(rows[a].row.updatedAt) || 0));
  const rank = [];
  newest.forEach((index, order) => { rank[index] = order; });
  const matched = searchRows(tokens, rows.map((item, index) =>
    haystack((item.head ? item.head.steps : [item.row]).map(text).join(' '), rank[index])));
  if (savedSort === 'recent') matched.sort((a, b) => a - b);
  const shown = matched.map((index) => rows[index]);
  const typing = renaming && document.activeElement === renaming.input;
  list.replaceChildren();
  for (const item of shown) {
    const row = item.row;
    const meta = (row._meta || {})[META] || {};
    // As `/resume`'s line: its name, else a chain's step by its latest `completed` summary, else
    // its first prompt; then its chain and its items.
    const summary = meta.named !== true && item.label && typeof meta.summary === 'string' ? plainLine(meta.summary) : '';
    const items = Number.isInteger(meta.itemCount) ? meta.itemCount + (meta.itemCount === 1 ? ' item' : ' items') : '';
    const entry = sessionRow(summary || row.title || row.sessionId, row.cwd, row.updatedAt,
      [item.label, items].filter(Boolean).join(' \u00B7 '));
    if (meta.named === true) entry.classList.add('named');
    if (!tokens.length && item.tree.length) {
      const tree = el('span', 'tree');
      for (const part of item.tree) tree.append(el('span', part));
      entry.classList.add('treed');
      entry.insertBefore(tree, entry.querySelector('.name'));
    }
    if (item.head) {
      const head = item.head;
      entry.classList.add('chain');
      entry.querySelector('.mark').textContent = head.open ? '⊟' : '⊞';
      entry.setAttribute('aria-expanded', head.open);
      entry.title = (head.open ? 'Close' : 'Open') + ' the chain';
      entry.onclick = () => {
        if (head.open) openChains.delete(head.first);
        else openChains.add(head.first);
        renderSaved();
      };
    } else {
      const open = sessions.has(row.sessionId);
      const where = entry.querySelector('.where');
      if (open) {
        entry.insertBefore(el('span', 'tag', 'Open here'), where);
      } else if (renaming && renaming.sessionId === row.sessionId) {
        entry.querySelector('.name').replaceWith(renaming.input);
      } else {
        const actions = el('span', 'actions');
        actions.append(renameButton(row), deleteButton(row));
        entry.insertBefore(actions, where);
      }
      entry.onclick = () => reopen(row);
    }
    list.append(entry);
  }
  const none = !saved.rows.length ? 'None.' : savedNamed && !kept.length ? 'No named sessions.' : 'None matches.';
  if (!shown.length) list.append(el('li', 'empty', none));
  if (typing && renaming.input.isConnected) renaming.input.focus();
  $('saved-more').hidden = !saved.cursor;
  renderProjects();
}

// Scramjet's selector search (its `fuzzy.rs`): whitespace-separated words matched fuzzily, a
// `"quoted phrase"` as a substring, a query starting `re:` one case-insensitive regular
// expression; scores in tenths of Scramjet's, lower first.
function searchTokens(query) {
  const trimmed = query.trim();
  if (trimmed.startsWith('re:')) {
    const pattern = trimmed.slice(3).trim();
    let regex = null;
    try {
      regex = pattern ? new RegExp(pattern, 'i') : null;
    } catch {
      regex = null;
    }
    return [{regex}];
  }
  const lower = trimmed.toLowerCase();
  const fuzzy = (word) => ({fuzzy: [...word]});
  const tokens = [];
  let word = '', quoted = false;
  const flush = (phrase) => {
    const part = word.trim();
    if (part) tokens.push(phrase ? {phrase: collapse(part)} : fuzzy(part));
    word = '';
  };
  for (const ch of lower) {
    if (ch === '"') {
      flush(quoted);
      quoted = !quoted;
    } else if (/\s/.test(ch) && !quoted) {
      flush(false);
    } else {
      word += ch;
    }
  }
  if (quoted) return lower.split(/\s+/).filter(Boolean).map(fuzzy);
  flush(false);
  return tokens;
}

function collapse(text) {
  return text.split(/\s+/).filter(Boolean).join(' ');
}

// A row's text to search; among equal scores the lower `tie` comes first.
function haystack(text, tie) {
  const lower = text.toLowerCase();
  return {lower, chars: [...lower], collapsed: collapse(lower), tie};
}

// The indices of the rows every token matches, best first, then by tie, then in order.
function searchRows(tokens, rows) {
  if (!tokens.length) return rows.map((_, index) => index);
  const matches = [];
  rows.forEach((row, index) => {
    let total = 0;
    for (const token of tokens) {
      const score = tokenScore(token, row);
      if (score === null) return;
      total += score;
    }
    matches.push([total, index]);
  });
  matches.sort((a, b) => a[0] - b[0] || rows[a[1]].tie - rows[b[1]].tie || a[1] - b[1]);
  return matches.map(([, index]) => index);
}

function tokenScore(token, row) {
  const before = (text, at) => [...text.slice(0, at)].length;
  if (token.phrase !== undefined) {
    const at = row.collapsed.indexOf(token.phrase);
    return at < 0 ? null : before(row.collapsed, at);
  }
  if (token.regex !== undefined) {
    const found = token.regex && token.regex.exec(row.lower);
    return found ? before(row.lower, found.index) : null;
  }
  const score = fuzzyScore(token.fuzzy, row.chars);
  if (score !== null) return score;
  const swapped = swappedQuery(token.fuzzy);
  const again = swapped && fuzzyScore(swapped, row.chars);
  return again === null ? null : again + 50;
}

// Scramjet's `fuzzyMatch`: the query's characters in order, consecutive and word-start matches
// better, gaps and late matches worse, the whole text best.
function fuzzyScore(query, text) {
  if (query.length > text.length) return null;
  let score = 0, matched = 0, last = -1, run = 0;
  for (let at = 0; at < text.length && matched < query.length; at++) {
    if (text[at] !== query[matched]) continue;
    if (last === at - 1) {
      run += 1;
      score -= run * 50;
    } else {
      run = 0;
      if (last >= 0) score += (at - last - 1) * 20;
    }
    if (at === 0 || /\s/.test(text[at - 1]) || '-_./:'.includes(text[at - 1])) score -= 100;
    score += at;
    last = at;
    matched += 1;
  }
  if (matched < query.length) return null;
  return query.join('') === text.join('') ? score - 1000 : score;
}

// `abc12` as `12abc` and `12abc` as `abc12`, as Scramjet retries such a query.
function swappedQuery(query) {
  const digit = (ch) => ch >= '0' && ch <= '9';
  const split = query.findIndex((ch) => digit(ch) !== digit(query[0]));
  if (split < 0) return null;
  const head = query.slice(0, split), tail = query.slice(split);
  const letters = (part) => part.every((ch) => ch >= 'a' && ch <= 'z');
  const digits = (part) => part.every(digit);
  return (letters(head) && digits(tail)) || (digits(head) && letters(tail)) ? tail.concat(head) : null;
}

// The projects a new session could start in, so a phone need not type a path: the one used
// last, the machine's own, then those of open and saved sessions, newest first.
function renderProjects() {
  chips($('projects'), [localStorage.getItem(keyed('cwd')), project,
    ...[...sessions.values()].map((s) => s.cwd), ...saved.rows.map((row) => row.cwd)], $('cwd'), renderProjects);
}

function chips(box, known, input, again) {
  const projects = [...new Set(known.filter(Boolean))].slice(0, 8);
  box.replaceChildren();
  if (projects.length < 2) return;
  const tail = (cwd, parts) => cwd.split(/[\\/]/).filter(Boolean).slice(-parts).join('/') || cwd;
  for (const cwd of projects) {
    const short = tail(cwd, 1);
    const same = projects.filter((other) => tail(other, 1) === short).length > 1;
    const button = el('button', 'small' + (cwd === input.value.trim() ? ' chosen' : ''),
      same ? tail(cwd, 2) : short);
    button.type = 'button';
    button.title = cwd;
    button.onclick = () => {
      input.value = cwd;
      again();
    };
    box.append(button);
  }
}

// As `/resume`'s Ctrl+R: the row's name in a box, its name given or empty, Enter saving it and
// Escape leaving it.
function renameButton(row) {
  const button = el('button', 'action', 'Rename');
  button.type = 'button';
  button.onclick = (event) => {
    event.stopPropagation();
    const meta = (row._meta || {})[META] || {};
    const input = el('input', 'name');
    input.value = meta.named === true ? row.title || '' : '';
    input.placeholder = 'Rename session';
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Rename session');
    input.onclick = (click) => click.stopPropagation();
    const mine = {sessionId: row.sessionId, input, saving: false};
    const leave = () => {
      if (renaming !== mine) return;
      renaming = null;
      renderSaved();
    };
    input.onkeydown = async (key) => {
      key.stopPropagation();
      if (key.key === 'Escape') {
        key.preventDefault();
        leave();
      }
      if (key.key !== 'Enter' || key.isComposing || mine.saving) return;
      key.preventDefault();
      const name = input.value.split(/\s+/).filter(Boolean).join(' ');
      if (!name) return;
      mine.saving = input.disabled = true;
      try {
        await rpc(EXT + 'rename', {sessionId: row.sessionId, name}, {cwd: row.cwd});
        row.title = name;
        row._meta = {...row._meta, [META]: {...meta, named: true}};
        leave();
      } catch (error) {
        mine.saving = input.disabled = false;
        input.focus();
        report(error);
      }
    };
    // Left when the focus goes elsewhere, not when the list is drawn again around it.
    input.onblur = () => setTimeout(() => {
      if (!mine.saving && document.activeElement !== input) leave();
    });
    renaming = mine;
    renderSaved();
    input.focus();
  };
  return button;
}

// Deleted on a second press, so a stray tap deletes nothing.
function deleteButton(row) {
  const button = el('button', 'action', 'Delete');
  button.type = 'button';
  button.onclick = async (event) => {
    event.stopPropagation();
    if (!button.classList.contains('confirm')) {
      button.classList.add('confirm');
      button.textContent = 'Delete it?';
      setTimeout(() => {
        button.classList.remove('confirm');
        button.textContent = 'Delete';
      }, 4000);
      return;
    }
    button.disabled = true;
    try {
      await rpc('session/delete', {sessionId: row.sessionId});
      saved.rows = saved.rows.filter((other) => other.sessionId !== row.sessionId);
      renderSaved();
    } catch (error) {
      button.disabled = false;
      report(error);
    }
  };
  return button;
}

async function reopen(saved) {
  if (sessions.has(saved.sessionId)) return select(saved.sessionId);
  await load(saved, true).catch((error) => {
    showList(true);
    report(error);
  });
}

async function load(saved, show) {
  const s = session(saved.sessionId);
  // What the relay still holds of it is from before it was closed: its history starts again with the load.
  s.lastSeq = seq;
  s.cwd = saved.cwd;
  s.title = saved.title;
  s.named = saved.named ?? namedOf(saved);
  if (show) select(saved.sessionId);
  try {
    await rpc('session/load', {sessionId: saved.sessionId, cwd: saved.cwd, mcpServers: []}, {title: saved.title, named: s.named});
  } catch (error) {
    sessions.delete(saved.sessionId);
    throw error;
  }
}

// A session the agent held when it exited, opened again in the agent started anew.
async function reopenExited(s, show = true) {
  sessions.delete(s.id);
  const saved = {sessionId: s.id, cwd: s.cwd, title: s.title, named: s.named};
  try {
    if (s.watched === null) await load(saved, show);
    else await watchTerminal(machine, {...saved, pid: s.watched.pid, client: s.watched.client}, show);
  } catch (error) {
    if (show) showList(true);
    else renderList();
    if (error.code !== NOT_FOUND) return report(error);
    // Scramjet saves a session at its first prompt: one never prompted has no file to load.
    rpc('session/close', {sessionId: s.id}).catch(report);
    note((s.title || 'A session') + ' had nothing in it yet, so nothing was saved to reopen: it is closed.');
  }
}

async function reopenEveryExited(shown) {
  const rest = [...sessions.values()].filter((s) => s.exited && s !== shown);
  await reopenExited(shown);
  for (const s of rest) if (sessions.get(s.id) === s && s.exited) await reopenExited(s, false);
}

// A session a terminal holds, followed read-only: its conversation as its file grows.
async function watchTerminal(on, t, show = true) {
  const extra = {cwd: t.cwd, title: t.title || null, named: t.named ?? namedOf(t), pid: t.pid, client: t.client || null};
  const params = {sessionId: t.sessionId};
  if (on !== machine) {
    const path = on ? '/m/' + encodeURIComponent(on) + '/api/rpc' : '/api/rpc';
    const reply = await api(path, {method: EXT + 'watch', params, ...extra});
    if (reply.error) throw new Error(reply.error.message || JSON.stringify(reply.error));
    return opened({machine: on, session: t.sessionId});
  }
  const known = sessions.get(t.sessionId);
  if (known && known.watched !== null && !known.watchEnded) return show && select(t.sessionId);
  const s = session(t.sessionId);
  s.lastSeq = seq;
  Object.assign(s, {cwd: t.cwd, title: t.title || null, named: extra.named, watched: {pid: t.pid, client: extra.client}, watchEnded: null});
  if (show) select(t.sessionId);
  try {
    await rpc(EXT + 'watch', params, extra);
  } catch (error) {
    sessions.delete(t.sessionId);
    if (show) showList(true);
    throw error;
  }
}

function showList(replace) {
  leave();
  if (current) previous = current;
  current = null;
  localStorage.removeItem(keyed('current'));
  mark(atRail ? '#/' : address(machine), replace);
  $('view').hidden = true;
  $('sessions').hidden = atRail;
  $('home').hidden = !atRail;
  document.body.classList.toggle('at-rail', atRail);
  document.body.classList.toggle('machine', !atRail);
  renderList();
  if (atRail) renderStart();
  else renderMachine();
  if (starting && !atRail) focusStart();
  if (pending && pending.machine === machine && !atRail) {
    const run = pending.run;
    pending = null;
    run();
  }
  nextAsk();
}

// What a machine's newer release asks of the user: the server keeps its version until restarted.
function updateText(state, label) {
  return 'Flightdeck ' + state.update + ' is out (' + label + ' runs ' + state.version + '): run `flightdeck update` on ' +
    label + ', then restart its Flightdeck. Its open sessions stay saved, to reopen.';
}

// A machine's place: its line, then, below its sessions, its usage, its providers and its
// settings, read again each time the place is shown.
const place = {usage: 0, providers: 0};

function renderMachine() {
  const state = machineState;
  const line = $('machine-line');
  const parts = [machine ? '' : 'home'];
  if (!state) parts.push('not reached' + (machineError ? ': ' + machineError : ''));
  else {
    if (state.agent && state.agent.version) parts.push('Scramjet ' + state.agent.version);
    if (state.version) parts.push('Flightdeck ' + state.version);
  }
  line.replaceChildren(el('b', '', machine || homeName), ' ', el('span', state ? 'up' : 'down', '\u25CF'), ' ',
    el('span', 'dim', parts.filter(Boolean).join(' \u00B7 ')));
  if (state && state.update) line.append(el('span', 'update', updateText(state, machine || homeName)));
  $('machine-more').hidden = !state;
  if (!state) return;
  readUsage();
  readProviders();
}

async function readUsage() {
  const reading = ++place.usage;
  const body = $('machine-usage');
  body.replaceChildren(el('p', 'reason', 'Reading the saved sessions\u2026'));
  let result;
  try {
    result = await rpc(EXT + 'usage', {});
  } catch (error) {
    if (reading === place.usage) body.replaceChildren(el('p', 'reason', error.message));
    return;
  }
  if (reading !== place.usage) return;
  body.replaceChildren();
  machineUsage(body, result);
}

// Whether the sign-in is made: undefined from a Scramjet before 2.450.0, which does not say.
function signedInTo(method) {
  return ((method._meta || {})[META] || {}).signedIn;
}

// The machine's sign-ins, each offered the way that changes it (both ways where the agent does
// not say which are made), then the providers that take an API key.
async function readProviders() {
  const reading = ++place.providers;
  const list = $('providers');
  const told = $('providers-note');
  let methods;
  try {
    methods = (await rpc('authMethods', {})).authMethods || [];
  } catch (error) {
    if (reading !== place.providers) return;
    list.replaceChildren();
    $('provider-keys').replaceChildren();
    told.textContent = error.message;
    return;
  }
  if (reading !== place.providers) return;
  authMethods = methods;
  told.textContent = methods.length ? '' : 'This agent offers no sign-in.';
  const action = (text, run) => {
    const button = el('button', 'small', text);
    button.type = 'button';
    button.onclick = () => run().catch((error) => { $('providers-said').textContent = error.message; });
    return button;
  };
  list.replaceChildren(...methods.map((method) => {
    const row = el('li', 'session');
    const actions = el('span', 'actions');
    const signed = signedInTo(method);
    if (signed !== true) {
      actions.append(action('Sign in', async () => {
        await rpc('authenticate', {methodId: method.id});
        note('Signing in to ' + method.name + '\u2026');
      }));
    }
    if (signed !== false) {
      actions.append(action('Sign out', async () => {
        await rpc('logout', {_meta: {[META]: {methodId: method.id}}});
        note('Signed out of ' + method.name + '.');
      }));
    }
    const name = el('span', 'name', method.name);
    if (signed) name.append(el('span', 'dim', ' \u2713 signed in'));
    row.append(el('span', 'mark', '\u00B7'), name, actions);
    if (method.description) row.append(el('div', 'where', method.description));
    return row;
  }));
  const keys = el('div');
  await apiKeys(keys, told, readProviders);
  if (reading === place.providers) $('provider-keys').replaceChildren(...keys.childNodes);
}

$('usage-refresh').onclick = readUsage;
$('reload-settings').onclick = async () => {
  const button = $('reload-settings');
  button.disabled = true;
  try {
    await rpc(EXT + 'reload', {});
    $('reload-said').textContent = 'Settings, command sets and models read again.';
    readProviders();
  } catch (error) {
    $('reload-said').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

async function select(id, keepList) {
  const s = sessions.get(id);
  if (!s) return;
  if (id !== current) {
    leave();
    restoreDraft(id);
  }
  current = id;
  atRail = false;
  localStorage.setItem(keyed('current'), id);
  mark(address(machine, id), keepList);
  $('view').hidden = false;
  $('home').hidden = true;
  document.body.classList.remove('at-rail', 'machine');
  $('sessions').hidden = true;
  $('transcript').replaceChildren(s.view);
  renderList();
  renderControls();
  renderCommands();
  nextAsk();
  await build(s);
  if (sessions.get(s.id) !== s) return settleLeft(s);
  renderControls();
  scrollDown();
  readFiled(s);
  readEarlier(s);
  if (started === id) {
    started = null;
    whatsNew(id).catch(report);
  }
}

// The session's view from the relay's history of it, once per page.
async function build(s) {
  if (s.built) return;
  if (s.loading) return s.loading;
  s.loading = (async () => {
    try {
      const history = await api('history?session=' + encodeURIComponent(s.id));
      if (!history.complete) s.view.append(el('div', 'item notice', 'Earlier messages of this session are no longer held here.'));
      for (const event of history.events) apply(s, event);
    } finally {
      const pending = s.pending.splice(0);
      s.loading = false;
      s.built = true;
      for (const event of pending) apply(s, event);
      if (s.exited) noticeExited(s);
    }
  })();
  return s.loading;
}

function elapsed(since) {
  return lasted(Math.max(0, Math.floor((Date.now() - since) / 1000)));
}

function lasted(seconds) {
  return seconds === 0 ? '' : seconds < 60 ? ' ' + seconds + 's'
    : ' ' + Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}

function waitingSince(since) {
  return 'Waiting for you' + elapsed(since);
}

function doing(what) {
  return {what, since: Date.now(), until: null, escape: 'interrupt'};
}

// What the turn does now, as the full screen's status line words it, from when the page learned
// of it.
function track(s, event) {
  if (event.kind === 'prompt' || event.kind === 'job') {
    if (!s.activity) s.activity = doing('Working');
    return;
  }
  if (event.kind === 'turn') {
    if (!event.running) s.activity = null;
    return;
  }
  if (event.kind !== 'acp' || !s.activity) return;
  const m = event.message;
  if (m.method === EXT + 'status') {
    const p = m.params;
    // A wait's text ends with its seconds left, which the line counts down.
    s.activity = {what: p.delayMs ? p.text.replace(/ \d+s$/, '') : p.text, since: Date.now(),
      until: p.delayMs ? Date.now() + p.delayMs : null,
      escape: p.state === 'waiting' || p.state === 'preparing' ? 'interrupt' : 'cancel'};
    return;
  }
  const u = m.method === 'session/update' && m.params.update;
  if (!u) return;
  const what = {agent_thought_chunk: 'Thinking', agent_message_chunk: 'Responding'}[u.sessionUpdate]
    || u.sessionUpdate === 'tool_call_update' && {in_progress: 'Running', completed: 'Working', failed: 'Working'}[u.status];
  if (what && (s.activity.what !== what || s.activity.until)) s.activity = doing(what);
}

function activityLine(a) {
  const left = a.until ? ' ' + Math.max(0, Math.ceil((a.until - Date.now()) / 1000)) + 's' : elapsed(a.since);
  return a.what + left + ' (Esc to ' + a.escape + ')';
}

// When the session's oldest approval or question still waiting came.
function askedSince(s) {
  let since = null;
  for (const request of asked.values()) {
    if (request.params && request.params.sessionId === s.id && (since === null || request.received < since)) {
      since = request.received;
    }
  }
  return since;
}

// As the full screen's status line: what the turn does after a spinner, the wait while the turn
// asks, and from a turn's end until the user sends or types. `[spinning, text]`.
function statusLine(s) {
  if (s.running) {
    const since = askedSince(s);
    if (since !== null) return [false, waitingSince(since)];
    return [true, activityLine(s.activity || doing('Working'))];
  }
  if (s.bash) return [false, 'Running a ! command…'];
  if (!s.handed) return [false, ''];
  return [false, waitingSince(s.handed)];
}

const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';

function drawStatus(s) {
  const [spinning, text] = statusLine(s);
  const box = $('status');
  if (!spinning) {
    if (box.textContent !== text || box.firstElementChild) box.textContent = text;
    return;
  }
  if (!box.firstElementChild) box.replaceChildren(el('span', 'spinner'), document.createTextNode(''));
  box.firstChild.textContent = SPINNER[Math.floor(Date.now() / 80) % SPINNER.length];
  box.lastChild.textContent = ' ' + text;
}

function refreshStatus() {
  const s = sessions.get(current);
  if (s && s.watched === null) drawStatus(s);
}

setInterval(() => {
  const s = sessions.get(current);
  if (s && (s.running || s.handed)) refreshStatus();
}, 80);

setInterval(() => {
  const s = sessions.get(current);
  if (s && s.running) for (const node of s.view.querySelectorAll('.tool.in_progress')) tookView(node);
}, 1000);

function renderControls() {
  const s = sessions.get(current);
  if (!s) return;
  const watched = s.watched !== null;
  $('prompt-form').hidden = watched || !!s.exited;
  $('held').hidden = $('prompt-form').hidden;
  $('watching').hidden = !watched && !s.exited;
  renderQueued(s);
  if (s.exited && s.reopening) {
    $('watching').replaceChildren('The agent exited. Reopening\u2026');
    $('status').textContent = '';
    return;
  }
  if (s.exited) {
    const again = el('button', '', watched ? 'Follow again' : 'Reopen');
    again.type = 'button';
    again.onclick = () => reopenExited(s);
    $('watching').replaceChildren('The agent exited. ', again);
    const others = [...sessions.values()].filter((other) => other.exited && other !== s).length;
    if (others) {
      const all = el('button', '', 'Reopen all ' + (others + 1));
      all.type = 'button';
      all.onclick = () => reopenEveryExited(s);
      $('watching').append(' ', all);
    }
    $('status').textContent = '';
    return;
  }
  if (watched) {
    const by = heldBy(s.watched, 'its terminal');
    $('watching').textContent = s.watchEnded
      ? by[0].toUpperCase() + by.slice(1) + ' no longer holds it: ' + s.watchEnded + '. Open it from Saved to go on here.'
      : 'Driven in ' + by + ' (process ' + s.watched.pid + '): shown read-only here; answer and type there.';
    $('status').textContent = '';
    return;
  }
  $('send').hidden = false;
  $('cancel').hidden = !s.running && !s.bash;
  drawStatus(s);
  renderPlace(s);
  renderUsage(s);
  const asking = !!s.question && !s.running;
  $('asked').hidden = !asking;
  $('asked').textContent = asking ? 'Your next message answers: ' + plainLine(s.question) : '';
  $('prompt').placeholder = asking ? 'Your answer' : PLACEHOLDER;
  renderOptions(s);
}

// Each open session's directory, branch and the branch's open pull request as its machine reads
// them, the branch read again with every state.
function placed(state) {
  if (!state || state.error) return;
  for (const read of state.sessions) {
    const s = sessions.get(read.sessionId);
    const pull = read.pull || null;
    if (!s || !read.place || (s.place === read.place && s.pull === pull)) continue;
    s.place = read.place;
    s.pull = pull;
    if (s.id === current) renderPlace(s);
  }
}

// The bar's left, as the full screen's: where the session is, its name, then its modes.
function renderPlace(s) {
  $('place-text').textContent = s.place || s.cwd;
  $('place-pull').textContent = s.pull ? 'PR #' + s.pull : '';
  $('place-name').textContent = s.title || '';
  $('place').title = [s.cwd, s.title].filter(Boolean).join(' \u00b7 ');
  $('place-sandbox').textContent = s.sandbox && s.sandbox !== 'danger-full-access' ? 'sandbox ' + s.sandbox : '';
  separateBar();
  if (s.sandbox !== undefined) return;
  s.sandbox = null;
  rpc(EXT + 'state', {sessionId: s.id}).then((state) => sandboxed(s.id, state.sandbox)).catch(() => {
    // A Scramjet without `state` shows no sandbox mode in the bar; nothing else depends on it.
  });
}

function sandboxed(sessionId, mode) {
  const s = sessions.get(sessionId);
  if (!s || !mode) return;
  s.sandbox = mode;
  if (s.id === current) renderPlace(s);
}

// The full screen's `bottom` setting, as the shown machine's agent told it; `bar` by default.
function bottom() {
  const named = display && display.bottom;
  return ['pi', 'boxed', 'composer', 'bar'].includes(named) ? named : 'bar';
}

// The bottom's layout: `pi` says where the session is on a row of its own with ` • ` between,
// then the counts with the model at the right; `boxed` where at the left with the modes at the
// right, then the figures with the model at the right; `composer` those two rows the other way
// round; `bar` all on a row, ` · ` between (CSS lays out each).
function showBottom() {
  const shown = bottom();
  if ($('prompt-form').dataset.bottom === shown) return;
  $('prompt-form').dataset.bottom = shown;
  $('held').dataset.bottom = shown;
  const s = sessions.get(current);
  if (s) renderUsage(s);
  separateBar();
}

function separateBar() {
  for (const id of ['place', 'modes', 'bar-where', 'usage', 'figures']) separate($(id));
}

// What goes between a box's segments: under `pi`, ` • ` where the session is; ` · ` elsewhere.
function betweenOf(box) {
  return bottom() === 'pi' && box.closest('#bar-where') ? ' \u2022 ' : ' \u00b7 ';
}

// `box`'s segments with text, ` · ` between them; those without hidden.
function separate(box) {
  for (const node of box.querySelectorAll(':scope > .between')) node.remove();
  const between = betweenOf(box);
  let first = true;
  for (const node of [...box.children]) {
    node.hidden = !node.textContent;
    if (node.hidden) continue;
    if (!first) node.before(el('span', 'between', between));
    first = false;
  }
  trimBetweens();
}

// As the full screen's, ` \u00b7 ` only between segments on one row: taking no room at the start
// of a row, nor at its end (so a row at the right ends at the edge) unless the next segment
// would then fit beside it.
function trimBetweens() {
  for (const node of $('bar').querySelectorAll('.between')) {
    node.style.visibility = '';
    node.style.display = '';
    const at = node.getBoundingClientRect();
    const shown = [drawnSegment(node, 'previousElementSibling', 'lastElementChild'), drawnSegment(node, 'nextElementSibling', 'firstElementChild')];
    if (!shown[0] || !shown[1]) continue;
    const [before, after] = shown.map((segment) => segment.getBoundingClientRect());
    if (Math.abs(before.bottom - at.bottom) > 1) node.style.display = 'none';
    else if (Math.abs(after.top - at.top) > 1) {
      node.style.display = 'none';
      if (Math.abs(shown[1].getBoundingClientRect().top - at.top) <= 1) {
        node.style.display = '';
        node.style.visibility = 'hidden';
      }
    }
  }
}
new ResizeObserver(trimBetweens).observe($('bar'));

// The shown segment beside `node` that has a box of its own, inside a box laid out as its contents.
function drawnSegment(node, step, inner) {
  let shown = node[step];
  while (shown && (shown.hidden || getComputedStyle(shown).display === 'contents')) {
    shown = shown.hidden ? shown[step] : shown[inner];
  }
  return shown;
}

// A thinking level's color, as the full screen's prompt rules and the bar's mark take it.
function levelClass(level) {
  const known = {minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh'};
  return 'level-' + (known[level] || 'off');
}

// The bar's right end, as the full screen's: `▌` in the level's color, then the model, after its
// provider when the models are several providers', and the level; each a list to choose from.
function renderOptions(s) {
  const box = $('options');
  const drawn = JSON.stringify([s.configOptions, s.nextLevel]);
  if (box.dataset.for === s.id && box.dataset.options === drawn) return;
  box.dataset.for = s.id;
  box.dataset.options = drawn;
  box.replaceChildren();
  $('place-autopilot').replaceChildren();
  const levels = option(s, 'thought_level');
  const value = levels && (s.nextLevel !== undefined ? s.nextLevel : levels.currentValue);
  const level = value && value !== 'default' ? value : null;
  $('prompt-form').classList.remove(...[...$('prompt-form').classList].filter((name) => name.startsWith('level-')));
  $('prompt-form').classList.add(levelClass(level));
  box.append(el('span', 'mark', '\u258c'), ' ');
  for (const option of s.configOptions) {
    if (option.type === 'boolean') $('place-autopilot').append(control(s, option));
    else if (option.id === 'model') box.append(control(s, option, modelText(option)));
    else if (option.id === 'thought_level') {
      if (level || choices(option).length > 1) box.append(control(s, option, ' \u2022 ' + levelText(level)));
    } else box.append(' ', control(s, option, shown(option)));
  }
  separateBar();
}

function modelText(models) {
  const groups = (models.options || []).filter((entry) => entry.group !== undefined);
  const group = groups.find((entry) => entry.options.some((choice) => choice.value === models.currentValue));
  if (!group || group.group === '_none') return models.currentValue;
  const id = models.currentValue.startsWith(group.group + '/') ? models.currentValue.slice(group.group.length + 1) : models.currentValue;
  return groups.length > 1 ? '(' + group.group + ') ' + id : id;
}

function levelText(level) {
  if (!level) return 'default';
  return level === 'none' || level === 'off' ? 'thinking off' : level;
}

// An option as a control: a checkbox, or a list drawn as the text `drawn`, which it lies over.
function control(s, option, drawn) {
  const set = (value) => rpc('session/set_config_option', {sessionId: s.id, configId: option.id, value}).catch(report);
  if (option.type === 'boolean') {
    const label = el('label', '', option.name.toLowerCase());
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!option.currentValue;
    box.onchange = () => set(box.checked);
    label.prepend(box);
    return label;
  }
  const select = selectOf(option);
  select.dataset.option = option.id;
  select.value = option.currentValue;
  select.onchange = () => set(select.value);
  const pick = el('span', 'pick');
  pick.title = option.name;
  pick.append(el('span', 'drawn', drawn), select);
  return pick;
}

function selectOf(option) {
  const select = el('select');
  select.setAttribute('aria-label', option.name);
  for (const entry of option.options || []) {
    if (entry.group !== undefined) {
      const group = el('optgroup');
      group.label = entry.name;
      for (const choice of entry.options) group.append(choiceOf(choice));
      select.append(group);
    } else select.append(choiceOf(entry));
  }
  return select;
}

function choiceOf(choice) {
  const node = el('option', '', choice.name);
  node.value = choice.value;
  return node;
}

// A failure as the page shows it, with a way to sign in when that is what is missing.
// A turn that failed, as the full screen ends it (`Error: …`); Scramjet replays a saved one as a
// message of its own, which the page draws the same.
const TURN_FAILED = -32603;
const REPLAYED_FAILURE = 'The turn failed: ';

function turnFailure(error) {
  const said = plain({message: 'The turn failed', ...error});
  if (said.message !== error.message || (error.code !== TURN_FAILED && error.code !== AUTH_REQUIRED)) return said;
  return {...said, message: 'Error: ' + said.message};
}

function failure(error) {
  const node = el('div', 'item failed-turn', error.message);
  if (error.code === AUTH_REQUIRED) {
    const button = el('button', 'small', 'Sign in');
    button.type = 'button';
    button.onclick = () => openSignIn();
    node.append(' ', button);
  }
  return node;
}

function report(error) {
  const s = sessions.get(current);
  if (s && !$('view').hidden) {
    s.view.append(failure(error));
    scrollDown();
  } else {
    $('nav-note').replaceChildren(failure(error));
  }
}

// What a sign-in or sign-out came to: beside the sessions, and in the session shown.
function note(text, muted = true) {
  $('nav-note').replaceChildren(el('div', 'item notice', text));
  $('providers-said').textContent = text;
  if (current) say(current, text, muted);
}

function methodName(id) {
  const method = authMethods.find((method) => method.id === id);
  return method ? method.name : id;
}

// A sign-in offered where no session is shown (a machine's place): the sign-ins and the API
// keys over the page.
async function openSignIn() {
  if (current && !$('view').hidden) return loginPicker(current);
  $('signin-note').textContent = '';
  const list = $('signin-list');
  list.replaceChildren();
  hold($('signin-pane'), false);
  $('signin-pane').focus();
  try {
    authMethods = (await rpc('authMethods', {})).authMethods || [];
  } catch (error) {
    $('signin-note').textContent = error.message;
    return;
  }
  if (!authMethods.length) $('signin-note').textContent = 'This agent offers no sign-in.';
  for (const method of authMethods) {
    const signed = signedInTo(method);
    const button = el('button', '', method.name);
    button.type = 'button';
    if (signed) button.append(el('span', 'dim', ' \u2713 signed in'));
    button.append(el('span', 'reason', signed ? 'Signed in; signing in again replaces the saved sign-in' : method.description));
    button.onclick = () => {
      closeSignIn();
      signInTo(method).catch(report);
    };
    list.append(button);
  }
  await apiKeys(list, $('signin-note'), closeSignIn);
}

async function signInTo(method, enterprise) {
  await rpc('authenticate', {methodId: method.id, ...(enterprise ? {_meta: {[META]: {enterprise}}} : {})});
  note('Signing in to ' + method.name + '\u2026');
}

// The names Scramjet shows for its built-in providers of API keys (`providers.rs`' `BUILTIN`).
const KEYED_NAMES = {anthropic: 'Anthropic', google: 'Google Gemini', openai: 'OpenAI', openrouter: 'OpenRouter'};

function shownKey(provider) {
  return KEYED_NAMES[provider] || provider;
}

// What `/login`'s full screen notes under a provider of API keys, by where its key comes from.
function keyNote(entry) {
  if (entry.key === 'saved') return 'Saved in auth.json, as logins are; entering another replaces it';
  if (entry.key === 'variable' || entry.key === 'models.json') return 'A key saved here goes to auth.json, as logins do, and replaces models.json\'s';
  if (entry.key === 'given') return 'Its requests carry --api-key\'s for this run; one saved here is kept for later';
  if (KEYED_NAMES[entry.provider]) return 'Its models are offered once its API key is saved here, in auth.json, as logins are';
  return 'Its requests carry no key. One saved here is kept in auth.json, as logins are';
}

// `/login` as the full screen's (`login.rs`): its sign-ins, the providers that take an API key
// and local models, each under its heading, marked where made, the selected one's note under them.
async function loginPicker(sessionId) {
  let providers;
  try {
    authMethods = (await rpc('authMethods', {})).authMethods || [];
    providers = (await rpc(EXT + 'api_keys', {}).catch(() => ({}))).providers || [];
  } catch (error) {
    return say(sessionId, 'Error: ' + error.message);
  }
  const rows = [{heading: true, label: '  Subscriptions'}];
  for (const method of authMethods) {
    const signed = signedInTo(method) === true;
    rows.push({label: '  ' + method.name, mark: signed ? 'logged in' : '', value: {method},
      note: signed ? 'Logged in; logging in again replaces the saved login' : ''});
  }
  if (providers.length) rows.push({heading: true, label: '  API keys'});
  for (const entry of providers) {
    const from = entry.key === 'variable' ? 'key from ' + entry.variable : KEY_FROM[entry.key];
    rows.push({label: '  ' + shownKey(entry.provider), mark: from || '', value: {entry}, note: keyNote(entry)});
  }
  rows.push({heading: true, label: '  Local models'},
    {label: '  Ollama, llama.cpp, vLLM\u2026', value: {local: true}, note: 'Models a runtime serves here or at an address you give'});
  openPicker(sessionId, {title: 'Log in to', keys: '\u2191\u2193 move \u00b7 Enter log in \u00b7 Esc cancel', rows,
    visible: Math.max(Math.floor(viewRows() / 2), PICKED), choose: (value) => loggingIn(sessionId, value)});
}

function loggingIn(sessionId, {method, entry, local}) {
  const keys = 'Enter submit \u00b7 Esc cancel';
  if (local) return say(sessionId, 'Local models are set up only on Scramjet\'s own screen, not from Flightdeck.');
  if (method && method.id === 'copilot') {
    return openPicker(sessionId, {title: 'GitHub Enterprise URL or domain (empty for github.com)', keys,
      entry: {optional: true}, choose: (typed) => signInTo(method, typed.trim())});
  }
  if (method) return signInTo(method);
  const shown = shownKey(entry.provider);
  openPicker(sessionId, {title: 'API key for ' + shown + ' (or a variable\'s name, or !command)', keys,
    entry: {secret: true}, choose: async (typed) => {
      const key = typed.trim();
      try {
        await rpc(EXT + 'set_api_key', {provider: entry.provider, key});
      } catch (error) {
        return say(sessionId, 'Error: ' + error.message);
      }
      say(sessionId, key.startsWith('!') ? '\u2713 Saved ' + shown + '\'s API key, as a command that prints it' : '\u2713 Saved the API key for ' + shown);
    }});
}

// `/logout` as the full screen's: the sign-ins made, one of which is signed out of.
async function logoutPicker(sessionId) {
  try {
    authMethods = (await rpc('authMethods', {})).authMethods || [];
  } catch (error) {
    return say(sessionId, 'Error: ' + error.message);
  }
  const made = authMethods.filter((method) => signedInTo(method) !== false);
  if (!made.length) {
    return say(sessionId, 'No saved logins to remove. /logout removes only what /login saved; environment variables and models.json files are unchanged.');
  }
  openPicker(sessionId, {title: 'Log out of', keys: '\u2191\u2193 move \u00b7 Enter log out \u00b7 Esc cancel',
    rows: made.map((method) => ({label: method.name, value: method, note: ''})), visible: PICKED, choose: async (method) => {
      await rpc('logout', {_meta: {[META]: {methodId: method.id}}});
      note('\u2713 Logged out of ' + method.name, false);
    }});
}

function closeSignIn() {
  release($('signin-pane'));
}

const KEY_FROM = {saved: 'key saved', 'models.json': 'key in models.json', given: 'key from --api-key'};

// The providers that take an API key, each with a field of its own: ACP forbids asking for a
// secret in a form, and the key is sent once, never shown again.
async function apiKeys(list, told, saved) {
  let providers;
  try {
    providers = (await rpc(EXT + 'api_keys', {})).providers || [];
  } catch (error) {
    return;
  }
  if (!providers.length) return;
  if (!authMethods.length) told.textContent = '';
  list.append(el('h3', '', 'API keys'));
  for (const entry of providers) {
    const row = el('div', 'key-row');
    const from = entry.key === 'variable' ? 'key from ' + entry.variable : KEY_FROM[entry.key];
    const label = el('label', '', entry.provider);
    if (from) label.append(el('span', 'reason', from));
    const field = el('input');
    field.type = 'password';
    field.autocomplete = 'off';
    field.placeholder = entry.key ? 'Another key replaces it' : 'API key';
    label.append(field);
    const save = el('button', '', 'Save');
    save.type = 'button';
    const run = async () => {
      const key = field.value.trim();
      if (!key) return field.focus();
      save.disabled = true;
      try {
        await rpc(EXT + 'set_api_key', {provider: entry.provider, key});
        field.value = '';
        saved();
        note('\u2713 Saved the API key for ' + shownKey(entry.provider), false);
      } catch (error) {
        told.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    save.onclick = run;
    field.onkeydown = (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      run();
    };
    row.append(label, save);
    list.append(row);
  }
}

function signedIn(event) {
  const name = methodName(event.methodId);
  if (event.result) {
    const warning = ((event.result._meta || {})[META] || {}).warning;
    note('\u2713 Logged in to ' + name + (warning ? '\nWarning: ' + warning : ''), false);
  } else if (event.error.code === -32800) {
    // The one `New code` stopped says nothing over the one it started.
    if (!renewing.delete(event.methodId)) note('Login cancelled');
  } else {
    report(event.error);
  }
}

// Notifications, opted into on this browser, only while the page is out of sight; they name
// the session and what it waits for, never the agent's words, as a lock screen shows them.
const unseen = new Set();

function away() {
  return document.hidden || !document.hasFocus();
}

function notifying() {
  return 'Notification' in window && localStorage.getItem('notify') === 'on' &&
    Notification.permission === 'granted';
}

function turnEnded(s, event) {
  if (!away()) return;
  unseen.add(s.id);
  let text = 'Finished';
  if (s.question) text = 'Waiting for your answer';
  else if (event.error) {
    text = {compact: 'Compaction failed', summarize: 'Summarizing the branch failed'}[event.job] || 'The turn failed';
  }
  else if (event.result && event.result.stopReason && event.result.stopReason !== 'end_turn') {
    text = 'Stopped: ' + event.result.stopReason;
  }
  notify(s, text);
}

async function notify(s, text) {
  badge();
  if (!away() || !notifying()) return;
  const options = {body: text, tag: machine + '/' + s.id, data: {machine, session: s.id}};
  const worker = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
  if (worker) return worker.showNotification(name(s), options).catch(() => {});
  try {
    const shown = new Notification(name(s), options);
    shown.onclick = () => {
      window.focus();
      opened(options.data);
      shown.close();
    };
  } catch {
    // Where pages may not show one themselves (Android), only the worker can.
  }
}

// A notification pressed: its session shown, on its machine.
function opened(data) {
  if (data.machine === machine && !sessions.has(data.session)) return;
  if (!peers.some((peer) => peer.name === data.machine) && data.machine !== '') return;
  go(address(data.machine, data.session));
}

// The tab's title counts what waits for the user: requests, questions, turns ended unseen.
function badge() {
  const waiting = new Set(unseen);
  for (const s of sessions.values()) if (s.question && !s.running) waiting.add(s.id);
  let count = waiting.size;
  for (const request of asked.values()) {
    if (!waiting.has(request.params.sessionId)) count++;
  }
  document.title = (count ? '(' + count + ') ' : '') + 'Flightdeck';
}

function seen() {
  if (away()) return;
  unseen.clear();
  badge();
}

// Every notify checkbox, kept alike.
function notifyNote(text) {
  for (const note of document.querySelectorAll('.notify-note')) note.textContent = text;
}

async function setNotify(on) {
  notifyNote('');
  const boxes = document.querySelectorAll('input.notify');
  for (const box of boxes) box.checked = on;
  if (on && Notification.permission !== 'granted') {
    const answer = await Notification.requestPermission();
    if (answer !== 'granted') {
      for (const box of boxes) box.checked = false;
      notifyNote('The browser blocks notifications for this page; its site settings can allow them.');
      return;
    }
  }
  localStorage.setItem('notify', on ? 'on' : 'off');
  if (!navigator.serviceWorker) return;
  if (on) await navigator.serviceWorker.register('/sw.js').catch(() => {});
  else {
    const worker = await navigator.serviceWorker.getRegistration();
    if (worker) await worker.unregister();
  }
}

// The shown session's requests, one at a time, and any naming no session; the others wait in the
// rail, the phone's `? N` and the line above the status.
function nextAsk() {
  badge();
  refreshStatus();
  renderRail();
  if (showing && !here(asked.get(showing))) closeAsk();
  if (showing) return;
  const found = [...asked.entries()].find(([, r]) => here(r));
  if (!found) return;
  const [key, request] = found;
  showing = key;
  const s = sessions.get(request.params.sessionId);
  if (s && !s.built) {
    build(s).then(() => show(key, request, s), () => show(key, request, s));
  } else {
    show(key, request, s);
  }
}

function here(request) {
  if (!request) return false;
  const id = request.params && request.params.sessionId;
  return !id || id === current;
}

function show(key, request, s) {
  if (showing !== key || !asked.has(key)) return;
  const body = $('ask-body');
  const buttons = $('ask-buttons');
  body.replaceChildren();
  buttons.replaceChildren();
  const pane = $('ask-pane');
  const answer = (reply) => {
    api('answer', {id: request.id, ...reply}).catch(report);
    forget(key);
  };
  // Escape does what the full screen's Esc does: denies, declines, dismisses.
  pane.escape = null;
  pane.stop = null;
  pane.count = null;
  const button = (text, reply, primary, escapes) => {
    const node = el('button', primary ? 'primary' : '', text);
    node.type = 'button';
    node.onclick = () => answer(typeof reply === 'function' ? reply() : reply);
    buttons.append(node);
    if (escapes) pane.escape = () => node.onclick();
    return node;
  };
  if (request.method === 'session/request_permission') permission(request.params, s, body, button);
  else if (request.method === 'elicitation/create') elicitation(request.params, s, body, button, request.methodId);
  else if (request.method === EXT + 'next_step') nextStep(request.params, s, body, button, answer);
  else {
    $('ask-title').textContent = 'The agent asks: ' + request.method;
    body.append(el('pre', '', JSON.stringify(request.params, null, 2)));
    button('Refuse', {error: {code: -32601, message: 'Not supported by this client'}}, false, true);
  }
  if (!pane.escape) pane.escape = () => answer({result: {outcome: {outcome: 'cancelled'}}});
  const steps = buttons.querySelectorAll('button.step');
  if (steps.length) {
    const flips = [...steps].some((step) => step.fresh);
    const edits = [...steps].some((step) => step.edit);
    const tab = flips || edits ? ' · Tab ' + [flips && 'fresh session', edits && 'edit first'].filter(Boolean).join(' or ') : '';
    const model = buttons.querySelector('select[data-route=model]') ? ' · ←→ model' : '';
    const level = buttons.querySelector('select[data-route=level]') ? ' · Shift+Tab effort' : '';
    const keys = el('p', 'reason keys');
    keys.append(el('span', 'hint', '↑↓ move · Enter select' + tab + model + level + ' · Esc cancel'));
    if (pane.count) keys.append(pane.count);
    buttons.append(keys);
  }
  hold(pane, !!(request.params && request.params.sessionId));
  // No button, which may allow: a stray Enter must not answer.
  pane.focus();
}

function closeAsk() {
  showing = null;
  clearInterval(askTimer);
  release($('ask-pane'));
}

// A session's prompt takes its message box's place, as the full screen's `bar` draws it, the
// footer staying; one naming no session, and a sign-in from no session, go over the page.
function hold(pane, inSession) {
  if (inSession) {
    if (pane.parentNode !== $('held')) $('held').append(pane);
    if (pane.home.open) pane.home.close();
  } else {
    if (pane.parentNode !== pane.home) pane.home.append(pane);
    if (!pane.home.open) pane.home.showModal();
  }
  heldChanged();
}

function release(pane) {
  const focused = pane.contains(document.activeElement);
  if (pane.parentNode !== pane.home) pane.home.append(pane);
  if (pane.home.open) pane.home.close();
  heldChanged();
  const left = heldPane();
  if (focused && left) {
    if (left === $('tree-pane') && tree && tree.entries) $('tree-search').focus();
    else left.focus();
    return;
  }
  // Back to the message box, as the full screen's editor; not on touch, where it brings the keyboard up.
  if (focused && !$('view').hidden && !$('prompt-form').hidden && matchMedia('(pointer: fine)').matches) {
    $('prompt').focus();
  }
}

function heldChanged() {
  $('prompt-form').classList.toggle('held', $('held').childElementCount > 0);
}

// The session's latest prompt holding the box, if any.
function heldPane() {
  return !$('view').hidden && !$('held').hidden && $('held').lastElementChild;
}

function holding() {
  return !!(document.querySelector('dialog[open]') || heldPane());
}

for (const name of ['ask', 'tree', 'signin']) $(name + '-pane').home = $(name);
$('report-pane').home = $('report-dock');

// Calls whose request's text holds all they would do: a publication's preview, the directories asked for.
const ASKED_WHOLE = ['create_issue', 'create_pr', 'add_issue_comment', 'add_pr_comment', 'request_permissions', 'subagent'];

function permission(params, s, body, button) {
  let call = params.toolCall || {};
  let card = s && s.items.get('c' + call.toolCallId);
  // What runs outside a call (a Claude Code command's `!` line) is asked under the last call shown,
  // finished, or under none: then the question, its content, is all there is.
  if (card && (card.classList.contains('completed') || card.classList.contains('failed'))) {
    call = {content: call.content};
    card = null;
  }
  const toolName = card ? card.firstChild.firstChild.textContent : '';
  const title = call.title || (card && (card.querySelector('.name').textContent || toolName));
  const input = call.rawInput !== undefined ? call.rawInput : card && card.rawInput;
  const shown = input && typeof input === 'object' && callInput(toolName, input);
  $('ask-title').textContent = shown ? 'Allow: ' + toolName : title ? 'Allow: ' + title : 'Allow this tool call?';
  if (shown) {
    body.append(shown);
  } else {
    for (const where of call.locations || []) body.append(el('p', 'reason', where.path));
  }
  // The full screen's approval leaves out what its call's card shows, its question's title the
  // prompt's first line: here its heading.
  const asked = card && card.asked;
  for (const part of call.content || []) {
    if (part.type !== 'content') continue;
    const text = chunkText(part.content);
    if (asked && (text === asked || text.endsWith('\n\n' + asked))) {
      if (text !== asked) $('ask-title').textContent = text.slice(0, -asked.length - 2);
    } else if (title || input !== undefined) {
      body.append(el('pre', '', text));
    } else {
      const message = el('div', 'md');
      message.append(markdown.render(text));
      body.append(message);
      colorBlocks(message);
    }
  }
  if (!shown && !asked && input !== undefined && !ASKED_WHOLE.includes(toolName)) {
    body.append(el('pre', '', JSON.stringify(input, null, 2)));
  }
  // Options with notes are a list, each note under its choice, as the full screen draws them.
  const noted = (option) => option._meta && option._meta[META] && option._meta[META].description;
  const listed = params.options.some(noted);
  for (const option of params.options) {
    const node = button(option.name, {result: {outcome: {outcome: 'selected', optionId: option.optionId}}},
      option.kind === 'allow_once', option.kind === 'reject_once');
    if (!listed) continue;
    node.classList.add('step');
    if (typeof noted(option) === 'string') node.append(el('span', 'reason', noted(option)));
  }
}

// What a command, an edit or a write asked about would do, whole; null for other calls.
function callInput(name, input) {
  if (['bash', 'powershell', 'cmd'].includes(name) && typeof input.command === 'string') {
    return el('pre', 'command', input.command);
  }
  if (typeof input.path !== 'string') return null;
  if (name === 'write' && typeof input.content === 'string') {
    const code = el('code', '', input.content.replace(/[\r\n]+$/, ''));
    colorCode(code, '', input.path);
    const view = el('pre');
    view.append(el('div', 'path', input.path), code);
    return view;
  }
  if (name !== 'edit') return null;
  let edits = input.edits;
  if (typeof edits === 'string') {
    try {
      edits = JSON.parse(edits);
    } catch {
      return null;
    }
  }
  edits = (Array.isArray(edits) ? edits : []).concat(typeof input.oldText === 'string' ? [input] : []);
  if (!edits.length || !edits.every((edit) => typeof edit.oldText === 'string' && typeof edit.newText === 'string')) {
    return null;
  }
  const view = el('pre');
  edits.forEach((edit, index) => {
    view.append(diffView(index ? null : input.path, lineDiff(edit.oldText.split('\n'), edit.newText.split('\n'))));
  });
  return view;
}

// A sign-in's page: shown until the sign-in ends, which is the agent's to tell; declining stops it,
// and `New code` starts the same sign-in again, its server having named it.
function signInPage(params, body, button, methodId) {
  $('ask-title').textContent = 'Sign in';
  // OpenAI's own wording (the setting's name, from its refusal) and its Codex sign-in page
  // (learn.chatgpt.com/docs/auth, 2026-11-29): `scramjet acp` signs in to ChatGPT by device code only.
  const chatgpt = methodId === 'chatgpt';
  if (chatgpt) {
    body.append(el('p', 'reason', 'OpenAI\u2019s page takes this code only from an account with device code sign-in on: in ChatGPT\u2019s Security settings, turn on \u201cEnable device code sign-in for Codex, Excel, PowerPoint, and Word\u201d. A workspace\u2019s admin turns it on in its permissions.'));
  }
  body.append(el('p', 'code', params.message));
  if (/^https?:\/\//i.test(params.url)) {
    const link = el('a', 'button', 'Open the page');
    link.href = params.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    body.append(link);
  }
  body.append(el('p', 'reason', params.url));
  if (chatgpt) {
    body.append(el('p', 'reason', 'If OpenAI\u2019s page asks for that setting, turn it on, then press New code. Or sign in with /login in Scramjet in a terminal on ' + (machine || homeName) + ': its Flightdeck shares that sign-in, for the sessions started after it.'));
  }
  if (typeof methodId === 'string') {
    button('New code', () => {
      renewing.add(methodId);
      rpc('authenticate', {methodId}).then(() => note('Signing in to ' + methodName(methodId) + '\u2026'), report);
      return {result: {action: 'decline'}};
    });
  }
  button('Stop signing in', {result: {action: 'decline'}}, false, true);
}

function elicitation(params, s, body, button, methodId) {
  if (params.mode === 'url') return signInPage(params, body, button, methodId);
  const properties = (params.requestedSchema || {}).properties || {};
  const property = properties.answer || {};
  // The full screen's dialog leaves out the message its call's card shows.
  const card = s && params.toolCallId && s.items.get('c' + params.toolCallId);
  if (!card || card.asked !== params.message) {
    const message = el('div', 'md');
    message.append(markdown.render(params.message || ''));
    colorBlocks(message);
    body.append(message);
  }
  const choice = (text, description, answer, primary) => {
    const node = button(text, {result: {action: 'accept', content: {answer}}}, primary);
    node.classList.add('step');
    if (description) node.append(el('span', 'reason', description));
  };
  if (property.type === 'boolean') {
    $('ask-title').textContent = 'Confirm';
    choice('Yes', '', true, property.default !== false);
    choice('No', '', false, property.default === false);
  } else if (property.oneOf) {
    $('ask-title').textContent = 'Choose an option';
    for (const option of property.oneOf) {
      choice(option.title || option.const, option.description, option.const, option.const === property.default);
    }
  } else {
    $('ask-title').textContent = 'Answer';
    const input = el('textarea');
    input.rows = 3;
    input.style.width = '100%';
    body.append(input);
    const node = button('Send', {}, true);
    node.onclick = () => {
      api('answer', {id: asked.get(showing).id, result: {action: 'accept', content: {answer: input.value}}}).catch(report);
      forget(showing);
    };
  }
  if (properties.typed && (property.type === 'boolean' || property.oneOf)) typedRow(properties.typed);
  button('Decline', {result: {action: 'decline'}}, false, true);
}

// The full screen's last row of a question, an answer of the user's own on one line, which wins
// over the options; Enter with nothing typed sends nothing.
function typedRow(schema) {
  const field = el('input', 'step typed');
  field.type = 'text';
  field.placeholder = schema.title || 'Type something.';
  field.enterKeyHint = 'send';
  field.onpaste = (event) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text').replace(/\s/g, ' ').replace(/\p{Cc}/gu, '');
    document.execCommand('insertText', false, text);
  };
  field.onkeydown = (event) => {
    if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const typed = field.value.trim();
    if (!typed) return;
    api('answer', {id: asked.get(showing).id, result: {action: 'accept', content: {typed}}}).catch(report);
    forget(showing);
  };
  const keys = (what) => () => {
    const line = $('ask-buttons').querySelector('.keys');
    if (line) line.textContent = '↑↓ move · Enter ' + what + ' · Esc cancel';
  };
  field.onfocus = keys('send');
  field.onblur = keys('select');
  $('ask-buttons').append(field);
}

// As the full screen's list: each step numbered, a command's session to flip, the model and
// level it runs with, and a text step sent when chosen, or put in the message box to edit first.
function nextStep(params, s, body, button, answer) {
  $('ask-title').textContent = params.kind === 'suggestion' ? 'Agent suggests a next step' : 'Select next step';
  let held = !params.autoselectMs;
  const pane = $('ask-pane');
  const count = el('span', 'count');
  const holdButton = el('button', 'small', 'Hold');
  // As any key or click in the full screen's list (`Picker::stop`): the countdown ends, the list stays.
  const holding = () => {
    if (held) return;
    held = true;
    rpc(EXT + 'hold', {sessionId: params.sessionId}).catch(report);
    clearInterval(askTimer);
    count.remove();
    holdButton.remove();
  };
  const buttons = $('ask-buttons');
  const route = el('div', 'route');
  const pick = (id, current) => {
    const known = s && option(s, id);
    if (!known || choices(known).length < 2) return null;
    const select = selectOf(known);
    select.value = current;
    select.dataset.start = select.value;
    select.onchange = holding;
    const label = el('label', '', known.name + ' ');
    label.append(select);
    route.append(label);
    return select;
  };
  const model = pick('model', params.model);
  const level = pick('thought_level', params.thinkingLevel || 'default');
  if (model) model.dataset.route = 'model';
  if (level) level.dataset.route = 'level';
  // A model with no levels, as the full screen's `effort:` line; another model's is not known.
  const levels = !level && s && option(s, 'thought_level');
  const reasons = levels && ((levels._meta || {})['io.github.leanandmean.scramjet'] || {}).reasons;
  if (typeof reasons === 'boolean') {
    const effort = el('span', 'effort', 'effort: ' + (reasons ? 'model default' : 'off'));
    const session = option(s, 'model');
    const shownFor = () => { effort.hidden = !!(model && session && model.value !== session.currentValue); };
    shownFor();
    if (model) model.addEventListener('change', shownFor);
    route.append(effort);
  }
  // The full screen's `session:` line, for the selected step: the focused one, else the recommended.
  const sessionLine = el('span', 'session');
  let selected = null;
  const showSession = () => {
    const fresh = selected && selected.fresh;
    sessionLine.textContent = 'session: ' + (fresh && fresh.checked ? 'fresh' : 'this one')
      + (selected && selected.edit ? ' · Tab edit first' : '');
  };
  params.steps.forEach((step, index) => {
    const command = step.message.startsWith('/');
    let fresh = !!step.freshSession;
    const recommended = index === params.recommended;
    const title = el('span', '');
    const label = () => { title.textContent = index + ': ' + step.message + (fresh ? ' (fresh session)' : ''); };
    label();
    const reply = () => {
      const result = {index};
      if (command) result.freshSession = fresh;
      if (model && model.value !== model.dataset.start) result.model = model.value;
      if (level && level.value !== level.dataset.start && level.value !== 'default') result.thinkingLevel = level.value;
      return {result};
    };
    const node = button('', reply, recommended);
    node.classList.add('step');
    if (recommended || !selected) selected = node;
    node.addEventListener('focus', () => { selected = node; showSession(); });
    node.append(title);
    if (step.reason) {
      node.title = step.reason;
      node.append(el('span', 'reason', (recommended ? '[recommended] ' : '') + step.reason));
    }
    if (command) {
      const flip = el('label', 'fresh');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = fresh;
      box.onchange = () => { fresh = box.checked; label(); holding(); showSession(); };
      flip.append(box, ' Fresh session');
      buttons.append(flip);
      node.fresh = box;
    }
    // Scramjet 2.449.0 sends a text step chosen; `edit` puts it in the box, as the full screen's Tab.
    if (!command && s && s.id === current) {
      node.edit = () => { answer({result: {...reply().result, edit: true}}); edit(step.message); };
      const first = el('button', 'small edit', 'Edit first');
      first.type = 'button';
      first.onclick = node.edit;
      const row = el('div', 'fresh');
      row.append(first);
      buttons.append(row);
    }
  });
  if (selected) {
    route.append(sessionLine);
    showSession();
  }
  if (route.childNodes.length) buttons.append(route);
  if (params.autoselectMs) {
    const deadline = Date.now() + params.autoselectMs;
    holdButton.type = 'button';
    holdButton.onclick = holding;
    buttons.append(holdButton);
    const tick = () => {
      count.replaceChildren(el('span', 'sep', ' \u00b7 '),
        'auto-selects in ' + Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) + 's');
    };
    tick();
    askTimer = setInterval(tick, 250);
    pane.count = count;
    pane.stop = holding;
  }
  button('Dismiss', {result: {cancelled: true}}, false, true);
}

$('login-form').onsubmit = async (event) => {
  event.preventDefault();
  if (await login($('token').value.trim())) {
    $('token').value = '';
    boot();
  }
};

$('new-form').onsubmit = async (event) => {
  event.preventDefault();
  const cwd = $('cwd').value.trim() || project;
  localStorage.setItem(keyed('cwd'), cwd);
  try {
    await newSession(cwd);
    $('nav-note').replaceChildren();
  } catch (error) {
    $('nav-note').replaceChildren(failure(error));
  }
};

$('cwd').oninput = renderProjects;
$('start-cwd').oninput = renderStart;
$('start-machine').onchange = () => {
  $('start-cwd').value = '';
  renderStart();
};

// A session started on any machine, then shown there.
$('start-form').onsubmit = async (event) => {
  event.preventDefault();
  const on = $('start-machine').value;
  const state = stateOn(on);
  const cwd = $('start-cwd').value.trim() || (state && state.project) || '';
  localStorage.setItem(on ? 'cwd@' + on : 'cwd', cwd);
  try {
    await startIn(on, cwd);
    $('start-note').replaceChildren();
  } catch (error) {
    $('start-note').replaceChildren(failure(error));
  }
};
$('refresh').onclick = refreshSaved;
$('saved-more').onclick = () => refreshSaved(true);
$('saved-filter').oninput = renderSaved;
$('everywhere-filter').oninput = renderEverywhere;
$('brand').onclick = () => go('#/');
$('back').onclick = () => go('#/');
$('waits').onclick = () => go('#/');
$('where-machine').onclick = () => go(address(machine));
window.addEventListener('popstate', follow);

$('prompt-form').onsubmit = async (event) => {
  event.preventDefault();
  const follow = followUp;
  const text = $('prompt').value;
  const images = attached;
  if (!current || (!text.trim() && !images.length)) return;
  if (sessions.get(current) && sessions.get(current).watched !== null) return;
  const typed = typedAction(text);
  if (typed && images.length) return report(new Error('Images go with a message, not with ' + typed.what + '.'));
  if (sessions.get(current)) sessions.get(current).handed = null;
  renderControls();
  browsing = null;
  paths.list = null;
  $('prompt').value = '';
  fitPrompt();
  attached = [];
  renderCommands();
  renderAttached();
  const prompt = text.trim() ? [{type: 'text', text}] : [];
  for (const image of images) prompt.push({type: 'image', mimeType: image.mimeType, data: image.data});
  const to = current;
  try {
    if (typed) await typed.run(to);
    else if (follow) await rpc('session/prompt', {sessionId: to, prompt, _meta: {[META]: {queue: 'followUp'}}});
    else await rpc('session/prompt', {sessionId: to, prompt});
  } catch (error) {
    putBack(to, text, images);
    report(error);
  }
};

// As the full screen: Enter sends, Shift+Enter a new line; a touch keyboard's Enter a new line.
const touchKeyboard = matchMedia('(pointer: coarse)');
if (touchKeyboard.matches) $('prompt').placeholder = 'Message, / for commands, ! to run one';
const PLACEHOLDER = $('prompt').placeholder;

// The full screen's built-in commands that the page runs, in its `/` list's order and words
// (`completion.rs`'s `SLASH_COMMANDS`); `typedAction` and the agent take the rest of the box.
const BUILTINS = [['model', 'Select model (opens selector UI)'],
  ['effort', 'Set the thinking level, or pick it from a list: /effort [LEVEL]'],
  ['export', 'Export session (HTML default, or specify path: .html/.jsonl)'],
  ['copy', 'Copy last agent message to clipboard'],
  ['rename', 'Set session display name'],
  ['status', 'Show session info and stats'],
  ['usage', 'Show quota left and what was spent, or its details (/usage details)'],
  ['system-prompt', 'Show the instructions and tools the last request sent'],
  ['release-notes', 'View release notes'],
  ['hotkeys', 'Show all keyboard shortcuts'],
  ['fork', 'Create a new fork from a previous user message'],
  ['branch', 'Duplicate the current session at the current position'],
  ['tree', 'Navigate session tree (switch branches)'],
  ['login', 'Log in to a provider (GitHub Copilot)'],
  ['logout', "Remove a provider's saved login"],
  ['clear', 'Start a new session'],
  ['compact', 'Manually compact the session context'],
  ['resume', 'Resume a different session'],
  ['reload', 'Reload settings, themes, command sets, agents, skills and context files'],
  ['autopilot', 'Toggle command auto-continuation: /autopilot on|off|status'],
  ['mcp', 'Show the MCP servers and their tools: /mcp [reconnect|enable|disable [SERVER|all]]'],
  ['sandbox', 'Show or change the sandbox in a list, or at once: /sandbox [MODE|network on|off|add DIR|remove DIR]'],
  ['add-dir', 'Let the sandboxed agent change another directory: /add-dir DIR'],
  ['exit', 'Close this session (it stays saved)']]
  .map(([name, description]) => ({name, description}));

// The full screen's other names (`completion.rs`'s `ALIASES`): one typed in full lists its command first.
const ALIASES = {new: 'clear', reset: 'clear', quit: 'exit', name: 'rename', session: 'status', cost: 'usage',
  stats: 'usage', config: 'settings', clone: 'branch', continue: 'resume', help: 'hotkeys', keymap: 'hotkeys',
  changelog: 'release-notes', permissions: 'sandbox', proactive: 'loop', feedback: 'bug', 'report-issue': 'bug'};

function typedAction(text) {
  const bang = /^\s*(!!?)([\s\S]*)$/.exec(text);
  if (bang && bang[2].trim()) {
    return {what: 'a ! command',
      run: (sessionId) => rpc(EXT + 'bash', {sessionId, command: bang[2].trim(), exclude: bang[1] === '!!'})};
  }
  const compact = /^\s*\/compact(?:\s+([\s\S]*))?$/.exec(text);
  if (compact) {
    const instructions = (compact[1] || '').trim();
    return {what: '/compact', run: (sessionId) => rpc(EXT + 'compact', {sessionId, ...(instructions ? {instructions} : {})})};
  }
  if (/^\s*\/tree\s*$/.test(text)) return {what: '/tree', run: openTree};
  const usage = /^\s*\/(?:usage|cost|stats)(?:\s+(details))?\s*$/.exec(text);
  if (usage) return {what: '/usage', run: (sessionId) => showUsage(sessionId, !!usage[1])};
  const branch = /^\s*\/(?:branch|clone)(?:\s+([\s\S]*))?$/.exec(text);
  if (branch) {
    const name = (branch[1] || '').trim();
    return {what: '/branch', run: (sessionId) => rpc(EXT + 'branch', {sessionId, ...(name ? {name} : {})})};
  }
  const rename = /^\s*\/(?:rename|name)(?:\s+([\s\S]*))?$/.exec(text);
  if (rename) {
    const name = (rename[1] || '').trim();
    if (!name) {
      return {what: '/rename', run: (sessionId) => {
        const s = sessions.get(sessionId);
        if (s && s.named === true && s.title) say(sessionId, 'Session name: ' + s.title, true);
        else say(sessionId, 'Usage: /rename <name>');
      }};
    }
    return {what: '/rename', run: async (sessionId) => {
      await rpc(EXT + 'rename', {sessionId, name});
      say(sessionId, 'Session name set: ' + name, true);
    }};
  }
  const exported = /^\s*\/export(?:\s+([\s\S]*))?$/.exec(text);
  if (exported) {
    const path = (exported[1] || '').trim();
    return {what: '/export', run: (sessionId) => exportSession(sessionId, path)};
  }
  if (/^\s*\/copy\s*$/.test(text)) {
    return {what: '/copy', run: async (sessionId) => {
      const replies = sessions.get(sessionId).view.querySelectorAll('.item.agent');
      if (!replies.length) return say(sessionId, 'No agent messages to copy yet.');
      await copyText(replies[replies.length - 1].raw);
      say(sessionId, 'Copied last agent message to clipboard', true);
    }};
  }
  const mcp = /^\s*\/mcp(?:\s+(\S+)(?:\s+(\S+))?)?\s*$/.exec(text);
  if (mcp) {
    const [, action, server] = mcp;
    if (action && !['reconnect', 'enable', 'disable'].includes(action)) {
      return {what: '/mcp', run: (sessionId) => say(sessionId, 'Usage: /mcp [reconnect|enable|disable [SERVER|all]]')};
    }
    if (!action) return {what: '/mcp', run: showMcp};
    return {what: '/mcp', run: (sessionId) => mcpAction(sessionId, action, server && server !== 'all' ? server : null)};
  }
  const sandbox = sandboxChange(text);
  if (sandbox) {
    if (sandbox.usage) return {what: sandbox.what, run: () => Promise.reject(new Error(sandbox.usage))};
    if (!Object.keys(sandbox.change).length) return {what: sandbox.what, run: (sessionId) => sandboxScreen(sessionId)};
    return {what: sandbox.what, run: (sessionId) => sandboxChanged(sessionId, sandbox.change)};
  }
  if (/^\s*\/login\s*$/.test(text)) return {what: '/login', run: loginPicker};
  if (/^\s*\/logout\s*$/.test(text)) return {what: '/logout', run: logoutPicker};
  if (/^\s*\/reload\s*$/.test(text)) {
    return {what: '/reload', run: async (sessionId) => {
      await rpc(EXT + 'reload', {});
      sessions.get(sessionId).mcpNames = null;
      say(sessionId, 'Reloaded settings, providers, command sets, agents, skills and context files', true);
    }};
  }
  const model = /^\s*\/model(?:\s+([\s\S]*))?$/.exec(text);
  if (model) return {what: '/model', run: (sessionId) => chooseModel(sessionId, (model[1] || '').trim())};
  const effort = /^\s*\/effort(?:\s+([\s\S]*))?$/.exec(text);
  if (effort) return {what: '/effort', run: (sessionId) => chooseLevel(sessionId, (effort[1] || '').trim())};
  const autopilot = /^\s*\/autopilot(?:\s+([\s\S]*))?$/.exec(text);
  if (autopilot) return {what: '/autopilot', run: (sessionId) => setAutopilot(sessionId, (autopilot[1] || '').trim())};
  // As quitting the full screen: the turn stopped, the session no longer held, its file kept.
  if (/^\s*\/(?:exit|quit)\s*$/.test(text)) return {what: '/exit', run: (sessionId) => rpc('session/close', {sessionId})};
  const fresh = /^\s*\/(?:new|clear|reset)(?:\s+([\s\S]*))?$/.exec(text);
  if (fresh) return {what: '/new', run: (sessionId) => newSession(sessions.get(sessionId).cwd, (fresh[1] || '').trim())};
  const resume = /^\s*\/(?:resume|continue)(?:\s+([\s\S]*))?$/.exec(text);
  if (resume) {
    return {what: '/resume', run: async () => {
      $('saved-filter').value = (resume[1] || '').trim();
      showList();
      await refreshSaved();
    }};
  }
  const fork = /^\s*\/fork(?:\s+([\s\S]*))?$/.exec(text);
  if (fork) return {what: '/fork', run: (sessionId) => forkPicker(sessionId, (fork[1] || '').trim())};
  if (/^\s*\/(?:status|session)\s*$/.test(text)) return {what: '/status', run: showStatus};
  if (/^\s*\/(?:hotkeys|help|keymap)\s*$/.test(text)) return {what: '/hotkeys', run: showHotkeys};
  if (/^\s*\/system-prompt\s*$/.test(text)) return {what: '/system-prompt', run: showSystemPrompt};
  if (/^\s*\/(?:release-notes|changelog)\s*$/.test(text)) return {what: '/release-notes', run: showChangelog};
  return null;
}

function option(s, id) {
  return s.configOptions.find((option) => option.id === id);
}

function choices(option) {
  return (option.options || []).flatMap((entry) => entry.group !== undefined ? entry.options : [entry]);
}

function set(s, option, value) {
  return rpc('session/set_config_option', {sessionId: s.id, configId: option.id, value});
}

// The providers' names Scramjet shows for its sign-ins (`login.rs`'s `LOGINS`).
const PROVIDER_NAMES = {'openai-codex': 'ChatGPT Plus/Pro (Codex Subscription)', 'github-copilot': 'GitHub Copilot'};

// The session's models, each with its provider and id, under their provider's group as
// `scramjet acp` sends them; ungrouped ones' provider read from their `provider/id`.
function modelEntries(models) {
  return (models.options || []).flatMap((entry) => {
    if (entry.group === undefined) {
      const slash = entry.value.indexOf('/');
      return [{...entry, provider: slash < 0 ? '' : entry.value.slice(0, slash), id: entry.value.slice(slash + 1), group: null}];
    }
    const provider = entry.group === '_none' ? '' : entry.group;
    return (entry.options || []).map((model) => ({...model, provider, group: entry,
      id: provider && model.value.startsWith(provider + '/') ? model.value.slice(provider.length + 1) : model.value}));
  });
}

// As the full screen's `exact`: the model whose `provider/id` is `wanted`, else the only one whose id it is.
function exactModel(wanted, entries) {
  const lower = wanted.trim().toLowerCase();
  if (!lower) return null;
  const only = (found) => found.length === 1 ? found[0] : null;
  const canonical = entries.filter((entry) => entry.provider && (entry.provider + '/' + entry.id).toLowerCase() === lower);
  if (canonical.length) return only(canonical);
  return only(entries.filter((entry) => entry.id.toLowerCase() === lower));
}

// `/model NAME` sets the model it names exactly; otherwise the full screen's picker opens with
// it as the query (`scope.rs`'s `pick_model`): the models under their providers' headings, each
// one's name under the list, the matches kept in order under theirs, the best selected.
async function chooseModel(sessionId, wanted) {
  const s = sessions.get(sessionId);
  const models = option(s, 'model');
  if (!models) return say(sessionId, 'No provider offers any model');
  const entries = modelEntries(models);
  const setTo = async (value) => {
    const result = await set(s, models, value);
    if (result && result.configOptions) s.configOptions = result.configOptions;
    say(sessionId, '\u2713 Model set to ' + openingModel(s));
  };
  const found = exactModel(wanted, entries);
  if (found) return setTo(found.value);
  const rows = [];
  let group = null;
  for (const entry of entries) {
    if (entry.group && entry.group !== group) {
      group = entry.group;
      rows.push({heading: true, label: '  ' + (PROVIDER_NAMES[entry.provider] || entry.provider)});
    }
    const name = PROVIDER_NAMES[entry.provider] || '';
    const text = entry.id + ' ' + entry.provider + ' ' + name;
    rows.push({label: (entry.group ? '  ' : '') + entry.id, note: entry.name || entry.id, value: entry.value,
      current: entry.value === models.currentValue, text: haystack(text, [...text].length)});
  }
  openPicker(sessionId, {title: 'Select model', keys: '\u2191\u2193 move \u00b7 Enter select \u00b7 Esc cancel', rows,
    query: wanted, none: 'No matching models', visible: Math.max(Math.floor(viewRows() / 2), PICKED), choose: setTo});
}

// The rows the session's view holds, as the terminal's height is for the full screen.
function viewRows() {
  const height = parseFloat(getComputedStyle($('transcript')).lineHeight) || 20;
  return Math.floor($('view').clientHeight / height);
}

// A picker's rows shown at once, as `select.rs`'s `VISIBLE`.
const PICKED = 10;

// The full screen's lists for `/model`, `/effort`, `/fork`, `/login`, `/logout`, `/hotkeys` and `/sandbox` (`select.rs`'s `Picker`),
// and its text dialogs (an `entry`: the field alone), in the message box's place: the title and keys, a query's line where it searches, the rows around the
// selected one (`›`, the current one `✓`) with headings the selection passes over, the
// position when some are hidden, and the selected row's note.
let picker = null;

function openPicker(sessionId, spec) {
  closePicker();
  picker = {...spec, sessionId, shown: [], selected: 0};
  const searching = typeof spec.query === 'string' || !!spec.entry;
  $('pick-query').hidden = !searching;
  $('pick-search').value = searching && !spec.entry ? spec.query : '';
  $('pick-search').type = spec.entry && spec.entry.secret ? 'password' : 'text';
  $('pick-search').setAttribute('aria-label', spec.entry ? spec.title : 'Search');
  $('pick-none').textContent = spec.none || '';
  $('pick-list').setAttribute('aria-label', spec.title);
  $('pick-list').style.maxHeight = spec.visible + 'lh';
  $('pick-list').style.setProperty('--column', (spec.column || 0) + 'ch');
  hold($('pick-pane'), true);
  headerLines($('pick-head'), spec.title, spec.keys);
  if (spec.entry) {
    $('pick-list').replaceChildren();
    for (const name of ['pick-none', 'pick-position', 'pick-note']) $(name).hidden = true;
  } else {
    pickFilter();
  }
  // A field to type in has the focus on touch too, where the keyboard it brings up is wanted.
  (spec.entry || (searching && matchMedia('(pointer: fine)').matches) ? $('pick-search') : $('pick-pane')).focus();
}

function closePicker() {
  if (!picker) return;
  picker = null;
  $('pick-list').replaceChildren();
  // A key typed is never kept in the page.
  $('pick-search').value = '';
  release($('pick-pane'));
}

// As `List::filter`: no query shows every row, the current one selected; a query the rows it
// matches, each under its heading in their order, its best match selected.
function pickFilter() {
  const rows = picker.rows;
  const tokens = $('pick-query').hidden ? [] : searchTokens($('pick-search').value);
  if (!tokens.length) {
    picker.shown = rows.map((_, index) => index);
    picker.selected = picker.initial ?? Math.max(rows.findIndex((row) => row.current), 0);
  } else {
    const best = searchRows(tokens, rows.map((row) => row.text || haystack('', 0))).filter((index) => !rows[index].heading);
    const shown = [];
    for (const index of [...best].sort((a, b) => a - b)) {
      let above = index - 1;
      while (above >= 0 && !rows[above].heading) above -= 1;
      if (above >= 0 && !shown.includes(above)) shown.push(above);
      shown.push(index);
    }
    picker.shown = shown;
    picker.selected = best.length ? shown.indexOf(best[0]) : 0;
  }
  pickSettle(1);
  drawPicker();
}

// Off a heading, moving `by`'s way, as `List::settle`.
function pickSettle(by) {
  const count = picker.shown.length;
  for (let tries = 0; tries < count && picker.rows[picker.shown[picker.selected]].heading; tries += 1) {
    picker.selected = (picker.selected + by + count) % count;
  }
}

function drawPicker() {
  const list = $('pick-list');
  const items = picker.shown.map((index, at) => {
    const row = picker.rows[index];
    if (row.heading) return el('li', 'heading', row.label);
    const chosen = at === picker.selected;
    const item = el('li', chosen ? 'chosen' : '');
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(chosen));
    item.append(el('span', 'mark', chosen ? '\u203a ' : '  '));
    if (row.column !== undefined) {
      const label = el('span', 'label', '  ');
      label.append(el('span', 'column', row.column), '  ' + row.label);
      item.append(label);
    } else {
      item.append(el('span', 'label', row.label));
    }
    if (row.current) item.append(el('span', 'current', ' \u2713'));
    if (row.mark) item.append(el('span', 'from', ' \u2713 ' + row.mark));
    item.onmousedown = (event) => event.preventDefault();
    item.onclick = () => pickChoose(at);
    return item;
  });
  list.replaceChildren(...items);
  $('pick-none').hidden = items.length > 0;
  const row = picker.rows[picker.shown[picker.selected]];
  // As `Picker::lines`: a picker whose rows have notes keeps the blank row above one, also when it is empty.
  const note = row && !row.heading ? row.note : undefined;
  $('pick-note').textContent = note || '';
  $('pick-note').hidden = typeof note !== 'string';
  const chosen = list.querySelector('li.chosen');
  // The selected row in the middle where it can be, as the full screen keeps it.
  if (chosen) list.scrollTop = chosen.offsetTop - (list.clientHeight - chosen.offsetHeight) / 2;
  const selectable = (end) => picker.shown.slice(0, end).filter((index) => !picker.rows[index].heading).length;
  const position = $('pick-position');
  position.hidden = !items.length || list.scrollHeight <= list.clientHeight;
  position.textContent = '(' + selectable(picker.selected + 1) + '/' + selectable(picker.shown.length) + ')';
}

// A `stay` picker stays shown while what was chosen runs (`select.rs`'s `held`), until its choice opens the next.
function pickChoose(at) {
  const {sessionId, rows, shown, choose} = picker;
  const row = rows[shown[at]];
  if (!row || row.heading) return;
  if (!choose) {
    picker.selected = at;
    return drawPicker();
  }
  if (picker.stay) {
    if (picker.busy) return;
    picker.busy = true;
  } else {
    closePicker();
  }
  if (sessions.get(sessionId)) Promise.resolve(choose(row.value)).catch(report);
}

// An entry's text submitted, as the full screen's text dialog: an empty one only where it may be.
function pickEnter() {
  const {sessionId, choose, entry} = picker;
  const typed = $('pick-search').value;
  if (!typed.trim() && !entry.optional) return;
  if (picker.stay) {
    if (picker.busy) return;
    picker.busy = true;
  } else {
    closePicker();
  }
  if (sessions.get(sessionId)) Promise.resolve(choose(typed)).catch(report);
}

// Escape, and the page's Cancel: back to the list a picker came from (`back`), else closed.
function pickBack() {
  if (picker && picker.back) picker.back();
  else closePicker();
}

new ResizeObserver(() => picker && headerLines($('pick-head'), picker.title, picker.keys)).observe($('pick-head'));
$('pick-pane').home = $('pick-dock');
$('pick-pane').escape = pickBack;
$('pick-close').onclick = pickBack;
$('pick-search').oninput = () => picker && !picker.entry && pickFilter();
$('pick-pane').onkeydown = (event) => {
  if (!picker || event.isComposing) return;
  // A picker's own Ctrl keys (`acts`, `select.rs`'s `keyed`), on the selected row.
  const act = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && picker.acts &&
    picker.acts[event.key.toLowerCase()];
  if (act) {
    event.preventDefault();
    if (picker.busy || !picker.shown.length) return;
    if (picker.stay) picker.busy = true;
    return Promise.resolve(act(picker.rows[picker.shown[picker.selected]].value)).catch(report);
  }
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const count = picker.shown.length;
  if (picker.entry) {
    if (event.key !== 'Enter' || event.target !== $('pick-search')) return;
    event.preventDefault();
    return pickEnter();
  }
  if (event.key === 'Enter') {
    if (event.target.tagName === 'BUTTON') return;
    if (count) pickChoose(picker.selected);
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (!count) return event.preventDefault();
    const by = event.key === 'ArrowUp' ? -1 : 1;
    picker.selected = (picker.selected + by + count) % count;
    pickSettle(by);
    drawPicker();
  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
    if (!count) return event.preventDefault();
    picker.selected = event.key === 'PageUp' ? Math.max(picker.selected - picker.visible, 0)
      : Math.min(picker.selected + picker.visible, count - 1);
    pickSettle(1);
    drawPicker();
  } else {
    return;
  }
  event.preventDefault();
};

// `/effort [LEVEL]` as the full screen's, saved as the default by `thought_level`; alone, its
// picker (`settings_menu.rs`'s `choose_thinking_level`), which says nothing once chosen.
async function chooseLevel(sessionId, wanted) {
  const s = sessions.get(sessionId);
  const levels = option(s, 'thought_level');
  const all = levels ? choices(levels).map((choice) => choice.value).filter((value) => value !== 'default') : [];
  if (!all.length) return say(sessionId, 'Current model does not support thinking');
  const named = all.map((level) => level === 'none' ? 'off' : level).join(', ');
  const model = option(s, 'model');
  const modelName = model ? String(model.currentValue) : 'The model';
  if (!wanted) {
    const rows = all.map((value) => ({label: value === 'none' ? 'off' : value, value, current: value === levels.currentValue}));
    return openPicker(sessionId, {title: 'Thinking level', keys: '\u2191\u2193 move \u00b7 Enter select \u00b7 Esc back', rows,
      visible: PICKED, choose: async (value) => {
        const result = await set(s, levels, value);
        if (result && result.configOptions) s.configOptions = result.configOptions;
        if (sessionId === current) renderOptions(s);
      }});
  }
  const level = wanted === 'off' ? 'none' : wanted;
  if (!all.includes(level)) return say(sessionId, 'Error: ' + modelName + ' takes no thinking level ' + wanted + '; it takes ' + named);
  const result = await set(s, levels, level);
  if (result && result.configOptions) s.configOptions = result.configOptions;
  if (sessionId === current) renderOptions(s);
  say(sessionId, 'Thinking level: ' + (level === 'none' ? 'off' : level));
}

async function setAutopilot(sessionId, wanted) {
  const s = sessions.get(sessionId);
  const autopilot = option(s, 'autopilot');
  if (!autopilot) return say(sessionId, 'This agent has no autopilot.');
  const word = wanted.toLowerCase();
  if (word === 'on' || word === 'off') {
    await set(s, autopilot, autopilot.type === 'boolean' ? word === 'on' : word);
    return say(sessionId, 'Autopilot is ' + word, true);
  }
  if (word && word !== 'status') return say(sessionId, 'Usage: /autopilot on|off|status');
  say(sessionId, 'Autopilot is ' + shown(autopilot), true);
}

// What an option is set to, as its choice is named.
function shown(option) {
  if (option.type === 'boolean') return option.currentValue ? 'on' : 'off';
  const choice = choices(option).find((choice) => choice.value === option.currentValue);
  return choice && option.id !== 'model' ? choice.name.toLowerCase() : String(option.currentValue);
}

// `/status` as the full screen's Session Info, but for its message counts: `tree` lists a call
// only by its result, so a reply's runs cannot be counted. Its tokens are the session's, every
// branch's, where the full screen's are the current conversation's.
async function showStatus(sessionId) {
  const s = sessions.get(sessionId);
  const watched = s.watched !== null;
  const model = option(s, 'model');
  const [file, sandbox, quotas] = await Promise.all([
    sessionFile(s).catch(() => null),
    watched ? null : rpc(EXT + 'sandbox', {sessionId}).catch(() => null),
    model ? rpc(EXT + 'usage', {}).then((result) => result.quotas).catch(() => []) : [],
  ]);
  const node = el('div', 'item notice session-info');
  const heading = (text) => node.append(el('div', 'heading', text));
  const row = (label, value) => {
    const line = el('div');
    line.append(el('span', 'label', label), ' ' + value);
    node.append(line);
  };
  heading('Session Info');
  // Unknown from an older Scramjet: a title other than the first prompt's was given.
  if (s.title && (s.named === true || (s.named === null && s.title !== firstPrompt(s)))) row('Name:', s.title);
  if (file) row('File:', file);
  row('ID:', s.id);
  if (sandbox && sandbox.mode !== 'danger-full-access') {
    row('Sandbox:', sandbox.mode + ', ' + (sandbox.network ? 'network on' : 'no network'));
  }
  const t = s.tokens;
  if (t) {
    heading('Tokens');
    const count = (n) => (n || 0).toLocaleString('en-US');
    row('Input:', count(t.input));
    row('Output:', count(t.output));
    if (t.cacheRead > 0) row('Cache Read:', count(t.cacheRead));
    if (t.cacheWrite > 0) row('Cache Write:', count(t.cacheWrite));
    row('Total:', count((t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0)));
  }
  const total = s.usage && spent(s.usage.cost, s.usage.unpriced);
  if (total) {
    heading('Cost');
    row('Total:', total);
  }
  const provider = providerOf(model ? String(model.currentValue) : '');
  const quota = (quotas || []).find((quota) => quota.provider === provider);
  if (quota) {
    const now = Date.now();
    heading('Quota, as of ' + clock(quota.observedAt, now));
    for (const line of quotaRows(quota, now)) node.append(line);
  }
  s.view.append(node);
  if (sessionId === current) scrollDown();
}

// The title Scramjet gives a session with no name: its first prompt's first line.
function firstPrompt(s) {
  const first = s.view.querySelector('.item.user, .item.sent .label');
  return first ? first.textContent.split('\n')[0].trim() : null;
}

// A next steps' chain's earlier sessions, the first first, as the full screen shows them above
// the conversation: each a `[session]` block headed by its first prompt, when it began and how
// long it ran, then its summary (`session/list`'s, Scramjet 2.450.0's); pressed, it opens there.
async function readEarlier(s) {
  const box = s.earlier;
  if (!box || box.dataset.read) return;
  box.dataset.read = '1';
  if (!s.chain) {
    const rows = new Map();
    let wanted = s.id, cursor = null;
    const seen = new Set();
    try {
      do {
        const page = await rpc('session/list', {cwd: s.cwd, ...(cursor ? {cursor} : {})});
        for (const row of page.sessions) rows.set(row.sessionId, row);
        while (wanted && rows.has(wanted) && !seen.has(wanted)) {
          seen.add(wanted);
          wanted = ((rows.get(wanted)._meta || {})[META] || {}).parentSession;
        }
        cursor = page.nextCursor;
      } while (wanted && !seen.has(wanted) && cursor);
    } catch {
      delete box.dataset.read;
      return;
    }
    const chain = [];
    for (let at = rows.get(s.id); at; ) {
      const parent = ((at._meta || {})[META] || {}).parentSession;
      at = parent && rows.get(parent);
      if (at && !chain.includes(at)) chain.unshift(at);
      else break;
    }
    if (rows.has(s.id)) s.file = s.file || ((rows.get(s.id)._meta || {})[META] || {}).path || null;
    s.chain = chain;
  }
  const follow = s.id === current && nearBottom();
  box.replaceChildren(...s.chain.map((row) => earlierView(row)));
  s.chain.forEach((row, n) => {
    const summary = ((row._meta || {})[META] || {}).summary;
    if (typeof summary === 'string' && summary.trim()) summaryView(box.children[n], summary);
  });
  if (follow) scrollDown();
}

function earlierView(row) {
  const node = el('div', 'item compaction earlier');
  const top = el('div', 'top');
  top.append(el('span', 'label', 'session'));
  let heading = (row.title || 'A session without a prompt').split('\n')[0];
  if ([...heading].length > 60) heading = [...heading].slice(0, 59).join('') + '\u2026';
  const created = Number(/^(\d+)-/.exec(row.sessionId || '')?.[1]);
  const ended = Date.parse(row.updatedAt);
  if (created) {
    heading += ' \u00B7 ' + chainClock(created, Date.now());
    if (ended) heading += ',' + lasted(Math.max(1, Math.floor((ended - created) / 1000)));
  }
  const open = el('button', 'link more', 'Open this session');
  open.type = 'button';
  open.onclick = () => reopen({sessionId: row.sessionId, cwd: row.cwd, title: row.title || null, named: namedOf(row)});
  node.append(top, el('div', 'heading', heading), open, el('div', 'md'));
  return node;
}

// The time as the full screen's `/tree` and chains give it: `14:02` today, `11/6 14:02` this year.
function chainClock(at, now) {
  const a = new Date(at), b = new Date(now);
  const time = two(a.getHours()) + ':' + two(a.getMinutes());
  if (a.toDateString() === b.toDateString()) return time;
  const date = (a.getMonth() + 1) + '/' + a.getDate() + ' ' + time;
  return a.getFullYear() === b.getFullYear() ? date : two(a.getFullYear() % 100) + '/' + date;
}

async function sessionFile(s) {
  if (s.file) return s.file;
  let cursor = null;
  do {
    const page = await rpc('session/list', {cwd: s.cwd, ...(cursor ? {cursor} : {})});
    const found = page.sessions.find((row) => row.sessionId === s.id);
    if (found) return s.file = ((found._meta || {})[META] || {}).path || null;
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

// A quota's rows as the full screen's `/usage` and `/status` draw them: each window's bar, how
// much is used, when it resets and whether it lasts at its pace, then its credits.
const QUOTA_BAR = 18;
const DAY = 86400000;

function quotaRows(quota, now) {
  const labels = quota.windows.map((window) => window.name || windowLabel(window.windowMinutes));
  const width = Math.max(8, ...labels.map((label) => label.length), quota.credits ? 'Credits'.length : 0);
  const lines = quota.windows.map((window, index) => {
    const label = labels[index];
    const used = Math.min(Math.max(window.usedPercent, 0), 100);
    const filled = Math.min(Math.round(used / 100 * QUOTA_BAR), QUOTA_BAR);
    let count = '';
    if (window.allowed != null) {
      const over = window.over != null ? ', ' + window.over + ' over' : '';
      count = ' (' + Math.round(window.allowed * used / 100) + ' of ' + window.allowed + over + ')';
    } else if (window.over != null) count = ' (' + window.over + ' over)';
    const said = window.limit ? [document.createTextNode(window.limit)] : [];
    if (window.resetsAt != null) {
      const at = Math.max(window.resetsAt, 0) * 1000;
      said.push(at <= now ? el('span', 'label', 'reset since ' + clock(at, now)) : document.createTextNode('resets ' + until(at, now)));
    }
    const going = pace(window, quota.observedAt);
    if (going && going.runsOut !== undefined && going.runsOut > now) {
      said.push(el('span', 'warning', 'runs out ' + until(going.runsOut, now) + ' at this pace'));
    } else if (going && going.lasts && window.resetsAt * 1000 > now) {
      said.push(el('span', 'label', 'on pace to last ' + span(label)));
    }
    const line = el('div');
    line.append('  ', el('span', 'label', label.padEnd(width)), '  ', el('span', 'bar', '\u2588'.repeat(filled)),
      el('span', 'label', '\u2591'.repeat(QUOTA_BAR - filled)), '  ' + String(Math.round(used)).padStart(3) + '%' + count);
    if (said.length) {
      line.append('   ');
      said.forEach((part, at) => line.append(...(at ? [el('span', 'label', ' \u00B7 ')] : []), part));
    }
    return line;
  });
  if (quota.credits) {
    const line = el('div');
    line.append('  ', el('span', 'label', 'Credits'.padEnd(width)), '  ' + creditsText(quota.credits));
    lines.push(line);
  }
  return lines;
}

function creditsText(credits) {
  const balance = parseFloat(String(credits.balance || '').trim());
  if (credits.unlimited) return 'Unlimited';
  return Number.isFinite(balance) && balance > 0 ? Math.round(balance) + ' credits' : 'Available';
}

// Codex's five-hour and weekly windows are `5-hour` and `Weekly`.
function windowLabel(minutes) {
  const day = 24 * 60;
  if (minutes === day) return 'Daily';
  if (minutes === 7 * day) return 'Weekly';
  if (minutes >= 28 * day && minutes <= 31 * day) return 'Monthly';
  if (minutes > 0 && minutes % day === 0) return minutes / day + '-day';
  if (minutes > 0 && minutes % 60 === 0) return minutes / 60 + '-hour';
  return minutes > 0 ? minutes + '-minute' : 'Usage';
}

function span(label) {
  if (label === 'Weekly') return 'the week';
  if (['Monthly', 'Premium', 'Chat'].includes(label)) return 'the month';
  return label === 'Daily' ? 'the day' : 'until it resets';
}

// When a window started: its length before it resets, a week for Copilot's weekly limit, a
// calendar month (UTC) for its monthly requests.
function windowStart(window) {
  if (window.resetsAt == null) return null;
  const resets = window.resetsAt * 1000;
  if (window.windowMinutes > 0) return resets - window.windowMinutes * 60000;
  if (window.windowMinutes != null) return null;
  if (window.name === 'Weekly') return resets - 7 * DAY;
  if (window.name !== 'Premium' && window.name !== 'Chat') return null;
  const at = new Date(resets);
  const [year, month] = at.getUTCMonth() === 0 ? [at.getUTCFullYear() - 1, 11] : [at.getUTCFullYear(), at.getUTCMonth() - 1];
  const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(at.getUTCDate(), length)) + (((resets % DAY) + DAY) % DAY);
}

function pace(window, observedAt) {
  const used = window.usedPercent;
  const start = windowStart(window);
  if (start == null) return null;
  const resets = window.resetsAt * 1000;
  const elapsed = observedAt - start;
  if (!(used >= 0 && used < 100) || observedAt >= resets || elapsed < Math.trunc((resets - start) / 20)) return null;
  const out = start + Math.trunc(Math.min(elapsed * 100 / Math.max(used, Number.MIN_VALUE), 4e15));
  return out < resets ? {runsOut: Math.max(out, 0)} : {lasts: true};
}

const two = (n) => String(n).padStart(2, '0');

function shortDate(at, now) {
  const a = new Date(at), b = new Date(now);
  const date = two(a.getMonth() + 1) + '/' + two(a.getDate());
  return a.getFullYear() === b.getFullYear() ? date : two(a.getFullYear() % 100) + '/' + date;
}

function clock(at, now) {
  const a = new Date(at);
  const time = two(a.getHours()) + ':' + two(a.getMinutes());
  return a.toDateString() === new Date(now).toDateString() ? time : shortDate(at, now) + ' ' + time;
}

// `in 2h 10m` within a day, else its weekday and time within a week, else its date.
function until(at, now) {
  const minutes = Math.ceil(Math.max(at - now, 0) / 60000);
  if (minutes < 60) return 'in ' + minutes + 'm';
  if (minutes < 24 * 60) return 'in ' + Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '');
  const a = new Date(at);
  if (at - now < 7 * DAY) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][a.getDay()] + ' ' + two(a.getHours()) + ':' + two(a.getMinutes());
  return shortDate(at, now);
}

// `/hotkeys`' sections, the page's own keys: a browser keeps some of Scramjet's (Ctrl+T, Ctrl+P,
// Ctrl+D), and Scramjet's keybindings file does not reach the page.
function hotkeySections() {
  const enter = touchKeyboard.matches
    ? [['Ctrl+Enter', 'Send message (during a turn: steer)'], ['Enter', 'New line']]
    : [['Enter', 'Send message (during a turn: steer)'], ['Shift+Enter', 'New line']];
  return [
    ['Editing', enter.concat([
      ['Up / Down', 'Browse your earlier messages, from the first or last row'],
      ['Ctrl+Z', 'Undo'],
      ['Ctrl+Y', 'Redo what undo took back'],
      ['Alt+Enter', 'Queue follow-up message (or send)']])],
    ['Other', [
      ['Escape', 'Cancel autocomplete / interrupt the turn'],
      ['Shift+Tab', 'Cycle thinking level'],
      ['Ctrl+L', 'Open model selector'],
      ['Ctrl+O', 'Toggle tool output expansion'],
      ['Ctrl+Q', 'Quote the selected text in the prompt'],
      ['/', 'Slash commands'],
      ['@', "A file of the project"],
      ['!', 'Run bash command'],
      ['!!', 'Run bash command (excluded from context)']]],
    ['Lists', [
      ['Up / Down', 'Move selection'],
      ['Tab / Enter', 'Choose the selected row'],
      ['Escape', 'Cancel']]],
    ['In next steps and questions', [
      ['Up / Down', 'Move selection'],
      ['Home / End', 'Select the first / last row'],
      ['Enter', 'Choose the selected row'],
      ['Tab', 'Run the step in a fresh session, or in this one; edit a text step first'],
      ['Left / Right', "Cycle the step's model"],
      ['Shift+Tab', "Cycle the step's thinking level"],
      ['Escape', 'Dismiss the next steps, or decline the question']]],
    ['In approvals', [
      ['Escape', 'Deny']]],
    ['In /tree', [
      ['Up / Down', 'Move selection'],
      ['Page Up / Page Down', 'Move selection a page'],
      ['Ctrl+Left / Alt+Left', 'Fold the branch, or up to the one before'],
      ['Ctrl+Right / Alt+Right', 'Unfold the branch, or down to the next'],
      ['Ctrl+O / Ctrl+Shift+O', 'Next / previous filter'],
      ['Enter', 'Go back to the entry'],
      ['Escape', 'Cancel']]]];
}

// `/hotkeys` as the full screen's picker (`hotkeys.rs`): every key under its heading, searched,
// its keys in a column; Enter changes none, as the page's keys are its own.
function showHotkeys(sessionId) {
  if (!sessions.get(sessionId)) return;
  const rows = [];
  let widest = 0;
  for (const [heading, shortcuts] of hotkeySections()) {
    rows.push({heading: true, label: '  ' + heading});
    for (const [keys, what] of shortcuts) {
      widest = Math.max(widest, [...keys].length);
      const text = keys + ' ' + what;
      rows.push({column: keys, label: what, text: haystack(text, [...text].length),
        note: what + "\nFlightdeck's key: Scramjet's keybindings do not change it."});
    }
  }
  openPicker(sessionId, {title: 'Keyboard shortcuts', keys: '\u2191\u2193 move \u00b7 Esc close', rows, query: '',
    none: 'No matching shortcut', column: widest, visible: Math.max(Math.floor(viewRows() / 2), PICKED)});
}

// A report in the conversation's place until closed, its title and keys in the message box's, as
// the full screen's `ReportView`; the conversation's scroll kept for its return.
let reportOf = null;
let reportScroll = 0;

// A report's tabs, each `{name, brief, whole}`: its short form and, unless null, its details.
let reportTabs = [];
// With details, `d` showing the other form, as `ReportView`'s: what the key calls the short form,
// and whether the details are shown, on every tab.
let reportDetails = null;

function openReport(sessionId, title, note) {
  if (reportOf === null) reportScroll = $('transcript').scrollTop;
  reportOf = sessionId;
  reportTabs = [];
  reportDetails = null;
  $('report-tabs').hidden = true;
  $('report-details').hidden = true;
  $('report-keys').textContent = REPORT_KEYS;
  $('report-title').textContent = title;
  $('report').replaceChildren(el('div', 'item notice', note));
  $('report').scrollTop = 0;
  $('transcript').hidden = true;
  $('report').hidden = false;
  hold($('report-pane'), true);
  $('report').focus();
}

function closeReport() {
  if (reportOf === null) return;
  reportOf = null;
  const focused = $('report').contains(document.activeElement) || $('report-pane').contains(document.activeElement);
  $('report').hidden = true;
  $('report').replaceChildren();
  $('transcript').hidden = false;
  if (following) scrollDown();
  else $('transcript').scrollTop = reportScroll;
  release($('report-pane'));
  if (focused && !heldPane() && matchMedia('(pointer: fine)').matches) $('prompt').focus();
}

$('report-pane').escape = closeReport;
$('report-close').onclick = closeReport;
$('report-details').onclick = () => {
  reportDetails.details = !reportDetails.details;
  drawReport();
  $('report').focus();
};
$('report').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) closeReport();
  if (reportDetails && event.key === 'd' && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    reportDetails.details = !reportDetails.details;
    return drawReport();
  }
  const count = reportTabs.length;
  if (count < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
  const at = reportTabs.findIndex((tab) => tab.chosen);
  if ((event.key === 'Tab' && !event.shiftKey) || event.key === 'ArrowRight') chooseReportTab((at + 1) % count);
  else if (event.key === 'ArrowLeft') chooseReportTab((at + count - 1) % count);
  else return;
  event.preventDefault();
});

// `keymap.rs`'s `hinted`: four keys of which one has no arrow are named each.
const REPORT_KEYS = 'Up/Down/PgUp/PgDn scroll \u00b7 Esc close';

// Opens on tab `at`, its details first with `details`; `short` is what `d` calls the short form,
// null when no tab has details.
function showReport(tabs, at, short, details) {
  reportTabs = tabs;
  reportDetails = short && tabs.some((tab) => tab.whole) ? {short, details} : null;
  chooseReportTab(at);
}

function chooseReportTab(at) {
  reportTabs.forEach((tab, n) => { tab.chosen = n === at; });
  drawReport();
}

// The tab chosen in the form chosen, the tabs and the keys under the title as `ReportView`'s `lines`.
function drawReport() {
  const tab = reportTabs.find((each) => each.chosen);
  const details = reportDetails && reportDetails.details && tab.whole;
  $('report').replaceChildren(details ? tab.whole() : tab.brief());
  $('report').scrollTop = 0;
  const several = reportTabs.length > 1;
  $('report-tabs').replaceChildren(...(several ? reportTabs : []).map((each, n) => {
    const button = el('button', each.chosen ? 'chosen' : '', each.name);
    button.type = 'button';
    button.onclick = () => {
      chooseReportTab(n);
      $('report').focus();
    };
    return button;
  }));
  $('report-tabs').hidden = !several;
  const shows = reportDetails && (reportDetails.details ? reportDetails.short : 'details');
  $('report-keys').textContent = [shows && 'd ' + shows, several && 'Tab provider', REPORT_KEYS].filter(Boolean).join(' \u00b7 ');
  $('report-details').hidden = !reportDetails;
  if (shows) $('report-details').textContent = shows[0].toUpperCase() + shows.slice(1);
}

// `/release-notes` (and `/changelog`) as the full screen's (`changelog.rs`'s `whole`), of this
// Flightdeck: `scramjet acp` leaves Scramjet's own to its screen. Every version whole, as a reply
// is drawn, `d` their titles alone.
async function showChangelog(sessionId) {
  openReport(sessionId, 'Changelog', 'Reading\u2026');
  let result;
  try {
    result = await api('/api/changelog');
  } catch (error) {
    if (reportOf === sessionId) closeReport();
    throw error;
  }
  if (reportOf === sessionId) showVersions(result.versions || []);
}

const versionNumber = (version) => {
  const parts = version.split('.').map((part) => parseInt(part, 10) || 0);
  return [0, 1, 2].map((at) => parts[at] || 0);
};

const newerVersion = (a, b) => {
  const [x, y] = [versionNumber(a), versionNumber(b)];
  const at = x.findIndex((part, n) => part !== y[n]);
  return at >= 0 && x[at] > y[at];
};

// What's new, as the full screen's at its first start after an update (`interactive.rs`'s
// `whats_new`): over the first session this browser starts after this Flightdeck's version
// changed, the versions newer than the one it last showed; the very first records it alone.
async function whatsNew(sessionId) {
  const result = await api('/api/changelog');
  const last = localStorage.getItem('changelogVersion');
  const versions = (result.versions || []).filter(({heading}) => last !== null && newerVersion(heading.split(' ')[0], last));
  if (last !== null && !versions.length) return;
  localStorage.setItem('changelogVersion', result.version);
  if (!versions.length || current !== sessionId || reportOf !== null) return;
  openReport(sessionId, "What's new", '');
  showVersions(versions);
}

function showVersions(versions) {
  const titles = versions.map(({heading}) => {
    const at = heading.indexOf(' ');
    return at < 0 ? '- **' + heading + '**' : '- **' + heading.slice(0, at) + '** ' + heading.slice(at + 1).trim();
  });
  const drawn = (text) => () => {
    const node = el('div', 'item agent md');
    const made = markdown.render(text);
    node.source = {text, spans: made.spans};
    node.append(made);
    colorBlocks(node);
    return node;
  };
  showReport([{name: 'Changelog', whole: drawn(versions.map((version) => version.text).join('\n\n')),
    brief: drawn(titles.join('\n'))}], 0, 'titles', true);
}

// `/usage` as the full screen's (`usage.rs`'s `view`, `summary` and `details`): every provider's
// summary and each one's, the session's provider's shown first, from `usage`'s totals and last 30
// days' models, `d` their details (`/usage details` first). `usage` sends no costliest session, no
// 30 days before, and of the details only today's, the last 30 days' and those by model.
async function showUsage(sessionId, details) {
  openReport(sessionId, 'Usage', 'Reading the saved sessions\u2026');
  let result;
  try {
    result = await rpc(EXT + 'usage', {});
  } catch (error) {
    if (reportOf === sessionId) closeReport();
    throw error;
  }
  if (reportOf !== sessionId) return;
  const model = option(sessions.get(sessionId), 'model');
  const current = providerOf(model ? String(model.currentValue) : '');
  const others = [];
  for (const row of result.models || []) {
    const name = providerOf(row.model);
    if (name !== current && !others.includes(name)) others.push(name);
  }
  const now = Date.now();
  showReport([null, current, ...others].map((only) => ({name: only ?? 'All',
    brief: () => usageSummary(result, only, current, now), whole: () => usageDetails(result, only, current)})),
  1, 'summary', details);
}

const usageCost = (totals) => dollars(totals.cost, totals.unpriced, 2) || (totals.unpriced ? '$?' : '$0.00');

// The details as far as `usage` sends them (`usage.rs`'s `details`): today's and the last 30 days'
// totals, then the last 30 days' by provider and by model, as there the costliest first.
function usageDetails(result, only, current) {
  const node = el('div', 'item notice usage-report usage-details');
  const line = (...parts) => {
    const row = el('div');
    row.append(...parts);
    node.append(row);
  };
  const muted = (text) => el('span', 'label', text);
  line(el('b', '', 'Usage \u00b7 ' + (only ?? 'All') + ' \u00b7 details'));
  line();
  const models = (result.models || []).filter((row) => only == null || providerOf(row.model) === only);
  if (!models.length) {
    line(muted('No responses saved in the last 30 days.'));
    return node;
  }
  const none = {requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cost: 0, unpriced: false};
  const add = (sum, row) => ({requests: sum.requests + row.requests, inputTokens: sum.inputTokens + row.inputTokens,
    outputTokens: sum.outputTokens + row.outputTokens, cacheReadTokens: sum.cacheReadTokens + (row.cacheReadTokens || 0),
    cost: sum.cost + row.cost, unpriced: sum.unpriced || row.unpriced});
  const HEADINGS = 'Requests'.padStart(10) + 'Input'.padStart(9) + 'Output'.padStart(9) + 'Cached'.padStart(8) + 'Cost'.padStart(11);
  const figures = (t) => (t.requests || 0).toLocaleString('en-US').padStart(10) + tokens(t.inputTokens || 0).padStart(9)
    + tokens(t.outputTokens || 0).padStart(9)
    + (t.inputTokens ? Math.floor((t.cacheReadTokens || 0) * 100 / t.inputTokens) + '%' : '-').padStart(8)
    + usageCost(t).padStart(11);
  line(muted(''.padEnd(14) + HEADINGS));
  // As in the summary, a provider's today is every provider's only when it alone answered.
  const alone = only == null || result.models.every((row) => providerOf(row.model) === only);
  const periods = alone ? [['Today', result.today], ['Last 30 days', result.last30Days]]
    : [['Last 30 days', models.reduce(add, none)]];
  for (const [label, totals] of periods) line(muted(label.padEnd(14)), figures(totals || none));
  const table = (label, rows) => {
    const width = Math.min(Math.max(label.length, ...rows.map(([name]) => columnsOf(name))), 36);
    line(muted(label.padEnd(width) + HEADINGS));
    for (const [name, totals] of rows) {
      const shown = clip(name, width);
      line(shown + ' '.repeat(width - columnsOf(shown)) + figures(totals));
    }
  };
  const costliest = (a, b) => b[1].cost - a[1].cost || b[1].requests - a[1].requests;
  if (only == null) {
    line();
    line(el('b', '', 'Providers, last 30 days'));
    const providers = [];
    for (const row of models) {
      const name = providerOf(row.model);
      const group = providers.find(([each]) => each === name);
      if (group) group[1] = add(group[1], row);
      else providers.push([name, add(none, row)]);
    }
    providers.sort(costliest);
    if (!providers.some(([name]) => name === current)) providers.push([current, none]);
    providers.sort((a, b) => (a[0] !== current) - (b[0] !== current));
    table('Provider', providers);
  }
  line();
  line(el('b', '', 'Models, last 30 days'));
  table('Model', models.map((row) => [row.model || 'unknown', row]).sort(costliest));
  return node;
}

const providerOf = (model) => model.includes('/') ? model.slice(0, model.indexOf('/')) : 'unknown';
const bareModel = (model) => (model.includes('/') ? model.slice(model.indexOf('/') + 1) : model) || 'unknown';
// A quota seen longer ago than this says when it was seen.
const STALE = 15 * 60 * 1000;

function usageSummary(result, only, current, now) {
  const node = el('div', 'item notice usage-report');
  const line = (...parts) => {
    const row = el('div');
    row.append(...parts);
    node.append(row);
  };
  const muted = (text) => el('span', 'label', text);
  line(el('b', '', 'Usage \u00b7 ' + (only ?? 'All')));
  line();
  const quotas = (result.quotas || []).filter((quota) => only == null || quota.provider === only)
    .sort((a, b) => (a.provider !== current) - (b.provider !== current) || (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));
  for (const quota of quotas) {
    const seen = now - quota.observedAt > STALE ? 'as of ' + clock(quota.observedAt, now) : null;
    if (only == null) line('  ', el('b', '', quota.provider), ...(seen ? [muted(' \u00b7 ' + seen)] : []));
    else if (seen) line('  ', muted(seen));
    node.append(...quotaRows(quota, now));
    line();
  }
  const models = (result.models || []).filter((row) => only == null || providerOf(row.model) === only);
  if (!models.length) {
    line('  ', muted('No responses saved in the last 30 days.'));
    return node;
  }
  const add = (sum, row) => ({requests: sum.requests + row.requests, inputTokens: sum.inputTokens + row.inputTokens,
    outputTokens: sum.outputTokens + row.outputTokens, cost: sum.cost + row.cost, unpriced: sum.unpriced || row.unpriced});
  const none = {requests: 0, inputTokens: 0, outputTokens: 0, cost: 0, unpriced: false};
  const priced = models.some((row) => row.cost > 0);
  const amount = (t) => priced ? dollars(t.cost, t.unpriced, 2) || (t.unpriced ? '$?' : '$0.00')
    : tokens(t.inputTokens + t.outputTokens) + ' tokens';
  // A provider's today and week are every provider's when it alone answered in the last 30 days;
  // else `usage` does not say them.
  const alone = only == null || result.models.every((row) => providerOf(row.model) === only);
  const spent = alone ? [['Today', result.today], ['This week', result.thisWeek], ['Last 30 days', result.last30Days]]
    : [['Last 30 days', models.reduce(add, none)]];
  const said = el('div');
  spent.forEach(([label, totals], n) => said.append(n ? '   ' : '  ', muted(label), ' ' + amount(totals)));
  node.append(said);
  line();
  const measure = (row) => priced ? row.cost : row.inputTokens + row.outputTokens;
  const byModel = [];
  for (const row of models) {
    const name = bareModel(row.model);
    const group = byModel.find((group) => group.name === name);
    if (group) {
      group.size += measure(row);
      group.totals = add(group.totals, row);
    } else byModel.push({name, size: measure(row), totals: add(none, row)});
  }
  byModel.sort((a, b) => b.size - a.size);
  const all = byModel.reduce((sum, group) => sum + group.size, 0);
  const shares = byModel.filter((group) => all > 0 && group.size / all >= 0.01).slice(0, 3);
  if (shares.length) {
    const went = el('div');
    went.append('  ', muted((byModel.length === 1 ? 'All of it went to' : 'Most of it went to').padEnd(21)));
    shares.forEach((group, n) => went.append(n ? '   ' : '', group.name + '  ' + amount(group.totals) + ' ',
      muted('(' + (group.size / all * 100).toFixed(0) + '%)')));
    node.append(went);
  }
  return node;
}

// `/system-prompt` as the full screen's (`system_prompt.rs`): each part of the instructions under
// a heading naming it, then each tool's definition, from Scramjet 2.453.0's `system_prompt`.
async function showSystemPrompt(sessionId) {
  openReport(sessionId, 'System prompt', sessions.get(sessionId).running ? 'Waiting for the turn to pause\u2026' : 'Reading\u2026');
  let prompt;
  try {
    prompt = await rpc(EXT + 'system_prompt', {sessionId});
  } catch (error) {
    if (reportOf === sessionId) closeReport();
    if (error.code === -32601) throw new Error('/system-prompt needs Scramjet 2.453.0 or later on this machine.');
    throw error;
  }
  if (reportOf !== sessionId) return;
  reportColumns = reportWidth();
  $('report').replaceChildren(systemPromptShown(prompt, reportColumns));
}

let reportColumns = 0;
const reportWidth = () => Math.floor($('report').clientWidth / cellWidth($('report'))) - 4;

function hangPart(body, columns) {
  body.textContent = body.source;
  markdown.hang(body, (line) => outputIndent(line, columns > 0 ? columns : Infinity));
}

// Where a part's later rows start depends on the width (`outputIndent`'s first half).
new ResizeObserver(() => {
  const columns = reportWidth();
  if (columns <= 0 || columns === reportColumns) return;
  reportColumns = columns;
  for (const body of $('report').querySelectorAll('.report-text > .lines')) hangPart(body, columns);
}).observe($('report'));

function systemPromptShown(prompt, columns) {
  const node = el('div', 'item notice report-text');
  node.append(el('div', '', prompt.sent ? "What the session's last request sent: its instructions, then its tools."
    : 'No request has been sent yet: what the next request sends, its instructions, then its tools.'));
  const estimate = (text) => Math.ceil([...text].length / 4);
  const section = (name, text, tokens) => {
    node.append(el('div', 'heading', '\u2500\u2500 ' + name + ' \u00b7 ' + tokenCount(tokens) + ' tokens \u2500\u2500'));
    const body = el('div', 'lines');
    body.source = visible(text);
    hangPart(body, columns);
    node.append(body);
  };
  for (const part of prompt.parts || []) {
    const text = part.text || '';
    section(part.name || part.section, text.replace(/^\n+|\n+$/g, ''), part.tokens ?? estimate(text));
  }
  const tools = Array.isArray(prompt.tools) ? prompt.tools : [];
  for (const tool of tools) {
    const definition = JSON.stringify(tool, null, 2);
    section('Tool ' + (typeof tool.name === 'string' ? tool.name : '?'), definition, estimate(definition));
  }
  if (!tools.length) node.append(el('div', 'heading', 'No tools.'));
  return node;
}

// As Scramjet's `tokens`: `950`, `5.5k`, `42k`, `1.2M`.
function tokenCount(n) {
  return n < 1000 ? String(n) : n < 1e4 ? (n / 1e3).toFixed(1) + 'k' : n < 1e6 ? Math.round(n / 1e3) + 'k'
    : n < 1e7 ? (n / 1e6).toFixed(1) + 'M' : Math.round(n / 1e6) + 'M';
}

// As the full screen's `visible`: control characters and those that show as nothing spelled out,
// line breaks and tabs kept.
const UNSEEN = /[\p{Cc}\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu;

function visible(text) {
  return text.replace(UNSEEN, (c) => c === '\n' || c === '\t' ? c : c === '\r' ? '\\r' : '\\u{' + c.codePointAt(0).toString(16) + '}');
}

async function newSession(cwd, title) {
  const result = await rpc('session/new', {cwd, mcpServers: []});
  session(result.sessionId).cwd = cwd;
  gatherSoon();
  if (title) await rpc(EXT + 'rename', {sessionId: result.sessionId, name: title});
  started = result.sessionId;
  await select(result.sessionId);
}

// The agent refuses its own screen's commands sent as a prompt, naming the protocol's methods
// (the turn's error).
function plain(error) {
  const refused = /^(\/\S+) is a built-in command, which ACP mode does not run/.exec(error.message);
  if (!refused) return error;
  if (refused[1] === '/theme') {
    return {...error, message: "/theme runs only on Scramjet's own screen; Flightdeck takes the browser's light or dark scheme."};
  }
  return {...error, message: refused[1] + ' runs only on Scramjet\'s own screen, not from Flightdeck.'};
}

// The full screen's `say`, in the text's color, or with `muted` its `say_styled(MUTED)`.
function say(sessionId, text, muted = false) {
  const s = sessions.get(sessionId);
  if (!s) return;
  s.view.append(el('div', muted ? 'item notice' : 'item notice said', text));
  if (sessionId === current) scrollDown();
}

// `/export`: with no path the page comes back through Flightdeck and is downloaded; with one, the
// agent writes it there on its machine (`.jsonl` for a session file).
async function exportSession(sessionId, path) {
  if (path) {
    const result = await rpc(EXT + 'export_html', {sessionId, path});
    return result.path ? say(sessionId, 'Session exported to: ' + result.path, true) : say(sessionId, 'Nothing to export yet');
  }
  const result = await rpc(EXT + 'export_html', {sessionId});
  if (result.html == null) return say(sessionId, 'Nothing to export yet');
  const url = URL.createObjectURL(new Blob([result.html], {type: 'text/html'}));
  const link = el('a');
  link.href = url;
  link.download = result.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  say(sessionId, 'Session exported to: ' + result.name + ' (downloaded)', true);
}

// The conversation's tree as the full screen's `/tree` draws it: a chain in one column, each
// branch point's children under `├─`/`└─` with `│` gutters, the current path first and marked `• `.
let tree = null;

// Each filter's position-line mark, in the full screen's Ctrl+O order.
const TREE_FILTERS = {default: '', 'no-tools': ' [no-tools]', 'user-only': ' [user]', 'labeled-only': ' [labeled]', all: ' [all]'};

function treeShows(filter, entry, current) {
  const change = entry.kind === 'model' || entry.kind === 'thoughtLevel';
  if (filter === 'no-tools') return (!change || current) && entry.kind !== 'toolResult';
  if (filter === 'user-only') return entry.kind === 'prompt';
  if (filter === 'labeled-only') return entry.label != null;
  if (filter === 'all') return true;
  return !change || current;
}

// On one line, invisible characters spelled out, as the full screen's.
function treeClean(text) {
  return (text || '').replace(/[\p{Cc}]/gu, ' ').trim()
    .replace(/\p{Cf}/gu, (c) => '\\u{' + c.codePointAt(0).toString(16) + '}');
}

function treeSearched(entry) {
  const item = {prompt: () => 'user ' + entry.text, reply: () => 'assistant ' + entry.text, reasoning: () => 'assistant',
    stopped: () => 'assistant ' + (entry.error || 'aborted'), command: () => 'bash ' + entry.text,
    toolResult: () => `tool ${entry.name} ${entry.summary}`, toolCall: () => `assistant ${entry.name} ${entry.summary}`,
    compaction: () => 'compaction', branchSummary: () => 'branch summary ' + entry.text,
    model: () => 'model ' + entry.model, thoughtLevel: () => 'thinking ' + entry.level}[entry.kind];
  const text = item ? item() : entry.kind;
  return entry.label != null ? entry.label + ' ' + text : text;
}

// An entry's words, each part with its class: `user: `, `assistant: `, `[bash]: `, `[read: …]`.
function treeWords(entry) {
  const assistant = (cls, text) => [['t-assistant', 'assistant: '], [cls, treeClean(text)]];
  const call = () => {
    let summary = entry.summary || '';
    if (['bash', 'powershell', 'cmd'].includes(entry.name)) {
      summary = treeClean(summary);
      if ([...summary].length > 50) summary = [...summary].slice(0, 50).join('') + '...';
    }
    return [['t-other', treeClean(`[${entry.name}: ${summary}]`)]];
  };
  switch (entry.kind) {
    case 'prompt': return [['t-user', 'user: '], ['', treeClean(entry.text)]];
    case 'reply': return assistant('', entry.text);
    case 'reasoning': return assistant('t-other', '(no content)');
    case 'stopped': return entry.error
      ? assistant('t-error', [...treeClean(entry.error)].slice(0, 80).join('')) : assistant('t-other', '(aborted)');
    case 'command': return [['t-other', '[bash]: ' + treeClean(entry.text)]];
    case 'toolResult': case 'toolCall': return call();
    case 'compaction': return [['t-compaction', entry.tokensBefore != null
      ? `[compaction: ${Math.floor((entry.tokensBefore + 500) / 1000)}k tokens]` : '[compaction]']];
    case 'branchSummary': return [['t-summary', '[branch summary]: '], ['', treeClean(entry.text)]];
    case 'model': return [['t-other', treeClean(`[model: ${entry.model}]`)]];
    case 'thoughtLevel': return [['t-other', treeClean(`[thinking: ${entry.level}]`)]];
    default: return [['t-other', `[${entry.kind}]`]];
  }
}

// `shown` (indices in file order) laid out, each under its nearest shown ancestor, the active
// branch first among siblings.
function treeLayout(entries, parents, shown) {
  const set = new Set(shown);
  const children = new Map();
  const shownParents = new Map();
  for (const index of shown) {
    let parent = parents[index];
    while (parent != null && !set.has(parent)) parent = parents[parent];
    shownParents.set(index, parent);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(index);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => Number(!entries[a].active) - Number(!entries[b].active));
  const roots = children.get(null) || [];
  const multipleRoots = roots.length > 1;
  const stack = roots.map((root, position) => [{entry: root, indent: Number(multipleRoots), connector: multipleRoots,
    last: position === roots.length - 1, gutters: [], virtualRootChild: multipleRoots}, multipleRoots]).reverse();
  const rows = [];
  while (stack.length) {
    const [row, justBranched] = stack.pop();
    const kids = children.get(row.entry) || [];
    const branches = kids.length > 1;
    const childIndent = branches || (justBranched && row.indent > 0) ? row.indent + 1 : row.indent;
    const display = multipleRoots ? Math.max(0, row.indent - 1) : row.indent;
    const gutters = row.connector && !row.virtualRootChild
      ? [...row.gutters, {position: Math.max(0, display - 1), show: !row.last}] : row.gutters;
    for (let position = kids.length - 1; position >= 0; position--) {
      stack.push([{entry: kids[position], indent: childIndent, connector: branches, last: position === kids.length - 1,
        gutters, virtualRootChild: false}, branches]);
    }
    rows.push(row);
  }
  return {rows, children, shownParents, multipleRoots};
}

function treePrefix(row, multipleRoots, fold) {
  const indent = multipleRoots ? Math.max(0, row.indent - 1) : row.indent;
  const connector = row.connector && !row.virtualRootChild && indent > 0 ? indent - 1 : null;
  let prefix = '';
  for (let column = 0; column < indent * 3; column++) {
    const level = Math.floor(column / 3);
    const offset = column % 3;
    const gutter = row.gutters.find((g) => g.position === level);
    if (gutter) prefix += offset === 0 && gutter.show ? '\u2502' : ' ';
    else if (connector === level) prefix += offset === 0 ? (row.last ? '\u2514' : '\u251c') : offset === 1 ? fold : ' ';
    else prefix += ' ';
  }
  return prefix;
}

function treeFoldable(entry) {
  const kids = tree.layout.children.get(entry);
  if (!kids || !kids.length) return false;
  const parent = tree.layout.shownParents.get(entry);
  return parent == null || (tree.layout.children.get(parent) || []).length > 1;
}

// Chooses the entries shown and lays them out.
function treeRefresh() {
  const {entries, parents} = tree;
  const tokens = tree.query.toLowerCase().split(/\s+/).filter(Boolean);
  const hidden = [];
  const shown = [];
  entries.forEach((entry, index) => {
    const parent = parents[index];
    hidden[index] = parent != null && (hidden[parent] || tree.folded.has(parent));
    if (hidden[index] || !treeShows(tree.filter, entry, entry.entryId === tree.currentId)) return;
    const text = treeSearched(entry).toLowerCase();
    if (tokens.every((token) => text.includes(token))) shown.push(index);
  });
  shown.sort((a, b) => tree.order[a] - tree.order[b]);
  tree.layout = treeLayout(entries, parents, shown);
  tree.rows = tree.layout.rows;
}

// The row of `index`, or of its nearest shown ancestor; else the last row.
function treeRowOf(index) {
  for (let at = index; at != null; at = tree.parents[at]) {
    const row = tree.rows.findIndex((r) => r.entry === at);
    if (row >= 0) return row;
  }
  return tree.rows.length - 1;
}

const columnsOf = (text) => [...text].reduce((sum, c) => sum + cells(c), 0);

// As the full screen's `clip`: `text` cut to `width` columns, an ellipsis taking the last.
function clip(text, width) {
  if (columnsOf(text) <= width) return text;
  let [clipped, used] = ['', 0];
  for (const c of text) {
    if (used + cells(c) + 1 > width) break;
    used += cells(c);
    clipped += c;
  }
  return clipped + '…';
}

const TREE_HINT = '↑↓ move · PgUp/PgDn page · Ctrl+←→ fold/branch · Enter go back · Shift+S summarize · '
  + 'Shift+P summarize with prompt · Shift+L label · Ctrl+O filters · Esc cancel';

// What the tree says in place of its keys, a failure in the warning color; '' for the keys again.
function treeNote(text, failed) {
  Object.assign($('tree-head'), {note: text, failed: Boolean(text && failed)});
  treeHead();
}

// As the full screen's `header_lines`: the keys beside the title, what does not fit going on under it
// two columns in, broken between their parts, on three rows at most, each cut at its edge.
function headerLines(head, title, text) {
  const width = Math.max(8, Math.floor(head.clientWidth / cellWidth(head)) - 1);
  const [beside, under] = [Math.max(0, width - title.length - 2), Math.max(0, width - 2)];
  const lines = [''];
  for (const part of text.split(' · ')) {
    const line = lines[lines.length - 1];
    if (!line) lines[lines.length - 1] = part;
    else if (columnsOf(line) + 3 + columnsOf(part) > (lines.length === 1 ? beside : under) && lines.length < 3) lines.push(part);
    else lines[lines.length - 1] += ' · ' + part;
  }
  const rows = lines.map((line, at) => clip(line, at ? under : beside));
  head.title = rows.join(' · ') === text ? '' : text;
  head.replaceChildren(...rows.map((row, at) => {
    const line = el('div', 'line');
    line.append(...(at ? ['  '] : [el('b', null, title), '  ']), el('span', 'keys', row));
    return line;
  }));
}

function treeHead() {
  const head = $('tree-head');
  headerLines(head, 'Session Tree', head.note || TREE_HINT);
  head.classList.toggle('failed', Boolean(head.failed));
}
new ResizeObserver(() => treeHead()).observe($('tree-head'));
// Firefox lays out the panes around the list after it is drawn, shrinking it under its chosen row.
new ResizeObserver(() => $('tree-list').querySelector('li.chosen')?.scrollIntoView({block: 'nearest'})).observe($('tree-list'));

async function openTree(sessionId) {
  tree = {sessionId, entries: null, chosenId: null};
  $('tree-list').replaceChildren();
  $('tree-search').value = '';
  $('tree-filter').value = 'default';
  $('tree-none').hidden = true;
  $('tree-position').textContent = '';
  $('tree-actions').hidden = true;
  $('tree-instructions').hidden = true;
  treeNote(sessions.get(sessionId).running ? 'Waiting for the turn to pause…' : 'Reading…');
  hold($('tree-pane'), true);
  $('tree-search').focus();
  let result;
  try {
    result = await rpc(EXT + 'tree', {sessionId});
  } catch (error) {
    treeNote(error.message, true);
    return;
  }
  if (!tree || tree.sessionId !== sessionId) return;
  renderTree(result);
}

function renderTree(result) {
  const entries = result.entries;
  const byId = new Map(entries.map((entry, index) => [entry.entryId, index]));
  const parents = entries.map((entry) => byId.has(entry.parentId) ? byId.get(entry.parentId) : null);
  Object.assign(tree, {entries, parents, currentId: result.currentId,
    filter: $('tree-filter').value, query: $('tree-search').value, folded: new Set()});
  const all = entries.map((_, index) => index);
  tree.order = [];
  treeLayout(entries, parents, all).rows.forEach((row, place) => { tree.order[row.entry] = place; });
  treeRefresh();
  treeNote('');
  const chosen = byId.get(tree.chosenId != null ? tree.chosenId : result.currentId);
  drawTree(treeRowOf(chosen));
}

function drawTree(selected) {
  const {entries, rows} = tree;
  tree.selected = Math.max(0, Math.min(selected, rows.length - 1));
  const list = $('tree-list');
  list.replaceChildren(...rows.map((row, at) => {
    const entry = entries[row.entry];
    const line = el('li', at === tree.selected ? 'chosen' : '');
    line.setAttribute('role', 'option');
    line.setAttribute('aria-selected', String(at === tree.selected));
    const folded = tree.folded.has(row.entry);
    const foldable = treeFoldable(row.entry);
    const connector = row.connector && !row.virtualRootChild;
    line.append(el('span', 't-mark', at === tree.selected ? '\u203a ' : '  '));
    const prefix = el('span', 't-tree', treePrefix(row, tree.layout.multipleRoots, folded ? '\u229e' : foldable ? '\u229f' : '\u2500'));
    if (foldable || folded) {
      prefix.classList.add('t-fold');
      prefix.onclick = (event) => {
        event.stopPropagation();
        if (!tree.folded.delete(row.entry)) tree.folded.add(row.entry);
        treeRefresh();
        drawTree(treeRowOf(row.entry));
      };
    }
    line.append(prefix);
    if (folded && !connector) line.append(el('span', 't-path', '\u229e '));
    if (entry.active) line.append(el('span', 't-path', '\u2022 '));
    if (entry.label != null) line.append(el('span', 't-label', `[${treeClean(entry.label)}] `));
    for (const [cls, text] of treeWords(entry)) line.append(el('span', cls, text));
    line.onclick = () => drawTree(at);
    line.ondblclick = () => $('tree-go').click();
    return line;
  }));
  $('tree-none').hidden = rows.length > 0;
  $('tree-position').textContent = `(${rows.length ? tree.selected + 1 : 0}/${rows.length})${TREE_FILTERS[tree.filter]}`;
  const chosen = rows.length ? rows[tree.selected].entry : null;
  if (chosen != null) tree.chosenId = entries[chosen].entryId;
  $('tree-actions').hidden = chosen == null;
  // After the actions show, which the list gives way to in the message box's place.
  const node = list.children[tree.selected];
  if (node) node.scrollIntoView({block: 'nearest'});
  if (chosen == null) return;
  const entry = entries[chosen];
  const mine = entry.kind === 'prompt';
  $('tree-go').textContent = mine ? 'Go back here' : 'Continue from here';
  $('tree-fork').hidden = !mine;
  $('tree-label').value = entry.label || '';
  if (!$('tree-instructions').hidden) closeInstructions();
}

// The full screen's Ctrl+Left: folds the selected branch when it can, else goes to where the
// branch it is in starts, or the one before.
function treeFoldOrUp() {
  const row = tree.selected;
  const entry = tree.rows[row] && tree.rows[row].entry;
  if (entry == null) return row;
  if (treeFoldable(entry) && !tree.folded.has(entry)) {
    tree.folded.add(entry);
    treeRefresh();
    return treeRowOf(entry);
  }
  for (let at = entry; ;) {
    if (!tree.layout.shownParents.has(at)) return row;
    const parent = tree.layout.shownParents.get(at);
    if (parent == null) return treeRowOf(at);
    const start = treeRowOf(at);
    if ((tree.layout.children.get(parent) || []).length > 1 && start < row) return start;
    at = parent;
  }
}

// Ctrl+Right: unfolds the selected branch when folded, else goes to the next branch under it.
function treeUnfoldOrDown() {
  const row = tree.selected;
  const entry = tree.rows[row] && tree.rows[row].entry;
  if (entry == null) return row;
  if (tree.folded.delete(entry)) {
    treeRefresh();
    return treeRowOf(entry);
  }
  for (let at = entry; ;) {
    const kids = tree.layout.children.get(at) || [];
    if (kids.length === 1) at = kids[0];
    else return treeRowOf(kids.length ? kids[0] : at);
  }
}

function treeSearch() {
  tree.query = $('tree-search').value.replace(/\s/g, ' ');
  tree.folded.clear();
  treeRefresh();
  drawTree(treeRowOf(treeIndex(tree.chosenId)));
}

function treeIndex(entryId) {
  const index = tree.entries.findIndex((entry) => entry.entryId === entryId);
  return index >= 0 ? index : null;
}

$('tree-search').oninput = () => tree && tree.entries && treeSearch();
$('tree-filter').onchange = () => {
  if (!tree || !tree.entries) return;
  tree.filter = $('tree-filter').value;
  tree.folded.clear();
  treeRefresh();
  drawTree(treeRowOf(treeIndex(tree.chosenId)));
};

$('tree-pane').onkeydown = (event) => {
  if (!tree || !tree.entries || event.target === $('tree-label') || event.target === $('tree-focus')) return;
  const page = Math.max(1, Math.floor($('tree-list').clientHeight / ($('tree-list').firstChild?.offsetHeight || 20)));
  const moves = {ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page};
  const ctrl = event.ctrlKey || event.altKey;
  if (event.key in moves && !ctrl) {
    const count = tree.rows.length;
    if (!count) return;
    const by = moves[event.key];
    // Up and Down wrap round, as in the full screen; a page stops at the ends.
    const to = Math.abs(by) === 1 ? (tree.selected + by + count) % count : tree.selected + by;
    drawTree(to);
  } else if (ctrl && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    drawTree(event.key === 'ArrowLeft' ? treeFoldOrUp() : treeUnfoldOrDown());
  } else if (event.ctrlKey && event.key.toLowerCase() === 'o') {
    const names = Object.keys(TREE_FILTERS);
    $('tree-filter').value = names[(names.indexOf(tree.filter) + (event.shiftKey ? names.length - 1 : 1)) % names.length];
    $('tree-filter').onchange();
  } else if (event.key === 'Enter' && event.target.tagName !== 'BUTTON' && event.target.tagName !== 'SELECT') {
    if (tree.rows.length) $('tree-go').click();
  } else if (!ctrl && !event.metaKey && (event.key === 'S' || event.key === 'P') && event.shiftKey) {
    // Keys, not search text, as in the full screen.
    if (tree.rows.length) $(event.key === 'S' ? 'tree-summarize' : 'tree-instruct').click();
  } else if (!ctrl && !event.metaKey && event.key === 'L' && event.shiftKey) {
    if (tree.rows.length) $('tree-label').select();
  } else {
    return;
  }
  event.preventDefault();
};

function closeTree() {
  tree = null;
  release($('tree-pane'));
}

async function treeAction(run) {
  const busy = [...$('tree-pane').querySelectorAll('button, input')];
  for (const node of busy) node.disabled = true;
  try {
    await run();
  } catch (error) {
    treeNote(error.message, true);
    return;
  } finally {
    for (const node of busy) node.disabled = false;
  }
}

function edit(prompt) {
  if (!prompt) return;
  putPrompt(prompt);
}

// As the full screen's since Scramjet 2.431.0: Enter goes back without a summary, Shift+S with
// one, Shift+P with instructions for it (`summarize` false, true or the instructions).
const goBack = (summarize) => treeAction(async () => {
  const {sessionId} = tree;
  const chosen = tree.entries[treeIndex(tree.chosenId)];
  closeTree();
  // A summary's failure is its turn's line; cancelled, the tree opens again at the entry, as there.
  const result = await rpc(EXT + 'navigate_tree', {sessionId, entryId: chosen.entryId, ...(summarize ? {summarize} : {})})
    .catch((error) => {
      if (!summarize) report(error);
      else if (error.code === -32800 && current === sessionId && !holding()) {
        openTree(sessionId);
        tree.chosenId = chosen.entryId;
      }
      return null;
    });
  if (!result) return;
  const s = sessions.get(sessionId);
  if (!result.moved && s) s.view.append(el('div', 'item notice', 'The conversation already ends there.'));
  edit(result.prompt);
});

$('tree-go').onclick = () => goBack(false);
$('tree-summarize').onclick = () => goBack(true);
// The full screen asks for instructions only when the move leaves a branch to summarize.
$('tree-instruct').onclick = () => {
  const chosen = tree.entries[treeIndex(tree.chosenId)];
  const to = chosen.kind === 'prompt' ? chosen.parentId : chosen.entryId;
  if (to === tree.currentId) return goBack(false);
  $('tree-instructions').hidden = false;
  const node = $('tree-list').querySelector('li.chosen');
  if (node) node.scrollIntoView({block: 'nearest'});
  $('tree-focus').value = '';
  $('tree-focus').focus();
};
$('tree-focus-go').onclick = () => goBack($('tree-focus').value.trim() || true);
$('tree-focus').onkeydown = (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('tree-focus-go').click();
};

function closeInstructions() {
  $('tree-instructions').hidden = true;
  $('tree-search').focus();
}

$('tree-fork').onclick = () => treeAction(() => forkAt(tree.sessionId, tree.chosenId, closeTree));

// The session goes on in a new one before the prompt at `entryId`, that prompt in the box to edit.
async function forkAt(sessionId, entryId, forked = () => {}) {
  const result = await rpc(EXT + 'fork', {sessionId, entryId});
  forked();
  renamed(sessionId, result.sessionId);
  await select(result.sessionId);
  edit(result.prompt);
}

// `/fork` as the full screen's (`sessions.rs`'s `fork`): every prompt of the session, on every
// branch, in the file's order, the last selected; `/fork N` forks before the Nth at once.
async function forkPicker(sessionId, wanted) {
  const {entries} = await rpc(EXT + 'tree', {sessionId});
  const prompts = entries.filter((entry) => entry.kind === 'prompt').sort((a, b) => a.entryId - b.entryId);
  if (!wanted) {
    if (!prompts.length) return say(sessionId, 'No messages to fork from');
    // As `one_line`: control characters, line breaks among them, as spaces.
    const rows = prompts.map((entry) => ({label: entry.text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim(),
      value: entry.entryId}));
    return openPicker(sessionId, {title: 'Fork from message', keys: '\u2191\u2193 move \u00b7 Enter select \u00b7 Esc cancel',
      rows, initial: rows.length - 1, visible: PICKED, choose: (entryId) => forkAt(sessionId, entryId)});
  }
  const number = /^\+?\d+$/.test(wanted) ? Number(wanted) : 0;
  if (!number) return say(sessionId, 'Error: /fork requires a positive message number');
  if (number > prompts.length) return say(sessionId, 'Error: no message numbered ' + number + ' (/fork lists them)');
  await forkAt(sessionId, prompts[number - 1].entryId);
}

$('tree-set-label').onclick = () => treeAction(async () => {
  const {sessionId, chosenId} = tree;
  const label = $('tree-label').value.trim();
  await rpc(EXT + 'set_label', {sessionId, entryId: chosenId, ...(label ? {label} : {})});
  renderTree(await rpc(EXT + 'tree', {sessionId}));
}).then(() => $('tree-search').focus());
// Enter saves the label and Escape leaves it as it was, both back in the list, as the full screen's editor.
$('tree-label').onkeydown = (event) => {
  if (event.key !== 'Enter' && event.key !== 'Escape') return;
  event.preventDefault();
  if (event.key === 'Enter') return $('tree-set-label').click();
  $('tree-label').value = tree.entries[treeIndex(tree.chosenId)].label || '';
  $('tree-search').focus();
};

$('tree-close').onclick = closeTree;
// Escape clears the search before it closes, as in the full screen.
$('tree-pane').escape = () => {
  if (!$('tree-instructions').hidden) closeInstructions();
  else if (tree && tree.entries && $('tree-search').value) {
    $('tree-search').value = '';
    treeSearch();
  } else closeTree();
};
$('signin-close').onclick = closeSignIn;
$('signin-pane').escape = closeSignIn;
$('signin').oncancel = (event) => {
  event.preventDefault();
  closeSignIn();
};
$('tree-open').onclick = () => current && openTree(current);

// What the session and the machine's saved sessions used: tokens, cost, quotas.
function tokens(count) {
  if (count == null) return '';
  if (count < 1000) return String(count);
  return count < 1e6 ? (count / 1000).toFixed(count < 1e4 ? 1 : 0) + 'k' : (count / 1e6).toFixed(count < 1e7 ? 1 : 0) + 'M';
}

// How full the context is, as the full screen's footer shows it: `3.1k/200k (1.6%)`.
function context(usage) {
  if (usage.used == null) return {text: '?' + (usage.size ? '/' + tokens(usage.size) + ' (?%)' : ''), percent: null};
  if (!usage.size) return {text: tokens(usage.used), percent: null};
  const percent = 100 * usage.used / usage.size;
  return {text: tokens(usage.used) + '/' + tokens(usage.size) + ' (' + percent.toFixed(1) + '%)', percent};
}

// The bar's figures, as the full screen's: the output rate, the context's ten-cell gauge and fill (in
// the warning color past 70%, the error's past 90%), and what was spent; no token counts. `boxed`
// and `composer` draw no gauge; `pi` draws its counts instead.
function renderUsage(s) {
  if (panel.open && panel.for === s.id) renderPanelUsage(s);
  const button = $('usage');
  const parts = bottom() === 'pi' ? piCounts(s) : figures(s, bottom() === 'bar');
  button.replaceChildren(...parts);
  separateBar();
  button.title = 'Usage: ' + button.textContent;
}

// As Scramjet's footer: the tokens that are not zero, the output's with its rate, what was spent,
// and how full the context is (in the warning color past 70%, the error's past 90%), one segment.
function piCounts(s) {
  const t = s.tokens || {};
  const counts = [];
  for (const [mark, count, after] of [['\u2191', t.input, ''], ['\u2193', t.output, s.rate ? ' (' + Math.round(s.rate) + 'tok/s)' : ''],
    ['R', t.cacheRead, ''], ['W', t.cacheWrite, '']]) {
    if (count > 0) counts.push(mark + tokens(count) + after);
  }
  const cost = s.usage && dollars(s.usage.cost, s.usage.unpriced, 3);
  if (cost) counts.push(cost);
  const line = el('span');
  if (counts.length) line.append(counts.join(' '));
  if (s.usage) {
    const full = context(s.usage);
    if (counts.length) line.append(' ');
    line.append(el('span', full.percent > 90 ? 'full' : full.percent > 70 ? 'nearly-full' : '', full.text));
  }
  return line.textContent ? [line] : [];
}

function figures(s, gauged) {
  const parts = [];
  const t = s.tokens || {};
  if (s.rate && t.output > 0) parts.push(el('span', 'figure', Math.round(s.rate) + 'tok/s'));
  if (s.usage) {
    const full = context(s.usage);
    const style = full.percent > 90 ? 'full' : full.percent > 70 ? 'nearly-full' : 'figure';
    const shown = el('span', style, full.text);
    if (full.percent == null || !gauged) parts.push(shown);
    else {
      const [filled, rest] = gauge(full.percent, 10);
      const gauged = el('span');
      gauged.append(el('span', style, filled), rest, ' ', shown);
      parts.push(gauged);
    }
    const cost = dollars(s.usage.cost, s.usage.unpriced, 3);
    if (cost) parts.push(el('span', '', cost));
  }
  return parts;
}

// A gauge `cells` wide in half cells, as the full screen's: the filled part (`━`, `╸` for a
// half; any fill at least half a cell) and the rest.
function gauge(percent, cells) {
  let halves = Math.round(Math.min(Math.max(percent, 0), 100) * cells * 2 / 100);
  halves = percent > 0 ? Math.max(halves, 1) : 0;
  const full = Math.floor(halves / 2), half = halves % 2;
  return ['\u2501'.repeat(full) + (half ? '\u2578' : ''), '\u2501'.repeat(cells - full - half)];
}

// As Scramjet's `dollars`: what was spent, `+?` after it when some of it is not known; null when
// nothing priced was spent.
function dollars(cost, unpriced, decimals) {
  if (!(cost > 0)) return null;
  return '$' + cost.toFixed(decimals) + (unpriced ? '+?' : '');
}

// As Scramjet's `spent`, in words: `$0.1234 + unknown`, `unknown` when none of it is known.
function spent(cost, unpriced) {
  if (cost > 0) return '$' + cost.toFixed(4) + (unpriced ? ' + unknown' : '');
  return unpriced ? 'unknown' : null;
}

function table(heads, rows) {
  const box = el('div', 'table');
  const node = el('table');
  const head = el('tr');
  for (const text of heads) head.append(el('th', '', text));
  node.append(head);
  for (const cells of rows) {
    const row = el('tr');
    for (const text of cells) row.append(el('td', '', text));
    node.append(row);
  }
  box.append(node);
  return box;
}

function windowName(window) {
  if (window.name) return window.name;
  const minutes = window.windowMinutes;
  const length = !minutes ? '' : minutes % 1440 === 0 ? minutes / 1440 + ' d' : minutes % 60 === 0 ? minutes / 60 + ' h' : minutes + ' min';
  return [window.limit, length].filter(Boolean).join(' ') || 'Limit';
}

// The session's panel: what belongs to it beyond the conversation (its tokens, compaction, name,
// export, MCP servers and sandbox), closed until opened; beside the conversation from 1200px,
// in its place below that. A section named is read again; a session newly shown, all of them.
const panel = {open: false, for: null};

function showPanel(sessionId, section) {
  const fresh = !panel.open || panel.for !== sessionId;
  panel.open = true;
  panel.for = sessionId;
  renderPanel();
  if (section) $(section).scrollIntoView({block: 'start'});
  const s = sessions.get(sessionId);
  if (!s || s.watched !== null) return Promise.resolve();
  if (fresh) {
    for (const id of ['panel-said', 'mcp-note', 'mcp-count', 'sandbox-note']) $(id).textContent = '';
    $('mcp-body').replaceChildren();
    $('sandbox-body').replaceChildren();
  }
  return Promise.all([
    (fresh || section === 'panel-mcp') && openMcp(sessionId),
    (fresh || section === 'panel-sandbox') && openSandbox(sessionId, {}),
  ]);
}

function hidePanel() {
  panel.open = false;
  renderPanel();
  if (current) $('prompt').focus();
}

function renderPanel() {
  const s = sessions.get(current);
  const shown = panel.open && !!s && !$('view').hidden;
  $('panel').hidden = !shown;
  document.body.classList.toggle('panel', shown);
  if (!shown) return;
  if (panel.for !== s.id) return showPanel(s.id);
  const watched = s.watched !== null;
  for (const id of ['panel-mcp', 'panel-sandbox']) $(id).hidden = watched;
  for (const id of ['panel-compact', 'panel-export', 'panel-rename', 'panel-rename-go']) $(id).disabled = watched;
  $('panel-watched').hidden = !watched;
  $('panel-name').textContent = name(s);
  if (document.activeElement !== $('panel-rename')) $('panel-rename').value = s.title || '';
  renderPanelUsage(s);
}

function renderPanelUsage(s) {
  const body = $('usage-body');
  if (!s.tokens) return body.replaceChildren(el('p', 'reason', 'No reply yet.'));
  const t = s.tokens;
  const parts = [tokens(t.input) + ' in', tokens(t.output) + ' out'];
  if (t.cacheRead) parts.push(tokens(t.cacheRead) + ' cache read');
  if (t.cacheWrite) parts.push(tokens(t.cacheWrite) + ' cache written');
  if (s.usage) parts.push(dollars(s.usage.cost, s.usage.unpriced, 3) || (s.usage.unpriced ? 'cost unknown' : '$0.000'));
  const more = [];
  if (s.usage) more.push('Context ' + context(s.usage).text);
  if (s.rate) more.push(Math.round(s.rate) + ' tokens/s');
  body.replaceChildren(el('p', '', parts.join(' \u00B7 ')), ...(more.length ? [el('p', 'reason', more.join(' \u00B7 '))] : []));
}

// A panel action's outcome is said under its buttons, and in the conversation where it says more.
function panelAction(button, working, run) {
  button.onclick = async () => {
    const sessionId = panel.for;
    button.disabled = true;
    $('panel-said').textContent = working;
    try {
      $('panel-said').textContent = await run(sessionId) || '';
    } catch (error) {
      $('panel-said').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}

panelAction($('panel-compact'), 'Compacting\u2026', async (sessionId) => {
  await rpc(EXT + 'compact', {sessionId});
  return 'Compacted.';
});
panelAction($('panel-export'), 'Exporting\u2026', async (sessionId) => {
  await exportSession(sessionId, '');
  return '';
});
panelAction($('panel-rename-go'), 'Renaming\u2026', async (sessionId) => {
  const wanted = $('panel-rename').value.trim();
  if (!wanted) throw new Error('Give the new name.');
  await rpc(EXT + 'rename', {sessionId, name: wanted});
  $('panel-rename').blur();
  return 'Renamed.';
});
$('panel-rename').onkeydown = (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('panel-rename-go').click();
};
$('panel-toggle').onclick = () => current && showPanel(current);
$('more').onclick = () => panel.open ? hidePanel() : current && showPanel(current);
$('panel-hide').onclick = hidePanel;
$('panel-machine').onclick = () => go(address(machine));

// The machine's saved sessions' usage, by period and by model, and its providers' quotas.
function machineUsage(body, result) {
  const row = (label, r) => [label, String(r.requests), tokens(r.inputTokens), tokens(r.outputTokens), tokens(r.cacheReadTokens),
    dollars(r.cost, r.unpriced, 2) || (r.unpriced ? '$?' : '$0.00')];
  const heads = ['', 'Requests', 'In', 'Out', 'Cache read', 'Cost'];
  body.append(table(heads, [row('Today', result.today), row('This week', result.thisWeek), row('Last 30 days', result.last30Days)]));
  if (result.models.length) {
    body.append(el('h3', '', 'By model, last 30 days'), table(heads, result.models.map((r) => row(r.model, r))));
  }
  for (const quota of result.quotas) {
    body.append(el('h3', '', 'Quota: ' + quota.provider));
    for (const window of quota.windows) {
      const resets = window.resetsAt ? ', starts again ' + new Date(window.resetsAt * 1000).toLocaleString() : '';
      const allowed = window.allowed ? ' of ' + window.allowed + ' requests' : '';
      body.append(el('p', '', windowName(window) + ': ' + Math.round(window.usedPercent) + '% used' + allowed + resets));
    }
    if (quota.credits) {
      body.append(el('p', '', 'Credits: ' + (quota.credits.unlimited ? 'unlimited' : quota.credits.balance || 'available')));
    }
    body.append(el('p', 'reason', 'As of ' + new Date(quota.observedAt).toLocaleString()));
  }
  if (result.models.some((r) => r.unpriced) || result.last30Days.unpriced) {
    body.append(el('p', 'reason', '+: some responses had no price.'));
  }
}

$('usage').onclick = () => current && showPanel(current, 'panel-usage');

const MCP_STATES = {starting: 'starting', ready: 'ready', failed: 'not available', disabled: 'disabled'};

// The session's MCP servers as `mcp` lists them, or null once what went wrong is said.
async function mcpListing(sessionId) {
  let servers;
  try {
    servers = (await rpc(EXT + 'mcp', {sessionId})).servers || [];
  } catch (error) {
    say(sessionId, error.code === -32601 ? 'This needs Scramjet 2.236.0 or later on that machine.' : 'Error: ' + error.message);
    return null;
  }
  const s = sessions.get(sessionId);
  if (s) s.mcpNames = servers.map((server) => server.name);
  return servers;
}

function mcpTools(server) {
  return server.tools.length === 1 ? '1 tool' : server.tools.length + ' tools';
}

// `/mcp` as the full screen's MCP Servers block, its `Command:` the program alone: `mcp` withholds
// a server's arguments, which may hold a key.
async function showMcp(sessionId) {
  const servers = await mcpListing(sessionId);
  if (!servers) return;
  if (!servers.length) {
    return say(sessionId, 'No MCP servers. Add them to mcpServers in the settings, as Claude Code\'s .mcp.json lists them: ' +
      '{"name": {"command": "program", "args": ["\u2026"]}}, or {"name": {"type": "http", "url": "https://\u2026"}} for a server over HTTP', true);
  }
  const node = el('div', 'item notice session-info mcp-info');
  node.append(el('div', 'heading', 'MCP Servers'));
  const row = (box, label, value) => {
    const line = el('div', 'field');
    line.append(el('span', 'label', label), ' ' + visible(value));
    box.append(line);
    return line;
  };
  for (const server of servers) {
    const box = el('div', 'server');
    const state = server.state === 'ready' ? mcpTools(server) : MCP_STATES[server.state] || server.state;
    const head = el('div', '', visible(server.name));
    head.append(el('span', 'label', ' \u00B7 ' + state));
    box.append(head);
    if (server.url != null) row(box, 'URL:', server.url);
    else row(box, 'Command:', server.command || '');
    if (server.state === 'ready') {
      if (server.about) row(box, 'About:', server.about);
      if (server.tools.length) {
        row(box, 'Tools:', server.tools.join(', '));
        row(box, 'Offered:', server.offered === 'direct' ? 'in the tool list, as mcp__' + server.name + '__TOOL'
          : server.offered === 'search' ? 'through mcp_search and mcp_call' : 'decided once every server has started');
      }
    } else if (server.state === 'failed') {
      const [first, ...rest] = visible(server.error || '').split('\n');
      const line = row(box, 'Error:', '');
      line.lastChild.textContent = ' ' + first;
      for (const more of rest) box.append(el('div', 'field more', more));
    }
    node.append(box);
  }
  const s = sessions.get(sessionId);
  if (!s) return;
  s.view.append(node);
  if (sessionId === current) scrollDown();
}

// `/mcp reconnect`, `enable` and `disable` as the full screen's: done to the server `name` or to
// all, then what was done said in the conversation.
async function mcpAction(sessionId, action, name) {
  const before = await mcpListing(sessionId);
  if (!before) return;
  const shown = name && visible(name);
  const named = name && before.find((server) => server.name === name);
  const enable = action === 'enable';
  let changed = [];
  if (action === 'reconnect') {
    if (named && named.state === 'disabled') {
      return say(sessionId, 'Error: MCP server ' + shown + ' is disabled; /mcp enable ' + shown + ' starts it');
    }
  } else {
    if (!before.length) return say(sessionId, 'No MCP servers: see /mcp', true);
    if (name && !named) return say(sessionId, 'Error: no MCP server named ' + shown);
    changed = before.filter((server) => (!name || server.name === name) && (server.state === 'disabled') === enable);
    if (!changed.length) {
      return say(sessionId, (name ? 'MCP server ' + shown + ' is' : 'All MCP servers are') + ' already ' + action + 'd', true);
    }
  }
  let after;
  try {
    after = (await rpc(EXT + 'mcp', {sessionId, action, ...(name ? {server: name} : {})})).servers || [];
  } catch (error) {
    return say(sessionId, 'Error: ' + error.message);
  }
  const s = sessions.get(sessionId);
  if (s) s.mcpNames = after.map((server) => server.name);
  if (panel.open && panel.for === sessionId) openMcp(sessionId);
  if (action !== 'reconnect') {
    const servers = changed.length === 1 ? 'MCP server ' : 'MCP servers ';
    return say(sessionId, (enable ? 'Enabled ' : 'Disabled ') + servers + changed.map((server) => visible(server.name)).join(', '), true);
  }
  for (const server of after.filter((server) => server.state !== 'disabled' && (!name || server.name === name))) {
    const n = visible(server.name);
    if (server.state === 'ready') say(sessionId, 'Reconnected to ' + n + ' (' + mcpTools(server) + ')', true);
    else if (server.state === 'starting') say(sessionId, n + ' is still starting', true);
    else say(sessionId, 'Error: could not reconnect to ' + n + ': ' + visible(server.error || '').replace(/\n/g, '\n  '));
  }
}

// The panel's MCP servers, each with what it offers or why it failed, and its actions.
async function openMcp(sessionId) {
  $('mcp-note').textContent = '';
  // One at a time: the agent refuses an action while another runs.
  const run = async (params) => {
    const buttons = [...$('mcp-body').querySelectorAll('button'), $('mcp-reconnect-all')];
    for (const button of buttons) button.disabled = true;
    let result;
    try {
      result = await rpc(EXT + 'mcp', {sessionId, ...params});
    } catch (error) {
      if (panel.for !== sessionId) return;
      $('mcp-note').textContent = error.code === -32601 ?
        'This needs Scramjet 2.236.0 or later on that machine.' : error.message;
      return;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
    if (panel.for !== sessionId) return;
    $('mcp-note').textContent = '';
    renderMcp(sessionId, result.servers || [], run);
  };
  $('mcp-reconnect-all').onclick = () => {
    $('mcp-note').textContent = 'Reconnecting\u2026';
    run({action: 'reconnect'});
  };
  await run({});
}

function renderMcp(sessionId, servers, run) {
  const s = sessions.get(sessionId);
  if (s) s.mcpNames = servers.map((server) => server.name);
  const body = $('mcp-body');
  body.replaceChildren();
  $('mcp-reconnect-all').hidden = !servers.some((server) => server.state !== 'disabled');
  $('mcp-count').textContent = servers.length ? String(servers.length) : '';
  if (!servers.length) {
    body.append(el('p', 'reason', 'No MCP servers. They are listed in mcpServers in Scramjet\'s settings on that machine.'));
    return;
  }
  for (const server of servers) {
    const box = el('section', 'mcp-server');
    let state = MCP_STATES[server.state] || server.state;
    if (server.state === 'ready') state = server.tools.length === 1 ? '1 tool' : server.tools.length + ' tools';
    const head = el('h3', '', server.name);
    head.append(el('span', 'reason', ' · ' + state));
    box.append(head, el('p', 'where', server.command || server.url || ''));
    if (server.about) box.append(el('p', '', server.about));
    if (server.tools && server.tools.length) {
      box.append(el('p', '', 'Tools: ' + server.tools.join(', ')));
      if (server.offered) {
        box.append(el('p', 'reason', server.offered === 'direct' ?
          'In the tool list, as mcp__' + server.name + '__TOOL' : 'Through mcp_search and mcp_call'));
      }
    }
    if (server.error) box.append(el('pre', 'mcp-error', server.error));
    const row = el('div', 'row');
    const button = (label, params, working) => {
      const node = el('button', '', label);
      node.type = 'button';
      node.onclick = () => {
        $('mcp-note').textContent = working;
        run({...params, server: server.name});
      };
      row.append(node);
    };
    if (server.state === 'disabled') {
      button('Enable', {action: 'enable'}, 'Enabling ' + server.name + '…');
    } else {
      button('Reconnect', {action: 'reconnect'}, 'Reconnecting to ' + server.name + '…');
      button('Disable', {action: 'disable'}, 'Disabling ' + server.name + '…');
    }
    box.append(row);
    body.append(box);
  }
}

const SANDBOX_USAGE = 'Usage: /sandbox [read-only|workspace-write|off | network on|off | add DIR | remove DIR], or /add-dir DIR';
// The full screen's `/sandbox` rows (Scramjet's `sandbox_menu.rs`): what each choice is called and says.
const SANDBOX_MODES = [
  ['read-only', 'nothing', 'Commands read but change no file, and write and edit are refused.'],
  ['workspace-write', 'this project', "The project and Also writable's directories, but Git's hooks and config, .scramjet, .agents."],
  ['danger-full-access', 'anything, no sandbox', "The agent's tools run with your access, the credential stores hidden as /settings says."],
];
const SANDBOX_REACHES = [
  ['everything', 'everything you can', 'All you can read but what Hidden lists and the credential stores.'],
  ['project', 'this project and your tools', "The project and the writable directories, the programs on PATH and git's configuration; the rest of your home and the mounted drives hidden."],
  ['minimal', 'this project and the system only', "The project and the writable directories, and the system's own directories (/usr, /etc, /opt…); Also readable opens more."],
];
const SUBAGENT_MODES = [
  ['read-only', 'nothing', 'They read but change no file.'],
  ['workspace-write', 'where they work', 'Those whose agent files list write or edit change their working directory or worktree.'],
];
const SANDBOX_LISTS = {
  writable: {label: 'Also writable', add: 'A directory the agent may change', button: 'Make writable'},
  hidden: {label: 'Hidden', add: 'A file or directory to hide from the tools', button: 'Hide',
    note: 'Hidden from commands, read, grep and find, as the credential stores are.', out: 'Show again',
    back: 'Hide again', backNote: 'Hidden by default, shown in this project.'},
  readable: {label: 'Also readable', add: 'A path to make readable inside what is hidden or out of reach; never a credential store',
    button: 'Make readable', note: 'Readable again inside what is hidden or out of reach.', out: 'Take out',
    back: 'Put back', backNote: "In every project's default, taken out here."},
};
// Subagents' rows are open until closed, across the changes made in them.
const sandboxShown = {subagents: false};
// The shown machine is Windows, where Scramjet has no sandbox for the main agent (`sandbox_menu.rs`'s `cfg!(windows)`).
const onWindows = () => !!machineState && machineState.system === 'windows';
const WINDOWS_READ = 'Windows cannot hide files from commands: only read, grep and find keep to it.';
const WINDOWS_NETWORK = 'on (nothing confines it on Windows)';

// `/sandbox …` and `/add-dir DIR` as the change the agent's `sandbox` takes, as Scramjet's screen reads them.
function sandboxChange(text) {
  const addDir = /^\s*\/add-dir(?:\s+([\s\S]*))?$/.exec(text);
  if (addDir) {
    const directory = (addDir[1] || '').trim();
    return directory ? {what: '/add-dir', change: {add: directory}} : {what: '/add-dir', usage: 'Usage: /add-dir DIR'};
  }
  const typed = /^\s*\/sandbox(?:\s+([\s\S]*))?$/.exec(text);
  if (!typed) return null;
  const argument = (typed[1] || '').trim();
  const [word, ...words] = argument.split(/\s+/);
  const rest = words.join(' ');
  const what = '/sandbox';
  if (!argument) return {what, change: {}};
  if (!rest && ['read-only', 'workspace-write', 'off', 'danger-full-access'].includes(word)) return {what, change: {mode: word}};
  if (word === 'network' && (rest === 'on' || rest === 'off')) return {what, change: {network: rest === 'on'}};
  if ((word === 'add' || word === 'remove') && rest) return {what, change: {[word]: rest}};
  return {what, usage: SANDBOX_USAGE};
}

// A change made as the full screen's `change_sandbox`: its warnings, then what it did muted, or why
// it was refused; the panel's rows read again if shown. The sandbox then, or null if refused.
async function sandboxChanged(sessionId, params) {
  let shown;
  try {
    shown = await rpc(EXT + 'sandbox', {sessionId, ...params});
  } catch (error) {
    say(sessionId, error.code === -32601 ? 'This needs Scramjet 2.239.0 or later on that machine.' : error.message);
    return null;
  }
  sandboxed(sessionId, shown.mode);
  for (const warning of shown.warnings || []) say(sessionId, 'Warning: ' + warning);
  if (shown.message) say(sessionId, shown.message, true);
  if (panel.open && panel.for === sessionId) openSandbox(sessionId, {});
  return shown;
}

// The Network row's note, the main agent's or with `their` subagents'.
function networkNote(on, their) {
  return (their ? 'Their commands' : 'Commands') + (on ? " reach the internet, the local network and this machine's servers."
    : " reach neither the internet, the local network nor this machine's servers.");
}
const SANDBOX_READS = {same: 'reads as the main agent', everything: 'reads everything',
  project: 'reads the project and your tools', minimal: 'reads the project and the system'};
const SANDBOX_ADD = {
  writable: ['Directory the agent may change', 'Another directory the agent may change in this project.'],
  hidden: ['Path to hide', 'A file or directory to hide from the tools.'],
  readable: ['Path to make readable', 'A path to make readable inside what is hidden or out of reach; never a credential store.'],
};
const SANDBOX_EACH = {
  writable: 'Writable to subagents that change where they work. Enter takes it out.',
  hidden: 'Hidden from commands, read, grep and find, as the credential stores are. Enter shows it again.',
  readable: 'Readable again inside what is hidden or out of reach. Enter takes it out.',
};
const SANDBOX_TAKEN = {
  writable: "In every project's default, read-only here. Enter puts it back.",
  hidden: 'Hidden by default, shown in this project. Enter hides it again.',
  readable: "In every project's default, taken out here. Enter puts it back.",
};

// The rows of `/sandbox`'s screen (`sandbox_menu.rs`'s `main_rows`, or with `subagents` its
// `subagent_rows`), each `[label, value, note, what Enter does]`, from the `sandbox` extension's answer.
function sandboxRows(shown, subagents) {
  const rows = [];
  const row = (label, [value, note], act) => rows.push({label, value, note, act});
  const here = (value, note, set) => set ? [value + ' (set here)', note + ' Set for this project.'] : [value, note];
  const named = (choices, value) => choices.find(([name]) => name === value) || [value, value, ''];
  // A list's paths, those of the default taken out here, Add…, and for subagents' own hidden or
  // readable list the way back to the main agent's (`list_rows`).
  const list = (name, paths) => {
    const label = SANDBOX_LISTS[name].label;
    const sub = subagents ? {subagents: true} : {};
    if (paths === null) {
      return row(label, ["same as the main agent", "Subagents take the main agent's list. Enter gives them one of their own."],
        {params: {ownList: {list: name, own: true}}});
    }
    for (const listed of paths) {
      const params = {listed: {list: name, path: listed.path, add: !!listed.takenOut, ...sub}};
      if (listed.takenOut) row(label, [homeShortened(listed.path) + ' (taken out here)', SANDBOX_TAKEN[name]], {params});
      else row(label, here(homeShortened(listed.path), SANDBOX_EACH[name], listed.setHere), {params});
    }
    const [title, note] = subagents && name === 'writable' ?
      ['Directory subagents may change', 'Another directory subagents that write may change.'] : SANDBOX_ADD[name];
    row(label, ['Add\u2026', note], {add: title, params: (path) => ({listed: {list: name, path, add: true, ...sub}})});
    if (subagents && name !== 'writable') {
      row(label, ['Same as the main agent\u2026', "Enter makes subagents take the main agent's list again."],
        {params: {ownList: {list: name, own: false}}});
    }
  };
  if (subagents) {
    const theirs = shown.subagents;
    const set = theirs.setHere || {};
    const mode = onWindows() ? 'nothing (on Windows they only read)' : theirs.mode === 'workspace-write' ? 'where they work' : 'nothing';
    row('Can change', here(mode,
      'Where they work: those whose agent files list write or edit change their working directory or worktree. Enter switches.', set.mode),
    {params: {subagents: {mode: theirs.mode === 'workspace-write' ? 'read-only' : 'workspace-write'}}});
    const [, read, note] = theirs.reach === 'same' ? [, 'same as the main agent', 'They read what the main agent can. Enter chooses.']
      : named(SANDBOX_REACHES, theirs.reach);
    row('Can read', here(read, note, set.reach), {reaches: true});
    row('Network', here(theirs.network ? 'on' : 'off', networkNote(theirs.network, true), set.network),
      {params: {subagents: {network: !theirs.network}}});
    for (const name of ['writable', 'hidden', 'readable']) list(name, theirs[name] === undefined ? [] : theirs[name]);
    return rows;
  }
  const set = shown.setHere || {};
  const confines = shown.mode !== 'danger-full-access';
  const windows = onWindows();
  row('Can change', here(windows ? 'anything (Windows has no sandbox)' : named(SANDBOX_MODES, shown.mode)[1], confines ?
    "What commands, write and edit may change; Git's hooks and config, .scramjet and .agents stay read-only. Enter chooses." :
    "No sandbox: the agent's tools run with your access. Enter chooses.", set.mode), {modes: true});
  if (shown.reach) {
    const [, read, note] = named(SANDBOX_REACHES, shown.reach);
    const kept = windows && shown.reach !== 'everything';
    row('Can read', here(kept ? read + ' (read, grep and find only)' : read, kept ? WINDOWS_READ : note + ' Enter chooses.', set.reach),
      {reaches: true});
  }
  if (windows && !confines) {
    row('Network', [WINDOWS_NETWORK, 'Commands reach the network as you can.'],
      {say: 'Nothing confines commands on Windows: they reach the network'});
  } else if (typeof shown.network === 'boolean') {
    // The network applies with no sandbox too (Scramjet 2.326.0).
    row('Network', here(shown.network ? 'on' : 'off', networkNote(shown.network, false), set.network),
      {params: {network: !shown.network}});
  }
  // The writable directories only where something confines writes: a sandbox, or a reach kept to the project.
  if (confines || (shown.reach && shown.reach !== 'everything')) {
    const back = confines ? 'read-only' : 'hidden';
    for (const granted of shown.granted || []) {
      if (granted.takenOut) {
        row('Also writable', [homeShortened(granted.path) + ' (taken out here)', SANDBOX_TAKEN.writable],
          {params: {listed: {list: 'writable', path: granted.path, add: true}}});
        continue;
      }
      const [mark, note] = {
        project: [' (set here)', 'Writable in this project. Enter makes it ' + back + ' and forgets it.'],
        default: [' (every project)', "In every project's default. Enter makes it " + back + ' in this one.'],
      }[granted.from] || ['', 'For this session. Enter makes it ' + back + ' again.'];
      row('Also writable', [homeShortened(granted.path) + mark, note], {params: {remove: granted.path}});
    }
    // Before Scramjet 2.332.0 there were no lists: Add… was the session's `/add-dir`.
    row('Also writable', ['Add\u2026', SANDBOX_ADD.writable[1]], {add: SANDBOX_ADD.writable[0],
      params: (path) => Array.isArray(shown.hidden) ? {listed: {list: 'writable', path, add: true}} : {add: path}});
  }
  for (const name of ['hidden', 'readable']) if (Array.isArray(shown[name])) list(name, shown[name]);
  const theirs = shown.subagents;
  if (theirs) {
    const value = [theirs.mode === 'workspace-write' ? 'can change where they work' : 'change nothing',
      SANDBOX_READS[theirs.reach] || '', theirs.network ? 'network on' : 'network off'].join(' \u00b7 ');
    const setThere = Object.values(theirs.setHere || {}).some(Boolean) ||
      ['writable', 'hidden', 'readable'].some((name) => (theirs[name] || []).some((listed) => listed.setHere));
    row('Subagents', here(value, 'What subagents can change and read, and their network. Enter opens them.', setThere), {subagents: true});
  }
  return rows;
}

// `/sandbox` alone as the full screen's screen in the message box's place: a row changed with
// Enter, at once or through its choices or a path typed, and the screen drawn again at that row;
// Ctrl+S saves it for every project, Ctrl+R resets the project once confirmed. `from` is the
// main screen's Subagents row, which the subagents' screen goes back to.
async function sandboxScreen(sessionId, subagents = false, at = 0, shown = null, from = 0) {
  if (!shown) {
    try {
      shown = await rpc(EXT + 'sandbox', {sessionId});
    } catch (error) {
      return say(sessionId, error.code === -32601 ? 'This needs Scramjet 2.239.0 or later on that machine.' : error.message);
    }
    if (!sessions.get(sessionId) || sessionId !== current) return;
  }
  const rows = sandboxRows(shown, subagents);
  const again = (index, next) => sandboxScreen(sessionId, subagents, index, next, from);
  // A change, then the screen again where it was, unless it was closed or another took its place meanwhile.
  const change = async (params, index) => {
    const mine = picker;
    const next = await sandboxChanged(sessionId, params);
    if (picker === mine && sessionId === current) again(index, next || shown);
  };
  const choose = (title, choices, value, index, params) => {
    const marked = choices.findIndex(([name]) => name === value);
    openPicker(sessionId, {title, keys: '\u2191\u2193 move \u00b7 Enter select \u00b7 Esc back', visible: PICKED, stay: true,
      rows: choices.map(([name, label, note], at) => ({label, note, value: name, current: at === marked})),
      back: () => again(index, shown),
      choose: (name) => name === value ? again(index, shown) : change(params(name), index)});
  };
  const enter = ({index, act}) => {
    if (act.say) {
      say(sessionId, act.say);
      return again(index, shown);
    }
    if (act.subagents) return sandboxScreen(sessionId, true, 0, shown, index);
    if (act.modes) return choose('Can change', SANDBOX_MODES, shown.mode, index, (mode) => ({mode}));
    if (act.reaches && subagents) {
      return choose('Can read', [['same', 'same as the main agent', 'What the main agent can read.'], ...SANDBOX_REACHES],
        shown.subagents.reach, index, (reach) => ({subagents: {reach}}));
    }
    if (act.reaches) return choose('Can read', SANDBOX_REACHES, shown.reach, index, (reach) => ({reach}));
    if (act.add) {
      return openPicker(sessionId, {title: act.add, keys: 'Enter submit \u00b7 Esc cancel', entry: {}, stay: true,
        back: () => again(index, shown), choose: (typed) => change(act.params(typed.trim()), index)});
    }
    return change(act.params, index);
  };
  const reset = (index) => {
    if (!shown.projectSets) {
      say(sessionId, 'This project sets nothing of its own: it follows the defaults');
      return again(index, shown);
    }
    openPicker(sessionId, {title: 'Reset this project', keys: '\u2191\u2193 move \u00b7 Enter select \u00b7 Esc back',
      visible: PICKED, stay: true, back: () => again(index, shown), rows: [
        {label: 'Reset this project to the defaults', value: true,
          note: 'Forgets what was set here, the directories made writable here included.'},
        {label: 'Keep it', value: false, note: 'Changes nothing.'}],
      choose: (yes) => yes ? change({reset: true}, index) : again(index, shown)});
  };
  // Save and Reset only where the rows are the settings' (2.332.0's `projectSets`).
  const saving = typeof shown.projectSets === 'boolean';
  const keys = ['\u2191\u2193 move', 'Enter change', ...(saving ? ['Ctrl+S save for every project'] : []),
    ...(shown.projectSets ? ['Ctrl+R reset this project'] : []), subagents ? 'Esc back' : 'Esc close'];
  const labelled = rows.map((row, index) => {
    const label = index && rows[index - 1].label === row.label ? '' : row.label;
    return {label: label.padEnd(13) + '  ' + row.value, note: row.note, value: {index, act: row.act}};
  });
  openPicker(sessionId, {title: subagents ? "Subagents' sandbox" : 'Sandbox', keys: keys.join(' \u00b7 '), rows: labelled,
    initial: Math.min(at, rows.length - 1), visible: Math.max(PICKED, rows.length), stay: true, choose: enter,
    back: subagents ? () => sandboxScreen(sessionId, false, from, shown) : undefined,
    acts: saving ? {s: ({index}) => change({save: true}, index), r: ({index}) => reset(index)} : undefined});
}

// `/sandbox`: the session's sandbox, its mode, network and the directories granted, each changed
// here; a change given first (`/sandbox read-only`, `/add-dir DIR`) is made before it is shown.
async function openSandbox(sessionId, change) {
  $('sandbox-note').textContent = Object.keys(change).length ? 'Working\u2026' : '';
  let shown = null;
  const run = async (params) => {
    for (const control of $('sandbox-body').querySelectorAll('button, select, input')) control.disabled = true;
    try {
      shown = await rpc(EXT + 'sandbox', {sessionId, ...params});
      sandboxed(sessionId, shown.mode);
    } catch (error) {
      if (panel.for !== sessionId) return;
      $('sandbox-note').textContent = error.code === -32601 ?
        'This needs Scramjet 2.239.0 or later on that machine.' : error.message;
      if (shown) renderSandbox(shown, run);
      return;
    }
    if (panel.for !== sessionId) return;
    $('sandbox-note').textContent = [shown.message, ...(shown.warnings || []).map((warning) => 'Warning: ' + warning)]
      .filter(Boolean).join('\n');
    renderSandbox(shown, run);
  };
  await run(change);
  if (!shown) {
    try {
      shown = await rpc(EXT + 'sandbox', {sessionId});
      if (panel.for === sessionId) renderSandbox(shown, run);
    } catch {
      // Said already by the change's failure.
    }
  }
}

function renderSandbox(shown, run) {
  const body = $('sandbox-body');
  body.replaceChildren();
  // A session profile sets the reach: the rows show it and no change can make it.
  const fixed = shown.profile === true;
  if (fixed) body.append(el('p', 'reason', "This session's profile sets its sandbox: shown here, changed by none of these rows."));
  const here = (set) => set ? ' (set here)' : '';
  const setHere = shown.setHere || {};
  // One row: its label (left empty under the one before of the same label), then what it holds.
  let [into, last] = [body, null];
  const line = (label, ...parts) => {
    const row = el('div', 'sandbox-row');
    row.append(el('span', 'label', label === last ? '' : label), ...parts);
    last = label;
    into.append(row);
    return row;
  };
  const note = (text) => {
    into.append(el('p', 'reason', text));
    last = null;
  };
  const choice = (label, choices, value, set, change) => {
    const select = el('select');
    select.setAttribute('aria-label', into === body ? label : 'Subagents: ' + label);
    select.disabled = fixed;
    for (const [name, text] of choices) {
      const option = el('option', '', text);
      option.value = name;
      option.selected = name === value;
      select.append(option);
    }
    select.onchange = () => run(change(select.value));
    const value_ = el('span', 'value');
    value_.append(select, el('span', 'reason', here(set)));
    line(label, value_);
    const about = choices.find(([name]) => name === value);
    if (about && about[2]) note(about[2] + (set ? ' Set for this project.' : ''));
    return select;
  };
  const toggle = (label, aria, checked, set, change) => {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.disabled = fixed;
    box.setAttribute('aria-label', aria);
    box.onchange = () => run(change(box.checked));
    const value_ = el('label', 'value');
    value_.append(box, document.createTextNode(checked ? ' on' : ' off'), el('span', 'reason', here(set)));
    line(label, value_);
  };
  const entry = (label, text, mark, title, button, change) => {
    // A path breaks after its separators rather than inside a name.
    const value_ = el('span', 'value path');
    for (const part of text.split(/(?<=[\/\\])/)) value_.append(part, el('wbr'));
    if (mark) value_.append(el('span', 'reason', ' ' + mark));
    const press = el('button', '', button);
    press.type = 'button';
    press.disabled = fixed;
    press.title = title;
    press.onclick = () => run(change);
    line(label, value_, press).classList.add('listed');
  };
  const adding = (label, placeholder, button, change) => {
    const input = el('input');
    input.type = 'text';
    input.placeholder = placeholder;
    input.disabled = fixed;
    input.setAttribute('aria-label', placeholder);
    const press = el('button', '', button);
    press.type = 'button';
    press.disabled = fixed;
    const add = () => input.value.trim() && run(change(input.value.trim()));
    press.onclick = add;
    input.onkeydown = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        add();
      }
    };
    line(label, input, press).classList.add('adding');
  };
  // A hidden or readable list's paths, those of the default taken out here, and Add.
  const list = (name, paths, subagents) => {
    const about = SANDBOX_LISTS[name];
    const params = (path, add) => ({listed: {list: name, path, add, ...(subagents ? {subagents: true} : {})}});
    for (const listed of paths) {
      if (listed.takenOut) {
        entry(about.label, listed.path, '(taken out here)', about.backNote, about.back, params(listed.path, true));
      } else if (name === 'writable') {
        entry(about.label, listed.path, here(listed.setHere).trim(), 'Writable to subagents that change where they work.',
          'Take out', params(listed.path, false));
      } else {
        entry(about.label, listed.path, here(listed.setHere).trim(), about.note, about.out, params(listed.path, false));
      }
    }
    adding(about.label, subagents && name === 'writable' ? 'A directory subagents that write may change' : about.add,
      about.button, (path) => params(path, true));
  };

  const confines = shown.mode !== 'danger-full-access';
  choice('Can change', SANDBOX_MODES, shown.mode, setHere.mode, (mode) => ({mode}));
  if (shown.reach) choice('Can read', SANDBOX_REACHES, shown.reach, setHere.reach, (reach) => ({reach}));
  if (shown.reach && shown.reach !== 'everything' && onWindows()) note(WINDOWS_READ);
  if (onWindows() && !confines) {
    line('Network', el('span', 'value', WINDOWS_NETWORK));
  } else if (typeof shown.network === 'boolean') {
    // The network applies with no sandbox too (Scramjet 2.326.0).
    toggle('Network', 'Commands reach the network', shown.network, setHere.network, (network) => ({network}));
  }
  // The writable directories only where something confines writes: a sandbox, or a reach kept to the project.
  if (confines || (shown.reach && shown.reach !== 'everything')) {
    const back = confines ? 'read-only' : 'hidden';
    const summary = shown.summary || '';
    // Before Scramjet 2.332.0 `granted` had no `from`: the summary's Writable row says which allowWrite grants.
    const from = (granted) => granted.from ||
      (granted.always ? 'project' : [': ', ', '].some((before) => summary.includes(before + granted.path + ' (allowWrite)')) ? 'default' : 'session');
    for (const granted of shown.granted || []) {
      if (granted.takenOut) {
        entry('Also writable', granted.path, '(taken out here)', "In every project's default, " + back + ' here.', 'Put back',
          {listed: {list: 'writable', path: granted.path, add: true}});
        continue;
      }
      const [mark, title, button] = {
        session: ['', 'For this session.', 'Make ' + back],
        project: [granted.granted ? '(set here)' : '(set here, not now)', 'Writable in this project.', 'Forget'],
        default: ['(every project)', "In every project's default.", 'Make ' + back + ' here'],
        profile: ['', "This session's profile grants it.", 'Make ' + back],
      }[from(granted)] || ['', '', 'Make ' + back];
      entry('Also writable', granted.path, mark, title, button, {remove: granted.path});
    }
    // From 2.332.0 the panel's Add keeps the directory for the project, as the screen's Add…; `/add-dir` for the session.
    adding('Also writable', 'Another directory the agent may change in this project', 'Make writable',
      (path) => shown.hidden ? {listed: {list: 'writable', path, add: true}} : {add: path});
  }
  if (Array.isArray(shown.hidden)) list('hidden', shown.hidden, false);
  if (Array.isArray(shown.readable)) list('readable', shown.readable, false);

  const theirs = shown.subagents;
  if (theirs) {
    const reads = {same: 'reads as the main agent', everything: 'reads everything',
      project: 'reads the project and your tools', minimal: 'reads the project and the system'}[theirs.reach] || '';
    const set = Object.values(theirs.setHere || {}).some(Boolean) ||
      ['writable', 'hidden', 'readable'].some((name) => (theirs[name] || []).some((listed) => listed.setHere));
    const open = el('button', 'link', sandboxShown.subagents ? 'Close \u25be' : 'Open \u25b8');
    open.type = 'button';
    open.setAttribute('aria-expanded', String(sandboxShown.subagents));
    open.onclick = () => {
      sandboxShown.subagents = !sandboxShown.subagents;
      renderSandbox(shown, run);
    };
    const value_ = el('span', 'value', [theirs.mode === 'workspace-write' ? 'can change where they work' : 'change nothing',
      reads, theirs.network ? 'network on' : 'network off'].join(' \u00b7 '));
    if (set) value_.append(el('span', 'reason', ' (set here)'));
    line('Subagents', value_, open);
    if (sandboxShown.subagents) {
      const section = el('div', 'subagents');
      body.append(section);
      [into, last] = [section, null];
      const sub = theirs.setHere || {};
      section.append(el('h3', '', "Subagents' sandbox"));
      choice('Can change', SUBAGENT_MODES, theirs.mode, sub.mode, (mode) => ({subagents: {mode}}));
      choice('Can read', [['same', 'same as the main agent', 'They read what the main agent can.'], ...SANDBOX_REACHES],
        theirs.reach, sub.reach, (reach) => ({subagents: {reach}}));
      toggle('Network', "Subagents' commands reach the network", theirs.network, sub.network,
        (network) => ({subagents: {network}}));
      list('writable', theirs.writable || [], true);
      for (const name of ['hidden', 'readable']) {
        const label = SANDBOX_LISTS[name].label;
        if (theirs[name] === null) {
          const press = el('button', '', 'Give them their own');
          press.type = 'button';
          press.disabled = fixed;
          press.title = "Subagents take the main agent's list.";
          press.onclick = () => run({ownList: {list: name, own: true}});
          line(label, el('span', 'value', 'same as the main agent'), press);
          continue;
        }
        list(name, theirs[name] || [], true);
        const press = el('button', '', 'Same as the main agent');
        press.type = 'button';
        press.disabled = fixed;
        press.onclick = () => run({ownList: {list: name, own: false}});
        line(label, el('span', 'value'), press);
      }
      [into, last] = [body, null];
    }
  }
  if (shown.summary) note(shown.summary);
  // Save and Reset only where the rows are the settings' (2.332.0's `projectSets`).
  if (!fixed && typeof shown.projectSets === 'boolean') {
    const keys = el('div', 'row');
    const save = el('button', '', 'Save for every project');
    save.type = 'button';
    save.title = "Keeps this sandbox as every project's default.";
    save.onclick = () => run({save: true});
    keys.append(save);
    if (shown.projectSets) {
      // Reset on a second press, as the full screen asks before it.
      const reset = el('button', '', 'Reset this project');
      reset.type = 'button';
      reset.title = 'Forgets what was set here and the directories granted always here.';
      reset.onclick = () => {
        if (!reset.classList.contains('confirm')) {
          reset.classList.add('confirm');
          reset.textContent = 'Reset it to the defaults?';
          setTimeout(() => {
            reset.classList.remove('confirm');
            reset.textContent = 'Reset this project';
          }, 4000);
          return;
        }
        run({reset: true});
      };
      keys.append(reset);
    }
    body.append(keys);
  }
}

// Images to send with the next prompt, each fitted to what a model takes and a request carries.
let attached = [];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGE_BYTES = 1500000;
const IMAGE_SIDE = 2048;

async function attach(files) {
  const to = current;
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const image = await fitted(file);
      if (to === current) attached.push(image);
      else putBack(to, '', [image]);
    } catch (error) {
      report(new Error('Cannot attach ' + (file.name || 'the image') + ': ' + (error.message || 'not an image this browser reads')));
    }
    renderAttached();
  }
}

// Drawn again as JPEG when too large or of a type models do not take; the thumbnail is a
// canvas, so the page's policy still loads no image.
async function fitted(file) {
  const bitmap = await createImageBitmap(file);
  try {
    let blob = file;
    const scale = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale < 1 || file.size > IMAGE_BYTES || !IMAGE_TYPES.includes(file.type)) {
      const canvas = drawn(bitmap, Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
      for (const quality of [0.85, 0.7, 0.5]) {
        blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', quality));
        if (!blob) throw new Error('this browser cannot encode it');
        if (blob.size <= IMAGE_BYTES) break;
      }
    }
    const side = 40 / Math.max(bitmap.width, bitmap.height);
    const thumb = drawn(bitmap, Math.max(1, Math.round(bitmap.width * side)), Math.max(1, Math.round(bitmap.height * side)));
    return {name: file.name || 'Pasted image', mimeType: blob.type, data: await base64(blob), thumb};
  } finally {
    bitmap.close();
  }
}

function drawn(bitmap, width, height) {
  const canvas = el('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

function base64(blob) {
  return new Promise((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(blob);
  });
}

function renderAttached() {
  const list = $('attached');
  list.hidden = !attached.length;
  list.replaceChildren(...attached.map((image) => {
    const row = el('li');
    const size = Math.round(image.data.length * 3 / 4 / 1024);
    const remove = el('button', 'small', '\u00d7');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + image.name);
    remove.onclick = () => {
      attached = attached.filter((other) => other !== image);
      renderAttached();
    };
    row.append(image.thumb, el('span', 'name', image.name), el('span', 'size', size + ' KB'), remove);
    return row;
  }));
}

$('attach').onclick = () => $('attach-file').click();

$('attach-file').onchange = () => {
  const files = [...$('attach-file').files];
  $('attach-file').value = '';
  attach(files);
};

$('prompt').onpaste = (event) => {
  const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  attach(files);
};

$('prompt-form').ondragover = (event) => {
  if (![...event.dataTransfer.types].includes('Files')) return;
  event.preventDefault();
  $('prompt-form').classList.add('dropping');
};

$('prompt-form').ondragleave = () => $('prompt-form').classList.remove('dropping');

$('prompt-form').ondrop = (event) => {
  $('prompt-form').classList.remove('dropping');
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  attach([...event.dataTransfer.files]);
};

// As the full screen's `/` list: while the box starts with `/` and a name before the cursor, the
// built-in commands and then the session's whose names match it fuzzily, best first; a loaded
// command's argument hint before its description.
let chosen = 0;

function matching() {
  const s = sessions.get(current);
  const area = $('prompt');
  const typed = /^\/(\S*)$/.exec(area.value.slice(0, area.selectionEnd));
  if (!s || !typed) return [];
  const commands = BUILTINS.concat(s.commands.map((command) => {
    const hint = command.input && command.input.hint;
    const description = hint ? (command.description ? hint + ' \u2014 ' + command.description : hint) : command.description;
    return {name: command.name, description: description || ''};
  }));
  const found = searchRows(searchTokens(typed[1]), commands.map((command) => haystack(command.name, [...command.name].length)))
    .map((index) => commands[index]);
  const aliased = ALIASES[typed[1]];
  const at = aliased ? found.findIndex((command) => command.name === aliased) : -1;
  if (at > 0) found.unshift(...found.splice(at, 1));
  else if (at < 0 && aliased) {
    const command = commands.find((entry) => entry.name === aliased);
    if (command) found.unshift(command);
  }
  return found;
}

// The `@` word ending at the cursor, as Scramjet's editor offers files for it: its `@` starts a
// line or follows a space or tab, and may open a quote (`@"my fi`).
function mention() {
  const area = $('prompt');
  if (area.selectionStart !== area.selectionEnd) return null;
  const before = area.value.slice(0, area.selectionStart);
  const line = before.slice(before.lastIndexOf('\n') + 1);
  const at = before.length - line.length;
  if ((line.split('"').length - 1) % 2 === 1) {
    const quote = line.lastIndexOf('"');
    if (line[quote - 1] === '@' && (quote === 1 || /[ \t]/.test(line[quote - 2]))) {
      return {start: at + quote - 1, end: before.length, query: line.slice(quote + 1), quoted: true};
    }
  }
  const word = /(^|[ \t])@([^ \t"'=]*)$/.exec(line);
  if (!word) return null;
  return {start: before.length - word[2].length - 1, end: before.length, query: word[2], quoted: false};
}

// The project's entries for the mention typed, asked of the agent a moment after typing stops;
// an answer for an older mention is dropped.
const files = {key: '', entries: [], asked: 0, timer: 0};

function mentionKey(s, m) {
  return m ? s.id + '\n' + m.start + '\n' + m.quoted + '\n' + m.query : '';
}

function lookFiles() {
  const s = sessions.get(current);
  const m = s && mention();
  const key = mentionKey(s || {}, m);
  if (key === files.key) return;
  files.key = key;
  files.entries = [];
  clearTimeout(files.timer);
  if (!m) return;
  const asked = ++files.asked;
  files.timer = setTimeout(() => {
    rpc(EXT + 'files', {sessionId: s.id, query: m.query, quoted: m.quoted}).then((result) => {
      if (asked !== files.asked) return;
      files.entries = result.entries || [];
      // As the full screen's, the entry that is what is typed, else the first starting with it.
      const typed = $('prompt').value.slice(m.start, m.end);
      const best = (test) => files.entries.findIndex((entry) => test(entry.value));
      const exact = best((value) => value === typed);
      chosen = exact >= 0 ? exact : Math.max(best((value) => value.startsWith(typed)), 0);
      renderCommands();
    }, () => {});
  }, 120);
}

// As the full screen's `argument`: after `/model `, the session's models (`provider/id`) whose id
// and provider match fuzzily, each shown by its id with its provider; after `/autopilot ` and
// `/mcp `, the words starting with what is typed; after `/mcp reconnect `, `enable ` or
// `disable `, `all` and the session's MCP servers starting with it.
function argumentList(s) {
  const area = $('prompt');
  const before = area.value.slice(0, area.selectionEnd);
  const head = /^\/(\S+) ([^\n]*)$/.exec(before);
  if (!head) return [];
  const [, name] = head;
  let typed = head[2];
  const word = (text) => ({value: text, label: text, description: ''});
  let items;
  if (name === 'mcp' && typed.includes(' ')) {
    const space = typed.indexOf(' ');
    if (!['reconnect', 'enable', 'disable'].includes(typed.slice(0, space))) return [];
    typed = typed.slice(space + 1).trimStart();
    if (/\s/.test(typed)) return [];
    if (!s.mcpNames) mcpNames(s);
    items = ['all', ...(s.mcpNames || [])].filter((text) => text.startsWith(typed)).map(word);
  } else if (name === 'autopilot' || name === 'mcp') {
    const words = name === 'autopilot' ? ['on', 'off', 'status'] : ['reconnect', 'enable', 'disable'];
    items = words.filter((text) => text.startsWith(typed)).map(word);
  } else if (name === 'model') {
    const models = option(s, 'model');
    const refs = models ? choices(models).map((choice) => String(choice.value)) : [];
    const parts = (ref) => {
      const slash = ref.indexOf('/');
      return slash < 0 ? ['', ref] : [ref.slice(0, slash), ref.slice(slash + 1)];
    };
    const texts = refs.map((ref) => {
      const [provider, id] = parts(ref);
      const text = id + ' ' + provider;
      return haystack(text, [...text].length);
    });
    items = searchRows(searchTokens(typed), texts).map((index) => {
      const [provider, id] = parts(refs[index]);
      return {value: refs[index], label: id, description: provider};
    });
  } else {
    return [];
  }
  items.start = before.length - typed.length;
  items.typed = typed;
  // As the full screen's `select_best`: the entry or label that is what is typed, else the first starting with it.
  const best = (test) => items.findIndex((entry) => test(entry.value) || test(entry.label));
  const exact = best((text) => text === typed);
  items.best = exact >= 0 ? exact : Math.max(best((text) => text.startsWith(typed)), 0);
  return items;
}

// The session's MCP servers' names, for `/mcp reconnect `'s list, asked once (again after `/mcp`).
function mcpNames(s) {
  s.mcpNames = [];
  rpc(EXT + 'mcp', {sessionId: s.id}).then((result) => {
    s.mcpNames = (result.servers || []).map((server) => server.name);
    if (s.id === current) renderCommands();
  }, () => {});
}

// The list closed by Escape or a pick stays closed while the box holds what it held then, as the
// full screen's opens again on typing or Tab.
let shut = null;

// What the list under the message box offers: commands for a `/`, a built-in's argument after
// it, else files for an `@`.
function offered() {
  const commands = matching();
  if (commands.length) return {kind: 'command', items: commands};
  const s = sessions.get(current);
  const argument = s ? argumentList(s) : [];
  if (argument.length) return {kind: 'argument', items: argument};
  const m = mention();
  if (!m) {
    const word = paths.list && pathWord();
    const list = paths.list;
    if (word && list.session === current && word.start === list.start && $('prompt').value.slice(0, list.start) === list.prefix) {
      return {kind: 'path', items: list.items, mention: {start: list.start, end: word.end, quoted: word.quoted}};
    }
  }
  if (!s || !m || mentionKey(s, m) !== files.key) return {kind: 'file', items: []};
  return {kind: 'file', items: files.entries, mention: m};
}

// The word before the cursor as the full screen's Tab completes it as a path (`completion.rs`'s
// `path`): what follows the line's last space, tab, quote or `=`, or a quote left open where a
// word starts; `shown` its directory as typed (`~` for home), `name` the rest.
function pathWord() {
  const area = $('prompt');
  if (area.selectionStart !== area.selectionEnd) return null;
  const before = area.value.slice(0, area.selectionStart);
  const lineStart = before.lastIndexOf('\n') + 1;
  const line = before.slice(lineStart);
  let quote = (line.split('"').length - 1) % 2 === 1 ? line.lastIndexOf('"') : -1;
  if (quote > 0 && !/[ \t"'=]/.test(line[quote - 1])) quote = -1;
  const start = lineStart + (quote >= 0 ? quote : Math.max(...[' ', '\t', '"', "'", '='].map((c) => line.lastIndexOf(c))) + 1);
  const word = before.slice(start + (quote >= 0 ? 1 : 0));
  const slash = word.lastIndexOf('/');
  const [shown, name] = slash >= 0 ? [word.slice(0, slash + 1), word.slice(slash + 1)]
    : word === '~' ? ['~/', ''] : ['', word];
  return {start, end: before.length, quoted: quote >= 0, shown, name};
}

// The list a Tab opened for a path, asked of the session's machine, and followed as the same
// word is typed; Tab with a single entry puts it in at once, as the full screen's.
const paths = {asked: 0, list: null};

function askPaths(tab) {
  const area = $('prompt'), s = sessions.get(current), word = pathWord();
  if (!s || !s.cwd || !word) {
    paths.list = null;
    return;
  }
  const asked = ++paths.asked, text = area.value, cursor = area.selectionStart;
  api('paths', {cwd: s.cwd, directory: word.shown, name: word.name}).then((result) => {
    if (asked !== paths.asked || current !== s.id || area.value !== text || area.selectionStart !== cursor) return;
    const items = (result.entries || []).map((entry) => {
      const label = entry.name + (entry.directory ? '/' : '');
      const value = word.shown + label;
      return {value: word.quoted || value.includes(' ') ? '"' + value + '"' : value, label, description: ''};
    });
    paths.list = items.length ? {session: s.id, start: word.start, prefix: text.slice(0, word.start), items} : null;
    chosen = 0;
    shut = null;
    if (tab && items.length === 1) return pick(offered(), items[0], false);
    renderCommands();
  }, () => {});
}

// As the full screen draws the list under the prompt (`completion.rs`'s `rows`): at most five
// entries around the chosen one, `→ ` before it, names in a column that fits the commands' (a
// file's 32), each description on its name's row while more than 10 columns are left for it, and
// the position when some are hidden.
const LISTED = 5;

function renderCommands() {
  $('prompt-form').classList.toggle('command', $('prompt').value.trimStart().startsWith('!'));
  const list = $('commands');
  const found = offered();
  const items = found.items;
  list.hidden = !items.length || shut === $('prompt').value;
  chosen = Math.min(chosen, Math.max(items.length - 1, 0));
  if (list.hidden) return list.replaceChildren();
  const label = (entry) => found.kind === 'command' ? '/' + entry.name : entry.label;
  const description = (entry) => found.kind === 'command' ? entry.description
    : found.kind === 'file' ? entry.path : entry.description;
  const column = found.kind === 'command'
    ? Math.min(32, Math.max(12, Math.max(...items.map((entry) => [...label(entry)].length)) + 2)) : 32;
  const width = Math.floor(list.clientWidth / cellWidth(list)) - 1;
  const visible = Math.min(items.length, LISTED);
  const top = Math.min(Math.max(chosen - Math.floor(visible / 2), 0), items.length - visible);
  const rows = items.slice(top, top + visible).map((entry, shown) => {
    const index = top + shown;
    const row = el('li', index === chosen ? 'chosen' : '');
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(index === chosen));
    const said = description(entry);
    const described = Boolean(said) && width - 2 - column > 10;
    const name = el('span', described ? 'name columned' : 'name', label(entry));
    if (described) name.style.width = (column - 2) + 'ch';
    row.append(el('span', 'mark', index === chosen ? '\u2192 ' : '  '), name);
    if (described) row.append(el('span', 'description', said));
    row.onmousedown = (event) => event.preventDefault();
    row.onclick = () => pick(found, entry, false);
    return row;
  });
  if (visible < items.length) rows.push(el('li', 'position', '  (' + (chosen + 1) + '/' + items.length + ')'));
  list.replaceChildren(...rows);
}

// A command replaces the box up to the cursor, followed by a space, and is sent with `send` (the
// full screen's Enter, its Tab not); a file its `@` word, followed by a space, a directory not, so
// that its entries come next, inside its quotes when quoted.
function pick(found, entry, send) {
  const area = $('prompt');
  if (found.kind === 'command') {
    const rest = area.value.slice(area.selectionEnd);
    if (send) {
      putPrompt(('/' + entry.name + ' ' + rest).trim());
      chosen = 0;
      $('commands').hidden = true;
      $('prompt-form').requestSubmit();
      return;
    }
    putPrompt('/' + entry.name + ' ', 0, area.selectionEnd);
    area.setSelectionRange(entry.name.length + 2, entry.name.length + 2);
    shut = area.value;
  } else if (found.kind === 'argument') {
    putPrompt(entry.value, found.items.start, area.selectionEnd);
    area.setSelectionRange(found.items.start + entry.value.length, found.items.start + entry.value.length);
    if (send) {
      putPrompt(area.value.trim());
      chosen = 0;
      $('commands').hidden = true;
      $('prompt-form').requestSubmit();
      return;
    }
    shut = area.value;
  } else {
    const m = found.mention, text = area.value;
    const directory = entry.label.endsWith('/');
    const closed = entry.value.endsWith('"');
    let end = m.end;
    if (closed && m.quoted && text[end] === '"') end += 1;
    const inserted = entry.value + (directory || found.kind === 'path' ? '' : ' ');
    putPrompt(inserted, m.start, end);
    const cursor = m.start + inserted.length - (directory && closed ? 1 : 0);
    area.setSelectionRange(cursor, cursor);
    paths.list = null;
  }
  area.focus();
  chosen = 0;
  lookFiles();
  renderCommands();
}

// app.css's one row growing to 30%, where `field-sizing` cannot do it: the height its text takes, once shown.
const PROMPT_FITS = CSS.supports('field-sizing', 'content');
function fitPrompt() {
  const box = $('prompt');
  if (PROMPT_FITS || !box.offsetParent) return;
  box.style.height = '0';
  // `scrollHeight` is rounded to a whole pixel, so up to half a pixel short.
  box.style.height = box.scrollHeight + 0.5 + 'px';
}
if (!PROMPT_FITS) new ResizeObserver(() => requestAnimationFrame(fitPrompt)).observe($('prompt-line'));

$('prompt').oninput = (event) => {
  fitPrompt();
  // As the full screen's, undo and redo end a walk through the earlier messages.
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') browsing = null;
  if (putting) return;
  const s = sessions.get(current);
  if (s && s.handed) {
    s.handed = null;
    renderControls();
  }
  chosen = 0;
  lookFiles();
  if (paths.list) {
    const word = pathWord();
    if (!word || word.start !== paths.list.start || mention()) paths.list = null;
    else askPaths(false);
  }
  const found = offered();
  if (found.kind === 'argument') chosen = found.items.best;
  renderCommands();
};

// As the full screen's Up and Down: prompts and `!` commands, oldest first, from the first row
// and the last; the text typed is kept until Down comes back to it.
let browsing = null;

// Each session's prompts (its file's, then those sent since), then before them those of the sessions this page showed earlier
// (on any machine, the last left nearest), as the full screen's Up keeps every session's its
// process opened.
let left = [];

function own(s) {
  const filed = s.filed && s.filed.past;
  const past = filed ? [...filed] : [];
  for (const node of [...s.view.children, ...s.queue.children]) {
    if (filed && s.filed.seen.has(node)) continue;
    const typed = node.classList.contains('user') ? node.typed ?? node.textContent : node.typed;
    if (typed && typed.trim()) past.push(typed);
  }
  return past;
}

// Every prompt and `!` command in the session's file, on every branch and before compactions, as
// the full screen's Up recalls them; those shown when they were read are not counted again.
async function readFiled(s) {
  if (s.filed || s.watched) return settleLeft(s);
  const filed = s.filed = {past: null, seen: new Set()};
  let result;
  try {
    result = await rpc(EXT + 'tree', {sessionId: s.id});
  } catch {
    if (s.filed === filed) s.filed = null;
    settleLeft(s);
    return;
  }
  if (s.filed !== filed) return settleLeft(s);
  const entries = [...result.entries].sort((a, b) => a.entryId - b.entryId);
  filed.past = entries.filter((entry) => (entry.kind === 'prompt' || entry.kind === 'command') && entry.text && entry.text.trim())
    .map((entry) => entry.kind === 'command' ? '!' + entry.text : entry.text);
  filed.seen = new Set(s.view.children);
  settleLeft(s);
}

// A session left while its history or file is still read is kept in `left` until that settles.
function unread(s) {
  return !s.built || Boolean(s.filed && !s.filed.past);
}

function settleLeft(s) {
  if (unread(s)) return;
  for (const earlier of left) {
    if (earlier.s !== s) continue;
    earlier.past = own(s);
    delete earlier.s;
  }
}

// Each session's unsent text and images, as two terminals keep their own.
const drafts = new Map();

function draftKey(id) {
  return machine + '\n' + id;
}

function restoreDraft(id) {
  const draft = drafts.get(draftKey(id));
  drafts.delete(draftKey(id));
  browsing = null;
  $('prompt').value = draft ? draft.text : '';
  fitPrompt();
  attached = draft ? draft.images : [];
  renderAttached();
}

// Puts what a failed or stopped send held back in the session's box, or its draft when another
// session is shown; text already there is kept.
function putBack(id, text, images = []) {
  if (id === current) {
    if (text && !$('prompt').value) $('prompt').value = text;
    fitPrompt();
    attached = images.concat(attached);
    renderAttached();
    return;
  }
  const draft = drafts.get(draftKey(id)) || {text: '', images: []};
  drafts.set(draftKey(id), {text: draft.text || text, images: images.concat(draft.images)});
}

function leave() {
  // The tree and a sign-in opened in a session go with it; what the agent asks stays to come back to.
  if (tree) closeTree();
  closeReport();
  closePicker();
  if ($('signin-pane').parentNode === $('held')) closeSignIn();
  const s = sessions.get(current);
  if (!s) return;
  const key = machine + '\n' + current;
  const text = $('prompt').value;
  if (text || attached.length) drafts.set(key, {text, images: attached});
  else drafts.delete(key);
  left = left.filter((earlier) => earlier.key !== key);
  left.push(unread(s) ? {key, past: own(s), s} : {key, past: own(s)});
}

function recalled(s) {
  const key = machine + '\n' + s.id;
  const past = [];
  for (const typed of [...left.filter((earlier) => earlier.key !== key).flatMap((earlier) => earlier.past), ...own(s)]) {
    if (past[past.length - 1] !== typed) past.push(typed);
  }
  return past;
}

// The top of the row the caret would be on at `at`, measured on a copy of the box.
function rowAt(area, at) {
  const style = getComputedStyle(area);
  const copy = document.createElement('div');
  for (const name of ['font', 'letterSpacing', 'wordSpacing', 'lineHeight', 'tabSize', 'textIndent']) copy.style[name] = style[name];
  Object.assign(copy.style, {position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
    width: area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) + 'px'});
  const mark = el('span', '', '\u200b');
  copy.append(area.value.slice(0, at), mark, area.value.slice(at));
  document.body.append(copy);
  const top = mark.offsetTop;
  copy.remove();
  return top;
}

// Puts `text` in the message box in place of `from`..`to` through the browser's editing, as
// setting its value would take Ctrl+Z's history with it.
function putPrompt(text, from = 0, to = $('prompt').value.length) {
  const area = $('prompt');
  area.focus();
  area.setSelectionRange(from, to);
  editing(text ? 'insertText' : from !== to ? 'delete' : null, text);
}

// The page's own edits of the message box, which its input handler leaves alone.
let putting = false;
function editing(command, text) {
  if (!command) return;
  putting = true;
  try {
    document.execCommand(command, false, text);
  } finally {
    putting = false;
  }
}

// As the full screen's, a walk through the earlier messages is undone at once: each step takes
// the one before it back first, while the box still holds what that step put in.
function recall(up) {
  const area = $('prompt');
  const s = sessions.get(current);
  const at = area.selectionStart;
  if (!s || at !== area.selectionEnd) return false;
  if (browsing && browsing.session !== current) browsing = null;
  const edge = up ? 0 : area.value.length;
  if (area.value.slice(Math.min(at, edge), Math.max(at, edge)).includes('\n') || rowAt(area, at) !== rowAt(area, edge)) return false;
  const past = recalled(s);
  if (up) {
    if (!past.length || (browsing && browsing.at === 0)) return false;
    if (!browsing) browsing = {session: current, at: past.length, saved: area.value};
    browsing.at = Math.min(browsing.at, past.length) - 1;
  } else {
    if (!browsing) return false;
    browsing.at += 1;
  }
  const text = browsing.at < past.length ? past[browsing.at] : browsing.saved;
  const walk = browsing;
  if (walk.put && area.value === walk.shown) editing('undo');
  walk.put = area.value !== text;
  if (walk.put) putPrompt(text);
  walk.shown = text;
  browsing = walk.at < past.length ? walk : null;
  area.setSelectionRange(area.value.length, area.value.length);
  return true;
}

let followUp = false;

$('prompt').onkeydown = (event) => {
  const found = $('commands').hidden ? {items: []} : offered();
  // Alt+Enter: during a turn, queued for when the agent would stop, as the full screen's.
  const follow = event.key === 'Enter' && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey || follow
      || (!found.items.length && !event.shiftKey && !touchKeyboard.matches))) {
    event.preventDefault();
    followUp = follow;
    try {
      $('prompt-form').requestSubmit();
    } finally {
      followUp = false;
    }
    return;
  }
  if (!found.items.length) {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.isComposing;
    if (plain && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && recall(event.key === 'ArrowUp')) event.preventDefault();
    if (event.key === 'Tab' && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      cycleLevel();
    } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // As the full screen's, Tab opens the list again, else lists the paths the word names; an
      // empty box's Tab leaves the box, as the browser's.
      const again = shut === $('prompt').value && offered();
      shut = null;
      if (again && again.items.length) {
        event.preventDefault();
        chosen = again.kind === 'argument' ? again.items.best : 0;
        renderCommands();
      } else if ($('prompt').value) {
        event.preventDefault();
        if (!mention()) askPaths(true);
      }
    }
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    chosen = (chosen + (event.key === 'ArrowDown' ? 1 : found.items.length - 1)) % found.items.length;
    renderCommands();
  } else if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
    // Enter sends a command, and an argument already typed in full, as the full screen's.
    const entry = found.items[chosen];
    const typed = found.kind === 'argument' && found.items.typed;
    const whole = found.kind === 'command' || typed === entry.value || typed === entry.label;
    pick(found, entry, event.key === 'Enter' && whole && found.kind !== 'file' && !touchKeyboard.matches);
  } else if (event.key === 'Escape') {
    shut = $('prompt').value;
    $('commands').hidden = true;
  } else {
    return;
  }
  event.preventDefault();
};

// Shift+Tab as the full screen's: the model's next thinking level, round to the first.
function cycleLevel() {
  const s = sessions.get(current);
  const levels = s && option(s, 'thought_level');
  if (!s || s.watched !== null || !levels) return;
  const all = choices(levels).map((choice) => choice.value).filter((value) => value !== 'default');
  if (!all.length) return say(s.id, 'Current model does not support thinking', true);
  // During a turn the level waits for its next pause, so presses advance from the last one sent.
  const at = all.indexOf(s.nextLevel !== undefined ? s.nextLevel : levels.currentValue);
  const level = all[at < 0 ? 0 : (at + 1) % all.length];
  const sent = s.levelsSent = (s.levelsSent || 0) + 1;
  s.nextLevel = level;
  if (s.id === current) renderOptions(s);
  set(s, levels, level).then((result) => {
    if (result && result.configOptions) s.configOptions = result.configOptions;
  }).catch(report).finally(() => {
    if (s.levelsSent !== sent) return;
    delete s.nextLevel;
    if (s.id === current) renderOptions(s);
  });
}

// Ctrl+L as the full screen's: `/model`'s picker.
document.addEventListener('keydown', (event) => {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== 'l') return;
  if (event.defaultPrevented || holding() || $('view').hidden) return;
  const s = sessions.get(current);
  if (!s || s.watched !== null || !option(s, 'model')) return;
  event.preventDefault();
  chooseModel(current, '').catch(report);
});

// Escape stops the turn, as in the full screen, but where it answers or closes the session's
// prompt, or closes a dialog or the `/` menu.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
  const pane = heldPane();
  if (pane) {
    if (event.target !== document.body && !$('view').contains(event.target)) return;
    event.preventDefault();
    // The pane with the focus, else the latest held: an approval held under an open tree is answered first.
    ([...$('held').children].find((node) => node.contains(event.target)) || pane).escape();
    return;
  }
  const s = sessions.get(current);
  if (s && s.watched === null && (s.running || s.bash)) $('cancel').click();
});

$('cancel').onclick = () => {
  const s = sessions.get(current);
  if (!s) return;
  if (s.bash) rpc(EXT + 'abort_bash', {sessionId: s.id}).catch(report);
  if (s.running) rpc('session/cancel', {sessionId: s.id}).catch(report);
};

// Ctrl+O as the full screen's: every call's and summary's whole output, or their previews again.
document.addEventListener('keydown', (event) => {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== 'o') return;
  if (event.defaultPrevented || holding()) return;
  event.preventDefault();
  const follow = nearBottom();
  wholeOutput = !wholeOutput;
  for (const s of sessions.values()) {
    for (const node of s.view.querySelectorAll('.tool, .compaction, .shell, .sent')) {
      if (!node.redraw) continue;
      delete node.dataset.whole;
      node.redraw();
    }
  }
  if (follow) scrollDown();
});

// Ctrl+Q as the full screen's: the conversation's selection copied and quoted in the prompt at
// its cursor, `> ` before each line, then a blank line to reply on.
document.addEventListener('keydown', (event) => {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== 'q') return;
  if (event.defaultPrevented || holding()) return;
  const s = sessions.get(current);
  const selection = getSelection();
  if (!s || $('view').hidden || !selection.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!s.view.contains(range.commonAncestorContainer)) return;
  event.preventDefault();
  const text = selectedText(s.view, range);
  if (!text) return;
  const prompt = $('prompt');
  const {selectionStart: start, selectionEnd: end} = prompt;
  const before = prompt.value.slice(0, start);
  // The prompt focused already keeps the document's selection where it was until told.
  selection.removeAllRanges();
  prompt.focus();
  prompt.setSelectionRange(start, end);
  // Through the editing commands, so that the browser's Ctrl+Z takes it back.
  document.execCommand('insertText', false, quoted(text, !before || before.endsWith('\n')));
  copyText(text).catch(report);
});

// Copying a selection in the conversation as the full screen's (Scramjet 2.432.0): a reply's part
// as the markdown it was written in, everything else as shown; all as shown with `copyMarkdown` off.
document.addEventListener('copy', (event) => {
  if (display && display.copyMarkdown === false) return;
  const s = sessions.get(current);
  const selection = getSelection();
  if (!s || $('view').hidden || !selection.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!s.view.contains(range.commonAncestorContainer)) return;
  if (![...s.view.querySelectorAll(':scope > .agent')].some((node) => range.intersectsNode(node))) return;
  const text = selectedText(s.view, range);
  selection.removeAllRanges();
  selection.addRange(range);
  if (!text) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', text);
});

// The text of `range` within the conversation `view`, each item's as the browser copies it but a
// reply's, which is the markdown it shows (`markdown.copied`). It moves the document's selection.
function selectedText(view, range) {
  const pieces = [];
  const selection = getSelection();
  for (const node of view.children) {
    if (!range.intersectsNode(node)) continue;
    const whole = document.createRange();
    whole.selectNodeContents(node);
    const part = whole.cloneRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, whole) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, whole) < 0) part.setEnd(range.endContainer, range.endOffset);
    let text = null;
    if (node.classList.contains('agent') && node.source) {
      const before = whole.cloneRange();
      before.setEnd(part.startContainer, part.startOffset);
      const from = before.toString().length;
      text = markdown.copied(node.source.text, node.source.spans, whole.toString(), from, from + part.toString().length);
    }
    if (text === null) {
      // As the browser lays it out, its blocks on lines of their own.
      selection.removeAllRanges();
      selection.addRange(part);
      text = selection.toString();
    }
    pieces.push(text);
  }
  return pieces.join('\n').replace(/^\n+|\s+$/g, '');
}

// `text` as a CommonMark quote, `> ` before each line and `>` for a blank one, then a blank
// line; on a line of its own unless `atLineStart`.
function quoted(text, atLineStart) {
  const lines = text.split('\n').map((line) => line.trimEnd() ? '> ' + line : '>');
  return (atLineStart ? '' : '\n') + lines.join('\n') + '\n\n';
}

// The full screen's list keys: Up and Down move round the steps or options, from the
// recommended one, Tab flips the focused command step's session or edits a text step first, Left
// and Right change a next step's model and Shift+Tab its effort, round to the first.
$('ask-pane').onkeydown = (event) => {
  if ($('ask-pane').stop) $('ask-pane').stop();
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const steps = [...$('ask-buttons').querySelectorAll('.step')];
  if (!steps.length) return;
  const at = steps.indexOf(document.activeElement);
  const typing = event.target.matches('textarea, input[type=text], select')
    && !(event.target.matches('input.step') && ['ArrowUp', 'ArrowDown'].includes(event.key));
  const route = (name, by) => {
    const select = $('ask-buttons').querySelector('select[data-route=' + name + ']');
    if (!select || typing) return false;
    const values = [...select.options].map((choice) => choice.value).filter((value) => name !== 'level' || value !== 'default');
    if (!values.length) return false;
    const was = values.indexOf(select.value);
    select.value = values[was < 0 ? 0 : (was + by + values.length) % values.length];
    select.dispatchEvent(new Event('change'));
    event.preventDefault();
    return true;
  };
  if (event.key === 'ArrowLeft' && !event.shiftKey && route('model', -1)) return;
  if (event.key === 'ArrowRight' && !event.shiftKey && route('model', 1)) return;
  if (event.key === 'Tab' && event.shiftKey && route('level', 1)) return;
  if (event.key === 'Tab' && !event.shiftKey && at >= 0 && steps[at].fresh) {
    event.preventDefault();
    steps[at].fresh.click();
    return;
  }
  if (event.key === 'Tab' && !event.shiftKey && at >= 0 && steps[at].edit) {
    event.preventDefault();
    steps[at].edit();
    return;
  }
  const last = steps.length - 1;
  const to = {ArrowUp: at > 0 ? at - 1 : last, ArrowDown: at < last ? at + 1 : 0, Home: 0, End: last}[event.key];
  if (to === undefined || typing) return;
  event.preventDefault();
  const primary = steps.findIndex((step) => step.classList.contains('primary'));
  steps[at < 0 && event.key.startsWith('Arrow') ? Math.max(primary, 0) : to].focus();
};

$('ask-pane').onpointerdown = () => {
  if ($('ask-pane').stop) $('ask-pane').stop();
};

$('ask').oncancel = (event) => {
  event.preventDefault();
  $('ask-pane').escape();
};

// The full screen's Ctrl+T, which a browser keeps for a new tab: the user's `hideThinkingBlock`,
// unless this browser chose otherwise while the setting was what it is now.
function hidingThinking() {
  const setting = !!(display && display.hideThinkingBlock);
  const chosen = localStorage.getItem('thinking');
  // A choice saved before the setting was told is kept, as made over the setting now.
  if (chosen && localStorage.getItem('thinkingOver') === null) localStorage.setItem('thinkingOver', String(setting));
  if (chosen && localStorage.getItem('thinkingOver') === String(setting)) return chosen === 'hidden';
  return setting;
}

function showThinking() {
  $('hide-thinking').checked = hidingThinking();
  document.body.classList.toggle('hide-thinking', $('hide-thinking').checked);
}

function displayed(settings) {
  const reads = (d) => d && d.markdown && d.markdown.toolDisplay;
  const redraw = reads(settings) !== reads(display);
  const banner = (settings && settings.banner) !== (display && display.banner);
  display = settings || null;
  if (banner) for (const s of sessions.values()) renderBanner(s);
  showThinking();
  showBottom();
  // The full screen's `look`: `panels` as it draws it, every other as the default `tinted`.
  document.body.dataset.look = display && display.look === 'panels' ? 'panels' : 'tinted';
  if (!redraw) return;
  for (const node of document.querySelectorAll('.item.tool')) if (node.redraw) node.redraw();
}

showThinking();
$('hide-thinking').onchange = () => {
  const setting = !!(display && display.hideThinkingBlock);
  if ($('hide-thinking').checked === setting) {
    localStorage.removeItem('thinking');
    localStorage.removeItem('thinkingOver');
  } else {
    localStorage.setItem('thinking', $('hide-thinking').checked ? 'hidden' : 'shown');
    localStorage.setItem('thinkingOver', String(setting));
  }
  showThinking();
};

// Notifications need a secure page: `https://`, as through Tailscale Serve, or `127.0.0.1`.
if ('Notification' in window && window.isSecureContext) {
  for (const row of document.querySelectorAll('.notify-row')) row.hidden = false;
  for (const box of document.querySelectorAll('input.notify')) {
    box.checked = notifying();
    box.onchange = () => setNotify(box.checked).catch(report);
  }
  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.session) opened(event.data);
    });
  }
}
document.addEventListener('visibilitychange', seen);
document.addEventListener('visibilitychange', gatherSoon);
window.addEventListener('focus', seen);

keepingWords($('held'));
keepingWords($('report'));
boot();
