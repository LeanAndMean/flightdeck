"""Shows one scripted case in Scramjet's full screen (under tmux) and in the page, side by side
for comparing them: the terminal's screen is printed and saved with its colors (`term.ansi`),
the page's saved as `page.png` and the capture drawn as `term.png`, both in a scratch directory under /tmp whose path is printed.

    uv run --offline --no-project --with playwright python scripts/compare.py --scramjet PATH CASE

Both run under `--ask` in try.py's scratch home, at desktop width (`--phone`: a phone's), dark (`--light`:
`scramjet-light` and the browser's light scheme). `FLIGHTDECK_CHROMIUM`
names a Chromium other than Playwright's own.
"""
import argparse
import html
import importlib.util
import json
import os
import re
import shlex
import shutil
import subprocess
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location('trying', os.path.join(ROOT, 'scripts', 'try.py'))
trying = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trying)

CASES = {
    'grant': [[{'text': 'I need to write there.'}, {'call': 'request_permissions', 'arguments': {
        'write': ['/opt'], 'reason': 'The build writes its output there.'}}], [{'text': 'Ok.'}]],
    'mcp': [[{'text': 'I will look it up.'}, {'call': 'mcp_call', 'arguments': {'server': 'notes', 'tool': 'lookup',
        'arguments': {'query': 'the notes about ' + 'the long word list ' * 12}}}], [{'text': 'Ok.'}]],
    # A code line wider than the screen, and a long name with hyphens at a line's end.
    'wide': [[{'text': 'Run it so:\n\n```sh\n' + 'scramjet --model claude --effort high ' * 6 + '\n```\n\n'
                        + 'The reviewer to dispatch next for this whole change is ' * 2 + 'scramjet:command-set-explorer, then the next.'}]],
    # Hyphenated words split across Markdown's elements.
    'joined': [[{'text': 'Then ' + ''.join('a' * n + ' **self**-**hosted**, re-`run`-it ' for n in range(1, 12)) + 'done.'}]],
    # Hyphenated words a code block's highlighting splits.
    'spans': [[{'text': 'Run:\n\n```python\n' + ''.join('a' * n + ' = n-len(xs) or x-1 ' for n in range(1, 12)) + '\n```\n\n```sh\n'
                        + ''.join('b' * n + ' ls -1 $A-$B x-$HOME ' for n in range(1, 10)) + '\n```'}]],
    'approve': [[{'text': 'I will list.'}, {'call': 'bash', 'arguments': {'command': 'ls -la && echo done'}}],
                [{'text': 'Listed.'}]],
    'select': [[{'call': 'get_scramjet_user_input', 'arguments': {
        'type': 'select', 'message': 'Which **file** should I change?', 'recommended': 1,
        'options': [{'value': 'a', 'label': 'notes.txt', 'description': 'The notes'}, {'value': 'b', 'label': 'lines.rs'}]}}],
        [{'text': 'Ok.'}]],
    'confirm': [[{'call': 'get_scramjet_user_input', 'arguments': {'type': 'confirm', 'message': 'Delete the notes?'}}],
                [{'text': 'Ok.'}]],
    'suggest': [[{'text': 'Done with the notes.'}, {'call': 'handoff', 'arguments': {
        'recommended_next_step': 1, 'next_steps': [
            {'message': '/scramjet:troubleshoot the cookie', 'reason': 'The change touched the cookie', 'fresh_session': True},
            {'message': '/scramjet:bug the banner wraps', 'reason': 'Report what you saw', 'fresh_session': False},
            {'message': 'Explain the change', 'reason': 'Say why', 'fresh_session': False}]}}]],
    'thinking': [[{'thinking': 'The user wants **the notes**.\nI should read `notes.txt` first.'},
                  {'text': 'I will read the notes.'}, {'call': 'read', 'arguments': {'path': 'notes.txt'}}],
                 [{'thinking': 'Four lines.'}, {'text': 'Read.'}]],
    # With `--wait 3`, both sides are caught mid-reply.
    'stream': [[{'text': 'The notes have **four lines**. Here is what each one says, and how they relate:\n\n'
                          '1. The first line, `one`, opens the file.\n2. The second line, `two`, follows it.\n'
                          '3. The third and fourth lines close it, and nothing comes after them in the file at all.',
                  'pace': 0.25}]],
    'edit': [[{'call': 'edit', 'arguments': {'path': 'notes.txt', 'edits': [{'oldText': 'two\nfour', 'newText': '2\nthree\nfour'}]}}],
             [{'text': 'Edited.'}]],
    # The second reply is the summary `/compact` asks for.
    'compact': [[{'text': 'The notes have four lines.'}],
                [{'text': '## Goal\nRead the notes.\n\n## Progress\n- Read `notes.txt`: **four lines**.'}]],
    'tree': [[{'text': 'The notes have four lines.'}], [{'text': 'The last one is `four`.'}]],
    'fork': [[{'text': 'The notes have four lines.'}], [{'text': 'The last one is `four`.'}]],
    'cards': [[{'text': 'I will look.'}, {'call': 'read', 'arguments': {'path': 'notes.txt'}},
               {'call': 'grep', 'arguments': {'pattern': 'two', 'path': '.'}},
               {'call': 'read', 'arguments': {'path': 'missing.txt'}}],
              [{'text': 'The notes have **four lines**; `missing.txt` is not there.'}]],
    'files': [[{'call': 'write', 'arguments': {'path': 'new.py', 'content': 'def main():\n    print("hi")\n'}},
               {'call': 'ls', 'arguments': {'path': '.'}}, {'call': 'find', 'arguments': {'pattern': '*.txt'}},
               {'call': 'bash', 'arguments': {'command': 'seq 1 30'}}],
              [{'text': 'Done.'}]],
    # Two children of the journey's reviewer, one listing, one slower.
    'subagent': [[{'call': 'subagent', 'arguments': {'tasks': [
        {'agent': 'reviewer', 'task': 'Look at the files (TASK-A)\nand say what is there.'},
        {'agent': 'reviewer', 'task': 'Read the notes (TASK-B)'}]}}], [{'text': 'Both reviewers are done.'}]],
    'single': [[{'call': 'subagent', 'arguments': {'agent': 'reviewer', 'task': 'Look at the files (TASK-A)'}}],
               [{'text': 'The reviewer is done.'}]],
    'chain': [[{'call': 'subagent', 'arguments': {'chain': [
        {'agent': 'reviewer', 'task': 'Look at the files (TASK-A)'},
        {'agent': 'reviewer', 'task': 'Read the notes (TASK-B) after: {previous}'}]}}], [{'text': 'The chain is done.'}]],
    # A step naming no agent fails, and the chain stops there.
    'failed': [[{'call': 'subagent', 'arguments': {'chain': [
        {'agent': 'reviewer', 'task': 'Look at the files (TASK-A)'},
        {'agent': 'nobody', 'task': 'Read the notes'}]}}], [{'text': 'The chain stopped.'}]],
    'status': [[{'text': 'The notes have four lines.'}]],
    # A slow reply, stopped with Escape (`cancel`) or given a message meanwhile (`queue`), with `--wait 2`.
    'cancel': [[{'text': 'The notes have **four lines**, and here is a long account of each, slowly. ' * 6, 'pace': 0.25}]],
    # Stopped before its first word (`takeback`, with `--wait 2`): the prompt goes back in the box.
    'takeback': [[{'text': 'Too late.', 'pace': 60}]],
    'queue': [[{'text': 'The notes have **four lines**, and here is a long account of each, slowly. ' * 6, 'pace': 0.25}], [{'text': 'Seen.'}]],
    'usage': [[{'text': 'The notes have four lines.'}]],
    'servers': [[{'text': 'The notes have four lines.'}]],
    'serving': [[{'text': 'Ready.'}]],
    'hotkeys': [[{'text': 'Ready.'}]],
    'system': [[{'text': 'Ready.'}]],
    'changelog': [[{'text': 'Ready.'}]],
    # The pickers `/model` and `/effort` open.
    'models': [[{'text': 'Ready.'}]],
    'levels': [[{'text': 'Ready.'}]],
    # An edit of long lines: a changed line wrapping under its text, its changed words marked, context cut.
    'widediff': [[{'call': 'edit', 'arguments': {'path': 'wide.txt', 'edits': [
        {'oldText': 'and the second line', 'newText': 'and the 2nd line', 'replaceAll': True}]}}], [{'text': 'Edited.'}]],
    # An edit whose diff is longer than a card shows (`FILES` writes it).
    'bigedit': [[{'call': 'edit', 'arguments': {'path': 'long.txt', 'edits': [
        {'oldText': ''.join('line %d\n' % n for n in range(4, 20)), 'newText': ''.join('row %d\n' % n for n in range(4, 24))}]}}],
                [{'text': 'Edited.'}]],
    # A command failing with output on both streams, an edit that matches nothing, a write over a file.
    'errors': [[{'call': 'bash', 'arguments': {'command': 'echo out; echo err >&2; exit 3'}},
                {'call': 'edit', 'arguments': {'path': 'notes.txt', 'edits': [{'oldText': 'nine', 'newText': '9'}]}},
                {'call': 'write', 'arguments': {'path': 'notes.txt', 'content': 'one\n2\nthree\n'}}],
               [{'text': '| File | Lines |\n|---|---|\n| `notes.txt` | **3** |\n| new | none |'}]],
    # A table wider than the screen: prose to wrap, a path longer than 30 columns, a short column.
    'table': [[{'text': 'What changed:\n\n| File | What | Lines |\n|---|---|---|\n'
                         '| `src/agent_cli/markdown_rendering_tables.rs` | The columns narrowed to fit the screen, each cell wrapped within its column | 42 |\n'
                         '| `web/app.css` | **Borders** drawn in the text\'s color | 3 |\n\nThat is all.'}]],
    # A reply's Markdown beyond paragraphs and code.
    'markdown': [[{'text': '# The notes\n\nThey have **four lines**, *one* of them `two`.\n\n## What each says\n\n'
                            '- The first, `one`:\n  - opens the file\n  - and is short\n- The second follows it\n\n'
                            '1. Read them\n2. Then [the docs](https://example.com/docs)\n\n'
                            '> A quoted line, and a second sentence long enough to make it wrap past the edge of the screen here.\n\n'
                            '---\n\n### Last\n\n- [x] done\n- [ ] not yet\n\nThe rest, in order:\n'
                            '9. Nine\n10. Ten, a line long enough to wrap past the edge of the screen and go on under its text\n'
                            '11. Eleven\n- after a list\n\nThat is ~~all~~ everything.'}]],
    # Inline Markdown: links of every form, an image, escapes, a hard break and inline HTML.
    'inline': [[{'text': 'See https://example.com/a_b and <https://example.com/auto>, or [`code` link](https://example.com/c "title").\n'
                          'An image: ![the logo](https://example.com/logo.png). Mail <someone@example.com>.\n\n'
                          'Escaped \\*stars\\* and \\`ticks\\`, snake_case_name, __strong__ and _em_, ***both***, **bold `code` inside**.\n\n'
                          'A hard break here  \nand one with a backslash\\\nthen <b>html</b> &amp; entities &copy; and ``a `tick` in code``.'}]],
    # A project agent, which Scramjet asks about before it runs (`FILES` writes it).
    'local': [[{'call': 'subagent', 'arguments': {'agent': 'local', 'task': 'Look at the files (TASK-A)',
                                                  'agentScope': 'both'}}], [{'text': 'The local agent is done.'}]],
    # Two edits far apart in a longer file (`FILES` writes it).
    'hunks': [[{'call': 'edit', 'arguments': {'path': 'long.txt', 'edits': [
        {'oldText': 'line 3\n', 'newText': 'line three\n'}, {'oldText': 'line 27\nline 28\n', 'newText': 'line 27\n'}]}}],
              [{'text': 'Edited.'}]],
    # Blocks inside a list item and a quote.
    'nested': [[{'text': 'Steps:\n\n1. Build it:\n\n   ```sh\n   cargo build\n   ```\n\n2. Then check:\n   > a quote in the item\n3. Test:\n   ```sh\n   cargo test\n   ```\n\n'
                          '> Outer quote\n>\n> > inner quote\n>\n> - a list in it\n\nDone.'}]],
    # The tools no other case calls, a read of part of a file, and searches that find nothing (`FILES` writes it).
    'tools': [[{'call': 'read', 'arguments': {'path': 'long.txt', 'offset': 10, 'limit': 5}},
               {'call': 'grep', 'arguments': {'pattern': 'nowhere', 'path': '.'}},
               {'call': 'find', 'arguments': {'pattern': '*.nothing'}},
               {'call': 'get_command', 'arguments': {'command': 'scramjet:troubleshoot', 'args': 'the cookie'}},
               {'call': 'switch_scramjet_model', 'arguments': {'provider': 'scripted', 'model': 'scripted'}}],
              [{'text': 'Done.'}]],
    # Searches that find something, and a listing (`FILES` writes what they find).
    'found': [[{'call': 'grep', 'arguments': {'pattern': 'line', 'path': '.'}},
               {'call': 'find', 'arguments': {'pattern': '**/*.txt'}},
               {'call': 'ls', 'arguments': {'path': '.'}}],
              [{'text': 'Found.'}]],
    # A command caught while it runs, with `--wait 3`.
    'running': [[{'text': 'I will count.'}, {'call': 'bash', 'arguments': {'command': 'for i in 1 2 3 4 5 6 7 8; do echo "step $i"; sleep 1; done'}}],
                [{'text': 'Counted.'}]],
    # An image made and read.
    'image': [[{'call': 'bash', 'arguments': {'command': 'echo iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAAJElEQVR4nGM4YWMzIIhh1OJRi0ctHrV41OJRi0ctHrV45FgMAGQL6C7l1KfNAAAAAElFTkSuQmCC | base64 -d > red.png'}},
               {'call': 'read', 'arguments': {'path': 'red.png'}}], [{'text': 'A red box.'}]],
    # Previews longer than a card shows: a long write and read, a command wrapping its heading.
    'previews': [[{'call': 'write', 'arguments': {'path': 'big.py', 'content': ''.join('x%d = %d\n' % (n, n) for n in range(40))}},
                  {'call': 'read', 'arguments': {'path': 'long.txt'}},
                  {'call': 'bash', 'arguments': {'command': 'echo ' + 'a fairly long argument list ' * 6 + '&& seq 1 3'}}],
                 [{'text': 'Done.'}]],
    # Output lines that wrap under their indentation, a list item's text, a task's box and a tab.
    'hanging': [[{'call': 'bash', 'arguments': {'command': "printf '    an indented line that goes on long enough to wrap at the edge\\n- a list item that goes on long enough to wrap\\n'"}},
                 {'call': 'bash', 'arguments': {'command': "printf -- '- [ ] a task that goes on long enough to wrap at the edge\\n\\ta tabbed line that goes on long enough to wrap\\n'"}},
                 {'call': 'read', 'arguments': {'path': 'hang.py'}}],
                [{'text': 'Done.'}]],
    # Output lines whose later rows repeat the quote borders they start with, as `Wrap`'s.
    'quoted': [[{'call': 'bash', 'arguments': {'command': "printf '\u2502 a quoted line that goes on long enough to wrap at the edge of it\\n  \u2502 \u2502 - a nested item in a quote that goes on long enough to wrap\\n\u2502not a border, a word that goes on long enough to wrap at the edge\\n'"}}],
               [{'text': 'Done.'}]],
    # A provider's busy answer, retried after its backoff.
    'retry': [[{'status': 503, 'error': 'The server is busy.'}], [{'text': 'Ok.'}]],
    'refused': [[{'status': 400, 'error': 'This model does not take that many tokens: 250000 asked, 200000 allowed.'}]],
    # A `!` command's lines too long for a row: cut at the edge, wrapped under their indentation whole.
    'bang': [[{'text': 'Ready.'}]],
    'bangall': [[{'text': 'Ready.'}]],
    # The `/` menu, typed and not sent (`TYPED`).
    'menu': [[{'text': 'Ready.'}]],
    # A built-in's argument list: `/model `'s models, typed and not sent.
    'argument': [[{'text': 'Ready.'}]],
    # The `@` list of the project's files, typed and not sent.
    'mention': [[{'text': 'Ready.'}]],
    # A publication's preview, before it is approved (try.py's scripted `gh` answers its preflight).
    'publish': [[{'text': 'I will file it.'}, {'call': 'create_issue', 'arguments': {
        'title': 'The `/` list drops refused built-ins', 'body': 'Seen in **Flightdeck** 0.115.0:\n\n- `/settings` is missing\n- so is `/theme`\n\n```sh\nscramjet --version\n```'}}],
                [{'text': 'Filed.'}]],
    'comment': [[{'text': 'I will say so.'}, {'call': 'add_pr_comment', 'arguments': {
        'number': 7, 'body': 'Checked in **Flightdeck** 0.127.0:\n\n- the list is whole'}}], [{'text': 'Said.'}]],
    'search': [[{'text': 'I will find a tool.'}, {'call': 'mcp_search', 'arguments': {'query': 'look up notes'}}],
               [{'text': 'Found it.'}]],
    'command': [[{'text': 'Nothing looks wrong.'}, {'call': 'handoff', 'arguments': {
        'status': 'completed', 'summary': 'Looked.'}}]],
    'freetext': [[{'text': 'I need to know.'}, {'call': 'get_scramjet_user_input', 'arguments': {
        'type': 'freetext', 'message': 'Which change do you mean?'}}], [{'text': 'Ok.'}]],
    'notices': [[{'text': 'Ready.'}]],
    'sandbox': [[{'text': 'Ready.'}]],
    'sandboxes': [[{'text': 'Ready.'}]],
    'login': [[{'text': 'Ready.'}]],
    # With `--wait 1`, both sides are caught during autopilot's 3-second countdown.
    'countdown': [[{'call': 'handoff', 'arguments': {'status': 'completed', 'summary': 'Looked.', 'recommended_next_step': 0,
        'next_steps': [{'message': '/scramjet:bug the cookie', 'reason': 'Report what you saw', 'fresh_session': True},
                       {'message': 'Explain the change', 'reason': 'Say why', 'fresh_session': False}]}}]],
}

