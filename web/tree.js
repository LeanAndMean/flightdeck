'use strict';
// /tree: the conversation's tree, going back to an entry, forking and labels.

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
  + 'Shift+P summarize with prompt · Shift+L label · Tab filters · Esc cancel';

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

// Each entry's parent's index, and its place in the whole tree's rows.
function treeShape(entries) {
  const byId = new Map(entries.map((entry, index) => [entry.entryId, index]));
  const parents = entries.map((entry) => byId.has(entry.parentId) ? byId.get(entry.parentId) : null);
  const order = [];
  treeLayout(entries, parents, entries.map((_, index) => index)).rows.forEach((row, place) => { order[row.entry] = place; });
  return {byId, parents, order};
}

function renderTree(result) {
  const entries = result.entries;
  const {byId, parents, order} = treeShape(entries);
  Object.assign(tree, {entries, parents, order, currentId: result.currentId,
    filter: $('tree-filter').value, query: $('tree-search').value, folded: new Set()});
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
  } else if ((event.ctrlKey && event.key.toLowerCase() === 'o')
      || (event.key === 'Tab' && !ctrl && !event.metaKey && event.target.tagName !== 'BUTTON' && event.target.tagName !== 'SELECT')) {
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
  if (result) treeMoved(sessionId, result);
});

function treeMoved(sessionId, result) {
  if (!result.moved) say(sessionId, 'Already at this point');
  edit(result.prompt);
}

// `/tree N` as the full screen's: the Nth row of the tree as it opens (its default filter, as
// `treeFilterMode` does not reach the page), gone to without a summary.
async function treeNumbered(sessionId, wanted) {
  const {entries, currentId} = await rpc(EXT + 'tree', {sessionId});
  const {parents, order} = treeShape(entries);
  const shown = entries.map((_, index) => index)
    .filter((index) => treeShows('default', entries[index], entries[index].entryId === currentId))
    .sort((a, b) => order[a] - order[b]);
  const rows = treeLayout(entries, parents, shown).rows;
  const number = /^\+?\d+$/.test(wanted) ? Number(wanted) : 0;
  if (!number) return say(sessionId, 'Error: /tree requires a positive entry number');
  if (number > rows.length) return say(sessionId, `Error: no entry numbered ${number} (/tree lists them)`);
  treeMoved(sessionId, await rpc(EXT + 'navigate_tree', {sessionId, entryId: entries[rows[number - 1].entry].entryId}));
}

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
