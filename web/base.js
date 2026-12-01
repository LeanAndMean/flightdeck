'use strict';
// The page's shared state, its text helpers, the API and the page's own sign-in. Everything the
// agent says is shown as text (textContent), never as HTML.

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
