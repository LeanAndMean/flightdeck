'use strict';
// A session's conversation: its banner, the events applied to its view, its messages and queued prompts, and following its end.

// A context file as the full screen's banner names it: relative to the project when in it, else
// with `~` for the home directory.
function contextName(path, cwd) {
  const under = (root) => {
    if (!root) return null;
    const trimmed = root.replace(/[\\/]+$/, '');
    if (!path.startsWith(trimmed) || !/^[\\/]/.test(path.slice(trimmed.length))) return null;
    return path.slice(trimmed.length + 1);
  };
  const inProject = under(cwd);
  if (inProject) return inProject;
  const inHome = under(homeDir);
  return inHome === null ? path : '~' + path.slice(homeDir.replace(/[\\/]+$/, '').length);
}

// A path as the full screen's `shortened` shows it: `~` for the home directory.
function homeShortened(path) {
  const home = homeDir && homeDir.replace(/[\\/]+$/, '');
  return home && path.startsWith(home) && /^([\\/]|$)/.test(path.slice(home.length)) ? '~' + path.slice(home.length) : path;
}

// The model as the session's banner says it when it opens (`interactive.rs`'s `model_line`).
function openingModel(s) {
  const models = option(s, 'model');
  if (!models) return null;
  const levels = option(s, 'thought_level');
  const level = levels && choices(levels).length > 1 && levels.currentValue !== 'default' ? levels.currentValue : null;
  return modelText(models) + (level ? ' \u00B7 thinking ' + (level === 'none' ? 'off' : level) : '');
}

// A flowing list, as the full screen's banner breaks one between its names.
function flowList(names, separator) {
  const flow = el('div');
  flow.style.setProperty('--sep', separator.length + 'ch');
  names.forEach((name, i) => {
    const item = el('span', 'listed');
    if (i) item.append(el('span', 'separator', separator));
    item.append(name);
    flow.append(item);
  });
  return flow;
}

// Scramjet's logo (`banner.rs`'s `LOGO`), its red "RS" past the `t`'s foot on the last row.
const LOGO = [
  '                                        \u2584',
  ' \u2584\u2584\u2584\u2584\u2584\u2584  \u2584\u2584\u2584\u2584\u2584\u2596 \u2597\u2584\u2584\u2584\u2596\u2597\u2584\u2584\u2584\u2584\u2584\u2596  \u2584\u2584\u2584\u2584\u2584\u2584\u2584\u2596  \u2584  \u2584\u2584\u2584\u2584\u2584  \u2588\u2584\u2584\u2584\u2584\u2596',
  '\u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u2590\u258c      \u2588     \u2584\u2584\u2584\u2584\u2584\u2588 \u2590\u258c  \u2588   \u2588  \u2588 \u2590\u2599\u2584\u2584\u2584\u259f\u258c \u2588',
  '\u2584\u2584\u2584\u2584\u2584\u2584\u259b \u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u2588    \u259d\u2599\u2584\u2584\u2584\u2584\u259b \u2590\u258c  \u2588   \u2588  \u2588 \u259d\u2599\u2584\u2584\u2584\u2584\u2596 \u259c\u2584\u2584\u2584\u2596',
  '                                    \u2584\u2584\u2584\u2584\u259b',
];

// The full screen's banner as the user's `banner` setting picks it (`banner.rs`), `header` when
// not told, as Scramjet's settings default it: `plain`'s two lines; `header`'s name and version,
// keys, context files, command sets, Claude Code's commands and skills; `card`'s box of the model,
// project, context files and what was loaded (but the agents, which `scramjet acp` does not count);
// `logo`'s logo with the version, model and project beside it, under it below 90 columns, the name
// alone for it below 57. The keys are the page's own. A watched session's context files are not told.
// `header`'s trail under its name and version (`style.rs`'s `trail_table`): a `━` per column of
// them, each a step from the background through the headings' color to the accent, then `▶`.
function trail(named, cells) {
  const share = (part) => (100 * part).toFixed(2) + '%';
  const stops = [];
  for (let cell = 0; cell < cells; cell++) {
    const along = (2 * cell) / (cells - 1);
    const color = along <= 1
      ? `color-mix(in oklab, var(--heading) ${share(along)}, var(--bg))`
      : `color-mix(in oklab, var(--accent) ${share(along - 1)}, var(--heading))`;
    stops.push(`${color} 0 ${share((cell + 1) / (cells + 1))}`);
  }
  named.dataset.trail = '\u2501'.repeat(cells) + '\u25B6\uFE0E';
  named.style.setProperty('--trail', `linear-gradient(to right, ${stops.join(', ')}, var(--accent) 0)`);
  named.style.setProperty('--trail-cells', cells + 1);
}

