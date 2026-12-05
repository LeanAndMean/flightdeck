'use strict';
// A tool call's view: its heading, output, file, diff and publication views and its subagents; code colors and Copy buttons.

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
  if (u.title) node.titled = u.title;
  // `scramjet acp` titles a call with no summary by its tool's name, which the heading shows already.
  if (u.title && !node.dataset.tool) titleView(name, toolName.textContent, u.title === toolName.textContent ? '' : u.title);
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
    // As the full screen's, the heading names the agent or `parallel` or `chain`, and how far they got at its right.
    if (!node.dataset.tool) node.dataset.tool = toolName.textContent;
    const [title, right] = subagentHeading(delegated, node.titled);
    toolName.textContent = title;
    node.firstChild.style.setProperty('--name', [...title].length + 'ch');
    name.replaceChildren();
    restView(node.firstChild.querySelector('.rest'), '');
    node.right = right;
    tookView(node);
    subagents(node, children, delegated, at);
    children.hidden = false;
    output.hidden = true;
  } else if (Array.isArray(u.content) && children.hidden) {
    showOutput(node, output, u.content);
  }
}

// The full screen's time at a shell or subagent call's heading's right, from a second on: whole
// seconds while it runs, tenths once done; after a subagent call's own `right`.
function tookView(node) {
  const took = node.firstChild.querySelector('.took');
  const tool = node.dataset.tool || node.firstChild.firstChild.textContent;
  const running = node.classList.contains('in_progress') && node.took === undefined;
  const ms = !['bash', 'powershell', 'cmd', 'subagent'].includes(tool) || node.started === undefined ? undefined
    : running ? Date.now() - node.started : node.took;
  const time = ms === undefined || ms < 1000 ? '' : running ? Math.floor(ms / 1000) + 's' : (ms / 1000).toFixed(1) + 's';
  took.textContent = [node.right, time].filter((part) => part).join(' \u00b7 ');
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
const CHILD_STATES = {waiting: ['\u00b7', 'waiting'], running: ['\u25cb', 'running'], done: ['\u2713', 'done'],
  failed: ['\u2717', 'failed'], unknown: ['\u00b7', 'unknown']};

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
  card.insertBefore(shown, card.querySelector(':scope > .approval, :scope > pre.output'));
  later(shown);
  return true;
}

// As the full screen's, an approval's call says `Waiting for approval` while it asks, then how it
// was answered (`said`), muted above its output; nothing for a denial, which its result says.
function approvalView(request, said) {
  const call = request.method === 'session/request_permission' && request.params.toolCall;
  const s = call && sessions.get(request.params.sessionId);
  const card = s && s.items.get('c' + call.toolCallId);
  if (!card || (said === 'Waiting for approval' && card.matches('.completed, .failed'))) return;
  let row = card.querySelector(':scope > .approval');
  if (!said) return row && row.remove();
  if (!row) {
    row = el('div', 'approval');
    card.insertBefore(row, card.querySelector(':scope > pre.output'));
  }
  row.textContent = said;
}

