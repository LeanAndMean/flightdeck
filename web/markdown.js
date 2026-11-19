'use strict';
// Markdown into nodes made with createElement and textContent, never parsed as HTML. Links
// open only for http, https and mailto and show their target; images are never loaded.

const markdown = (() => {
  const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const QUOTE = /^ {0,3}> ?/;
  const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
  const PUNCTUATION = /[!-/:-@[-`{-~]/;

  function node(tag, className, text) {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text !== undefined) made.textContent = text;
    return made;
  }

  function blank(line) {
    return !line.trim();
  }

  function starts(line) {
    return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line);
  }

  function cells(line) {
    const trimmed = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1');
    const found = [];
    let cell = '';
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
        cell += '|';
        i++;
      } else if (trimmed[i] === '|') {
        found.push(cell.trim());
        cell = '';
      } else cell += trimmed[i];
    }
    found.push(cell.trim());
    return found;
  }

  function blocks(lines, into) {
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let match;
      if (blank(line)) {
        i++;
      } else if ((match = FENCE.exec(line))) {
        const fence = match[1];
        const body = [];
        i++;
        while (i < lines.length && !new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(lines[i])) {
          body.push(lines[i++]);
        }
        const closed = i < lines.length;
        i++;
        // As the full screen's: the fences as ``` and the info after the opening one.
        const info = match[2].trim();
        const pre = node('pre', closed ? '' : 'open');
        const code = node('code', '', body.join('\n'));
        if (info) code.dataset.info = info;
        pre.append(node('span', 'fence', '```' + info), code, node('span', 'fence', '```'));
        into.append(pre);
      } else if ((match = HEADING.exec(line))) {
        const heading = node('h' + match[1].length);
        inline(match[2] || '', heading);
        into.append(heading);
        i++;
      } else if (RULE.test(line)) {
        into.append(node('hr'));
        i++;
      } else if (QUOTE.test(line)) {
        const body = [];
        while (i < lines.length && !blank(lines[i]) && (QUOTE.test(lines[i]) || !starts(lines[i]))) {
          body.push(lines[i++].replace(QUOTE, ''));
        }
        const quote = node('blockquote');
        blocks(body, quote);
        into.append(quote);
      } else if (ITEM.test(line)) {
        i = list(lines, i, into);
      } else if (tableAt(lines, i)) {
        i = table(lines, i, into);
      } else {
        const body = [];
        while (i < lines.length && !blank(lines[i]) && (!body.length || (!starts(lines[i]) && !tableAt(lines, i)))) {
          body.push(lines[i++].trim());
        }
        const paragraph = node('p');
        inline(body.join('\n'), paragraph);
        into.append(paragraph);
      }
    }
  }

  function list(lines, i, into) {
    const first = ITEM.exec(lines[i]);
    const ordered = /\d/.test(first[2]);
    const marker = first[2].slice(-1);
    const made = node(ordered ? 'ol' : 'ul');
    if (ordered && parseInt(first[2], 10) !== 1) made.start = parseInt(first[2], 10);
    let loose = false;
    while (i < lines.length) {
      const match = ITEM.exec(lines[i]);
      if (!match || /\d/.test(match[2]) !== ordered || match[2].slice(-1) !== marker) break;
      const indent = match[1].length + match[2].length + Math.min(Math.max(match[3].length, 1), 4);
      const body = [lines[i].slice(match[0].length)];
      i++;
      while (i < lines.length) {
        const line = lines[i];
        if (blank(line)) {
          let next = i;
          while (next < lines.length && blank(lines[next])) next++;
          if (next < lines.length && /^\s*/.exec(lines[next])[0].length >= indent) {
            loose = true;
            while (i < next) body.push(lines[i++].slice(indent));
            continue;
          }
          if (next < lines.length && ITEM.test(lines[next])) loose = true;
          break;
        }
        const lead = /^\s*/.exec(line)[0].length;
        const indented = lead >= indent;
        // A list under the item, indented less than its text.
        const nested = !indented && lead > match[1].length && ITEM.test(line);
        if (!indented && !nested && starts(line)) break;
        body.push(indented ? line.slice(indent) : nested ? line.slice(lead) : line);
        i++;
      }
      const entry = node('li');
      const task = /^\[([ xX])\][ \t]+/.exec(body[0]);
      if (task) {
        body[0] = body[0].slice(task[0].length);
        entry.className = 'task';
        entry.append(node('span', 'check', task[1] === ' ' ? '\u2610 ' : '\u2611 '));
      }
      blocks(body, entry);
      made.append(entry);
      let next = i;
      while (next < lines.length && blank(lines[next])) next++;
      if (next >= lines.length || !ITEM.test(lines[next])) break;
      i = next;
    }
    if (!loose) made.classList.add('tight');
    into.append(made);
    return i;
  }

  // As the full screen's: a header line starting with `|` and a delimiter row of as many cells.
  function tableAt(lines, i) {
    if (!/^ {0,3}\|/.test(lines[i]) || i + 1 >= lines.length) return false;
    const delimiter = cells(lines[i + 1]);
    return delimiter.length === cells(lines[i]).length && delimiter.every((cell) => /^:?-+:?$/.test(cell));
  }

  // As the full screen's: its columns left-aligned whatever the delimiter row says, its rows going
  // on in every line that starts no other block.
  function table(lines, i, into) {
    const head = cells(lines[i]);
    const made = node('table');
    const row = (values, tag) => {
      const tr = node('tr');
      head.forEach((_, column) => {
        const cell = node(tag);
        inline(values[column] || '', cell);
        tr.append(cell);
      });
      return tr;
    };
    const thead = node('thead');
    thead.append(row(head, 'th'));
    const tbody = node('tbody');
    i += 2;
    while (i < lines.length && !blank(lines[i]) && !starts(lines[i]) && !/^ {4}/.test(lines[i])) tbody.append(row(cells(lines[i++]), 'td'));
    made.append(thead, tbody);
    const wrap = node('div', 'table');
    wrap.append(made);
    into.append(wrap);
    return i;
  }

  function opens(url) {
    return /^(https?:\/\/|mailto:)/i.test(url);
  }

  function link(label, url, into) {
    if (!opens(url)) {
      inline(label, into);
      if (url && url !== label) into.append(node('span', 'target', ' (' + url + ')'));
      return;
    }
    const anchor = node('a');
    anchor.href = url;
    anchor.rel = 'noopener noreferrer nofollow';
    anchor.target = '_blank';
    anchor.title = url;
    inline(label, anchor, true);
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
          return {tags: tags.split(' '), inner: text.slice(i + mark.length, at), end: at + mark.length};
        }
        at += longer ? 2 : 1;
      }
      none.add(mark);
    }
    return null;
  }

  // Within a link's label (`linked`), no other link starts.
  function inline(text, into, linked) {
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
      if (c === '`') {
        const run = /^`+/.exec(text.slice(i))[0];
        let end = text.indexOf(run, i + run.length);
        while (end > 0 && text[end + run.length] === '`') end = text.indexOf(run, end + run.length + 1);
        if (end > 0) {
          let code = text.slice(i + run.length, end).replace(/\n/g, ' ');
          if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
          flush();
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
          if (image) link('image: ' + (label || target.url), target.url, into);
          else link(label, target.url, into);
          i = target.end;
          continue;
        }
      }
      if (c === '<' && !linked) {
        const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(text.slice(i));
        if (auto) {
          flush();
          link(auto[1], auto[1], into);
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
          link(url, url, into);
          i += url.length;
          continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        const found = emphasis(text, i, none);
        if (found) {
          flush();
          let outer = into;
          for (const tag of found.tags) {
            const made = node(tag);
            outer.append(made);
            outer = made;
          }
          inline(found.inner, outer, linked);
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

  function render(text) {
    const made = document.createDocumentFragment();
    blocks(text.replace(/\r\n?/g, '\n').split('\n'), made);
    return made;
  }

  return {render, inline};
})();