function renderBanner(s, watched) {
  if (!s.banner) return;
  if (watched !== undefined) s.banner.dataset.watched = watched ? 'yes' : '';
  if (s.openingModel === undefined && s.configOptions.length) s.openingModel = openingModel(s);
  const form = ['plain', 'card', 'logo'].includes(display && display.banner) ? display.banner : 'header';
  s.banner.dataset.form = form;
  const agentName = (agentInfo && agentInfo.name) || 'scramjet';
  const version = agentInfo && agentInfo.version ? 'v' + agentInfo.version : '';
  if (form === 'plain') {
    const first = [agentName, s.openingModel, s.cwd].filter(Boolean).join(' \u00B7 ');
    s.banner.replaceChildren(el('div', 'said', first + (s.file ? '\nsession ' + s.file : '')));
    return;
  }
  const name = el('div', 'named');
  const title = el('span', 'title');
  title.append(el('b', 'name', agentName));
  if (version) title.append(' ', el('span', 'version', version));
  name.append(title);
  if (form === 'header') trail(name, [...title.textContent].length);
  const rows = [];
  const sets = new Set();
  const skills = [];
  const claude = [];
  let commands = 0;
  for (const command of s.commands) {
    const [first, rest] = command.name.split(/:(.*)/s);
    if (rest === undefined) continue;
    if (first === 'skill') skills.push(rest);
    // Scramjet names Claude Code's own commands `claude:…`; its banner lists them apart.
    else if (first === 'claude') claude.push('/' + command.name);
    else sets.add(first);
    if (first !== 'skill') commands++;
  }
  const context = (s.contextFiles || []).map((path) => contextName(path, s.cwd));
  if (form === 'card') {
    const card = el('fieldset', 'card');
    const legend = el('legend');
    legend.append(el('b', 'name', agentName), ...(version ? [' ', el('span', 'version', version)] : []));
    card.append(legend);
    const count = (n, what) => n + ' ' + what + (n === 1 ? '' : 's');
    const loaded = [[sets.size, 'command set'], [commands, 'command'], [skills.length, 'skill']]
      .filter(([n]) => n > 0).map(([n, what]) => count(n, what));
    const fields = [['model', [s.openingModel], ''], ['project', [homeShortened(s.cwd)], ''],
      ['context', context, ', '], ['loaded', loaded, ' \u00B7 ']];
    for (const [label, values, separator] of fields) {
      if (!values.filter(Boolean).length) continue;
      const value = el('div', 'value');
      value.append(flowList(values, separator));
      card.append(el('span', 'label', label), value);
    }
    rows.push(card);
  } else if (form === 'logo') {
    const logo = el('div', 'logo');
    const art = el('div', 'art');
    LOGO.forEach((row, i) => {
      const line = el('div', null, row);
      if (i === LOGO.length - 1) line.append(' '.repeat(55 - row.length), el('b', 'mark', 'RS'));
      art.append(line);
    });
    const said = el('div', 'said');
    said.append(el('div', 'version', version), el('div', null, s.openingModel || ''), el('div', 'project', homeShortened(s.cwd)));
    logo.append(art, name, said);
    rows.push(logo);
  } else {
    rows.push(name);
  }
  if (!s.banner.dataset.watched) {
    const keys = el('div', 'keys');
    [['/', 'commands'], ['!', 'bash'], ['@', 'files']].forEach(([key, action], i) => {
      if (i) keys.append(' \u00B7 ');
      keys.append(el('span', 'key', key), ' ' + action);
    });
    rows.push(keys);
  }
  if (form === 'header') {
    for (const [heading, names] of [['Context', context], ['Command sets', [...sets]], ['Commands', claude], ['Skills', skills]]) {
      if (!names.length) continue;
      const list = el('div', 'list');
      list.append(flowList(names, ', '));
      rows.push(el('div', 'heading', '[' + heading + ']'), list);
    }
  }
  s.banner.replaceChildren(...rows);
}