// The words for the option `optionId` of the approval `request`, once chosen.
function approvalSaid(request, optionId) {
  const option = ((request.params || {}).options || []).find((option) => option.optionId === optionId);
  return !option ? '' : option.kind === 'allow_once' ? 'Allowed' : option.kind === 'allow_always' ? 'Allowed all until exit' : '';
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

// A subagent call's children as the full screen's `children.rs` draws them: one child's task,
// latest calls, reply and usage; several each under an inset rule of its own; whole after Ctrl+O.
const CHILD_CALLS = 5, CHILD_CALLS_AMONG = 3, CHILD_TASK_LINES = 3, CHILD_REPLY_LINES = 6;

// The call's heading as `children::heading`: the agent's name with its model and effort, or
// `parallel` or `chain` and how far they got (a chain's steps counted from its title's first line).
function subagentHeading(children, title) {
  const runs = children.runs;
  const ended = runs.filter((run) => !['running', 'waiting'].includes(childStatus(run))).length;
  const started = runs.filter((run) => childStatus(run) !== 'waiting').length;
  if (children.mode === 'single' && runs.length === 1) return [runs[0].agent, childModel(runs[0])];
  if (children.mode === 'chain') {
    const counted = /^chain \((\d+)[ )]/.exec(title || '');
    const total = Math.max(counted ? Number(counted[1]) : runs.length, runs.length);
    const failed = runs.findIndex((run) => childStatus(run) === 'failed');
    return ['chain', failed >= 0 ? 'stopped at step ' + (failed + 1) + ' of ' + total
      : ended === runs.length && runs.length === total ? total + ' steps' : 'step ' + Math.max(started, 1) + ' of ' + total];
  }
  return ['parallel', ended === runs.length ? runs.length + ' tasks' : ended + ' of ' + runs.length + ' done'];
}

function childStatus(run) {
  if (run.state && typeof run.state === 'object' && run.state.failed) return 'failed';
  return {waiting: 'waiting', done: 'done'}[run.state] || 'running';
}

function childModel(run) {
  return [run.model, run.effort].filter((part) => part).join(' \u00b7 ');
}

// `terminal::elapsed`, a running time a second at a time, and `took`, an ended one's.
function childElapsed(seconds) {
  return seconds < 1 ? '' : seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}

function childTook(seconds) {
  if (seconds < 60) return seconds.toFixed(1) + 's';
  const whole = Math.round(seconds);
  return Math.floor(whole / 60) + 'm ' + whole % 60 + 's';
}

// Scramjet sends no running child's or call's start: the page times each from when it first sees
// it run (`at`, live only).
function childTimes(node, children, at) {
  const times = node.childTimes || (node.childTimes = new Map());
  if (typeof at !== 'number') return times;
  children.runs.forEach((run, index) => {
    if (childStatus(run) !== 'running') return;
    if (!times.has(index)) times.set(index, at);
    (run.items || []).forEach((item, n) => {
      if (item.call && item.call.failed === undefined && !times.has(index + ':' + n)) times.set(index + ':' + n, at);
    });
  });
  return times;
}

function subagents(node, list, children, at) {
  const times = childTimes(node, children, at);
  node.redraw = () => subagents(node, list, children);
  // Redrawn at a new width, where a task's rows wrap.
  node.hangs = true;
  if (!node.measured) {
    node.measured = true;
    outputColumns.observe(node.firstChild);
  }
  const ended = /\b(completed|failed)\b/.test(node.className);
  const full = !!(node.dataset.whole || wholeOutput);
  const seconds = (start) => start === undefined ? 0 : Math.floor((Date.now() - start) / 1000);
  const replies = [];
  const showAll = (text) => {
    const note = el('button', 'link more', text);
    note.type = 'button';
    note.title = 'Ctrl+O shows every output whole';
    note.onclick = () => {
      node.dataset.whole = '1';
      node.redraw();
    };
    return note;
  };
  const glyph = (state) => {
    const mark = el('span', 'state ' + state);
    markState(mark, CHILD_STATES[state]);
    return mark;
  };
  // The rows at `width` columns, as `Rows` adds them.
  const rowsAt = (width) => {
    const rows = [];
    const blank = () => {
      if (rows.length && !rows.at(-1).classList.contains('blank')) rows.push(el('div', 'blank'));
    };
    const clipped = (cls, text) => rows.push(el('div', ('clip ' + cls).trim(), text));
    const more = (count) => {
      const line = el('div', 'muted');
      line.append(showAll('\u2026 (' + count + ' more ' + (count === 1 ? 'line' : 'lines') + ', show all)'));
      rows.push(line);
    };
    // Each line, wrapping where it will; while results are cut, at most `limit` rows as `Wrap` lays them out.
    const text = (cls, value, limit) => {
      if (!value.trim()) return;
      const lines = value.trimEnd().split('\n');
      if (limit && !full) {
        const wrapped = lines.map((line) => wrapRows(line, width));
        if (wrapped.flat().length > limit) {
          let shown = 0;
          for (const [index, line] of wrapped.entries()) {
            for (const row of line) {
              if (shown === limit) return more(lines.length - index);
              rows.push(el('div', cls, row));
              shown += 1;
            }
          }
        }
      }
      for (const line of lines) rows.push(el('div', cls, line));
    };
    const call = (run, item, start) => {
      const state = item.failed === false ? 'done' : item.failed === true ? 'failed'
        : childStatus(run) === 'running' ? 'running' : 'unknown';
      const row = el('div', 'call');
      const what = el('span', 'clip');
      const first = (item.summary || '').split('\n')[0];
      what.append('  ', glyph(state), ' ', el('span', 'tool-name', item.name), first ? ' ' + first : '');
      row.append(what);
      const time = childStatus(run) === 'running' && childElapsed(seconds(start));
      if (time) row.append(el('span', 'muted', '  ' + time));
      rows.push(row);
    };
    // Under its heading: the task, how it failed, the latest `latest` calls, the reply and the
    // usage; `among` several, no row between the task and the calls.
    const body = (run, latest, among, index) => {
      const status = childStatus(run);
      const going = status === 'running' || status === 'waiting';
      const task = run.task || '';
      if (going && !full) clipped('', task.trim().split('\n')[0]);
      else text('', task, CHILD_TASK_LINES);
      const failure = status === 'failed' ? String(run.state.failed.message || '').trim() : null;
      if (failure !== null) text('error', full ? failure : providerReadable(failure));
      if ((run.warnings || []).length) text('warning', ['Agent invocation warnings:', ...run.warnings.map((w) => '- ' + w)].join('\n'));
      const items = run.items || [];
      const replyAt = items.map((item) => typeof item.text === 'string').lastIndexOf(true);
      const reply = replyAt >= 0 && items[replyAt].text.trim() !== failure && !(going && !full) ? items[replyAt].text : null;
      const calls = items.map((item, n) => [item, n])
        .filter(([item, n]) => item.call || full && typeof item.text === 'string' && n !== replyAt);
      const before = failure !== null && (reply !== null || calls.length > 0);
      if (before) {
        blank();
        clipped('muted', 'Before it failed:');
      }
      if (calls.length) {
        if (!before && !among) blank();
        const skipped = full ? 0 : Math.max(0, calls.length - latest);
        if (skipped) {
          const line = el('div', 'clip muted');
          line.append('  ', showAll('\u2026 ' + skipped + ' earlier ' + (skipped === 1 ? 'call' : 'calls') + ', show all'));
          rows.push(line);
        }
        for (const [item, n] of calls.slice(skipped)) {
          if (item.call) call(run, item.call, times.get(index + ':' + n));
          else text('muted', item.text);
        }
      }
      if (reply !== null) {
        if (!before || calls.length) blank();
        const md = el('div', 'md');
        md.append(markdown.render(reply.trimEnd()));
        colorBlocks(md);
        rows.push(md);
        replies.push(md);
      } else if (failure === null && status === 'done') {
        blank();
        clipped('muted', 'No reply');
      }
      if (run.worktree) {
        blank();
        text('warning', run.worktree);
      }
      text('muted', childUsage(run.usage));
    };
    // A child's heading among several: a rule inset a column, how it went, a chain step's number
    // and its name, then at the right its model, effort and time, or that it waits.
    const heading = (run, step, index) => {
      const status = childStatus(run);
      const time = status === 'waiting' ? (ended ? 'not run' : 'waiting')
        : typeof run.seconds === 'number' ? (run.seconds >= 1 ? childTook(run.seconds) : '')
          : status === 'running' ? childElapsed(seconds(times.get(index))) : '';
      const right = [childModel(run), time].filter((part) => part).join(' \u00b7 ');
      const row = el('div', 'child-head');
      row.append(el('span', 'muted', '\u2500'), glyph(status), el('span', 'subagent', (step ? step + '. ' : '') + run.agent),
        el('span', 'fill'), ...(right ? [el('span', 'muted right', right)] : []));
      rows.push(row);
    };
    return {rows, blank, text, body, heading};
  };
  const columns = node.columns || Infinity;
  const runs = children.runs;
  const shown = rowsAt(columns);
  if (runs.length === 1 && children.mode === 'single') shown.body(runs[0], CHILD_CALLS, false, 0);
  else if (runs.length) {
    const total = {turns: 0, input_tokens: 0, cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 0, cost: 0};
    runs.forEach((run, index) => {
      const used = run.usage || {};
      for (const key of ['turns', 'input_tokens', 'cached_input_tokens', 'cache_write_tokens', 'output_tokens']) total[key] += used[key] || 0;
      if (typeof total.cost === 'number' && typeof used.cost === 'number') total.cost += used.cost;
      else if (used.turns) total.cost = null;
      shown.blank();
      shown.heading(run, children.mode === 'chain' ? index + 1 : 0, index);
      const inner = rowsAt(Math.max(10, columns - 2));
      inner.body(run, CHILD_CALLS_AMONG, true, index);
      const inset = el('div', 'inset');
      inset.append(...inner.rows);
      shown.rows.push(inset);
    });
    if (childUsage(total) && runs.length > 1) {
      shown.blank();
      shown.text('muted', 'Total: ' + childUsage(total));
    }
  }
  list.replaceChildren(...shown.rows);
  for (const md of replies) childReply(md, full, showAll);
  node.ticks = !ended && times.size > 0 && runs.some((run) => childStatus(run) === 'running');
}

// A child's reply rendered as a reply is, its first rows while results are cut, counted from the
// drawn height (every block's margin a row).
function childReply(md, full, showAll) {
  const row = parseFloat(getComputedStyle(md).lineHeight);
  const rows = Math.round(md.scrollHeight / row);
  if (full || !(rows > CHILD_REPLY_LINES)) return;
  md.classList.add('cut');
  md.style.maxHeight = CHILD_REPLY_LINES * row + 'px';
  const line = el('div', 'muted');
  const count = rows - CHILD_REPLY_LINES;
  line.append(showAll('\u2026 (' + count + ' more ' + (count === 1 ? 'line' : 'lines') + ', show all)'));
  md.after(line);
}

// As Scramjet's `usage_line`: in words, turns, input neither read from the cache nor written to
// it, output, cache reads and writes, and a known cost.
function childUsage(used) {
  used = used || {};
  const count = (n) => n < 1000 ? String(n) : n < 1e4 ? (n / 1e3).toFixed(1) + 'k'
    : n < 1e6 ? Math.round(n / 1e3) + 'k' : (n / 1e6).toFixed(1) + 'M';
  const parts = [];
  if (used.turns > 0) parts.push(used.turns + ' turn' + (used.turns > 1 ? 's' : ''));
  const uncached = Math.max(0, (used.input_tokens || 0) - (used.cached_input_tokens || 0) - (used.cache_write_tokens || 0));
  if (uncached > 0) parts.push(count(uncached) + ' in');
  if (used.output_tokens > 0) parts.push(count(used.output_tokens) + ' out');
  if (used.cached_input_tokens > 0) parts.push(count(used.cached_input_tokens) + ' cached');
  if (used.cache_write_tokens > 0) parts.push(count(used.cache_write_tokens) + ' written to cache');
  if (typeof used.cost === 'number' && used.cost > 0) parts.push('$' + used.cost.toFixed(4));
  return parts.join(' \u00b7 ');
}

// As `provider_error::readable`: each provider's standard error body after an `HTTP <status> …: `
// as its message, its type (and code or status) after it, and what else it held still as JSON.
function providerReadable(text) {
  let shown = '';
  let rest = text;
  for (let at = rest.indexOf(': {'); at >= 0; at = rest.indexOf(': {')) {
    shown += rest.slice(0, at + 2);
    const body = rest.slice(at + 2);
    const end = jsonEnd(body);
    const status = /HTTP (\d{3})(?!\d)(?![\s\S]*HTTP )/.exec(shown);
    let value;
    try {
      value = end > 0 ? JSON.parse(body.slice(0, end)) : undefined;
    } catch {
      value = undefined;
    }
    const said = status && value !== undefined ? liftedError(value, Number(status[1])) : null;
    if (said === null) {
      shown += '{';
      rest = body.slice(1);
    } else {
      shown += said;
      rest = body.slice(end);
    }
  }
  return shown + rest;
}

// Where the JSON object `text` starts with ends, or -1.
function jsonEnd(text) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function liftedError(body, status) {
  const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(body) || !isObject(body.error)) return null;
  body = {...body};
  const error = {...body.error};
  delete body.error;
  if (typeof error.message !== 'string' || !error.message.trim()) return null;
  const message = error.message;
  delete error.message;
  if (body.type === 'error') delete body.type;
  const kinds = [];
  for (const key of ['type', 'code', 'status']) {
    const kind = error[key];
    if (typeof kind === 'string' && kind.trim()) {
      if (!kinds.includes(kind)) kinds.push(kind);
      delete error[key];
    } else if (typeof kind === 'number' && kind === status) {
      delete error[key];
    }
  }
  const unset = (map) => {
    for (const key of Object.keys(map)) if (map[key] === null) delete map[key];
  };
  unset(error);
  if (Object.keys(error).length) body.error = error;
  unset(body);
  let said = message.trim();
  if (kinds.length) said += ' (' + kinds.join(', ') + ')';
  if (Object.keys(body).length) said += ' ' + JSON.stringify(body);
  return said;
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