# What each side types first, `%s` its key; `Go %s` where a case has none.
PROMPT = {'command': '/scramjet:troubleshoot %s', 'countdown': '/scramjet:troubleshoot %s'}

# What each side sends before the case's prompt.
BEFORE = {'countdown': ['/autopilot on']}

# The cases whose first approval each side answers with allowing all until the session ends.
ALLOW = {'errors', 'running', 'image', 'previews', 'hanging', 'quoted'}

# What each case adds to the sandbox's settings.
SANDBOX = {'grant': {'mode': 'workspace-write'},
           'sandboxes': {'mode': 'workspace-write', 'network': False, 'filesystem': {
               'allowWrite': ['/tmp'], 'denyRead': ['~/drafts'], 'allowRead': ['/opt']}, 'subagents': {'mode': 'workspace-write'}}}

# The files each case writes into the project, by path.
FILES = {'hunks': {'long.txt': ''.join('line %d\n' % n for n in range(1, 31))},
         'found': {'long.txt': ''.join('line %d\n' % n for n in range(1, 31)), 'docs/a.txt': 'line 1 of a, ' + 'long enough to go past the edge of the screen ' * 3 + '\n'},
         'hanging': {'hang.py': 'def f():\n    return [' + ', '.join('item_%d' % n for n in range(14)) + ']\n'},
         'previews': {'long.txt': ''.join('line %d\n' % n for n in range(1, 31))},
         'bigedit': {'long.txt': ''.join('line %d\n' % n for n in range(1, 31))},
         'widediff': {'wide.txt': 'a first line that is long enough to go past the edge of the screen, ' * 3 + '\n'
                      + '    and the second line that is long enough to go past the edge of the screen and wrap, ' * 2 + '\nlast\n'},
         'mention': {'docs/a.txt': 'a\n', 'docs/notes about it.md': 'b\n', 'src/doc.rs': '\n', 'long.txt': 'c\n'},
         'tools': {'long.txt': ''.join('line %d\n' % n for n in range(1, 31))},
         'local': {'.scramjet/agents/local.md': trying.REVIEWER.replace('name: reviewer', 'name: local')}}