// Said once in a session the agent held when it exited, after what its view had then.
function noticeExited(s) {
  if (s.exitNoticed) return;
  s.exitNoticed = true;
  const code = typeof s.exitCode === 'number' ? ' (exit ' + s.exitCode + ')' : '';
  const kept = s.saved ? 'this session is saved.' : 'nothing was sent in this session, so nothing of it was saved.';
  s.view.append(el('div', 'item notice error', 'The agent on ' + (machine || machineState.machine) + ' exited' + code + '; ' + kept));
}

function idOf(event) {
  return event.sessionId || (event.message && event.message.params && event.message.params.sessionId);
}

// An event as it arrives: what every view shares, then the session's own view.
function live(event) {
  const id = idOf(event);
  if (event.kind === 'exited') {
    asked.clear();
    closeAsk();
    for (const s of sessions.values()) {
      Object.assign(s, {running: false, bash: false, question: null, handed: null, activity: null,
        exited: true, exitCode: event.code ?? null, reopening: false});
      delete s.shellBlock;
      s.queue.replaceChildren();
      if (s.built) noticeExited(s);
    }
    renderList();
    if (sessions.has(current)) {
      renderControls();
      scrollDown();
    }
    refreshSaved();
    gatherSoon();
    return;
  }
  if (event.kind === 'signed_in' || event.kind === 'signed_out') {
    if (event.kind === 'signed_in') signedIn(event);
    if ($('providers').offsetParent) readProviders();
    return;
  }
  if (event.kind === 'answered') {
    const key = JSON.stringify(event.id);
    const request = asked.get(key);
    if (request) approvalView(request, approvalSaid(request, event.optionId));
    forget(key);
    return;
  }
  if (event.kind === 'acp') {
    const message = event.message;
    if (message.id !== undefined && message.method) {
      asked.set(JSON.stringify(message.id), {...message, received: Date.now()});
      const asking = sessions.get(id);
      if (asking) {
        notify(asking, message.method === 'session/request_permission' ? 'Waiting for your approval' : 'Waiting for your answer');
      }
      nextAsk();
    } else if (message.method === '$/cancel_request') {
      const key = JSON.stringify(message.params.requestId);
      if (asked.has(key)) approvalView(asked.get(key), '');
      forget(key);
    } else if (message.method === 'elicitation/complete') {
      for (const [key, request] of asked) {
        if (request.params.elicitationId === message.params.elicitationId) forget(key);
      }
    } else if (message.method === EXT + 'display') {
      displayed(message.params.display);
      return;
    } else if (message.method === EXT + 'session_changed') {
      renamed(id, message.params.newSessionId);
      const next = sessions.get(message.params.newSessionId);
      if (next) next.named = false;
      return;
    }
  }
  if (event.kind === 'reopen_failed') {
    const s = sessions.get(id);
    if (s) s.reopening = false;
    drawSoon(false);
    return;
  }
  if (event.kind === 'closed') {
    sessions.delete(id);
    drafts.delete(draftKey(id));
    if (current === id) showList(true);
    renderList();
    return;
  }
  if (!id) return;
  const s = session(id);
  if (event.kind === 'opened') {
    s.watched = event.watched ?? null;
    s.watchEnded = null;
    if (event.cwd) s.cwd = event.cwd;
    if (event.saved) s.saved = true;
    // Reopened by another page: its view starts again with the load, and says it reopens meanwhile
    // (at once: Firefox runs the load's events before the timer of a redraw).
    if (event.reopening) s.reopening = true;
    if ('named' in event) s.named = event.named ?? null;
    renderList();
    if (event.reopening && id === current) renderControls();
  }
  if (event.kind === 'named') s.named = event.named ?? null;
  if (event.kind === 'loaded') Object.assign(s, {exited: false, exitCode: null, reopening: false, exitNoticed: false});
  if (event.kind === 'acp' && event.message.method === EXT + 'watch_ended') s.watchEnded = event.message.params.message;
  track(s, event);
  if (event.kind === 'prompt' || event.kind === 'job') {
    s.saved = true;
    s.running = true;
    s.question = null;
    s.handed = null;
  }
  if (event.kind === 'acp' && event.message.method === EXT + 'question') s.question = event.message.params.question;
  if (event.kind === 'turn') {
    s.running = !!event.running;
    if (!s.running) {
      s.handed = event.at || Date.now();
      turnEnded(s, event);
    }
  }
  if (event.kind === 'acp' && event.message.method === EXT + 'user_command') {
    const p = event.message.params;
    s.bash = p.result === undefined;
    if (s.bash) s.handed = null;
    // As the full screen's: a `!` command typed while no turn ran waits for the user once it ends.
    if (p.result !== undefined && p.entryId === undefined && !s.running) s.handed = event.at || Date.now();
  }
  if (event.kind === 'acp' && event.message.params && event.message.params.update) {
    const update = event.message.params.update;
    if (update.sessionUpdate === 'session_info_update' && update.title) s.title = update.title;
  }
  if (s.loading) s.pending.push(event);
  else if (s.built) apply(s, event);
  drawSoon(false);
}

