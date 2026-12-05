'use strict';
// The session's panel: usage, compaction, renaming, export, MCP servers and the sandbox.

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
// and `composer` draw no gauge, `boxed` labelling each; `pi` draws its counts instead.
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
  const labelled = (node, label) => {
    node.dataset.label = label;
    return node;
  };
  if (s.rate && t.output > 0) parts.push(labelled(el('span', 'figure', Math.round(s.rate) + 'tok/s'), 'output'));
  if (s.usage) {
    const full = context(s.usage);
    const style = full.percent > 90 ? 'full' : full.percent > 70 ? 'nearly-full' : 'figure';
    const shown = el('span', style, full.text);
    if (full.percent == null || !gauged) parts.push(labelled(shown, 'context'));
    else {
      const [filled, rest] = gauge(full.percent, 10);
      const gauged = el('span');
      gauged.append(el('span', style, filled), rest, ' ', shown);
      parts.push(gauged);
    }
    const cost = dollars(s.usage.cost, s.usage.unpriced, 3);
    if (cost) parts.push(labelled(el('span', '', cost), 'cost'));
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