# What each side sends after the case's prompt, each `--wait` seconds after the last: a key as `(KEY,)`,
# or `(TMUX, PLAYWRIGHT)` where their names differ.
THEN = {'notices': ['/name Notes', '/model scripted/scripted', '/reload', '/export', '/copy', '/nothing'], 'compact': ['/compact'], 'status': ['/status'], 'usage': ['/usage'], 'servers': ['/mcp'], 'serving': ['/mcp disable notes', '/mcp disable notes', '/mcp reconnect notes', '/mcp enable nothing', '/mcp enable', '/mcp reconnect notes', '/mcp reconnect', '/mcp restart'], 'hotkeys': ['/hotkeys'], 'sandbox': ['/sandbox'], 'sandboxes': ['/sandbox'], 'theirs': ['/sandbox', ('Up', 'ArrowUp'), ('Enter',)], 'login': ['/login'], 'system': ['/system-prompt'], 'changelog': ['/release-notes'], 'models': ['/model'], 'levels': ['/model scripted/thinker', '/effort'], 'cancel': [('Escape',)], 'takeback': [('Escape',)], 'queue': ['Also count the words.'], 'tree': ['Which is last?', '/tree'], 'fork': ['Which is last?', '/fork'], 'forked': ['Which is last?', '/fork', ('Up', 'ArrowUp'), ('Enter',)], 'forkless': ['/fork 0', '/fork 9', '/fork x'], 'treeto': ['Which is last?', '/tree 2'], 'treeless': ['Which is last?', '/tree 0', '/tree 9', '/tree x', '/tree 4'], 'command': ['!echo seen', '!!echo unseen'],
        'bang': ["!printf '%s\\n    %s\\n\\t%s\\nshort\\n' \"$(seq -s ' ' 1 60)\" \"an indented line $(seq -s ' ' 1 40)\" 'a tabbed line that goes on and on past the edge of the screen'; exit 2"]}