// The list and the shown session's controls drawn at most once a frame, however many events came:
// a reopened session's history arrives as thousands, and drawing the footer lays out the page.
// Whether to follow the conversation down is measured before the frame's first event adds to it.
const redraw = {pending: false, follow: null};

function drawSoon(measure) {
  if (measure && redraw.follow === null) redraw.follow = nearBottom();
  if (redraw.pending) return;
  redraw.pending = true;
  // A hidden tab runs no frames, and its title still counts what waits.
  requestAnimationFrame(draw);
  setTimeout(draw, 250);
}

function draw() {
  if (!redraw.pending) return;
  const follow = redraw.follow;
  redraw.pending = false;
  redraw.follow = null;
  renderList();
  renderControls();
  if (follow) scrollDown();
}

// Session `id` goes on as `next`: a fork, or a fresh session from a next step. Its answer or the
// stream's word of it, whichever comes first; the other finds nothing left to do.
function renamed(id, next) {
  const old = sessions.get(id);
  if (old && !sessions.has(next)) {
    sessions.delete(id);
    old.id = next;
    sessions.set(next, old);
    if (drafts.has(draftKey(id))) {
      drafts.set(draftKey(next), drafts.get(draftKey(id)));
      drafts.delete(draftKey(id));
    }
    if (current === id) {
      current = next;
      localStorage.setItem(keyed('current'), next);
      mark(address(machine, next), true);
    }
  }
  renderList();
}

function forget(key) {
  asked.delete(key);
  if (showing === key) closeAsk();
  nextAsk();
}

