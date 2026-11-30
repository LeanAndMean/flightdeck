'use strict';
// Markdown into nodes made with createElement and textContent, never parsed as HTML. Links
// open only for http, https and mailto and show their target; an image shows its description alone.

const markdown = (() => {
  const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/d;
  const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const QUOTE = /^ {0,3}> ?/;
  const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
  const PUNCTUATION = /[!-/:-@[-`{-~]/;

  // The source ranges of the elements a render makes, as pulldown-cmark's offsets give them to
  // Scramjet's copy: each block, emphasis, link and code span.
  let spans = null;

  function span(start, end) {
    if (spans && end > start) spans.push([start, end]);
  }

  // Where each character of `text` stands in the source, from where each of its lines starts.
  function where(lines, ats) {
    const map = [];
    lines.forEach((line, k) => {
      for (let j = 0; j <= line.length; j++) map.push(ats[k] + j);
    });
    map.pop();
    return map;
  }

  function node(tag, className, text) {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text !== undefined) made.textContent = text;
    return made;
  }

  // A code block's lines each in its own element, so that a line too wide wraps under its own
  // indentation, as the full screen's (`Wrap` in Scramjet's `text.rs`). Each keeps its line
  // break, so the block's text is unchanged. `indent` gives a line's later rows' column, or that and
  // the quote borders they start with (`{indent, lead}`).
  function hang(code, indent = (text) => /^ */.exec(text)[0].length) {
    const lines = [node('span', 'line')];
    for (const child of [...code.childNodes]) {
      const parts = child.textContent.split('\n');
      parts.forEach((part, k) => {
        if (k > 0) lines.push(node('span', 'line'));
        const piece = k < parts.length - 1 ? part + '\n' : part;
        if (!piece) return;
        if (child.nodeType === Node.TEXT_NODE) lines.at(-1).append(piece);
        else lines.at(-1).append(Object.assign(child.cloneNode(false), {textContent: piece}));
      });
    }
    if (lines.length > 1 && !lines.at(-1).childNodes.length) lines.pop();
    for (const line of lines) {
      const shape = indent(line.textContent.replace(/\n$/, ''));
      const {indent: spaces, lead = ''} = typeof shape === 'number' ? {indent: shape} : shape;
      if (spaces) line.style.setProperty('--hang', spaces + 'ch');
      // The quote borders a line starts with, drawn again down its later rows as `Wrap` repeats
      // them: CSS cannot repeat the characters themselves.
      const borders = [...lead].flatMap((c, at) => c === '\u2502' ? [at] : []);
      if (borders.length) {
        line.classList.add('bordered');
        line.style.backgroundPosition = borders.map((at) => `calc(${at + 0.5}ch - 0.25px) 1lh`).join(', ');
        line.style.backgroundImage = borders.map(() => 'linear-gradient(currentColor, currentColor)').join(', ');
      }
    }
    code.replaceChildren(...lines);
  }

  function blank(line) {
    return !line.trim();
  }

  function starts(line) {
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);
  }

  // Each cell's text and where each of its characters stands from `at`, the line's start.
  function cells(line, at = 0) {
    let start = line.length - line.trimStart().length;
    let end = line.trimEnd().length;
    if (line[start] === '|' && start < end) start++;
    if (end > start && line[end - 1] === '|' && line[end - 2] !== '\\') end--;
    const found = [];
    let cell = '', map = [];
    const push = () => {
      const lead = cell.length - cell.trimStart().length;
      const kept = cell.trim();
      found.push({text: kept, map: map.slice(lead, lead + kept.length)});
      cell = '';
      map = [];
    };
    for (let i = start; i < end; i++) {
      if (line[i] === '\\' && line[i + 1] === '|') {
        cell += '|';
        map.push(at + i + 1);
        i++;
      } else if (line[i] === '|') {
        push();
      } else {
        cell += line[i];
        map.push(at + i);
      }
    }
    push();
    return found;
  }

  // `ats[k]` is where `lines[k]` starts in the source; `listed` for an item's blocks, which the
  // full screen separates only where the text does.
  function blocks(lines, into, ats, listed = false) {
    const end = (k) => ats[k] + lines[k].length;
    let i = 0;
    let previous = null, gap = false;
    while (i < lines.length) {
      const line = lines[i];
      const first = i;
      let match;
      if (blank(line)) {
        i++;
        gap = true;
        continue;
      }
      if ((match = FENCE.exec(line))) {
        const fence = match[1];
        const body = [];
        i++;
        while (i < lines.length && !new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[i])) {
          body.push(lines[i++]);
        }
        const closed = i < lines.length;
        span(ats[first], end(Math.min(i, lines.length - 1)));
        i++;
        // As the full screen's: the fences as ``` and the info after the opening one.
        const info = match[2].trim();
        const pre = node('pre', closed ? '' : 'open');
        const code = node('code', '', body.join('\n'));
        hang(code);
        if (info) code.dataset.info = info;
        pre.append(node('span', 'fence', '```' + info), code, node('span', 'fence', '```'));
        into.append(pre);
      } else if ((match = HEADING.exec(line))) {
        const heading = node('h' + match[1].length);
        span(ats[i], end(i));
        const text = match[2] || '';
        const at = match[2] ? ats[i] + match.indices[2][0] : ats[i];
        inline(text, heading, false, Array.from(text, (_, j) => at + j));
        into.append(heading);
        i++;
      } else if (RULE.test(line)) {
        into.append(node('hr'));
        i++;
      } else if (QUOTE.test(line)) {
        const body = [], bodyAts = [];
        while (i < lines.length && !blank(lines[i]) && (QUOTE.test(lines[i]) || !starts(lines[i]))) {
          const mark = QUOTE.exec(lines[i]);
          bodyAts.push(ats[i] + (mark ? mark[0].length : 0));
          body.push(lines[i++].replace(QUOTE, ''));
        }
        span(ats[first], end(i - 1));
        const quote = node('blockquote');
        blocks(body, quote, bodyAts);
        into.append(quote);
      } else if (ITEM.test(line)) {
        i = list(lines, i, into, ats);
      } else if (tableAt(lines, i)) {
        i = table(lines, i, into, ats);
      } else {
        const body = [], bodyAts = [];
        while (i < lines.length && !blank(lines[i]) && (!body.length || (!starts(lines[i]) && !tableAt(lines, i)))) {
          const lead = lines[i].length - lines[i].trimStart().length;
          bodyAts.push(ats[i] + lead);
          body.push(lines[i++].trim());
        }
        const paragraph = node('p');
        const map = where(body, bodyAts);
        span(map[0], map[map.length - 1] + 1);
        inline(body.join('\n'), paragraph, false, map);
        into.append(paragraph);
      }
      const made = into.lastElementChild;
      if (previous && !gap && (listed || !separated(previous, made.localName))) made.classList.add('joined');
      previous = made.localName;
      gap = false;
    }
  }

  // As the full screen's, which shows no blank line the text did not write after a list, or
  // between a paragraph and a list.
  function separated(previous, next) {
    const list = (kind) => kind === 'ul' || kind === 'ol';
    return !list(previous) && !(previous === 'p' && list(next));
  }

  function list(lines, i, into, ats) {
    const first = ITEM.exec(lines[i]);
    const ordered = /\d/.test(first[2]);
    const marker = first[2].slice(-1);
    const made = node(ordered ? 'ol' : 'ul');
    let number = parseInt(first[2], 10);
    if (ordered && number !== 1) made.start = number;
    const listSpan = spans && spans.push([ats[i], ats[i]]) - 1;
    // As the full screen's, a blank line before an item shows only after two or more.
    let spaced = false;
    const same = (line) => {
      const match = ITEM.exec(line);
      return match && /\d/.test(match[2]) === ordered && match[2].slice(-1) === marker;
    };
    while (i < lines.length) {
      const match = ITEM.exec(lines[i]);
      if (!same(lines[i])) break;
      const indent = match[1].length + match[2].length + Math.min(Math.max(match[3].length, 1), 4);
      const body = [lines[i].slice(match[0].length)];
      const bodyAts = [ats[i] + match[0].length];
      const start = ats[i];
      const add = (k, from) => {
        from = Math.min(from, lines[k].length);
        body.push(lines[k].slice(from));
        bodyAts.push(ats[k] + from);
      };
      i++;
      while (i < lines.length) {
        const line = lines[i];
        if (blank(line)) {
          let next = i;
          while (next < lines.length && blank(lines[next])) next++;
          if (next < lines.length && /^\s*/.exec(lines[next])[0].length >= indent) {
            while (i < next) add(i++, indent);
            continue;
          }
          break;
        }
        const lead = /^\s*/.exec(line)[0].length;
        const indented = lead >= indent;
        // A list under the item, indented less than its text.
        const nested = !indented && lead > match[1].length && ITEM.test(line);
        if (!indented && !nested && starts(line)) break;
        add(i++, indented ? indent : nested ? lead : 0);
      }
      const last = body.length - 1;
      const itemEnd = bodyAts[last] + body[last].length;
      span(start, itemEnd);
      if (spans) spans[listSpan][1] = itemEnd;
      const entry = node('li', spaced ? 'spaced' : '');
      // As the full screen's, an item's text after its number, so a wider number moves it in.
      const digits = ordered ? String(number++).length : 1;
      if (digits > 1) entry.style.setProperty('--wider', digits - 1 + 'ch');
      const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
      if (task) {
        body[0] = body[0].slice(task[0].length);
        bodyAts[0] += task[0].length;
        entry.className = task[1] === ' ' ? 'task' : 'task done';
      }
      blocks(body, entry, bodyAts, true);
      made.append(entry);
      let next = i;
      while (next < lines.length && blank(lines[next])) next++;
      if (next >= lines.length || !same(lines[next])) break;
      spaced = next - i > 1;
      i = next;
    }
    into.append(made);
    return i;
  }

  // As the full screen's: a header line starting with `|` and a delimiter row of as many cells.
  function tableAt(lines, i) {
    if (!/^ {0,3}\|/.test(lines[i]) || i + 1 >= lines.length) return false;
    const delimiter = cells(lines[i + 1]);
    return delimiter.length === cells(lines[i]).length && delimiter.every((cell) => /^:?-+:?$/.test(cell.text));
  }

  // As the full screen's: its columns left-aligned whatever the delimiter row says, its rows going
  // on in every line that starts no other block.
  function table(lines, i, into, ats) {
    const first = i;
    const head = cells(lines[i], ats[i]);
    const made = node('table');
    const row = (k, values, tag) => {
      span(ats[k], ats[k] + lines[k].length);
      const tr = node('tr');
      head.forEach((_, column) => {
        const cell = node(tag);
        const value = values[column] || {text: '', map: []};
        if (value.map.length) span(value.map[0], value.map[value.map.length - 1] + 1);
        inline(value.text, cell, false, value.map);
        tr.append(cell);
      });
      return tr;
    };
    const tableSpan = spans && spans.push([ats[i], ats[i]]) - 1;
    const thead = node('thead');
    thead.append(row(i, head, 'th'));
    const tbody = node('tbody');
    i += 2;
    while (i < lines.length && !blank(lines[i]) && !starts(lines[i]) && !/^ {4}/.test(lines[i])) {
      tbody.append(row(i, cells(lines[i], ats[i]), 'td'));
      i++;
    }
    if (spans) spans[tableSpan][1] = ats[i - 1] + lines[i - 1].length;
    made.append(thead, tbody);
    const words = [...thead.firstChild.children].map((_, column) => Math.max(1, ...[thead, tbody].flatMap((part) =>
      [...part.children].flatMap((tr) => tr.children[column].textContent.split(/\s+/).map((word) => Math.min(30, [...word].length))))));
    made.style.setProperty('--columns', words.length);
    made.style.setProperty('--words', words.reduce((sum, word) => sum + word, 0));
    words.forEach((word, column) => thead.firstChild.children[column].style.setProperty('--word', word));
    const wrap = node('div', 'table');
    wrap.append(made);
    into.append(wrap);
    return i;
  }

  function opens(url) {
    return /^(https?:\/\/|mailto:)/i.test(url);
  }

  function link(label, url, into, map) {
    if (!opens(url)) {
      inline(label, into, false, map);
      if (url && url !== label) into.append(node('span', 'target', ' (' + url + ')'));
      return;
    }
    const anchor = node('a');
    anchor.href = url;
    anchor.rel = 'noopener noreferrer nofollow';
    anchor.target = '_blank';
    anchor.title = url;
    inline(label, anchor, true, map);
    into.append(anchor);
    const shown = url.replace(/^mailto:/i, '');
    if (anchor.textContent !== shown && anchor.textContent !== url) into.append(node('span', 'target', ' (' + url + ')'));
  }

  // The closing `]` of a link's label, nested brackets counted.
  function closing(text, from) {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '`') {
        const run = /^`+/.exec(text.slice(i))[0];
        const end = text.indexOf(run, i + run.length);
        if (end > 0) i = end + run.length - 1;
      } else if (text[i] === '[') depth++;
      else if (text[i] === ']' && depth-- === 0) return i;
    }
    return -1;
  }

  // A link's `(url "title")` at `from`: the url and where it ends.
  function destination(text, from) {
    const match = /^\(\s*(<[^<>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+("[^"]*"|'[^']*'))?\s*\)/.exec(text.slice(from));
    if (!match) return null;
    return {url: match[1].replace(/^<(.*)>$/, '$1'), end: from + match[0].length};
  }

  const MARKS = [['***', 'strong em'], ['___', 'strong em'], ['**', 'strong'], ['__', 'strong'], ['~~', 'del'], ['*', 'em'], ['_', 'em']];

  // Whether a closer counts does not depend on its opener, so a mark with none left past one
  // opener (in `none`) has none past the later ones.
  function emphasis(text, i, none) {
    for (const [mark, tags] of MARKS) {
      if (!text.startsWith(mark, i) || none.has(mark)) continue;
      const after = text[i + mark.length];
      if (!after || /\s/.test(after)) continue;
      if (mark[0] === '_' && i > 0 && /\w/.test(text[i - 1])) continue;
      let at = i + mark.length + 1;
      while ((at = text.indexOf(mark, at)) > 0) {
        const before = text[at - 1];
        const next = text[at + mark.length];
        const longer = next === mark[0] && mark.length < 3;
        if (!/\s/.test(before) && !longer && !(mark[0] === '_' && next && /\w/.test(next))) {
          return {tags: tags.split(' '), inner: text.slice(i + mark.length, at), start: i + mark.length, end: at + mark.length};
        }
        at += longer ? 2 : 1;
      }
      none.add(mark);
    }
    return null;
  }

  // Within a link's label (`linked`), no other link starts. `map` says where each character of
  // `text` stands in the source, for the spans of a render.
  function inline(text, into, linked, map) {
    const mark = (from, to) => {
      if (map) span(map[from], map[to - 1] + 1);
    };
    const part = (from, to) => map && map.slice(from, to);
    let plain = '';
    const none = new Set();
    // Where the next `](` is: a `[` with none after it starts no link.
    let labelled = -2;
    const labels = (from) => {
      if (labelled !== -1 && labelled < from) labelled = text.indexOf('](', from);
      return labelled >= 0;
    };
    const flush = () => {
      if (plain) into.append(plain);
      plain = '';
    };
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '\\' && PUNCTUATION.test(text[i + 1] || '')) {
        plain += text[i + 1];
        i += 2;
        continue;
      }
      // CommonMark's hard line break: a paragraph's lines are kept apart anyway.
      if (c === '\\' && text[i + 1] === '\n') {
        i++;
        continue;
      }
      if (c === '`') {
        const run = /^`+/.exec(text.slice(i))[0];
        let end = text.indexOf(run, i + run.length);
        while (end > 0 && text[end + run.length] === '`') end = text.indexOf(run, end + run.length + 1);
        if (end > 0) {
          let code = text.slice(i + run.length, end).replace(/\n/g, ' ');
          if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
          flush();
          mark(i, end + run.length);
          into.append(node('code', '', code));
          i = end + run.length;
        } else {
          plain += run;
          i += run.length;
        }
        continue;
      }
      if (!linked && (c === '[' || (c === '!' && text[i + 1] === '[')) && labels(i)) {
        const image = c === '!';
        const end = closing(text, i + (image ? 2 : 1));
        const target = end > 0 && text[end + 1] === '(' ? destination(text, end + 1) : null;
        if (target) {
          const label = text.slice(i + (image ? 2 : 1), end);
          flush();
          mark(i, target.end);
          if (image) inline(label, into, true, part(i + 2, end));
          else link(label, target.url, into, part(i + 1, end));
          i = target.end;
          continue;
        }
      }
      if (c === '<' && !linked) {
        const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(text.slice(i));
        if (auto) {
          flush();
          mark(i, i + auto[0].length);
          link(auto[1], auto[1], into, part(i + 1, i + 1 + auto[1].length));
          i += auto[0].length;
          continue;
        }
      }
      if (!linked && (c === 'h' || c === 'H') && (i === 0 || /[\s(*_~]/.test(text[i - 1]))) {
        const bare = /^https?:\/\/[^\s<]+/i.exec(text.slice(i));
        if (bare) {
          let url = bare[0].replace(/[.,:;!?'"*_~]+$/, '');
          while (url.endsWith(')') && (url.match(/\)/g) || []).length > (url.match(/\(/g) || []).length) url = url.slice(0, -1);
          flush();
          link(url, url, into, part(i, i + url.length));
          i += url.length;
          continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        const found = emphasis(text, i, none);
        if (found) {
          flush();
          mark(i, found.end);
          let outer = into;
          for (const tag of found.tags) {
            const made = node(tag);
            outer.append(made);
            outer = made;
          }
          inline(found.inner, outer, linked, part(found.start, found.start + found.inner.length));
          i = found.end;
          continue;
        }
        const run = new RegExp('^\\' + c + '+').exec(text.slice(i))[0];
        plain += run;
        i += run.length;
        continue;
      }
      plain += c;
      i++;
    }
    flush();
  }

  function source(text) {
    return text.replace(/\r\n?/g, '\n');
  }

  // The nodes `text` renders to; their `spans` the source ranges of its elements.
  function render(text) {
    const made = document.createDocumentFragment();
    const lines = source(text).split('\n');
    const ats = [];
    lines.reduce((at, line) => ats.push(at) && at + line.length + 1, 0);
    spans = [];
    try {
      blocks(lines, made, ats);
      made.spans = spans;
    } finally {
      spans = null;
    }
    return made;
  }

  // Scramjet's copy of a selection in a reply (`source.rs`): the shown text aligned with the
  // source character by character, the source between the selection's ends taken, and widened
  // to each element (of `spans`) whose shown characters the selection holds whole.
  const EDITS = 2048;

  function copied(text, spans, shown, from, to) {
    text = source(text);
    const kept = [];
    for (let at = 0; at < shown.length; at++) if (!drawn(shown[at])) kept.push(at);
    const pairs = align(kept.map((at) => shown[at]), text, EDITS);
    if (!pairs) return null;
    const first = pairs.findIndex(([at]) => kept[at] >= from);
    const last = pairs.findLastIndex(([at]) => kept[at] < to);
    if (first < 0 || last < 0 || first > last) return null;
    const start = pairs[first][1], end = pairs[last][1] + 1;
    const matched = pairs.map(([, at]) => at).filter((at) => !/\s/.test(text[at]));
    const [wideStart, wideEnd] = widened(spans, matched, start, end);
    // What the widening took in around the selection keeps no spaces at its ends.
    return text.slice(wideStart, start).trimStart() + text.slice(start, end) + text.slice(end, wideEnd).trimEnd();
  }

  function drawn(c) {
    return c >= '\u2500' && c <= '\u257f';
  }

  // The first of the sorted `list` at or past `value`.
  function partition(list, value) {
    let low = 0, high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle] < value) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function widened(spans, matched, start, end) {
    for (;;) {
      const before = [start, end];
      for (const [from, to] of spans) {
        const inside = [partition(matched, from), partition(matched, to)];
        if (inside[0] === inside[1]) continue;
        if (start <= matched[inside[0]] && matched[inside[1] - 1] < end) {
          start = Math.min(start, from);
          end = Math.max(end, to);
        }
      }
      if (start === before[0] && end === before[1]) return [start, end];
    }
  }

  // The positions of `a` and `b` a shortest edit script between them keeps, in order; null past
  // `limit` edits.
  function align(a, b, limit) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
    const aEnd = a.length - suffix, bEnd = b.length - suffix;
    const middle = myers(a.slice(prefix, aEnd), b.slice(prefix, bEnd), limit);
    if (!middle) return null;
    const pairs = [];
    for (let at = 0; at < prefix; at++) pairs.push([at, at]);
    for (const [x, y] of middle) pairs.push([x + prefix, y + prefix]);
    for (let at = 0; at < suffix; at++) pairs.push([aEnd + at, bEnd + at]);
    return pairs;
  }

  // Myers' O(ND) difference: the furthest reach of each diagonal, kept for each count of edits
  // to trace the path back.
  function myers(a, b, limit) {
    const n = a.length, m = b.length;
    const snake = (x, k) => {
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      return x;
    };
    const offset = limit + 1;
    const reach = new Int32Array(2 * limit + 3);
    const trace = [];
    for (let d = 0; d <= limit; d++) {
      let done = false;
      for (let k = -d; k <= d; k += 2) {
        const down = k === -d || (k !== d && reach[offset + k - 1] < reach[offset + k + 1]);
        const x = snake(down ? reach[offset + k + 1] : reach[offset + k - 1] + 1, k);
        reach[offset + k] = x;
        if (x >= n && x - k >= m) {
          done = true;
          break;
        }
      }
      trace.push(reach.slice(offset - d, offset + d + 1));
      if (done) return back(trace, a, b);
    }
    return null;
  }

  function back(trace, a, b) {
    const pairs = [];
    let x = a.length, y = b.length;
    for (let d = trace.length - 1; d >= 1; d--) {
      const at = (k) => trace[d - 1][k + d - 1];
      const k = x - y;
      const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
      const previous = down ? k + 1 : k - 1;
      const fromX = at(previous), fromY = fromX - previous;
      const [startX, startY] = down ? [fromX, fromY + 1] : [fromX + 1, fromY];
      while (x > startX && y > startY) {
        x--;
        y--;
        pairs.push([x, y]);
      }
      x = fromX;
      y = fromY;
    }
    while (x > 0 && y > 0) {
      x--;
      y--;
      pairs.push([x, y]);
    }
    return pairs.reverse();
  }

  return {render, copied, hang};
})();