THEN['bangall'] = THEN['bang'] + [('C-o', 'Control+o')]
CASES['forked'] = CASES['fork']
CASES['treeto'] = CASES['treeless'] = CASES['tree']
CASES['titles'] = CASES['changelog']
THEN['titles'] = THEN['changelog'] + [('d',)]
CASES['theirs'] = CASES['sandboxes']
CASES['details'] = CASES['usage']
THEN['details'] = ['/usage details']
CASES['detailsall'] = CASES['usage']
THEN['detailsall'] = ['/usage', ('d',), ('Left', 'ArrowLeft')]
SANDBOX['theirs'] = SANDBOX['sandboxes']
CASES['forkless'] = [[{'text': 'Ready.'}]]
CASES['commentall'] = CASES['comment']
# A next-step list dismissed, its record left.
CASES['recorded'] = CASES['suggest']
THEN['recorded'] = [('Escape',)]
THEN['commentall'] = [('C-o', 'Control+o')]

# What each side types last, after `THEN`, without sending it.
TYPED = {'menu': '/m', 'argument': '/model s', 'mention': 'Read @do'}


def term_html(text, light):
    """The terminal's capture (`capture-pane -e`, true colors) as a page of colored spans."""
    ground, ink = ('#ffffff', '#000000') if light else ('#0c0c0c', '#cccccc')
    state = {}
    rows = []
    for line in text.split('\n'):
        row = []
        for code, chars in re.findall(r'\x1b\[([0-9;]*)m|([^\x1b]+)', line):
            if chars:
                shown = dict(state)
                if shown.pop('inverse', None):
                    shown['color'], shown['background'] = state.get('background', ground), state.get('color', ink)
                style = ';'.join('%s:%s' % pair for pair in shown.items())
                row.append('<span style="%s">%s</span>' % (style, html.escape(chars)))
                continue
            numbers = [int(number) for number in code.split(';') if number] or [0]
            while numbers:
                number = numbers.pop(0)
                if number in (38, 48) and numbers[:1] == [2]:
                    rgb = 'rgb(%d,%d,%d)' % tuple(numbers[1:4])
                    state['color' if number == 38 else 'background'] = rgb
                    numbers = numbers[4:]
                elif number == 0:
                    state = {}
                elif number == 1:
                    state['font-weight'] = 'bold'
                elif number == 2:
                    state['opacity'] = '0.6'
                elif number == 3:
                    state['font-style'] = 'italic'
                elif number == 4:
                    state['text-decoration'] = 'underline'
                elif number == 7:
                    state['inverse'] = True
                elif number == 27:
                    state.pop('inverse', None)
                elif number == 9:
                    state['text-decoration'] = 'line-through'
                elif number == 22:
                    state.pop('font-weight', None)
                    state.pop('opacity', None)
                elif number == 23:
                    state.pop('font-style', None)
                elif number == 24:
                    state.pop('text-decoration', None)
                elif number == 39:
                    state.pop('color', None)
                elif number == 49:
                    state.pop('background', None)
        rows.append(''.join(row))
    return ('<html><body style="margin:0;background:%s;color:%s"><pre style="margin:8px;font:14px/1.3 monospace">%s'
            '</pre></body></html>' % (ground, ink, '\n'.join(rows)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--scramjet', default='scramjet')
    parser.add_argument('--wait', type=float, default=4, help='seconds after sending before each side is captured')
    parser.add_argument('--phone', action='store_true', help="a phone's width: 48 columns, and a 390-pixel touch screen")
    parser.add_argument('--light', action='store_true', help='Scramjet\'s `scramjet-light` theme and a light page')
    parser.add_argument('--bottom', help="the `bottom` setting both sides draw, as the settings file gives it")
    parser.add_argument('--look', help="the `look` setting both sides draw, as the settings file gives it")
    parser.add_argument('--banner', help="the `banner` setting both sides draw, as the settings file gives it")
    parser.add_argument('--rows', type=int, default=40, help="the terminal's rows")
    parser.add_argument('--top', action='store_true', help="the page's conversation from its start, where the banner is")
    parser.add_argument('case', choices=sorted(CASES))
    arguments = parser.parse_args()
    prompt = PROMPT.get(arguments.case, 'Go %s')
    # Each side's prompt takes its own copy of the case's replies.
    trying.KEYED[:0] = [(('COMPARE-TERMINAL',), CASES[arguments.case]), (('COMPARE-PAGE',), CASES[arguments.case])]
    # A subagent's children take the journey's reviewer replies, a copy for each side.
    trying.KEYED.extend([entry for entry in trying.KEYED if 'JOURNEY-REVIEWER' in entry[0]])
    work = tempfile.mkdtemp(prefix='flightdeck-compare-')
    print('scratch:', work)
    home = os.path.join(work, 'home')
    process, url, token, project = trying.setup(arguments.scramjet, home)
    path = os.path.join(home, 'config', 'scramjet', 'settings.json')
    with open(path) as file:
        settings = json.load(file)
    if arguments.light:
        settings['theme'] = 'scramjet-light'
    if arguments.bottom:
        settings['bottom'] = arguments.bottom
    if arguments.look:
        settings['look'] = arguments.look
    if arguments.banner:
        settings['banner'] = arguments.banner
    settings['sandbox'] = dict(settings.get('sandbox', {}), **SANDBOX.get(arguments.case, {}))
    with open(path, 'w') as file:
        json.dump(settings, file)
    # tmux 3.0a has no `new-session -e`: the environment goes through `env`.
    # The scripted `gh` try.py put in the home, so that neither side reaches GitHub.
    scripted = dict(trying.scramjet_env(home), PATH=os.path.join(home, 'bin') + os.pathsep + os.environ['PATH'])
    environment = ' '.join('%s=%s' % (name, shlex.quote(value)) for name, value in scripted.items())
    command = 'env %s TERM=xterm-256color COLORTERM=truecolor %s --model scripted/scripted --ask' % (
        environment, shlex.quote(arguments.scramjet))
    # The page's side starts from the files the terminal's found, not from what it changed.
    for name, text in FILES.get(arguments.case, {}).items():
        os.makedirs(os.path.dirname(os.path.join(project, name)), exist_ok=True)
        with open(os.path.join(project, name), 'w') as file:
            file.write(text)
    pristine = os.path.join(work, 'pristine')
    shutil.copytree(project, pristine)
    tmux = 'flightdeck-compare-%d' % os.getpid()
    subprocess.run(['tmux', 'new-session', '-d', '-s', tmux, '-x', '48' if arguments.phone else '110', '-y', str(arguments.rows), '-c', project, command], check=True)
    try:
        time.sleep(3)
        for text in BEFORE.get(arguments.case, []):
            subprocess.run(['tmux', 'send-keys', '-t', tmux, '-l', text], check=True)
            time.sleep(0.3)
            subprocess.run(['tmux', 'send-keys', '-t', tmux, 'Enter'], check=True)
            time.sleep(1)
        subprocess.run(['tmux', 'send-keys', '-t', tmux, '-l', prompt % 'COMPARE-TERMINAL'], check=True)
        time.sleep(0.3)
        subprocess.run(['tmux', 'send-keys', '-t', tmux, 'Enter'], check=True)
        time.sleep(arguments.wait)
        if arguments.case in ALLOW:
            subprocess.run(['tmux', 'send-keys', '-t', tmux, 'a'], check=True)
            time.sleep(arguments.wait)
        for text in THEN.get(arguments.case, []):
            if isinstance(text, tuple):
                subprocess.run(['tmux', 'send-keys', '-t', tmux, text[0]], check=True)
            else:
                subprocess.run(['tmux', 'send-keys', '-t', tmux, '-l', text], check=True)
                time.sleep(0.3)
                subprocess.run(['tmux', 'send-keys', '-t', tmux, 'Enter'], check=True)
            time.sleep(arguments.wait)
        if arguments.case in TYPED:
            subprocess.run(['tmux', 'send-keys', '-t', tmux, '-l', TYPED[arguments.case]], check=True)
            time.sleep(1)
        capture = ['tmux', 'capture-pane', '-t', tmux, '-p']
        with open(os.path.join(work, 'term.ansi'), 'w') as file:
            file.write(subprocess.run(capture + ['-e'], capture_output=True, text=True, check=True).stdout)
        print(subprocess.run(capture, capture_output=True, text=True, check=True).stdout)
        shutil.copytree(pristine, project, dirs_exist_ok=True)
        from playwright.sync_api import expect, sync_playwright
        with sync_playwright() as playwright:
            chromium = playwright.chromium.launch(executable_path=os.environ.get('FLIGHTDECK_CHROMIUM'))
            size = {'viewport': {'width': 390, 'height': 844}, 'is_mobile': True, 'has_touch': True,
                    'device_scale_factor': 2} if arguments.phone else {'viewport': {'width': 1100, 'height': 800}}
            page = chromium.new_context(color_scheme='light' if arguments.light else 'dark', **size).new_page()
            page.goto(url)
            page.fill('#token', token)
            page.click('#login-form button')
            if arguments.phone:
                page.locator('#rail-machines h2 .new').first.click()
                page.click('#new-form button')
            else:
                expect(page.locator('#start-cwd')).not_to_have_value('')
                page.click('#start-form button')
            expect(page.locator('#prompt')).to_be_visible()
            for text in BEFORE.get(arguments.case, []):
                page.fill('#prompt', text)
                page.click('#send')
                time.sleep(1)
            page.fill('#prompt', prompt % 'COMPARE-PAGE')
            page.click('#send')
            if arguments.case in ALLOW:
                page.locator('#ask-buttons button', has_text='all calls').click()
            time.sleep(arguments.wait)
            for text in THEN.get(arguments.case, []):
                if isinstance(text, tuple):
                    # A key for a list in the box's place goes to it, which has the focus.
                    if page.locator('#prompt').is_visible():
                        page.focus('#prompt')
                    page.keyboard.press(text[-1])
                else:
                    page.fill('#prompt', text)
                    page.click('#send')
                time.sleep(arguments.wait)
            if arguments.case in TYPED:
                page.focus('#prompt')
                page.keyboard.type(TYPED[arguments.case])
                time.sleep(1)
            if arguments.top:
                page.evaluate("document.querySelector('#transcript .banner').scrollIntoView()")
            page.screenshot(path=os.path.join(work, 'page.png'))
            print('shot:', os.path.join(work, 'page.png'))
            with open(os.path.join(work, 'term.ansi')) as file:
                drawn = term_html(file.read(), arguments.light)
            terminal = chromium.new_page(viewport={'width': 480 if arguments.phone else 1100, 'height': 800})
            terminal.set_content(drawn)
            terminal.screenshot(path=os.path.join(work, 'term.png'), full_page=True)
            print('shot:', os.path.join(work, 'term.png'))
    finally:
        subprocess.run(['tmux', 'kill-session', '-t', tmux])
        process.terminate()
        process.wait()


if __name__ == '__main__':
    main()
