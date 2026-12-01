'use strict';
// The rail, a machine's place, the start form and the session lists (open, everywhere, saved) with their filter.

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
