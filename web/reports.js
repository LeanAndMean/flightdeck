'use strict';
// What commands show: /status, a chain's earlier sessions, quotas, /hotkeys, the report pane, What's new, /usage, the system prompt, /new and /export.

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
      ['Ctrl+Y', 'Redo what undo took back']])],
    ['Other', [
      ['Tab', 'Path completion / accept autocomplete / queue in a turn'],
      ['Escape', 'Cancel autocomplete / interrupt the turn'],
      ['Shift+Tab', 'Cycle thinking level'],
      ['Ctrl+L', 'Open model selector'],
      ['Ctrl+O', 'Toggle tool output expansion'],
      ['Ctrl+S / Alt+Enter', 'Queue follow-up message (or send)'],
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
      ['Tab / Shift+Tab', 'Next / previous filter'],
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
