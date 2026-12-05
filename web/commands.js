'use strict';
// The forms, the built-in commands typed in the message box, and the pickers.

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
  const treeTo = /^\s*\/tree(?:\s+([\s\S]*))?$/.exec(text);
  if (treeTo) {
    const wanted = (treeTo[1] || '').trim();
    return {what: '/tree', run: wanted ? (sessionId) => treeNumbered(sessionId, wanted) : openTree};
  }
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
  // As the full screen's `grouped`: each provider's models by id from A to Z, case aside, ties by exact id.
  const groups = entries.map((entry) => entry.group);
  const key = (entry) => entry.id.toLowerCase();
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  entries.sort((a, b) => a.group !== b.group ? groups.indexOf(a.group) - groups.indexOf(b.group)
    : a.group ? order(key(a), key(b)) || order(a.id, b.id) : 0);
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

// What `/effort` and Shift+Tab say of a model with no levels, as the full screen's: one that reasons thinks at its own effort.
function noLevels(levels) {
  const reasons = levels && ((levels._meta || {})[META] || {}).reasons;
  return reasons === true ? 'Current model thinks at its own effort: it takes no thinking level' : 'Current model does not support thinking';
}

// `/effort [LEVEL]` as the full screen's, saved as the default by `thought_level`; alone, its
// picker (`settings_menu.rs`'s `choose_thinking_level`), which says nothing once chosen.
async function chooseLevel(sessionId, wanted) {
  const s = sessions.get(sessionId);
  const levels = option(s, 'thought_level');
  const all = levels ? choices(levels).map((choice) => choice.value).filter((value) => value !== 'default') : [];
  if (!all.length) return say(sessionId, noLevels(levels));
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
