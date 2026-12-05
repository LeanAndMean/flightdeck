'use strict';
// Notifications, and what the agent asks: approvals, questions, sign-in pages and next steps.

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
  for (const request of asked.values()) approvalView(request, 'Waiting for approval');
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
    const outcome = reply.result && reply.result.outcome;
    approvalView(request, approvalSaid(request, outcome && outcome.optionId));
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
  if (request.method === 'session/request_permission') {
    approvalView(request, 'Waiting for approval');
    permission(request.params, s, body, button);
  }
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
