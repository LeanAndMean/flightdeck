'use strict';
// The message box: images, @ mentions, the / list, recalling prompts, drafts, keys, copying, thinking, and the page's start.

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

function askPaths(tab, none) {
  const area = $('prompt'), s = sessions.get(current), word = pathWord();
  if (!s || !s.cwd || !word) {
    paths.list = null;
    if (none) none();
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
    if (!items.length && none) return none();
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

function submitPrompt(follow) {
  followUp = follow;
  try {
    $('prompt-form').requestSubmit();
  } finally {
    followUp = false;
  }
}

$('prompt').onkeydown = (event) => {
  const found = $('commands').hidden ? {items: []} : offered();
  // Ctrl+S and Alt+Enter: during a turn, queued for when the agent would stop, as the full screen's.
  const follow = !event.metaKey && !event.shiftKey && !event.isComposing
    && ((event.key === 'Enter' && event.altKey && !event.ctrlKey) || (event.key.toLowerCase() === 's' && event.ctrlKey && !event.altKey));
  if (follow || (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey
      || (!found.items.length && !event.shiftKey && !touchKeyboard.matches)))) {
    event.preventDefault();
    submitPrompt(follow);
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
        // During a turn, a Tab that completes nothing queues a follow-up, as the full screen's.
        const s = sessions.get(current);
        if (!mention()) askPaths(true, s && s.running && s.watched === null ? () => submitPrompt(true) : null);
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
  if (!all.length) return say(s.id, noLevels(levels), true);
  // During a turn the level waits for its next pause, so presses advance from the last one chosen.
  const at = all.indexOf(s.nextLevel !== undefined ? s.nextLevel : levels.currentValue);
  s.nextLevel = all[at < 0 ? 0 : (at + 1) % all.length];
  if (s.id === current) renderOptions(s);
  if (!s.sendingLevel) sendLevel(s).catch(report);
}

// One level at a time, each request its own fetch, which could reach the agent out of order;
// presses meanwhile send only the newest once the last is answered.
async function sendLevel(s) {
  s.sendingLevel = true;
  try {
    for (let level = s.nextLevel; ; level = s.nextLevel) {
      const result = await set(s, option(s, 'thought_level'), level);
      if (result && result.configOptions) s.configOptions = result.configOptions;
      if (s.nextLevel === level) break;
    }
  } finally {
    s.sendingLevel = false;
    delete s.nextLevel;
    if (s.id === current) renderOptions(s);
  }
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
    for (const node of s.view.querySelectorAll('.tool, .compaction, .shell, .sent, .lifted')) {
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
