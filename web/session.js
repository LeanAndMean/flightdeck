'use strict';
// The shown session: selecting it, its status line, footer and options; failures and notes; sign-ins.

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
  if (!s || !s.running) return;
  for (const node of s.view.querySelectorAll('.tool.in_progress')) {
    tookView(node);
    if (node.ticks) node.redraw();
  }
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
  const sandbox = s.sandbox && s.sandbox !== 'danger-full-access';
  $('place-sandbox').replaceChildren(...(sandbox ? [el('span', 'named', 'sandbox '), s.sandbox] : []));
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
// then the counts with the model at the right; `boxed` labelled columns (`labelColumns`);
// `composer` the figures with the model at the right, then where the session is with the modes
// at the right; `bar` all on a row, ` · ` between (CSS lays out each).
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
  for (const id of ['place-where', 'place', 'modes', 'bar-where', 'usage', 'figures']) separate($(id));
  fitBar();
}

function fitBar() {
  labelColumns();
  trimBetweens();
}

// `boxed`'s footer, as Gemini CLI's: each part's label over its value, spread across one row,
// or where they do not fit 3 columns apart, where the session is on one and what it uses on
// another; where those do not fit either, the values alone as `composer`'s rows the other way round.
function labelColumns() {
  const bar = $('bar');
  delete bar.dataset.columns;
  if (bottom() !== 'boxed') return;
  for (const columns of ['one', 'two']) {
    bar.dataset.columns = columns;
    const rows = columns === 'one' ? [bar] : [$('bar-where'), $('figures')];
    for (const row of rows) {
      const shown = [...row.querySelectorAll('[data-label]')].filter((node) => node.getClientRects().length)
        .sort((a, b) => getComputedStyle(a).order - getComputedStyle(b).order);
      for (const node of shown) node.classList.toggle('last', shown.length > 1 && node === shown[shown.length - 1]);
    }
    if (rows.every((row) => row.scrollWidth <= row.clientWidth)) return;
  }
  delete bar.dataset.columns;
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
new ResizeObserver(fitBar).observe($('bar'));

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
  const node = el('div', 'item failed-turn');
  lifted(node, error.message);
  if (error.code === AUTH_REQUIRED) {
    const button = el('button', 'small', 'Sign in');
    button.type = 'button';
    button.onclick = () => openSignIn();
    node.append(' ', button);
  }
  return node;
}

// As the full screen's `error_block`: a provider's error body made readable until Ctrl+O shows it as it came.
function lifted(node, text, after = '') {
  const line = node.firstChild && node.firstChild.nodeType === Node.TEXT_NODE ? node.firstChild : node.insertBefore(document.createTextNode(''), node.firstChild);
  node.classList.add('lifted');
  node.redraw = () => { line.data = (wholeOutput ? text : providerReadable(text)) + after; };
  node.redraw();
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