// An event into the session's own view, live or from its history.
function apply(s, event) {
  if (event.seq <= s.lastSeq) return;
  s.lastSeq = event.seq;
  if (s.id === current) drawSoon(true);
  if (event.kind === 'job' || event.kind === 'prompt') s.compacting = event.job === 'compact';
  switch (event.kind) {
    case 'opened':
      // As the full screen's after a fork or a move in the tree: the conversation alone, no banner.
      s.banner = event.replaced ? null : el('div', 'item banner');
      s.earlier = event.saved ? el('div', 'earlier-sessions') : null;
      s.view.replaceChildren(...[s.banner, s.earlier].filter(Boolean));
      s.openingModel = undefined;
      if (event.configOptions) s.configOptions = event.configOptions;
      if (event.path) s.file = event.path;
      if (Array.isArray(event.contextFiles)) s.contextFiles = event.contextFiles;
      renderBanner(s, event.watched);
      s.queue.replaceChildren();
      renderQueued(s);
      s.items.clear();
      s.prompts.clear();
      s.filed = null;
      s.replaying = !!event.saved;
      if (s.id === current && !s.loading) {
        readFiled(s);
        readEarlier(s);
      }
      break;
    case 'loaded':
      forgetReplies(s);
      settled(s);
      s.replaying = false;
      // Sent only once its context is known: until then the full screen's `?`, the window unsent.
      if (!s.usage) s.usage = {used: null, size: null, cost: 0};
      if (event.configOptions) s.configOptions = event.configOptions;
      if (event.path) s.file = event.path;
      if (Array.isArray(event.contextFiles)) s.contextFiles = event.contextFiles;
      renderBanner(s);
      break;
    case 'prompt': {
      begun(s);
      const node = el('div', 'item user', blocks(event.prompt));
      node.typed = (event.prompt || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
      s.view.append(node);
      if (event.promptId !== undefined) s.prompts.set(event.promptId, {node, prompt: event.prompt});
      break;
    }
    case 'turn': {
      const takenBack = (((event.result || {})._meta || {})[META] || {}).takenBack;
      // Taken back, the context is again what it was before the prompt.
      if (typeof takenBack === 'string' && s.usage) delete s.usage.unreported;
      settled(s);
      unqueued(s, event);
      forgetReplies(s);
      if (event.job === 'compact') {
        s.compacting = false;
        if (event.error && event.error.code === -32800) s.view.append(el('div', 'item notice', '(cancelled)'));
        else if (event.error) s.view.append(failure({...event.error, message: 'Error: ' + event.error.message}));
        else if (event.result && !event.result.compacted) {
          s.view.append(el('div', 'item notice', 'Nothing to compact: the conversation is all recent.'));
        }
      } else if (event.job === 'summarize' && event.error) {
        if (event.error.code === -32800) s.view.append(el('div', 'item notice', 'Branch summarization cancelled'));
        else s.view.append(failure({...event.error, message: 'Error: ' + event.error.message}));
      } else if (event.error) s.view.append(failure(turnFailure(event.error)));
      else if (typeof takenBack === 'string') takeBack(s, event.promptId, takenBack);
      else if (event.result && event.result.stopReason && event.result.stopReason !== 'end_turn') {
        s.view.append(el('div', 'item notice', 'Stopped: ' + event.result.stopReason));
      }
      break;
    }
    case 'acp':
      message(s, event.message, event.at);
      break;
  }
}

// A prompt sent during a turn is held out of the conversation until the agent takes it
// (`queued`, then a `user_message_chunk` naming it in `promptIds`), listed under the status line.
function queued(s, p) {
  const sent = s.prompts.get(p.promptId);
  if (!sent) return;
  sent.node.classList.add('queued');
  sent.node.queue = p.queue;
  s.queue.append(sent.node);
  renderQueued(s);
}

// As the full screen's rows under its status line: steering first, each on one row, cut at its
// end. Its `Alt+Up to edit all queued messages` is left out: no call takes them back.
function renderQueued(s) {
  if (s.id !== current) return;
  const nodes = [...s.queue.children];
  const kinds = [['Steering', nodes.filter((node) => node.queue !== 'followUp')],
    ['Follow-up', nodes.filter((node) => node.queue === 'followUp')]];
  const rows = kinds.flatMap(([kind, list]) => list.map((node) =>
    el('div', '', kind + ': ' + (node.typed ?? node.textContent).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim())));
  $('queued').replaceChildren(...rows);
  $('queued').hidden = !rows.length || s.watched !== null || !!s.exited;
}

// The queued prompts `ids` that the agent took: moved into the conversation, where they went in.
function taken(s, ids) {
  let any = false;
  for (const id of ids || []) {
    const sent = s.prompts.get(id);
    if (!sent || !sent.node.classList.contains('queued')) continue;
    sent.node.classList.remove('queued');
    s.view.append(sent.node);
    any = true;
  }
  if (any) renderQueued(s);
  return any;
}

// A prompt's turn ended before the agent took it (the turn was stopped): back in the box.
function unqueued(s, event) {
  const sent = s.prompts.get(event.promptId);
  if (!sent || !sent.node.classList.contains('queued')) return;
  sent.node.remove();
  renderQueued(s);
  s.view.append(el('div', 'item notice', 'Not sent: the turn stopped before the agent took it.'));
  // Live only: a page replaying the history leaves the box as it is.
  if (!s.loading) putBack(s.id, blocks((sent.prompt || []).filter((block) => block.type === 'text')));
}

// Cancelled before any reply, the prompt leaves the conversation and goes before the box's text,
// as the full screen's (Scramjet 2.452.0).
function takeBack(s, promptId, text) {
  const sent = s.prompts.get(promptId);
  if (sent && sent.node.parentNode === s.view) {
    while (sent.node.nextSibling) sent.node.nextSibling.remove();
    sent.node.remove();
    for (const [key, node] of s.items) if (!s.view.contains(node)) s.items.delete(key);
  }
  s.prompts.delete(promptId);
  if (s.loading) return;
  const before = (draft) => [text, draft].filter((part) => part.trim()).join('\n\n');
  if (s.id === current) {
    if ($('prompt').value.trim()) putPrompt(text + '\n\n', 0, 0);
    else putPrompt(text);
    return;
  }
  const draft = drafts.get(draftKey(s.id)) || {text: '', images: []};
  drafts.set(draftKey(s.id), {...draft, text: before(draft.text)});
}

function message(s, m, at) {
  if (m.method === 'session/update') return update(s, m.params.update, at);
  if (m.method === EXT + 'queued') return queued(s, m.params);
  if (m.method === EXT + 'user_command') {
    const p = m.params;
    begun(s);
    // A replayed one comes once, with its result.
    if (p.result === undefined || p.entryId !== undefined || !s.shellBlock) {
      // As the full screen's block: between rules, in the `!` color or dim for `!!`.
      const node = el('div', 'item shell' + (p.include ? '' : ' excluded'));
      node.typed = (p.include ? '!' : '!!') + p.command;
      if (!p.include) node.title = 'Not sent to the model (!!)';
      node.append(el('div', 'command', p.command.split('\n').map((line) => '$ ' + line).join('\n')));
      s.view.append(node);
      s.shellBlock = node;
      if (p.result === undefined) return;
    }
    const node = s.shellBlock;
    delete s.shellBlock;
    if (!s.running) settled(s);
    const r = p.result;
    const [ended, how] = r.cancelled ? ['(cancelled)', 'cancelled'] : r.error ? ['(' + r.error + ')', 'failed']
      : r.exitCode ? ['(exit ' + r.exitCode + ')', 'failed'] : [];
    const output = el('pre', 'output');
    node.append(output);
    commandOutput(node, output, (r.output || '').replace(/\n+$/, ''), ended && el('span', 'ended ' + how, ended));
  }
  if (m.method === EXT + 'status' && m.params.state === 'retrying' && s.retried && m.params.delayMs) {
    // `retrying`'s rounding: up under a second, else to the nearest.
    const delay = m.params.delayMs / 1000;
    s.retried.retry(delay < 1 ? Math.ceil(delay) : Math.round(delay));
    s.retried = null;
  }
  if (m.method === EXT + 'context_files' && Array.isArray(m.params.contextFiles)) {
    s.contextFiles = m.params.contextFiles;
    renderBanner(s);
  }
  if (m.method === EXT + 'watch_ended') {
    s.view.append(el('div', 'item notice', 'No longer followed: ' + m.params.message + '.'));
  }
}

function blocks(prompt) {
  return (prompt || []).map((block) => block.type === 'text' ? block.text : '[' + block.type + ']').join('\n');
}

// `scramjet acp` may reuse the last reply's id for what a turn asks before its first request.
function forgetReplies(s) {
  for (const key of s.items.keys()) if (key[0] === 'a' || key[0] === 't') s.items.delete(key);
}

function item(s, key, make) {
  let node = s.items.get(key);
  if (!node) {
    node = make();
    s.items.set(key, node);
    s.view.append(node);
  }
  return node;
}

function chunkText(content) {
  if (!content) return '';
  return content.type === 'text' ? content.text : '[' + content.type + ']';
}

// Scramjet's context is 0 only for an empty conversation, unknown until a reply reports it, and
// `scramjet acp` sends nothing meanwhile. The full screen reads it as a turn or `!` command starts
// and ends, so its 0 stays while the first one runs and is `?` once it ends unreported.
function begun(s) {
  if (s.usage && s.usage.used === 0) s.usage.unreported = true;
}

function settled(s) {
  if (s.usage && s.usage.unreported) s.usage.used = null;
}

function update(s, u, at) {
  switch (u.sessionUpdate) {
    case 'user_message_chunk': {
      // What a command, a skill or an attachment sent in place of what was typed: folded.
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      if (meta.promptIds && taken(s, meta.promptIds)) break;
      begun(s);
      if (meta.expands === undefined) {
        item(s, 'u' + u.messageId, () => el('div', 'item user')).append(chunkText(u.content));
        break;
      }
      const node = item(s, 'u' + u.messageId, () => {
        const box = el('div', 'item sent');
        const top = el('div', 'top');
        top.append(el('span', 'label'));
        box.append(top, el('div', 'heading'), el('div', 'md'));
        box.raw = '';
        return box;
      });
      node.raw += chunkText(u.content);
      sentView(node);
      break;
    }
    case 'agent_message_chunk': {
      if (askedInCard(s, chunkText(u.content))) break;
      const text = chunkText(u.content);
      if (s.replaying && !s.items.has('a' + u.messageId) && text.startsWith(REPLAYED_FAILURE)) {
        s.view.append(failure({message: 'Error: ' + text.slice(REPLAYED_FAILURE.length)}));
        break;
      }
      const node = item(s, 'a' + u.messageId, () => Object.assign(el('div', 'item agent md'), {raw: ''}));
      node.raw += chunkText(u.content);
      later(node);
      break;
    }
    case 'agent_thought_chunk': {
      const node = item(s, 't' + u.messageId, () => Object.assign(el('div', 'item thought md'), {raw: ''}));
      node.raw += chunkText(u.content);
      later(node);
      break;
    }
    case 'tool_call':
      tool(s, u, at);
      break;
    case 'tool_call_update':
      tool(s, u, at);
      break;
    case 'compaction_update': {
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      // The full screen frames only a compaction or branch summary made: one failed or cancelled
      // is a line, the turn's own for `/compact` and a `/tree` move.
      if (u.status === 'failed' || u.status === 'cancelled') {
        const shown = s.items.get('k' + u.compactionId);
        if (shown) shown.remove();
        s.items.delete('k' + u.compactionId);
        if (!meta.branch && u.status === 'failed' && !s.compacting) {
          s.view.append(lifted(el('div', 'item notice error'), 'Error: automatic compaction failed: ' + (u.error || 'unknown error')));
        }
        break;
      }
      // One running is the status line's alone, as there.
      if (u.status === 'in_progress') break;
      // As the full screen shows one: its label and heading, then the summary's first lines.
      const node = item(s, 'k' + u.compactionId, () => {
        // Its label on the frame's top rule, as the tinted look titles a message of the harness's own.
        const box = el('div', 'item compaction');
        const top = el('div', 'top');
        top.append(el('span', 'label'));
        box.append(top, el('div', 'heading'), el('div', 'md'));
        return box;
      });
      // As the full screen: a compaction made in its sight says the size before, what it kept and
      // why it ran unasked; one replayed from the session's file (an `entryId`) only that it is there.
      const live = meta.entryId === undefined && typeof meta.tokensBefore === 'number';
      const made = 'The context was about ' + tokens(meta.tokensBefore) + ' tokens' +
        (typeof meta.keptItems === 'number' ? '; kept the last ' + meta.keptItems + ' items' : '');
      const words = meta.branch
        ? {completed: 'The branch this conversation came back from is summarized'}
        : {completed: live ? made : 'The earlier conversation is summarized'};
      node.firstChild.firstChild.textContent = meta.branch ? 'branch' : 'compaction';
      const heading = [(words[u.status] || u.status) + (u.error ? ': ' + u.error : '')];
      if (live && !meta.branch && typeof meta.reason === 'string') heading.push(el('div', 'why', meta.reason));
      node.children[1].replaceChildren(...heading);
      if (Array.isArray(u.summary)) summaryView(node, u.summary.map(chunkText).join('\n'));
      // The full screen's footer does not know the context's size again until the next reply.
      if (u.status === 'completed' && typeof meta.tokensBefore === 'number' && s.usage) s.usage.used = null;
      break;
    }
    case 'notice': {
      const node = el('div', 'item notice ' + (u.severity || ''), u.title || '');
      // A next step's record comes as any message does; the full screen mutes it at the first column.
      if (u.severity === 'info' && /^(Next step \(from [^\n]*\)|Agent-suggested next step):\n/.test(u.title || '')) {
        node.classList.add('record');
        markdown.hang(node, (line) => outputIndent(line, Infinity));
      }
      // As the full screen's: the error, then the attempt and its wait, timed by the status after it.
      const retry = /^Retrying \((\d+\/\d+)\) in (\d+) s: ([\s\S]*)$/.exec(u.title || '');
      if (retry) {
        node.retry = (seconds) => lifted(node, retry[3], '\nRetrying (' + retry[1] + ') in ' + seconds + 's (Esc to cancel)');
        node.retry(retry[2]);
        s.retried = node;
      }
      s.view.append(node);
      break;
    }
    case 'usage_update': {
      const meta = (u._meta || {})['io.github.leanandmean.scramjet'] || {};
      s.usage = {used: u.used, size: u.size, cost: u.cost && typeof u.cost.amount === 'number' ? u.cost.amount : 0,
        unpriced: meta.unpriced === true};
      if (meta.tokens) s.tokens = meta.tokens;
      s.rate = meta.outputRate || null;
      break;
    }
    case 'config_option_update':
      s.configOptions = u.configOptions || s.configOptions;
      break;
    case 'available_commands_update':
      s.commands = u.availableCommands || [];
      renderBanner(s);
      break;
    case 'session_info_update':
      if (u.title) s.title = u.title;
      break;
  }
}

// Messages re-rendered at most once a frame, however many chunks came: a reopened session's
// history arrives as thousands.
const dirty = new Set();

function later(node) {
  if (!dirty.size) requestAnimationFrame(renderDirty);
  dirty.add(node);
}

function renderDirty() {
  const follow = nearBottom();
  for (const node of dirty) {
    const made = markdown.render(node.raw);
    // What a selection copies is aligned with the markdown shown, not with chunks come since.
    node.source = {text: node.raw, spans: made.spans};
    node.replaceChildren(made);
    if (node.classList.contains('agent')) copyButtons(node);
    colorBlocks(node);
  }
  dirty.clear();
  if (follow) scrollDown();
}

function nearBottom() {
  const view = $('transcript');
  return view.scrollHeight - view.scrollTop - view.clientHeight < 80;
}

function scrollDown() {
  const view = $('transcript');
  view.scrollTop = view.scrollHeight;
  scrolledTo = view.scrollTop;
  scrolledAt = view.clientHeight;
  following = true;
}

// An item out of sight counts as `contain-intrinsic-size` until drawn (app.css), so one just added
// grows after the scroll down: following the end goes on once the browser has drawn it.
// The scroll event of scrollDown's own scroll can come after the view shrank again: only the
// user's scrolls decide whether the end is followed. Firefox scrolls a view that shrinks, before
// its ResizeObserver scrolls it down again.
let following = true;
let scrolledTo = null;
let scrolledAt = null;
$('transcript').addEventListener('scroll', () => {
  const view = $('transcript');
  following = nearBottom() || (following && (view.scrollTop === scrolledTo || view.clientHeight !== scrolledAt));
});
// The transcript itself shrinks too, when a prompt taller than the message box takes its place.
const viewGrown = new ResizeObserver((entries) => {
  const view = $('transcript');
  if (following && entries.some((entry) => entry.target === view || entry.target.parentNode === view)) scrollDown();
});
viewGrown.observe($('transcript'));
