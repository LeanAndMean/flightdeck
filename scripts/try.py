"""Tries Flightdeck end to end in a scratch home: a scripted model, `scramjet acp` under `--ask`,
and Flightdeck in front of it on a free local port.

    python3 scripts/try.py --scramjet PATH serve      # prints the URL and token, then waits
    uv run --no-project --with playwright python scripts/try.py --scramjet PATH browser

`browser` drives headless Chromium through a journey (sign in, a session, a turn with a
permission, a reload in the middle of a turn, notifications, an edit's and a new file's diffs, images attached and sent, `!` commands, `/compact`, a saved
session reopened, its tree: going back to edit a prompt, a label, a fork; a question answered,
`/fork`, `/branch`, `/usage` and its details, `/rename`, `/export`, `/reload`, `/status`, `/model`, `/effort`, a small window's turn compacting between calls, `/hotkeys`, `/system-prompt`, `/autopilot`, `/new`,
`/resume`, `/mcp`, `/sandbox`, a subagent call's children, a long output previewed, the saved list paged, filtered and a session deleted, a session of 2000 calls reopened) and saves screenshots
in the scratch directory, whose path is printed; it is removed only by hand. `FLIGHTDECK_CHROMIUM`
names a Chromium other than Playwright's own; `FLIGHTDECK_BROWSER=webkit` plays it in Playwright's
WebKit instead, leaving out what that WebKit cannot do (undo, notifications, reading the clipboard),
and `FLIGHTDECK_BROWSER=firefox` in its Firefox, which shows no notification headless.
`markdown` renders the `MARKDOWN` cases in the browser alone and needs no Scramjet.
"""
import argparse
import glob
import json
import os
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import scripted_provider  # noqa: E402

# A command as long as real models' often are: its card's title wraps on a phone.
LONG = 'and a comment long enough that this command wraps over more than two lines of a phone, as the commands real models run often do'
WEBKIT = os.environ.get('FLIGHTDECK_BROWSER') == 'webkit'
FIREFOX = os.environ.get('FLIGHTDECK_BROWSER') == 'firefox'
# The browser's undo and redo, which Playwright's headless WebKit does not do at all (in a bare
# textarea too), so its journey leaves them out.
UNDO, REDO = (None, None) if WEBKIT else ('Control+z', 'Control+y')
# The address of a session on home and on the far machine.
HOME_SESSION = re.compile(r'#/m/(?!far/)[^/]+/s/[^/]+$')
FAR_SESSION = re.compile(r'#/m/far/s/[^/]+$')

# A hyphenated word longer than a row, at desktop width too.
LONG_PATH = '/srv/' + 'a-long-directory/' * 14 + 'notes.txt'
# The journey's code block, which must never become markup, its last line's words split by its colors.
CODE = ('<b>not markup</b>\n  <i>' + 'a line-too-wide ' * 12 + '</i>\n'
        + ''.join('c' * n + ' n-<b>bold</b>-x ' for n in range(1, 13)))

SCRIPT = [
    [{'text': 'I will run it.'}, {'call': 'bash', 'arguments': {'command': 'echo hello from the agent  # ' + LONG}}],
    [{'text': 'The command printed hello. ' + 'This answer streams slowly, word by word. ' * 6, 'pace': 0.15}],
    [{'text': 'Goodbye.'}],
    [{'thinking': 'Edit **the notes**, then read `lines.rs`.'},
     {'call': 'edit', 'arguments': {'path': 'notes.txt', 'edits': [{'oldText': 'two\nfour', 'newText': '2\nthree\nfour'}]}},
     {'call': 'write', 'arguments': {'path': 'new.py', 'content': 'def hello():\n    return "world"\n'}},
     {'call': 'read', 'arguments': {'path': 'lines.rs'}},
     {'call': 'read', 'arguments': {'path': 'docs/readme.md', 'limit': 12}},
     {'call': 'edit', 'arguments': {'path': 'long.txt', 'edits': [
         {'oldText': 'the first line', 'newText': 'the 1st line'},
         {'oldText': ''.join('line %d\n' % n for n in range(6, 21)), 'newText': ''.join('row %d\n' % n for n in range(6, 26))}]}}],
    [{'text': 'Second answer.\n\n- **bold** and `code`\n- [the docs](https://example.com/docs)\n\n'
               'Its file: ' + LONG_PATH + ' and after it.\n\n'
               'Joined: ' + ''.join('a' * n + ' **self**-**hosted** and re-`run`-it ' for n in range(1, 13)) + '\n\n'
               '| Name | Note |\n|:--|--:|\n| **a** | x |\n| b \\| c | `y` |\n\n'
               '```html\n' + CODE + '\n```\n\n![leak](https://evil.example/pixel.png)', 'pace': 0.02}],
    [{'text': 'I see two images.'}],
    [{'text': 'Summary of the conversation so far.', 'pace': 0.3}],
    [{'call': 'get_scramjet_user_input', 'arguments': {'type': 'freetext', 'message': 'Which change do you mean?'}}],
]

# Replies taken by marker (scripted_provider's `keyed`): a parallel subagent call, its two
# children's replies (the agent's instructions carry JOURNEY-REVIEWER), and the answer after.
REVIEWER = '---\nname: reviewer\ndescription: Reviews for the journey\ntools: ls\n---\n\nJOURNEY-REVIEWER: you review.\n'
# A small window's turn compacting between calls (Scramjet 2.304.0): the summary refused, then made.
MIDTURN = [{'text': 'Counting.'}, {'call': 'bash', 'arguments': {'command': 'seq 1 1500'}}]
KEYED = [
    # A turn its provider refuses.
    (('PROVIDER-BUSY-JOURNEY',), [[{'status': 503, 'error': 'The server is busy.'}], [{'text': 'Retried.'}]]),
    (('PROVIDER-REFUSES-JOURNEY',), [[{'status': 400, 'error': 'This model is not on your plan.'}]]),
    # The first branch summary asked, slow, for the journey to cancel; the next is the script's.
    (('structured summary of this conversation branch',), [[{'text': 'A branch summary that streams slowly, ' * 8, 'pace': 0.3}]]),
    (('context summarization assistant', 'REFUSED-COMPACT'), [[{'call': 'bash', 'arguments': {'command': 'true'}}]]),
    (('context summarization assistant', 'MIDTURN-MADE'), [[{'text': '## Goal\nCount for MIDTURN-MADE.'}]] * 2),
    # The second: the earlier turns' half of the next turn's split summary.
    (('context summarization assistant', 'MIDTURN-FAIL'), [[{'call': 'bash', 'arguments': {'command': 'true'}}],
                                                           [{'text': '## Goal\nCount once before.'}]]),
    (('MIDTURN-MADE',), [MIDTURN, [{'text': 'Counted, compacted.'}]]),
    (('MIDTURN-FAIL',), [MIDTURN, [{'text': 'Counted, uncompacted.'}]]),
    (('WRAP-JOURNEY',), [[{'call': 'bash', 'arguments': {'command': "echo one; printf '  - word %.0s' $(seq 120); echo; printf '\u2502 word %.0s' $(seq 60); echo; echo x; echo y"}}], [{'text': 'Echoed.'}]]),
    (('GRANT-JOURNEY',), [[{'call': 'request_permissions', 'arguments': {'write': ['/opt'], 'reason': 'The build writes there.'}}],
                          [{'text': 'Left alone.'}]]),
    (('PREVIEW-JOURNEY',), [[{'call': 'bash', 'arguments': {'command': 'seq 1 12'}}], [{'text': 'Counted.'}]]),
    (('JOURNEY-REVIEWER', 'TASK-A'), [[{'call': 'ls', 'arguments': {'path': '.'}}],
                                      [{'text': 'Two files: **notes.txt** and docs.'}]]),
    (('JOURNEY-REVIEWER', 'TASK-B'), [[{'text': 'Nothing to report in the notes, said slowly word by word.', 'pace': 0.4}]]),
    # Each asks: outside the project, or an MCP tool's.
    (('OUTSIDE-JOURNEY',), [[{'call': 'edit', 'arguments': {'path': '../outside.txt', 'edits': [
        {'oldText': 'old line', 'newText': 'new line\nand another'}]}}],
        [{'call': 'write', 'arguments': {'path': '../made.py', 'content': 'print("made")\n'}}],
        [{'call': 'mcp_call', 'arguments': {'server': 'notes', 'tool': 'lookup', 'arguments': {'note': 'first'}}}],
        # Arguments too long for its heading: Scramjet shows them whole before it asks.
        [{'text': 'Looking up more.'}, {'call': 'mcp_call', 'arguments': {'server': 'notes', 'tool': 'lookup',
                                                                           'arguments': {'note': 'second ' * 40}}}],
        [{'text': 'Done outside.'}]]),
    # Its command waits for the journey, which sees what it does from the rail.
    (('WORKING-JOURNEY',), [[{'call': 'bash', 'arguments': {'command': 'while [ ! -e go-working ]; do sleep 0.1; done'}, 'pace': 2}],
                            [{'text': 'Worked.'}]]),
    (('TERMINAL-JOURNEY',), [[{'text': 'Typed in a terminal.'}]]),
    (('LEVEL-JOURNEY',), [[{'text': 'Answered at the level it had, word by word, slowly, so that the journey presses twice meanwhile.', 'pace': 0.3}]]),
    (('USAGE-JOURNEY',), [[{'text': 'Counted once more.'}]]),
    # Its second word slow: cancelled before the reply ends, the prompt is taken back.
    (('TAKEBACK-JOURNEY',), [[{'text': 'Too '}, {'text': 'late.', 'pace': 60}]]),
    (('STAMP-JOURNEY',), [[{'text': 'Stamped.'}]]),
    (('ZED-JOURNEY',), [[{'text': 'Typed in Zed.'}]]),
    (('PICK-JOURNEY',), [[{'call': 'get_scramjet_user_input', 'arguments': {
        'type': 'select', 'message': 'Which **file** should I change?', 'recommended': 1,
        'options': [{'value': 'a', 'label': 'notes.txt', 'description': 'The notes'}, {'value': 'b', 'label': 'lines.rs'}]}}],
        [{'text': 'Picked.'}]]),
    (('TYPED-JOURNEY',), [[{'call': 'get_scramjet_user_input', 'arguments': {
        'type': 'confirm', 'message': 'Delete the notes?'}}],
        [{'text': 'Answered in words.'}]]),
    # A command failing after blank lines, as the full screen's `bash_shown` draws it, and a reply opening with a table.
    (('FAILING-JOURNEY',), [[{'call': 'bash', 'arguments': {'command': "printf '\\n\\n  out\\n'; echo err >&2; exit 3"}}],
                            [{'text': '| File | Lines |\n|---|---|\n| `notes.txt` | **3** |'}]]),
    # A publication refused by its preflight (the scripted `gh` lists no pull request #7), before any approval.
    (('COMMENT-JOURNEY',), [[{'call': 'add_pr_comment', 'arguments': {'number': 7, 'body': 'Checked in **Flightdeck**:\n\n- the list is whole'}}],
                            [{'text': 'Said.'}]]),
    (('OFFER-JOURNEY',), [[{'call': 'handoff', 'arguments': {'recommended_next_step': 1, 'next_steps': [
        {'message': '/scramjet:troubleshoot STEP-JOURNEY', 'reason': 'Look into it', 'fresh_session': False},
        {'message': '/scramjet:bug the banner', 'reason': 'Report it', 'fresh_session': True}]}}]]),
    # A tool name of half a phone's width or more first, for the phone's look at its heading.
    (('TEXT-STEP-JOURNEY',), [[{'call': 'look_up_the_journey_notes', 'arguments': {'path': 'notes.txt'}}],
                              [{'call': 'handoff', 'arguments': {'next_steps': [
        {'message': '/scramjet:bug the banner', 'reason': 'Report it', 'fresh_session': False},
        {'message': 'Explain the change (EXPLAIN-JOURNEY)', 'reason': 'Say why', 'fresh_session': False}]}}]]),
    # A text step sent when chosen (Scramjet 2.449.0), as a typed prompt.
    (('SENT-STEP-JOURNEY',), [[{'text': 'The text step ran.'}]]),
    (('EXPLAIN-JOURNEY',), [[{'call': 'handoff', 'arguments': {'next_steps': [
        {'message': 'Say it again (SENT-STEP-JOURNEY)', 'reason': 'Once more', 'fresh_session': False}]}}]]),
    # A command's next steps under autopilot, its countdown stopped by a key.
    (('COUNTDOWN-JOURNEY',), [[{'call': 'handoff', 'arguments': {'status': 'completed', 'summary': 'Looked.',
        'recommended_next_step': 0, 'next_steps': [
            {'message': '/scramjet:bug the countdown', 'reason': 'Report it', 'fresh_session': False}]}}]]),
    (('STEP-JOURNEY',), [[{'text': 'The step ran.'}, {'call': 'handoff', 'arguments': {
        'status': 'completed', 'summary': 'Ran.'}}]]),
    # An approval, a question and a next step in one turn, slow at first for a draft to be typed.
    (('HELD-JOURNEY',), [[{'text': 'Asking three things, one at a time, after a moment to type.', 'pace': 0.3},
                          {'call': 'bash', 'arguments': {'command': 'echo held'}}],
                         [{'call': 'get_scramjet_user_input', 'arguments': {'type': 'select', 'message': 'Which one?',
                          'options': [{'value': 'a', 'label': 'first'}, {'value': 'b', 'label': 'second'}]}}],
                         [{'call': 'handoff', 'arguments': {'next_steps': [
                          {'message': '/scramjet:bug the held prompts', 'reason': 'Report it', 'fresh_session': False}]}}]]),
    # Its command waits for the journey, which sees it running first.
    (('TERMINAL-AGAIN',), [[{'call': 'bash', 'arguments': {'command': 'while [ ! -e go-on ]; do sleep 0.1; done; ls'}}],
                           [{'text': 'Listed from the terminal.'}]]),
    (('Delegate to the reviewers',), [
        [{'call': 'subagent', 'arguments': {'tasks': [
            {'agent': 'reviewer', 'task': 'Look at the files (TASK-A)\nand say what is there.'},
            {'agent': 'reviewer', 'task': 'Read the notes (TASK-B)'}]}}],
        [{'text': 'Both reviewers are done.'}]]),
]

# Notifications recorded, and the page told when it is out of sight (`window.outOfSight`).
# In a block: WebKit runs it in the page's own scope, where a `const show` refuses asks.js's `show`.
NOTIFY_SPY = '''{
window.outOfSight = false;
window.notified = [];
document.hasFocus = () => !window.outOfSight;
const show = ServiceWorkerRegistration.prototype.showNotification;
ServiceWorkerRegistration.prototype.showNotification = function (title, options) {
  window.notified.push({title, body: options.body});
  return show.call(this, title, options);
};
}'''

# Markdown and the HTML it renders to; what must never become markup is in the last ones.

MARKDOWN = [
    ('Plain *em* **strong** ***both*** ~~gone~~ `code`',
     '<p>Plain <em>em</em> <strong>strong</strong> <strong><em>both</em></strong> <del>gone</del> <code>code</code></p>'),
    ('2 * 3 * 4 and snake_case_name and a_b', '<p>2 * 3 * 4 and snake_case_name and a_b</p>'),
    ('one\ntwo\n\nthree', '<p>one\ntwo</p><p>three</p>'),
    ('# Title #\n### Small', '<h1>Title</h1><h3>Small</h3>'),
    ('```rust\nfn main() {}\n  <b>x</b>\n```\nafter',
     '<pre><span class="fence">```rust</span><code data-info="rust"><span class="line">fn main() {}\n</span>'
     '<span class="line" style="--hang: 2ch;">  &lt;b&gt;x&lt;/b&gt;</span></code>'
     '<span class="fence">```</span></pre><p>after</p>'),
    ('~~~ ts {title="a b"}\nlet a\n~~~~', '<pre><span class="fence">```ts {title="a b"}</span>'
     '<code data-info="ts {title=&quot;a b&quot;}"><span class="line">let a</span></code><span class="fence">```</span></pre>'),
    # Each line its own, for a wide one to wrap under its indentation; the text unchanged.
    ('```\n{\n\n    "a": 1\n}\n```', '<pre><span class="fence">```</span><code><span class="line">{\n</span>'
     '<span class="line">\n</span><span class="line" style="--hang: 4ch;">    "a": 1\n</span><span class="line">}</span></code>'
     '<span class="fence">```</span></pre>'),
    ('```\nstill streaming', '<pre class="open"><span class="fence">```</span><code><span class="line">still streaming</span></code>'
     '<span class="fence">```</span></pre>'),
    ('- a\n- b\n  - c\n- d', '<ul><li><p>a</p></li><li><p>b</p><ul class="joined"><li><p>c</p></li></ul></li>'
     '<li><p>d</p></li></ul>'),
    ('1. one\n  - under\n2. two', '<ol><li><p>one</p><ul class="joined"><li><p>under</p></li></ul></li>'
     '<li><p>two</p></li></ol>'),
    ('3. three\n\n4. four', '<ol start="3"><li><p>three</p></li><li><p>four</p></li></ol>'),
    # An item's text after its number, so from 10 a column further in.
    ('9. nine\n10. ten\n    - under', '<ol start="9"><li><p>nine</p></li><li style="--wider: 1ch;"><p>ten</p>'
     '<ul class="joined"><li><p>under</p></li></ul></li></ol>'),
    # No blank line the text did not write after a list or between a paragraph and a list.
    ('Some:\n- a\n# Next\nafter\n\n- b', '<p>Some:</p><ul class="joined"><li><p>a</p></li></ul><h1 class="joined">Next</h1>'
     '<p>after</p><ul><li><p>b</p></li></ul>'),
    # As the full screen's: a blank line before an item shows only after two, one within an item shows.
    ('1. c\n\n   more c\n\n2. d\n\n\n3. e', '<ol><li><p>c</p><p>more c</p></li><li><p>d</p></li><li class="spaced"><p>e</p></li></ol>'),
    # An item's blocks the text did not separate are joined, whatever their kinds.
    ('- run:\n  ```\n  x\n  ```\n  > q\n- b', '<ul><li><p>run:</p><pre class="joined"><span class="fence">```</span><code>'
     '<span class="line">x</span></code><span class="fence">```</span></pre><blockquote class="joined"><p>q</p></blockquote></li>'
     '<li><p>b</p></li></ul>'),
    ('- a\n- b\n\n1. c', '<ul><li><p>a</p></li><li><p>b</p></li></ul><ol><li><p>c</p></li></ol>'),
    ('- [ ] todo\n- [x] done', '<ul><li class="task"><p>todo</p></li><li class="task done"><p>done</p></li></ul>'),
    ('> quoted\n> **more**', '<blockquote><p>quoted\n<strong>more</strong></p></blockquote>'),
    ('a\n\n---\n\nb', '<p>a</p><hr><p>b</p>'),
    ('| A | B |\n|:--|--:|\n| `x\\|y` | 2 |\n| short |',
     '<div class="table"><table style="--columns: 2; --words: 6;"><thead><tr><th style="--word: 5;">A</th>'
     '<th style="--word: 1;">B</th></tr></thead><tbody><tr><td><code>x|y</code></td>'
     '<td>2</td></tr><tr><td>short</td><td></td></tr></tbody></table></div>'),
    # Each column's longest word, at most 30, as `longest_word`.
    ('| Path | What |\n|--|--|\n| `' + 'a' * 40 + '` | **two words** |',
     '<div class="table"><table style="--columns: 2; --words: 35;"><thead><tr><th style="--word: 30;">Path</th>'
     '<th style="--word: 5;">What</th></tr></thead><tbody><tr><td><code>' + 'a' * 40 + '</code></td>'
     '<td><strong>two words</strong></td></tr></tbody></table></div>'),
    # As the full screen's: rows go on in lines that start no other block, and stop at one.
    ('| a | b |\n|---|---|\n1 | 2\n   x\n-|y|z\n#h\n- item',
     '<div class="table"><table style="--columns: 2; --words: 3;"><thead><tr><th style="--word: 2;">a</th>'
     '<th style="--word: 1;">b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr>'
     '<tr><td>x</td><td></td></tr><tr><td>-</td><td>y</td></tr><tr><td>#h</td><td></td></tr></tbody></table></div>'
     '<ul><li><p>item</p></li></ul>'),
    ('| a |\n| b | c |\n|--|--|', '<p>| a |</p><div class="table">'
     '<table style="--columns: 2; --words: 2;"><thead><tr><th style="--word: 1;">b</th><th style="--word: 1;">c</th>'
     '</tr></thead><tbody></tbody></table></div>'),
    ('a | b\n--|--\n\n| a | b |\n|--|\n', '<p>a | b\n--|--</p><p>| a | b |\n|--|</p>'),
    ('[docs](https://example.com/a_b) and https://example.com/x. and <mailto:me@example.com>',
     '<p><a href="https://example.com/a_b" rel="noopener noreferrer nofollow" target="_blank" title="https://example.com/a_b">'
     'docs</a><span class="target"> (https://example.com/a_b)</span> and <a href="https://example.com/x" '
     'rel="noopener noreferrer nofollow" target="_blank" title="https://example.com/x">https://example.com/x</a>. and '
     '<a href="mailto:me@example.com" rel="noopener noreferrer nofollow" target="_blank" title="mailto:me@example.com">'
     'mailto:me@example.com</a></p>'),
    ('[**bold** https://inner.example](https://example.com)',
     '<p><a href="https://example.com" rel="noopener noreferrer nofollow" target="_blank" title="https://example.com">'
     '<strong>bold</strong> https://inner.example</a><span class="target"> (https://example.com)</span></p>'),
    ('\\*not em\\* and \\`not code\\`', '<p>*not em* and `not code`</p>'),
    ('<img src=x onerror=alert(1)><script>alert(2)</script>',
     '<p>&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(2)&lt;/script&gt;</p>'),
    ('[run](javascript:alert(1)) [rel](src/main.rs)',
     '<p>run<span class="target"> (javascript:alert(1))</span> rel<span class="target"> (src/main.rs)</span></p>'),
    # As the full screen's: an image's description alone, never loaded nor linked.
    ('![chart **now**](https://evil.example/leak?d=secret) and ![](https://evil.example/x)',
     '<p>chart <strong>now</strong> and </p>'),
    # A backslash breaks a line only before one its paragraph goes on in; shown otherwise.
    ('one\\\ntwo\\\n- a\\\n  b\\\n\n# H\\\nx\\\\\ny\\',
     '<p>one\ntwo\\</p><ul class="joined"><li><p>a\nb\\</p></li></ul><h1>H\\</h1><p>x\\\ny\\</p>'),
]

# A reply's markdown, the text selected of what it shows (its first occurrence), and what that
# copies: Scramjet's `source.rs` cases, but that the page shows no bullet or heading marks, so
# an item or heading selected whole comes with them.
COPY_CASES = [
    ('Use **bold `x` text** and `a` [the docs](https://d/e "t") here.', [
        ('Use bold x text and', 'Use **bold `x` text** and'),
        ('x', '`x`'),
        ('bold x', 'bold `x`'),
        ('ol', 'ol'),
        ('the docs (https://d/e)', '[the docs](https://d/e "t")'),
        ('the docs', 'the docs'),
    ]),
    ('## Plan\n\n- **one**\n- two\n\n> quoted\n\n```rust\nlet x = 1;\n```\n\nafter', [
        ('one', '- **one**'),
        ('ne', 'ne'),
        ('onetwo', '- **one**\n- two'),
        ('quoted', '> quoted'),
        ('let x', 'let x'),
        ('let x = 1;', 'let x = 1;'),
        ('```rustlet x = 1;```', '```rust\nlet x = 1;\n```'),
        ('Plan', '## Plan'),
        ('Planonetwoquoted```rustlet x = 1;```after',
         '## Plan\n\n- **one**\n- two\n\n> quoted\n\n```rust\nlet x = 1;\n```\n\nafter'),
    ]),
    ('| Name | Size |\n|------|------|\n| a.rs | 12 |\n| b.rs | 7 |\n\nend', [
        ('NameSizea.rs12b.rs7', '| Name | Size |\n|------|------|\n| a.rs | 12 |\n| b.rs | 7 |'),
        ('a.rs', 'a.rs'),
        ('a.rs1', 'a.rs | 1'),
        ('a.rs12', '| a.rs | 12 |'),
    ]),
    ('> a *b*\n> c\n\n1. x\n   more `y`\n2. [ ] z', [
        ('b', '*b*'),
        ('a b\nc', '> a *b*\n> c'),
        ('x\nmore y', '1. x\n   more `y`'),
        ('z', '2. [ ] z'),
    ]),
]


def markdown_cases(page):
    """Each MARKDOWN case rendered in `page`, which has `markdown.js`, and each COPY_CASES
    selection copied; the failures."""
    got = page.evaluate("""(cases) => cases.map(([text]) => {
        const box = document.createElement('div');
        box.append(markdown.render(text));
        return box.innerHTML;
    })""", MARKDOWN)
    failed = ['%r\n  want %s\n  got  %s' % (text, want, have) for (text, want), have in zip(MARKDOWN, got) if want != have]
    copies = page.evaluate("""(cases) => cases.map(([text, selections]) => {
        const made = markdown.render(text);
        const box = document.createElement('div');
        box.append(made);
        const shown = box.textContent;
        return selections.map(([selected]) => {
            const from = shown.indexOf(selected);
            return from < 0 ? 'not shown in ' + JSON.stringify(shown) : markdown.copied(text, made.spans, shown, from, from + selected.length);
        });
    })""", COPY_CASES)
    for (text, selections), have in zip(COPY_CASES, copies):
        for (selected, want), got_one in zip(selections, have):
            if got_one != want:
                failed.append('copy %r of %r\n  want %r\n  got  %r' % (selected, text, want, got_one))
    return failed


def launch(playwright):
    """Chromium, or with `FLIGHTDECK_BROWSER` Playwright's `webkit` (the engine of Safari and every iPhone browser) or `firefox`."""
    if WEBKIT:
        return playwright.webkit.launch()
    if FIREFOX:
        # Headless Firefox has no pointer (`pointer: none`, no hover): a desktop's mouse instead.
        mouse = 2 | 4
        return playwright.firefox.launch(firefox_user_prefs={'ui.primaryPointerCapabilities': mouse,
                                                             'ui.allPointerCapabilities': mouse})
    return playwright.chromium.launch(executable_path=os.environ.get('FLIGHTDECK_CHROMIUM'))


def markdown_only():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        chromium = launch(playwright)
        page = chromium.new_page()
        page.set_content('<!doctype html><body></body>')
        page.add_script_tag(path=os.path.join(ROOT, 'web/markdown.js'))
        page.add_script_tag(content='window.markdown = markdown;')
        failed = markdown_cases(page)
        chromium.close()
    for failure in failed:
        print('FAIL', failure)
    total = len(MARKDOWN) + sum(len(selections) for _, selections in COPY_CASES)
    print('FAIL' if failed else 'PASS', '%d of %d' % (total - len(failed), total))
    return not failed


def write_long_session(path, project, calls):
    """A saved session of `calls` commands, each with a reply before it and 20 lines of output."""
    model = 'scripted/scripted'
    with open(path, 'w') as file:
        write = lambda entry: file.write(json.dumps(entry) + '\n')
        write({'created': int(time.time() * 1000), 'root': project, 'type': 'session', 'version': 1})
        write({'model': model, 'type': 'model_change'})
        write({'content': 'A long session', 'role': 'user'})
        for n in range(calls):
            write({'_scramjet_model': model, 'id': 'msg_%d' % n, 'role': 'assistant', 'status': 'completed',
                   'type': 'message', 'content': [{'type': 'output_text', 'annotations': [],
                                                   'text': 'Step %d: `src/f%d.rs`, then\n\n- one\n- two' % (n, n)}]})
            write({'_scramjet_model': model, 'arguments': json.dumps({'command': 'grep -rn f%d src' % n}),
                   'call_id': 'call_%d' % n, 'name': 'bash', 'status': 'completed', 'type': 'function_call'})
            write({'call_id': 'call_%d' % n, 'type': 'function_call_output',
                   'output': ''.join('src/f%d.rs:%d: let f = %d;\n' % (i, i, n) for i in range(20))})
        write({'_scramjet_model': model, 'id': 'msg_end', 'role': 'assistant', 'status': 'completed', 'type': 'message',
               'content': [{'type': 'output_text', 'annotations': [], 'text': 'All %d calls done.' % calls}]})


def until(page, expression, timeout=30):
    """`wait_for_function` evaluates a string, which the page's CSP refuses."""
    end = time.time() + timeout
    while not page.evaluate(expression):
        assert time.time() < end, 'timed out: ' + expression
        time.sleep(0.1)


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def windows_path(path):
    return subprocess.run(['wslpath', '-w', path], capture_output=True, text=True, check=True).stdout.strip()


# A package's sign-in, scripted: its page opened, then signed in once `go` is made beside it.
LOGIN = r"""#!/bin/sh
read -r request
case "$request" in
*'"action":"login"'*) echo '{"say":"Enter the code ACME-1234 on the Acme page"}'
  echo '{"open":"https://sign-in.example/device"}'
  while [ ! -f go ]; do sleep 0.05; done; rm go
  echo '{"credential":{"access":"acme-token","expires":99999999999999}}' ;;
*'"action":"models"'*) cat provider.json ;;
esac
"""


# An MCP server over stdio with one tool, for `/mcp`.
MCP_SERVER = r'''
import json, sys
for line in sys.stdin:
    message = json.loads(line)
    if 'id' not in message:
        continue
    method = message.get('method')
    if method == 'initialize':
        result = {'protocolVersion': message['params']['protocolVersion'], 'capabilities': {'tools': {}},
                  'serverInfo': {'name': 'notes', 'version': '1'}, 'instructions': 'Notes for the journey'}
    elif method == 'tools/list':
        result = {'tools': [{'name': 'lookup', 'description': 'Look a note up.',
                             'inputSchema': {'type': 'object', 'properties': {}}}]}
    else:
        print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'error': {'code': -32601, 'message': 'no'}}), flush=True)
        continue
    print(json.dumps({'jsonrpc': '2.0', 'id': message['id'], 'result': result}), flush=True)
'''


RELEASES = {}


def release_list(listed):
    """A local release list in GitHub's form for the servers' daily check, which never reaches GitHub
    here: `new` lists a release newer than any Flightdeck, `old` one older."""
    if not RELEASES:
        import http.server
        tags = {'/new': 'v99.0.0', '/old': 'v0.1.0'}

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps([{'tag_name': tags[self.path], 'prerelease': True, 'assets': []}]).encode() \
                    if self.path in tags else b''
                self.send_response(200 if body else 404)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        RELEASES['base'] = 'http://127.0.0.1:%d' % server.server_address[1]
    return RELEASES['base'] + '/' + listed


def setup(scramjet, work, peers=(), port=None, windows=False, signin=False):
    """A Flightdeck in its own scratch home under `work`, relaying to `peers` ((name, url, token)).

    With `signin`, its model is Acme's, which a scripted package's sign-in (`LOGIN`, in
    `work/acme`) gives.

    With `windows`, `work` is under /mnt/c and Flightdeck and `scramjet` (a scramjet.exe) run on
    Windows, given Windows paths; WSL's mirrored networking shares their loopback with WSL's."""
    os.makedirs(work, exist_ok=True)
    # Without Git Bash on its PATH, Scramjet on Windows runs commands in PowerShell.
    shell = 'powershell' if windows else 'bash'
    base = scripted_provider.serve([[dict(part, call=shell) if part.get('call') == 'bash' else part for part in reply]
                                    for reply in SCRIPT], keyed=KEYED)
    config = os.path.join(work, 'config')
    os.makedirs(os.path.join(config, 'scramjet', 'agents'), exist_ok=True)
    with open(os.path.join(config, 'scramjet', 'agents', 'reviewer.md'), 'w') as file:
        file.write(REVIEWER)
    # Context files, the agent directory's and the project's, as the banner's `[Context]` lists them.
    with open(os.path.join(config, 'scramjet', 'AGENTS.md'), 'w') as file:
        file.write('Be brief.\n')
    project = os.path.join(work, 'project')
    os.makedirs(project, exist_ok=True)
    with open(os.path.join(project, 'AGENTS.md'), 'w') as file:
        # Its last line indented past half a narrow report's columns, so where its later rows start
        # follows the width.
        file.write('Keep notes.txt sorted.\n' + ' ' * 28 + '- a deep item' + ' that goes on' * 12 + '\n')
    subprocess.run(['git', 'init', '-q'], cwd=project, check=True)
    with open(os.path.join(project, 'notes.txt'), 'w') as file:
        file.write('one\ntwo\nfour\n')
    with open(os.path.join(work, 'outside.txt'), 'w') as file:
        file.write('kept\nold line\n')
    with open(os.path.join(project, 'long.txt'), 'w') as file:
        file.write('the first line, ' + 'long enough to go past the edge of the screen, ' * 4 + '\n'
                   + ''.join('line %d\n' % n for n in range(2, 31)))
    with open(os.path.join(project, 'lines.rs'), 'w') as file:
        file.write(''.join('fn f%d() {}\n' % n for n in range(1, 13)))
    # A Claude Code command whose `!` line runs before its prompt is sent.
    os.makedirs(os.path.join(project, '.claude', 'commands'), exist_ok=True)
    with open(os.path.join(project, '.claude', 'commands', 'stamp.md'), 'w') as file:
        file.write('STAMP-JOURNEY at !`echo stamped-by-shell`\n')
    os.makedirs(os.path.join(project, 'docs'), exist_ok=True)
    open(os.path.join(project, 'docs', 'guide.md'), 'w').close()
    with open(os.path.join(project, 'docs', 'readme.md'), 'w') as file:
        file.write('# Title\n\nSome **bold** text.\n' + ''.join('- item %d\n' % n for n in range(4, 15)))
    # Little kept, so /compact has something to summarize.
    settings = {'compaction': {'keepRecentTokens': 1}, 'claudeCode': {'commands': True}}
    if not windows:
        os.makedirs(os.path.join(work, 'shared'), exist_ok=True)
        settings['sandbox'] = {'filesystem': {'allowWrite': [os.path.join(work, 'shared')]}}
        server = os.path.join(work, 'mcp_server.py')
        with open(server, 'w') as file:
            file.write(MCP_SERVER)
        settings['mcpServers'] = {'notes': {'command': sys.executable, 'args': [server]},
                                  'broken': {'command': sys.executable, 'args': ['-c', 'raise SystemExit("nothing to serve")']}}
    models = [{'id': 'scripted', 'name': 'Scripted model', 'contextWindow': 200000, 'input': ['text', 'image']},
              {'id': 'thinker', 'name': 'Thinking model', 'reasoning': True, 'contextWindow': 200000, 'input': ['text']},
              {'id': 'small', 'name': 'Small window', 'contextWindow': 9000, 'input': ['text']}]
    model = 'scripted/scripted'
    if signin:
        acme = os.path.join(work, 'acme')
        os.makedirs(acme, exist_ok=True)
        provider = {'baseUrl': base, 'api': 'openai-completions', 'models': models}
        with open(os.path.join(acme, 'provider.json'), 'w') as file:
            json.dump({'provider': provider}, file)
        with open(os.path.join(acme, 'models.json'), 'w') as file:
            json.dump({'logins': {'acme': {'name': 'Acme', 'command': ['./login']}},
                       'providers': {'acme': provider}}, file)
        with open(os.path.join(acme, 'login'), 'w') as file:
            file.write(LOGIN)
        os.chmod(os.path.join(acme, 'login'), 0o755)
        settings['commandSets'] = [acme]
        model = 'acme/scripted'
    with open(os.path.join(config, 'scramjet/settings.json'), 'w') as file:
        json.dump(settings, file)
    with open(os.path.join(config, 'scramjet/models.json'), 'w') as file:
        json.dump({'providers': {'scripted': {'baseUrl': base, 'api': 'openai-completions', 'apiKey': 'x',
                                              'models': models}}}, file)
    env = scramjet_env(work)
    env['FLIGHTDECK_RELEASES'] = release_list('new' if peers else 'old')
    # Under mirrored networking a port free in WSL may be held on Windows: there Flightdeck picks.
    port = port or (0 if windows else free_port())
    binary = os.path.join(ROOT, 'target/debug/flightdeck')
    if windows:
        binary = os.path.join(work, 'flightdeck.exe')
        shutil.copy(os.path.join(ROOT, 'target/x86_64-pc-windows-gnu/release/flightdeck.exe'), binary)
        if not os.path.exists(os.path.join(work, 'scramjet.exe')):
            shutil.copy(scramjet, os.path.join(work, 'scramjet.exe'))
        scramjet = windows_path(os.path.join(work, 'scramjet.exe'))
        # WSLENV's /p gives a WSL path to Windows as a Windows one.
        env['WSLENV'] = ':'.join(name + ('/p' if value.startswith('/') else '') for name, value in env.items())
    env = dict(os.environ, **env)
    if not windows:
        # The footer's pull request: one open from `flightdeck-topic`, as a scripted `gh` lists it.
        subprocess.run(['git', 'config', 'remote.origin.url', 'https://github.com/example/project'], cwd=project, check=True)
        bin_dir = os.path.join(work, 'bin')
        os.makedirs(bin_dir, exist_ok=True)
        with open(os.path.join(bin_dir, 'gh'), 'w') as file:
            file.write('#!/bin/sh\ncase "$*" in *"--head flightdeck-topic "*) echo \'[{"number":7}]\' ;;\n'
                       # A publication's preflight read of the repository, which a preview follows.
                       '"api --hostname github.com repos/example/project") echo \'{"id":7,"full_name":"example/project",'
                       '"html_url":"https://github.com/example/project"}\' ;;\n*) echo \'[]\' ;; esac\n')
        os.chmod(os.path.join(bin_dir, 'gh'), 0o755)
        env['PATH'] = bin_dir + os.pathsep + env['PATH']
    project_given = windows_path(project) if windows else project
    token = subprocess.run([binary, 'token'], env=env, capture_output=True, text=True, check=True).stdout.strip()
    if peers:
        listed = [{'name': name, 'url': url, 'token': secret} for name, url, secret in peers]
        with open(os.path.join(config, 'flightdeck/peers.json'), 'w') as file:
            json.dump({'peers': listed}, file)
    log_path = os.path.join(work, 'flightdeck.log')
    logged = os.path.getsize(log_path) if os.path.exists(log_path) else 0
    log = open(log_path, 'a')
    # A server ends with this script however it ends (SIGKILL, SIGHUP), not only through `finally`.
    held = ['setpriv', '--pdeathsig', 'TERM'] if shutil.which('setpriv') else []
    process = subprocess.Popen(held + [binary, '--listen', '127.0.0.1:%d' % port, '--scramjet', scramjet,
                                '--project', project_given, '--', '--model', model, '--ask'],
                               env=env, stderr=log, cwd=project)
    for _ in range(100 if not port else 0):
        found = re.search(r'http://127\.0\.0\.1:(\d+)/', open(log_path).read()[logged:])
        if found:
            port = int(found.group(1))
            break
        time.sleep(0.1)
    url = 'http://127.0.0.1:%d/' % port
    for _ in range(100):
        try:
            urllib.request.urlopen(url, timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    return process, url, token, project_given


def scramjet_env(work):
    """Scramjet's directories under `work`; on Linux its runtime directory too, so that the
    rail lists only the journey's terminals."""
    env = dict(XDG_STATE_HOME=os.path.join(work, 'state'), XDG_CONFIG_HOME=os.path.join(work, 'config'),
               XDG_DATA_HOME=os.path.join(work, 'data'), SCRAMJET_OFFLINE='1')
    if sys.platform != 'win32':
        env['XDG_RUNTIME_DIR'] = os.path.join(work, 'runtime')
        os.makedirs(env['XDG_RUNTIME_DIR'], mode=0o700, exist_ok=True)
    return env


def terminal(scramjet, work):
    """A session in a terminal of the machine set up in `work`, in line mode, after one prompt:
    its process, which waits for the next until its stdin closes."""
    process = subprocess.Popen([scramjet, '--model', 'scripted/scripted'], cwd=os.path.join(work, 'project'),
                               env=dict(os.environ, **scramjet_env(work)), stdin=subprocess.PIPE,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True)
    process.stdin.write('Fix the build from a terminal (TERMINAL-JOURNEY)\n')
    process.stdin.flush()
    return process


def acp_client(scramjet, work):
    """A session another ACP client (a scripted Zed) holds on the machine set up in `work`,
    after one prompt: its process, which ends when its stdin closes."""
    process = subprocess.Popen([scramjet, 'acp', '--model', 'scripted/scripted'], cwd=os.path.join(work, 'project'),
                               env=dict(os.environ, **scramjet_env(work)), stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)

    def ask(message):
        process.stdin.write(json.dumps(dict(jsonrpc='2.0', **message)) + '\n')
        process.stdin.flush()
        for line in process.stdout:
            answer = json.loads(line)
            if answer.get('id') == message['id']:
                return answer
        raise RuntimeError('the ACP client\'s scramjet ended')

    ask(dict(id=0, method='initialize', params={'protocolVersion': 1, 'clientInfo': {'name': 'zed', 'title': 'Zed'}}))
    session = ask(dict(id=1, method='session/new', params={'cwd': os.path.join(work, 'project'), 'mcpServers': []}))
    prompt = [{'type': 'text', 'text': 'Edit from Zed (ZED-JOURNEY)'}]
    ask(dict(id=2, method='session/prompt', params={'sessionId': session['result']['sessionId'], 'prompt': prompt}))
    threading.Thread(target=lambda: process.stdout.read(), daemon=True).start()
    return process


def peer(scramjet, where, windows):
    """Another machine's Flightdeck: its process, then a way to start it again on its port. On
    Linux its model needs a sign-in."""
    signin = not windows
    process, url, token, project = setup(scramjet, where, windows=windows, signin=signin)
    port = int(url.rstrip('/').rsplit(':', 1)[1])
    return process, url, token, project, lambda: setup(scramjet, where, port=port, windows=windows, signin=signin)[0]


def windows_temp():
    temp = subprocess.run(['cmd.exe', '/c', 'echo %TEMP%'], capture_output=True, text=True, cwd='/mnt/c')
    return subprocess.run(['wslpath', '-u', temp.stdout.strip()], capture_output=True, text=True, check=True).stdout.strip()


def noise_png(width, height):
    """A PNG too large to send as it is: random pixels, which do not compress."""
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    rows = b''.join(b'\0' + os.urandom(width * 3) for _ in range(height))
    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(rows, 1)) + chunk(b'IEND', b'')


# Pastes a small PNG drawn in the page into the message box, as a screenshot is pasted.
PASTE = """async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 120;
  canvas.height = 80;
  canvas.getContext('2d').fillRect(10, 10, 50, 30);
  const blob = await new Promise((done) => canvas.toBlob(done, 'image/png'));
  const data = new DataTransfer();
  data.items.add(new File([blob], 'screenshot.png', {type: 'image/png'}));
  // Firefox's constructor keeps only a DataTransfer's strings, so the files go on the event itself.
  const paste = new ClipboardEvent('paste', {bubbles: true, cancelable: true});
  Object.defineProperty(paste, 'clipboardData', {value: data});
  document.getElementById('prompt').dispatchEvent(paste);
}"""


def browser(url, token, work, far, scheme='light', start_terminal=None, start_acp_client=None, stop_home_agent=None):
    from playwright.sync_api import expect, sync_playwright
    shots = []

    def shot(page, name):
        path = os.path.join(work, '%02d-%s.png' % (len(shots) + 1, name))
        page.screenshot(path=path)
        shots.append(path)

    with sync_playwright() as playwright:
        chromium = launch(playwright)
        phone = chromium.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=2,
                                     color_scheme=scheme)
        page = phone.new_page()
        errors = []
        # WebKit reports what Chromium does not: Playwright's screenshots' own style, which the
        # page's policy refuses, and a ResizeObserver's notification left for the next frame.
        webkit_only = re.compile(r"^Refused to apply a stylesheet because|^ResizeObserver loop completed")
        page.on('pageerror', lambda error: not (WEBKIT and webkit_only.search(str(error))) and errors.append(str(error)))
        # Signed out, the page's first requests are refused: expected.
        # So are a far machine's while the journey holds it down.
        far_down = []
        page.on('console', lambda message: message.type == 'error' and '401' not in message.text
                and not (far_down and '502' in message.text) and not (WEBKIT and webkit_only.search(message.text))
                and errors.append(message.text))
        page.goto(url)
        expect(page.locator('#login')).to_be_visible()
        expect(page.locator('header')).to_be_hidden()
        shot(page, 'sign-in')
        page.fill('#token', 'wrong')
        page.click('#login-form button')
        expect(page.locator('#login-error')).to_contain_text('not this machine')
        shot(page, 'sign-in-refused')
        page.fill('#token', token)
        page.click('#login-form button')
        # A phone opens on the rail, across the page: each machine's open sessions, this browser's
        # settings at its foot; a machine's `+` starts a session there.
        expect(page).to_have_url(re.compile(r'#/$'))
        expect(page.locator('#rail')).to_be_visible()
        expect(page.locator('#home')).to_be_hidden()
        expect(page.locator('#brand')).to_be_hidden()
        expect(page.locator('#sessions')).to_be_hidden()
        expect(page.locator('#rail-machines li.empty')).to_have_text('None open.')
        expect(page.locator('#rail-foot #hide-thinking')).to_be_visible()
        assert page.evaluate("document.querySelector('#rail').offsetWidth >= window.innerWidth - 1")
        shot(page, 'signed-in')
        page.locator('#rail-machines h2 .new').first.click()
        assert re.search(r'#/m/[^/]+$', page.url), page.url
        expect(page.locator('#cwd')).to_be_focused()
        page.click('#new-form button')
        expect(page.locator('#prompt')).to_be_visible()
        expect(page.locator('#options select').first).to_have_value('scripted/scripted')
        # A browser's first start records Flightdeck's version for What's new, showing nothing.
        until(page, "localStorage.getItem('changelogVersion') !== null")
        assert page.evaluate("localStorage.getItem('changelogVersion')") == \
            page.evaluate('fetch("/api/state").then((r) => r.json()).then((s) => s.version)')
        expect(page.locator('#report')).to_be_hidden()
        # The full screen's header banner opens the session: the version, the keys, the context
        # files (outermost first, the project's relative to it), the sets, Claude Code's commands
        # (not a set named `claude`, as the full screen lists them) and the skills.
        banner = page.locator('#transcript .banner')
        expect(banner.locator('.version')).to_have_text(re.compile(r'^v\d+\.\d+\.\d+'))
        expect(banner.locator('.keys')).to_have_text('/ commands \u00b7 ! bash \u00b7 @ files')
        # Under its name row, Scramjet 2.463.0's trail: a `━` per column of the name and version and
        # `▶` past them, left out of a copy, its colors stepped from the background to the accent.
        trail = banner.locator('.named').evaluate('''named => {
            const title = named.querySelector('.title');
            const range = document.createRange();
            range.selectNodeContents(named);
            const after = getComputedStyle(named, '::after');
            return {content: after.content, trail: named.dataset.trail, title: title.textContent, copied: range.toString(),
                    rows: named.getBoundingClientRect().height / parseFloat(getComputedStyle(named).lineHeight),
                    width: parseFloat(after.width) / title.getBoundingClientRect().width,
                    image: after.backgroundImage};
        }''')
        cells = len(trail['title'])
        # Firefox gives the content as `attr(data-trail)`, unresolved.
        assert trail['trail'] == '\u2501' * cells + '\u25b6\ufe0e' and round(trail['rows']) == 2 \
            and trail['content'] in ('"' + trail['trail'] + '"', 'attr(data-trail)') \
            and trail['copied'] == trail['title'] and trail['title'].startswith('scramjet v') \
            and abs(trail['width'] - (cells + 1) / cells) < 0.02 and trail['image'].count('oklab') == 2 * cells, trail
        expect(banner.locator('.heading')).to_have_text(['[Context]', '[Command sets]', '[Commands]', '[Skills]'])
        expect(banner.locator('.list').first).to_have_text(
            os.path.join(work, 'home', 'config', 'scramjet', 'AGENTS.md') + ', AGENTS.md')
        expect(banner.locator('.list').nth(1)).to_have_text('scramjet')
        expect(banner.locator('.list').nth(2)).to_have_text('/claude:stamp')
        names = page.evaluate('''() => {
            const kept = homeDir;
            homeDir = '/home/u/';
            try {
                return [contextName('/srv/p/sub/AGENTS.md', '/srv/p'), contextName('/home/u/.config/AGENTS.md', '/srv/p'),
                    contextName('/home/user/AGENTS.md', '/srv/p'), contextName('/srv/pq/AGENTS.md', '/srv/p'),
                    contextName('C:\\\\p\\\\CLAUDE.md', 'C:\\\\p')];
            } finally { homeDir = kept; }
        }''')
        assert names == ['sub/AGENTS.md', '~/.config/AGENTS.md', '/home/user/AGENTS.md', '/srv/pq/AGENTS.md',
                         'CLAUDE.md'], names
        # As the full screen's rows: names joined by `, `, broken only between names, no `, ` starting a row.
        skills = banner.locator('.list').last
        expect(skills).to_have_text(', '.join(skills.locator('.listed').evaluate_all(
            'items => items.map(item => item.lastChild.textContent)')))
        assert skills.evaluate('''list => {
            const left = list.getBoundingClientRect().left;
            const rows = [...list.querySelectorAll('.listed')].filter((item, i, all) => !i || item.offsetTop > all[i - 1].offsetTop);
            return rows.length > 1 && rows.slice(1).every(item => item.querySelector('.separator').getBoundingClientRect().right <= left + 0.5);
        }'''), 'the skills are not on rows as the full screen has them'
        # A path wider than a phone's row is cut with `…` at the row's edge, as the full screen cuts it.
        assert banner.locator('.list').first.evaluate('''list => {
            const item = list.querySelector('.listed'), edge = list.getBoundingClientRect().right;
            return item.scrollWidth > item.clientWidth && getComputedStyle(item).textOverflow === 'ellipsis'
                && item.getBoundingClientRect().right <= edge + 0.5;
        }'''), 'the context path is not cut with an ellipsis at the row\'s edge'
        shot(page, 'banner')
        # As the full screen's editor, the box is a row per line of text, to 30% of the window.
        rows = '''box => { const style = getComputedStyle(box);
            return [box.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom), parseFloat(style.lineHeight),
                    box.scrollHeight - box.clientHeight]; }'''
        page.fill('#prompt', 'one')
        height, line, hidden = page.locator('#prompt').evaluate(rows)
        assert abs(height - line) < 1, (height, line)
        # Three rows shown whole (WebKit lays a row out a whole pixel high: 18 for 18.9).
        page.fill('#prompt', 'one\ntwo\nthree')
        height, line, hidden = page.locator('#prompt').evaluate(rows)
        assert 2.5 * line < height < 3.5 * line and hidden <= 1, (height, line, hidden)
        page.fill('#prompt', '\n'.join(['line'] * 80))
        box = page.locator('#prompt').evaluate('box => [box.offsetHeight, box.scrollHeight, window.innerHeight]')
        assert abs(box[0] - 0.3 * box[2]) < 1 and box[1] > box[0], box
        page.fill('#prompt', '')
        # The session's commands, offered as `/` and a name is typed, matched fuzzily as the
        # full screen's: Tab puts the chosen one in (Enter would send it, as below for /help).
        page.type('#prompt', '/troub')
        expect(page.locator('#commands li').first).to_contain_text('/scramjet:troubleshoot')
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('/scramjet:troubleshoot ')
        expect(page.locator('#commands')).to_be_hidden()
        page.fill('#prompt', '')
        page.type('#prompt', '/mdl')
        expect(page.locator('#commands li').first).to_contain_text('\u2192 /model')
        # As the full screen's rows: five around the chosen one, its `→`, the position below.
        page.fill('#prompt', '')
        page.type('#prompt', '/m')
        rows = page.locator('#commands li[role=option]')
        expect(rows).to_have_count(5)
        expect(rows.nth(0)).to_contain_text('\u2192 /mcp')
        expect(rows.nth(1)).to_contain_text('  /model')
        expect(page.locator('#commands .position')).to_have_text(re.compile(r'^  \(1/\d+\)$'))
        page.keyboard.press('ArrowDown')
        expect(rows.nth(1)).to_contain_text('\u2192 /model')
        expect(page.locator('#commands .position')).to_have_text(re.compile(r'^  \(2/\d+\)$'))
        shot(page, 'commands')
        page.fill('#prompt', '')
        # A built-in's argument, as the full screen's: `/model `'s models by id with their
        # provider, Enter putting the chosen one's reference in; a pick closes the list until
        # typing or Tab.
        page.type('#prompt', '/model thin')
        expect(page.locator('#commands li.chosen')).to_contain_text('\u2192 thinker')
        page.keyboard.press('Enter')
        expect(page.locator('#prompt')).to_have_value(re.compile(r'^/model \w+/thinker$'))
        expect(page.locator('#commands')).to_be_hidden()
        # `/mcp`'s actions, then `all` and the session's servers.
        page.fill('#prompt', '')
        page.type('#prompt', '/mcp ')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 reconnect', '  enable', '  disable'])
        page.type('#prompt', 'r')
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('/mcp reconnect')
        expect(page.locator('#commands')).to_be_hidden()
        page.keyboard.press('Tab')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 reconnect'])
        page.keyboard.press('Escape')
        expect(page.locator('#commands')).to_be_hidden()
        page.type('#prompt', ' ')
        expect(page.locator('#commands li').first).to_have_text('\u2192 all')
        expect(page.locator('#commands')).to_contain_text('notes')
        expect(page.locator('#commands')).to_contain_text('broken')
        page.type('#prompt', 'no')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 notes'])
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('/mcp reconnect notes')
        page.fill('#prompt', '')
        # One typed in full is sent at once by Enter.
        page.type('#prompt', '/autopilot status')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 status'])
        page.keyboard.press('Enter')
        expect(page.locator('#prompt')).to_have_value('')
        expect(page.locator('#transcript')).to_contain_text('Autopilot')
        # The project's files, offered as an `@` word is typed: a file is followed by a space, a
        # directory's entries come next.
        page.fill('#prompt', '')
        page.type('#prompt', 'see @note')
        expect(page.locator('#commands li').first).to_contain_text('notes.txt')
        expect(page.locator('#commands li.chosen')).to_contain_text('notes.txt')
        page.keyboard.press('Enter')
        expect(page.locator('#prompt')).to_have_value('see @notes.txt ')
        page.type('#prompt', 'and @do')
        expect(page.locator('#commands li').first).to_contain_text('docs/')
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('see @notes.txt and @docs/')
        expect(page.locator('#commands li').first).to_contain_text('guide.md')
        shot(page, 'files')
        page.keyboard.press('Escape')
        expect(page.locator('#commands')).to_be_hidden()
        # As Scramjet 2.444.0's Ctrl+Z and Ctrl+Y, over what a choice put in too.
        if UNDO:
            page.keyboard.press(UNDO)
            expect(page.locator('#prompt')).to_have_value('see @notes.txt and @do')
            page.keyboard.press(REDO)
            expect(page.locator('#prompt')).to_have_value('see @notes.txt and @docs/')
        page.keyboard.press('Escape')
        expect(page.locator('#commands')).to_be_hidden()
        page.fill('#prompt', '')
        # Tab completes a path as the full screen's: one entry put in at once, several listed
        # (directories first), the list following the word typed; a pick adds no space.
        page.type('#prompt', 'look at do')
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('look at docs/')
        expect(page.locator('#prompt')).to_be_focused()
        page.keyboard.press('Tab')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 guide.md', '  readme.md'])
        shot(page, 'paths')
        page.type('#prompt', 'R')
        expect(page.locator('#commands li[role=option]')).to_have_text(['\u2192 readme.md'])
        page.keyboard.press('Enter')
        expect(page.locator('#prompt')).to_have_value('look at docs/readme.md')
        expect(page.locator('#commands')).to_be_hidden()
        page.type('#prompt', ' and "no')
        page.keyboard.press('Tab')
        expect(page.locator('#prompt')).to_have_value('look at docs/readme.md and "notes.txt"')
        page.fill('#prompt', '')
        page.fill('#prompt', 'Run a command')
        page.click('#send')
        expect(page.locator('#ask-pane')).to_be_visible()
        # The command whole, as its card's title, and not its input as JSON.
        expect(page.locator('#ask-title')).to_have_text('Allow: bash')
        expect(page.locator('#ask-body pre.command')).to_have_text('echo hello from the agent  # ' + LONG)
        expect(page.locator('#ask-body')).not_to_contain_text('"command"')
        # As the full screen's call's block, while it asks and once answered.
        expect(page.locator('.tool .approval')).to_have_text('Waiting for approval')
        # As the full screen's status line, while the turn waits for the approval.
        expect(page.locator('#status')).to_have_text(re.compile(r'^Waiting for you( \d+s)?$'))
        expect(page.locator('#status')).to_have_text(re.compile(r'^Waiting for you \d+s$'))
        shot(page, 'permission')
        page.click('#ask-buttons button.primary')
        expect(page.locator('.tool.completed')).to_be_visible()
        expect(page.locator('.tool.completed .approval')).to_have_text('Allowed')
        expect(page.locator('#status')).not_to_contain_text('Waiting for you')
        expect(page.locator('.item.agent').last).to_contain_text('streams slowly')
        expect(page.locator('#status')).to_have_text(re.compile(r'^[\u2800-\u28ff] Responding( \d+s)? \(Esc to interrupt\)$'))
        expect(page.locator('#status .spinner')).to_have_count(1)
        shot(page, 'streaming')
        # Back in the middle of the turn: the page reloads and catches up from the relay.
        page.reload()
        expect(page.locator('.item.user').first).to_contain_text('Run a command')
        expect(page.locator('#transcript .banner .heading').first).to_have_text('[Context]')
        expect(page.locator('.tool.completed')).to_be_visible()
        expect(page.locator('#cancel')).to_be_visible()
        # A message sent meanwhile with Tab, which completes no path there, as the full screen's
        # follow-up, waits under the status line as the full screen's row, out of the conversation,
        # also after a reload, and goes in where the agent takes it, when it would have stopped.
        page.fill('#prompt', 'Also say goodbye')
        page.press('#prompt', 'Tab')
        queued = page.locator('#queued > div')
        expect(queued).to_have_text(['Follow-up: Also say goodbye'])
        expect(page.locator('#transcript')).not_to_contain_text('Also say goodbye')
        page.reload()
        expect(queued).to_have_text(['Follow-up: Also say goodbye'])
        tops = page.evaluate("['status', 'queued', 'prompt-form'].map((id) => document.getElementById(id).getBoundingClientRect().top)")
        assert tops == sorted(tops), tops
        shot(page, 'queued')
        expect(page.locator('#cancel')).to_be_hidden(timeout=30000)
        expect(page.locator('#queued')).to_be_hidden()
        expect(queued).to_have_count(0)
        expect(page.locator('.item.agent').nth(1)).to_contain_text('word by word. This answer')
        expect(page.locator('.item.user').last).to_have_text('Also say goodbye')
        expect(page.locator('.item.agent').last).to_have_text('Goodbye.')
        order = page.locator('#transcript .item.user, #transcript .item.agent').all_text_contents()
        assert order[-2:] == ['Also say goodbye', 'Goodbye.'], order
        assert page.locator('.item.agent').count() == 3, page.locator('.item.agent').count()
        # A call's card is open, as the full screen shows it: the tool's name, its whole title and
        # its output; its input waits behind its own toggle.
        title = page.locator('.tool summary .name').first
        lines = "(node) => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))"
        assert title.evaluate(lines) > 2, title.evaluate(lines)
        # Its first row beside the name, as the full screen's, not a row of its own under it.
        tops = page.locator('.tool > summary').first.evaluate(
            "(s) => ['.tool-name', '.name'].map((part) => Math.round(s.querySelector(part).getBoundingClientRect().top))")
        assert tops[0] == tops[1], tops
        # The rule goes on from the first row's end, under the title, whose text covers it in the card's color.
        drawn = page.locator('.tool > summary').first.evaluate(
            "(s) => { const [name, words] = [s.querySelector('.name'), s.querySelector('.name > .words')];"
            " return [getComputedStyle(name).backgroundImage.startsWith('linear-gradient'),"
            " getComputedStyle(words).backgroundColor === getComputedStyle(s.parentNode).backgroundColor]; }")
        assert drawn == [True, True], drawn
        expect(page.locator('.tool summary .tool-name').first).to_have_text('bash')
        expect(page.locator('.tool summary .state').first).to_have_text('\u2713')
        expect(page.locator('.tool summary .state').first).to_have_attribute('aria-label', 'done')
        expect(page.locator('.tool .output').first).to_have_text('hello from the agent')
        expect(page.locator('.tool pre.input').first).to_be_hidden()
        # A core notice as the full screen's: `!` in the warning color, both its lines.
        warning = page.locator('.item.notice.warning').filter(has_text='MCP server broken is not available')
        expect(warning).to_have_count(1)
        expect(warning).to_contain_text('or now with /mcp reconnect.')
        assert warning.evaluate("(node) => getComputedStyle(node, '::before').content") == '"!"'
        # The bar's left packed as the full screen's at a phone's width: the place cut on its row, the
        # name and autopilot on the next together, no ` \u00b7 ` taking room at a row's start.
        top = "(node) => Math.round(node.getBoundingClientRect().top)"
        place, name, modes = (page.locator(id).evaluate(top) for id in ('#place-text', '#place-name', '#place-autopilot'))
        assert place < name == modes, (place, name, modes)
        left = page.locator('#place-name').evaluate("(node) => node.getBoundingClientRect().left - node.parentNode.parentNode.getBoundingClientRect().left")
        assert abs(left) < 1, left
        # Its right as the full screen's: a row of figures ending at the edge, no ` \u00b7 ` left after
        # it, each row one line high.
        box = "(node) => { const r = node.getBoundingClientRect(); return [r.top, r.right, r.height]; }"
        usage, options, bar = (page.locator(id).evaluate(box) for id in ('#usage', '#options', '#bar'))
        if usage[0] != options[0]:
            assert abs(usage[1] - bar[1]) < 1, (usage, bar)
        assert abs(usage[2] - page.locator('#place-text').evaluate(box)[2]) < 1, usage
        shot(page, 'turn-done')
        # Closed, a long title takes two lines, its state beside it.
        page.click('.tool summary')
        assert title.evaluate(lines) == 2, title.evaluate(lines)
        expect(page.locator('.tool .output').first).to_be_hidden()
        page.click('.tool summary')
        # As the full screen's status line: the wait since the turn ended, which a reload keeps
        # counting and typing ends.
        expect(page.locator('#status')).to_have_text(re.compile(r'^Waiting for you( \d+s)?$'))
        expect(page.locator('#status')).to_have_text(re.compile(r'^Waiting for you ([2-9]|\d\d)s$'))
        page.reload()
        expect(page.locator('#status')).to_have_text(re.compile(r'^Waiting for you ([2-9]|\d\d)s$'))
        page.fill('#prompt', 'x')
        expect(page.locator('#status')).to_have_text('')
        page.fill('#prompt', '')
        # As the full screen's Up and Down: within the text typed, then the session's prompts
        # from the first row, back to the text typed from the last.
        page.fill('#prompt', 'one\ntwo')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('one\ntwo')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('Also say goodbye')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('Run a command')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('Run a command')
        page.press('#prompt', 'ArrowDown')
        expect(page.locator('#prompt')).to_have_value('Also say goodbye')
        page.press('#prompt', 'ArrowDown')
        expect(page.locator('#prompt')).to_have_value('one\ntwo')
        # A walk through them is undone at once, as the full screen's.
        page.press('#prompt', 'ArrowUp')
        page.press('#prompt', 'ArrowUp')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('Run a command')
        if UNDO:
            page.keyboard.press(UNDO)
            expect(page.locator('#prompt')).to_have_value('one\ntwo')
            page.keyboard.press(REDO)
            expect(page.locator('#prompt')).to_have_value('Run a command')
            page.keyboard.press(UNDO)
            expect(page.locator('#prompt')).to_have_value('one\ntwo')
        else:
            for _ in range(3):
                page.press('#prompt', 'ArrowDown')
            expect(page.locator('#prompt')).to_have_value('one\ntwo')
        # A line the box wraps: Up from its last row stays in it.
        long = 'a line long enough to wrap ' * 4
        page.fill('#prompt', long)
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value(long)
        page.locator('#prompt').evaluate('area => area.setSelectionRange(3, 3)')
        page.press('#prompt', 'ArrowUp')
        expect(page.locator('#prompt')).to_have_value('Also say goodbye')
        page.press('#prompt', 'ArrowDown')
        expect(page.locator('#prompt')).to_have_value(long)
        page.fill('#prompt', '')
        # A second browser, a desktop's, sees the same session.
        desk = chromium.new_context(viewport={'width': 1280, 'height': 800}, color_scheme=scheme,
                                    permissions=(['clipboard-read'] if WEBKIT else ['notifications'] if FIREFOX
                                                 else ['clipboard-read', 'clipboard-write', 'notifications']))
        desk.add_cookies(phone.cookies())
        desk.add_init_script(NOTIFY_SPY)
        # Signed out on a desktop too, the same box; signed in, a note where no session is chosen.
        stranger = chromium.new_context(viewport={'width': 1280, 'height': 800}, color_scheme=scheme).new_page()
        stranger.goto(url)
        expect(stranger.locator('#login .frame')).to_be_visible()
        shot(stranger, 'sign-in-desktop')
        # Signed in there, the rail's foot signs that browser out alone; the cookie goes with it.
        stranger.fill('#token', token)
        stranger.click('#login-form button')
        expect(stranger.locator('#rail-foot .signout')).to_be_visible()
        shot(stranger, 'desktop-rail-foot')
        stranger.click('#rail-foot .signout')
        expect(stranger.locator('#login .frame')).to_be_visible()
        expect(stranger.locator('#rail')).to_be_hidden()
        assert not [c for c in stranger.context.cookies() if c['name'] == 'flightdeck' and c['value']]
        stranger.reload()
        expect(stranger.locator('#login .frame')).to_be_visible()
        stranger.context.close()
        other = desk.new_page()
        # This browser's clock an hour ahead of the machines': what they stamp is still timed by theirs.
        other.add_init_script('{ const now = Date.now; Date.now = () => now() + 3600000; }')
        other.goto(url)
        # No session shown here yet: the rail, every machine's open sessions, the phone's done turn
        # among them, beside a place to start one.
        expect(other.locator('#rail-machines li.session:not(.saved)')).to_have_count(1)
        expect(other.locator('#rail-machines li.session:not(.saved).done .mark')).to_have_text('\u2713')
        # Under it, how the turn came out: its last reply's first line, the server's own record.
        expect(other.locator('#rail-machines li.session:not(.saved).done .outcome')).to_have_text('Goodbye.')
        expect(other.locator('#rail-waiting')).to_be_empty()
        expect(other.locator('#sessions')).to_be_hidden()
        expect(other.locator('#home .lead')).to_have_text('Choose a session or start one.')
        expect(other.locator('#brand')).to_be_visible()
        expect(other.locator('#start-machine')).to_have_value('')
        expect(other.locator('#start-cwd')).to_have_value(os.path.join(work, 'home', 'project'))
        shot(other, 'desktop-home')
        # A machine's place: its line, saved sessions, usage, providers and settings, across the page;
        # its open sessions are the rail's alone.
        other.locator('#rail-machines .mname').first.click()
        assert re.search(r'#/m/[^/]+$', other.url), other.url
        expect(other.locator('#home')).to_be_hidden()
        expect(other.locator('#open')).to_have_count(0)
        expect(other.locator('#machine-line')).to_contain_text(re.compile(r'home \u00b7 Scramjet \S+ \u00b7 Flightdeck \S+'))
        # The daily check's newer release (the journey's own list, never GitHub's): beside home in the
        # rail and on its place; the far machine's list holds none newer.
        expect(other.locator('#machine-line .update')).to_contain_text(
            re.compile(r'^Flightdeck 99\.0\.0 is out \((\S+) runs \S+\): run `flightdeck update` on \1, then restart'))
        expect(other.locator('#rail-machines h2').first.locator('.update')).to_have_text('\u2191 99.0.0')
        expect(other.locator('#rail-machines h2').filter(has_text=re.compile(r'^far')).locator('.update')).to_have_count(0)
        # The scripted model has no prices: its cost is not known, `$?` as the full screen's `/usage`.
        expect(other.locator('#machine-usage tr').filter(has_text='Today').locator('td').last).to_have_text('$?')
        expect(other.locator('#machine-usage tr').filter(has_text='scripted/scripted')).to_be_visible()
        expect(other.locator('#provider-keys .key-row').filter(has_text='scripted')).to_be_visible()
        # Beside the rail, which stands beside every place from 900px.
        expect(other.locator('#rail')).to_be_visible()
        assert other.evaluate("document.querySelector('#sessions').offsetWidth"
                              " + document.querySelector('#rail').offsetWidth >= window.innerWidth - 1")
        expect(other.locator('header')).to_be_hidden()
        other.click('#reload-settings')
        expect(other.locator('#reload-said')).to_have_text('Settings, command sets and models read again.')
        shot(other, 'desktop-machine')
        other.go_back()
        expect(other.locator('#home')).to_be_visible()
        # Notifications on: one when a turn ends out of sight, and a count in the tab's title.
        if not WEBKIT:
            other.check('#rail-foot input.notify')
            expect(other.locator('#notify')).to_be_checked()
            assert other.evaluate("navigator.serviceWorker.ready.then((worker) => worker.active.scriptURL)").endswith('/sw.js')
        other.click('#rail-machines li.session:not(.saved)')
        expect(other.locator('.item.user').first).to_contain_text('Run a command')
        # The rail beside it, the session marked there; the line atop it names its machine and project.
        home_rail = other.locator('#rail-machines > section').first.locator('li.session:not(.terminal, .saved)')
        expect(home_rail).to_have_class(re.compile(r'\bcurrent\b'))
        expect(other.locator('#sessions')).to_be_hidden()
        expect(other.locator('#crumbs')).to_contain_text(os.path.join(work, 'home', 'project'))
        # Each place has an address: back leaves the session for `#/`, forward returns.
        assert re.search(r'#/m/[^/]+/s/[^/]+$', other.url), other.url
        other.go_back()
        expect(other.locator('#view')).to_be_hidden()
        expect(other.locator('#home')).to_be_visible()
        assert other.url.endswith('#/'), other.url
        other.go_forward()
        expect(other.locator('.item.user').first).to_contain_text('Run a command')
        # Enter sends, as in the full screen; Shift+Enter is a new line.
        other.fill('#prompt', 'Ag')
        other.keyboard.press('Shift+Enter')
        expect(other.locator('#prompt')).to_have_value('Ag\n')
        other.fill('#prompt', 'Again')
        other.keyboard.press('Enter')
        expect(other.locator('#prompt')).to_have_value('')
        other.evaluate('window.outOfSight = true')
        # An edit in the project, shown as its lines removed and added.
        edit = other.locator('.tool.completed').nth(1)
        expect(edit.locator('.diff .del')).to_have_text(['-2 two'])
        expect(edit.locator('.diff .add')).to_have_text(['+2 2', '+3 three'])
        expect(edit.locator('.diff .same').first).to_have_text(' 1 one')
        expect(page.locator('.tool.completed').nth(1).locator('.diff .add')).to_have_count(2)
        # A long edit's diff as the full screen's: its first 40 rows, a lone pair's changed words marked.
        long_edit = other.locator('.tool.completed').nth(5)
        expect(long_edit.locator('.diff .changed')).to_have_text(['first', '1st'])
        expect(long_edit.locator('.diff .more')).to_have_text(re.compile(r'^\u2026 \(\d+ more lines, 46 total, show all\)$'))
        long_edit.locator('.diff .more').click()
        expect(long_edit.locator('.diff > div')).to_have_count(46)
        expect(long_edit.locator('.diff > .add').last).to_have_text('+25 row 25')
        # A file written or read shows as its text, in its language's colors as the full screen's.
        written = other.locator('.tool.completed').nth(2)
        expect(written.locator('.output code')).to_have_text('def hello():\n    return "world"')
        expect(written.locator('.output .syntax-keyword').first).to_have_text('def')
        expect(written.locator('.diff')).to_have_count(0)
        read = other.locator('.tool.completed').nth(3)
        expect(read.locator('.output code .syntax-keyword').first).to_have_text('fn')
        expect(read.locator('.output code')).to_have_text('\n'.join('fn f%d() {}' % n for n in range(1, 11)))
        # Scrolled to first, so the items it brings into sight are laid out before the click.
        read.locator('.more').scroll_into_view_if_needed()
        other.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
        read.locator('.more').click()
        expect(read.locator('.output code .syntax-function').last).to_have_text('f12')
        # A Markdown file read shows as a document, its first source lines, then the read's note.
        document = other.locator('.tool.completed').nth(4)
        expect(document.locator('.output .md h1')).to_have_text('Title')
        expect(document.locator('.output .md strong')).to_have_text('bold')
        expect(document.locator('.output .md li')).to_have_text(['item %d' % n for n in range(4, 11)])
        expect(document.locator('.more')).to_have_text('\u2026 (2 more source lines, 12 total, show all)')
        expect(document.locator('.output')).to_contain_text('[Showing lines 1-12 of 14. Use offset=13 to continue.]')
        document.scroll_into_view_if_needed()
        shot(other, 'markdown-read')
        document.locator('.more').click()
        expect(document.locator('.output .md li')).to_have_count(9)
        expect(document.locator('.more')).to_have_count(0)
        expect(document.locator('.output')).to_contain_text('Use offset=13')
        # The user's display settings, followed as the settings file changes: thinking hidden (the
        # full screen's Ctrl+T, saved) and a Markdown file read shown as its source.
        settings_path = os.path.join(work, 'home', 'config', 'scramjet', 'settings.json')
        with open(settings_path) as file:
            settings = json.load(file)
        with open(settings_path, 'w') as file:
            json.dump(dict(settings, hideThinkingBlock=True, markdown={'toolDisplay': 'source'}), file)
        expect(other.locator('#hide-thinking')).to_be_checked()
        expect(other.locator('.item.thought p')).to_be_hidden()
        expect(document.locator('.output .md')).to_have_count(0)
        expect(document.locator('.output code')).to_contain_text('# Title')
        expect(page.locator('#hide-thinking')).to_be_checked()
        # This browser's choice holds while the setting stays as it was when chosen.
        other.uncheck('#hide-thinking')
        expect(other.locator('#hide-thinking')).not_to_be_checked()
        expect(other.locator('.item.thought p')).to_be_visible()
        expect(page.locator('#hide-thinking')).to_be_checked()
        with open(settings_path, 'w') as file:
            json.dump(settings, file)
        expect(page.locator('#hide-thinking')).not_to_be_checked()
        expect(other.locator('#hide-thinking')).not_to_be_checked()
        # The full screen's other bottoms, followed as the setting changes.
        top = lambda selector: other.locator(selector).evaluate('n => n.getBoundingClientRect().top')
        for name in ('pi', 'boxed', 'composer', 'bar'):
            with open(settings_path, 'w') as file:
                json.dump(dict(settings, bottom=name), file)
            expect(other.locator('#prompt-form')).to_have_attribute('data-bottom', name)
            expect(other.locator('#options .mark')).to_be_visible() if name == 'bar' else expect(other.locator('#options .mark')).to_be_hidden()
            if name == 'pi':
                expect(other.locator('#usage')).to_contain_text(re.compile(r'^\u2191[\d.]+k? \u2193[\d.]+k?.* [\d.]+k/200k \(\d+\.\d%\)$'))
                assert top('#bar-where') < top('#figures'), 'pi: where the session is comes first'
            elif name == 'bar':
                expect(other.locator('#usage')).to_contain_text('\u2501')
            else:
                expect(other.locator('#usage')).to_contain_text(re.compile(r'^(\d+tok/s \u00b7 )?[\d.]+k/200k \(\d+\.\d%\)'))
                expect(other.locator('#usage')).not_to_contain_text('\u2501')
                # Both on the prompt's band, with no edge, after the mark in the level's color:
                # `boxed`'s `>` (as Gemini CLI's), `composer`'s bold `\u203a` (as Codex's).
                line = other.locator('#prompt-line').evaluate(
                    "n => { const s = getComputedStyle(n), mark = getComputedStyle(n, '::before');"
                    " return [s.borderLeftWidth, s.backgroundColor, mark.content, mark.fontWeight, mark.color,"
                    " getComputedStyle(document.getElementById('prompt-form')).getPropertyValue('--level')]; }")
                assert line[0] == '0px' and line[1] != 'rgba(0, 0, 0, 0)', (name, line)
                assert line[2] == ('">"' if name == 'boxed' else '"\u203a"'), (name, line)
                assert (int(line[3]) >= 700) == (name == 'composer'), (name, line)
                if name == 'boxed':
                    # Gemini CLI's footer: each part's label over its value, where the session is
                    # on a row and what it uses on the next at this width, the model first.
                    expect(other.locator('#bar')).to_have_attribute('data-columns', 'two')
                    # Firefox gives the computed `content` unresolved, as `attr(data-label)`.
                    label = lambda selector: other.locator(selector).evaluate(
                        "n => { const c = getComputedStyle(n, '::before').content;"
                        " return c === 'attr(data-label)' ? JSON.stringify(n.dataset.label) : c; }")
                    assert [label(id) for id in ('#place-where', '#options')] == ['"workspace"', '"/model"'], name
                    assert top('#place-where') < top('#options') == top('[data-label=context]'), name
                    lefts = other.evaluate("() => ['#place-where', '#options', '[data-label=context]']"
                                           ".map((id) => document.querySelector(id).getBoundingClientRect().left)")
                    assert abs(lefts[0] - lefts[1]) < 1 and lefts[1] < lefts[2], lefts
                    assert other.locator('#bar .between:visible').count() == 0, name
                else:
                    assert top('#figures') < top('#bar-where'), name
            # A prompt in the box's place framed as the bottom frames the box.
            expect(other.locator('#held')).to_have_attribute('data-bottom', name)
            frame = other.evaluate("() => { const pane = document.createElement('div'); pane.className = 'pane';"
                                   " document.getElementById('held').append(pane); const style = getComputedStyle(pane);"
                                   " const shown = [style.borderBottomWidth, style.borderTopLeftRadius, style.borderLeftWidth];"
                                   " pane.remove(); return shown; }")
            assert (frame[0] != '0px') == (name != 'composer'), (name, frame)
            assert (frame[1] != '0px') == (name == 'boxed'), (name, frame)
            assert (frame[2] != '0px') == (name == 'boxed'), (name, frame)
            shot(other, 'bottom-' + name)
        # The full screen's panels look, followed as the setting changes; any other look is tinted.
        before = lambda selector: other.locator(selector).first.evaluate('n => getComputedStyle(n, "::before").content')
        with open(settings_path, 'w') as file:
            json.dump(dict(settings, look='panels'), file)
        expect(other.locator('body')).to_have_attribute('data-look', 'panels')
        assert before('.item.agent') == 'none', 'panels: no mark before a reply'
        heading = other.locator('.tool.completed > summary').first
        assert heading.locator('.state').evaluate('n => n.getBoundingClientRect().left') > \
            heading.locator('.tool-name').evaluate('n => n.getBoundingClientRect().left'), 'panels: how it went at the right'
        shot(other, 'look-panels')
        for selector in ('.item.user', '.item.sent, .item.compaction'):
            if other.locator(selector).count():
                other.locator(selector).first.evaluate('n => n.scrollIntoView()')
                shot(other, 'look-panels-' + selector.split('.')[2].strip(', '))
        with open(settings_path, 'w') as file:
            json.dump(dict(settings, look='cards'), file)
        expect(other.locator('body')).to_have_attribute('data-look', 'tinted')
        assert before('.item.agent') != 'none', 'tinted: a mark before a reply'
        # The full screen's other banners, followed as the setting changes (`header` when not set).
        banner = other.locator('#transcript .item.banner')
        for name in ('plain', 'card', 'logo'):
            with open(settings_path, 'w') as file:
                json.dump(dict(settings, banner=name), file)
            expect(banner).to_have_attribute('data-form', name)
            banner.evaluate('n => n.scrollIntoView()')
            if name == 'plain':
                said = banner.locator('.said').evaluate('n => n.textContent')
                assert re.fullmatch(r'scramjet \u00b7 \S+ \u00b7 /\S+\nsession /\S+\.jsonl', said), said
            elif name == 'card':
                expect(banner.locator('legend')).to_have_text(re.compile(r'^scramjet v\d+\.\d+\.\d+$'))
                expect(banner.locator('.card .label')).to_have_text(['model', 'project', 'context', 'loaded'])
                expect(banner.locator('.card .value').last).to_contain_text('1 command set')
            else:
                expect(banner.locator('.art')).to_be_visible()
                expect(banner.locator('.mark')).to_have_text('RS')
                expect(banner.locator('.said .version')).to_have_text(re.compile(r'^v\d+\.\d+\.\d+$'))
            expect(banner.locator('.heading')).to_have_count(0)
            shot(other, 'banner-' + name)
        with open(settings_path, 'w') as file:
            json.dump(settings, file)
        expect(banner).to_have_attribute('data-form', 'header')
        expect(banner.locator('.heading').first).to_have_text('[Context]')
        document = other.locator('.tool.completed').nth(4)
        expect(document.locator('.output .md h1')).to_have_text('Title')
        written = other.locator('.tool.completed').nth(2)
        written.scroll_into_view_if_needed()
        shot(other, 'file-cards')
        # Diffs show without a tap; the edit's input is a tap further.
        expect(edit).to_have_attribute('open', '')
        expect(edit.locator('pre.input')).to_be_hidden()
        edit.locator('.input-box > summary').click()
        expect(edit.locator('pre.input')).to_contain_text('"oldText": "two\\nfour"')
        shot(other, 'edit')
        expect(page.locator('.item.agent').last).to_contain_text('Second answer.')
        expect(other.locator('.item.agent').last).to_contain_text('Second answer.')
        if not WEBKIT:
            until(other, 'window.notified.length > 0')
            assert other.evaluate('window.notified') == [{'title': 'Run a command', 'body': 'Finished'}], other.evaluate('window.notified')
            expect(other).to_have_title('(1) Flightdeck')
            other.evaluate("window.outOfSight = false; window.dispatchEvent(new Event('focus'))")
            expect(other).to_have_title('Flightdeck')
        if not WEBKIT and not FIREFOX:
            # Pressed, a notification's worker brings the page back to its session (headless
            # Firefox shows none, and Playwright reaches a worker only in Chromium).
            worker = desk.service_workers[0]
            assert worker.evaluate('self.registration.getNotifications().then((shown) => shown.length)') == 1
            chosen = other.evaluate('current')
            other.evaluate('showList()')
            expect(other.locator('#view')).to_be_hidden()
            worker.evaluate('''(session) => self.clients.matchAll({type: 'window', includeUncontrolled: true})
                .then((pages) => pages[0].postMessage({machine: '', session}))''', chosen)
            expect(other.locator('#view')).to_be_visible()
            assert other.evaluate('current') == chosen
        # The model's thinking shows as the full screen's, as Markdown, until this browser hides
        # it (the full screen's Ctrl+T) behind a line.
        thought = other.locator('.item.thought')
        expect(thought.locator('strong')).to_have_text('the notes')
        expect(thought.locator('code')).to_have_text('lines.rs')
        before = "(node) => getComputedStyle(node, '::before').content"
        assert thought.evaluate(before) == 'none', thought.evaluate(before)
        # This browser's settings are at the rail's foot.
        other.check('#hide-thinking')
        expect(thought.locator('p')).to_be_hidden()
        assert thought.evaluate(before) == '"Thinking..."', thought.evaluate(before)
        thought.scroll_into_view_if_needed()
        shot(other, 'thinking-hidden')
        other.reload()
        expect(other.locator('#hide-thinking')).to_be_checked()
        expect(thought.locator('p')).to_be_hidden()
        other.uncheck('#hide-thinking')
        expect(thought.locator('p')).to_be_visible()
        # A read's heading as the full screen's: its path in the accent, the lines it read apart.
        read = other.locator('.tool').filter(has=other.locator('.tool-name', has_text=re.compile('^read$'))).last
        expect(read.locator('summary .path')).to_have_text('docs/readme.md')
        expect(read.locator('summary .range')).to_have_text(re.compile(r'^:1-12$'))
        # Rendered as Markdown, links showing their target, nothing loaded or run.
        answer = other.locator('.item.agent').last
        expect(answer.locator('li strong')).to_have_text('bold')
        expect(answer.locator('a').first).to_have_attribute('href', 'https://example.com/docs')
        expect(answer.locator('.target').first).to_have_text(' (https://example.com/docs)')
        expect(answer.locator('pre code')).to_have_text(CODE)
        # A line too wide wraps under its own indentation, as the full screen's, not scrolled.
        wrapped = answer.locator('pre code .line').nth(1).evaluate('''(line) => {
            const pre = line.closest('pre'), range = document.createRange();
            range.selectNodeContents(line);
            const starts = new Map();
            for (const rect of range.getClientRects()) {
                const top = Math.round(rect.top);
                starts.set(top, Math.min(starts.get(top) ?? Infinity, rect.left));
            }
            const lefts = [...starts.values()];
            return {scrolls: pre.scrollWidth > pre.clientWidth, hang: line.style.getPropertyValue('--hang'),
                    rows: lefts.length, under: Math.round(lefts.at(-1) - lefts[0])}
        }''')
        assert not wrapped['scrolls'] and wrapped['hang'] == '2ch' and wrapped['rows'] > 1 and wrapped['under'] > 0, wrapped
        # Broken only at spaces, as the full screen's: a hyphenated word kept whole on one row.
        rows = answer.locator('pre code .line').nth(1).locator('.word').evaluate_all('''(words) => words.map((word) => {
            const range = document.createRange();
            range.selectNodeContents(word);
            return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
        })''')
        assert len(rows) == 12 and set(rows) == {1}, rows
        # One longer than a row starts its own row, is cut at the edge, and the text after it goes on
        # after its end, as the full screen's `Wrap`.
        cut = answer.locator('p .word', has_text='long-directory').evaluate('''(word) => {
            const range = document.createRange();
            range.selectNodeContents(word);
            const rects = [...range.getClientRects()];
            range.setStart(word.nextSibling, 1);
            range.setEnd(word.nextSibling, 4);
            const after = range.getBoundingClientRect();
            range.selectNodeContents(word.previousSibling);
            const before = [...range.getClientRects()].at(-1);
            return {rows: new Set(rects.map((rect) => Math.round(rect.top))).size, left: rects[0].left - word.parentNode.getBoundingClientRect().left,
                    own: rects[0].top > before.top, after: Math.round(after.top) === Math.round(rects.at(-1).top)}
        }''')
        # Where the page's CSS cannot make room for a word (WebKit), a word is a box of its own: the
        # text after a long one goes on below it, and one split across elements breaks as the browser's.
        loose = other.evaluate("document.documentElement.classList.contains('loose-words')")
        assert loose == WEBKIT, loose
        assert cut['rows'] > 1 and abs(cut['left']) < 1 and cut['own'] and cut['after'] != loose, cut
        # A word split across elements kept whole too.
        rows_of_joined = '''(p) => {
            const groups = [];
            for (const word of p.querySelectorAll('.word')) {
                if (word.classList.contains('joined')) groups.at(-1).push(word);
                else groups.push([word]);
            }
            return groups.filter((group) => group.length > 1).map((group) => {
                const range = document.createRange();
                range.setStartBefore(group[0]);
                range.setEndAfter(group.at(-1));
                return new Set([...range.getClientRects()].filter((rect) => rect.width).map((rect) => Math.round(rect.top))).size;
            });
        }'''
        joined = answer.locator('p', has_text='Joined:').evaluate(rows_of_joined)
        assert len(joined) == 24 and (loose or set(joined) == {1}), joined
        expect(answer.locator('th')).to_have_text(['Name', 'Note'])
        expect(answer.locator('td')).to_have_text(['a', 'x', 'b | c', 'y'])
        # Its fences as the full screen shows them, its tags colored as text, never markup.
        expect(answer.locator('pre .fence')).to_have_text(['```html', '```'])
        expect(answer.locator('pre code .syntax-keyword').first).to_have_text('b')
        # And one split by its colors.
        joined = answer.locator('pre code').evaluate(rows_of_joined)
        assert len(joined) == 12 and (loose or set(joined) == {1}), joined
        assert answer.locator('b, img').count() == 0
        expect(page.locator('.item.agent').last.locator('pre code')).to_have_text(CODE)
        # Copied: a code block, the whole message as Markdown, and `/copy` the last one.
        if not WEBKIT:
            clipboard = lambda: other.evaluate('navigator.clipboard.readText()')
            answer.locator('.code-block button.copy').click()
            expect(answer.locator('.code-block button.copy')).to_have_attribute('data-label', 'Copied')
            assert clipboard() == CODE, clipboard()
            answer.locator(':scope > button.copy').click()
            assert clipboard() == SCRIPT[4][0]['text'], clipboard()
            other.evaluate("navigator.clipboard.writeText('')")
            other.fill('#prompt', '/copy')
            other.click('#send')
            expect(other.locator('.item.notice').last).to_have_text('Copied last agent message to clipboard')
            assert clipboard() == SCRIPT[4][0]['text'], clipboard()
        # Ctrl+Q as the full screen's: a reply selected whole quoted as its markdown on a line of
        # its own, part of one as shown; copied too, and the browser's Ctrl+Z takes it back.
        select = """node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }"""
        other.fill('#prompt', 'About this:')
        # Blurred as a press in the conversation would.
        other.locator('#prompt').blur()
        answer.evaluate(select)
        other.keyboard.press('Control+q')
        quote = '\n'.join('> ' + line if line.strip() else '>' for line in SCRIPT[4][0]['text'].rstrip().split('\n'))
        expect(other.locator('#prompt')).to_have_value('About this:\n' + quote + '\n\n')
        expect(other.locator('#prompt')).to_be_focused()
        assert other.evaluate('getSelection().isCollapsed')
        if not WEBKIT:
            other.wait_for_function('text => navigator.clipboard.readText().then((c) => c === text)', arg=SCRIPT[4][0]['text'].rstrip())
        if UNDO:
            other.keyboard.press(UNDO)
            expect(other.locator('#prompt')).to_have_value('About this:')
        other.fill('#prompt', '')
        answer.locator('p').first.click(click_count=3)
        other.keyboard.press('Control+q')
        expect(other.locator('#prompt')).to_have_value('> Second answer.\n\n')
        other.fill('#prompt', '')
        # Copied as the markdown shown (Scramjet 2.432.0): an item and a table selected whole come
        # with their marks, part of a link's label as it is written.
        if not WEBKIT:
            copied = 'text => navigator.clipboard.readText().then((c) => c === text)'
            other.locator('#prompt').blur()
            answer.locator('li').first.evaluate(select)
            other.keyboard.press('Control+c')
            other.wait_for_function(copied, arg='- **bold** and `code`')
            answer.locator('div.table').evaluate(select)
            other.keyboard.press('Control+c')
            other.wait_for_function(copied, arg='| Name | Note |\n|:--|--:|\n| **a** | x |\n| b \\| c | `y` |')
            answer.locator('a').first.evaluate("""link => {
              const range = document.createRange();
              range.setStart(link.firstChild, 4);
              range.setEnd(link.firstChild, 8);
              getSelection().removeAllRanges();
              getSelection().addRange(range);
            }""")
            other.keyboard.press('Control+c')
            other.wait_for_function(copied, arg='docs')
            # With `copyMarkdown` off, the browser's own copy: the text as shown.
            def copies(text):
                answer.locator('li').first.evaluate(select)
                for _ in range(50):
                    other.keyboard.press('Control+c')
                    if clipboard() == text:
                        return
                    time.sleep(0.2)
                assert False, clipboard()
            with open(settings_path, 'w') as file:
                json.dump(dict(settings, copyMarkdown=False), file)
            copies('bold and code')
            with open(settings_path, 'w') as file:
                json.dump(settings, file)
            copies('- **bold** and `code`')
        other.evaluate('getSelection().removeAllRanges()')
        failed = markdown_cases(other)
        assert not failed, '\n'.join(failed)
        shot(other, 'desktop')
        # Images: a photo too large to send as it is, chosen as a file, and a pasted screenshot.
        big = noise_png(2400, 1500)
        other.set_input_files('#attach-file', files=[{'name': 'photo.png', 'mimeType': 'image/png', 'buffer': big}])
        expect(other.locator('#attached li')).to_have_count(1)
        other.evaluate(PASTE)
        other.evaluate(PASTE)
        expect(other.locator('#attached li')).to_have_count(3)
        other.click('#attached li:nth-child(3) button')
        expect(other.locator('#attached li')).to_have_count(2)
        expect(other.locator('#attached li').first).to_contain_text('photo.png')
        shot(other, 'images-attached')
        sent = []
        other.on('request', lambda request: request.url.endswith('/api/rpc') and sent.append(request.post_data_json))
        other.fill('#prompt', 'What is in these?')
        other.click('#send')
        expect(other.locator('.item.agent').last).to_contain_text('I see two images.')
        expect(other.locator('#attached')).to_be_hidden()
        expect(other.locator('.item.user').last).to_contain_text('[image]')
        prompt = next(body['params']['prompt'] for body in sent if body['method'] == 'session/prompt')
        kinds = [(block['type'], block.get('mimeType')) for block in prompt]
        # Playwright's WebKit has no JPEG encoder (Safari has), so its canvas gives PNG for JPEG.
        if not WEBKIT:
            assert kinds == [('text', None), ('image', 'image/jpeg'), ('image', 'image/png')], kinds
            assert len(prompt[1]['data']) * 3 / 4 <= 1500000, len(prompt[1]['data'])
        asked = scripted_provider.BODIES[-1].decode()
        assert asked.count('data:image/') == 2, asked[:200]
        shot(other, 'images-sent')
        # Closed, then reopened from the saved list: the replay shows the conversation.
        # In the rail, a session closed is under its project as saved, dimmed; pressed, it is reopened.
        home_rail.locator('.action').click()
        home_block = other.locator('#rail-machines > section').first
        expect(home_block.locator('li.session:not(.saved)')).to_have_count(0)
        expect(home_block.locator('li.project')).to_have_count(1)
        expect(home_block.locator('li.session.saved')).to_have_count(1)
        # Under it, how it ended: its last reply's first line, from `session/list`.
        expect(home_block.locator('li.session.saved .outcome')).to_have_text('I see two images.')
        expect(home_block.locator('button.all')).to_have_text('All 1 saved \u203a')
        shot(other, 'rail-saved')
        home_block.locator('li.session.saved').first.click()
        expect(other.locator('.item.agent').last).to_contain_text('I see two images.')
        expect(other.locator('.item.user').first).to_contain_text('Run a command')
        # The images' prompt as typed, and what it sent folded under it.
        expect(other.locator('.item.user').last).to_contain_text('What is in these?')
        expect(other.locator('.item.sent')).to_have_count(1)
        expect(other.locator('.item.sent .heading')).to_contain_text('sent as')
        expect(other.locator('.item.sent .md')).to_be_empty()
        other.click('.item.sent .more')
        expect(other.locator('.item.sent .md')).to_contain_text('Image #1')
        shot(other, 'reopened')
        # Its context and cost as saved, which `scramjet acp` sends with the load.
        expect(other.locator('#usage')).to_contain_text(re.compile(r'\dk?/200k \('))
        other.fill('#prompt', 'Count once more USAGE-JOURNEY')
        other.click('#send')
        expect(other.locator('.item.agent').last).to_contain_text('Counted once more.')
        expect(other.locator('#usage')).to_contain_text('/200k')
        # `!` commands: one the model sees, one it does not, one stopped; then /compact.
        bang_long = 'from the page ' + ' '.join(map(str, range(1, 201)))
        other.fill('#prompt', '!echo ' + bang_long)
        other.click('#send')
        expect(other.locator('.item.shell').last.locator('.command')).to_have_text('$ echo ' + bang_long)
        expect(other.locator('.item.shell').last.locator('.output')).to_contain_text('from the page')
        # As the full screen's before Ctrl+O, a line too long is cut at the edge; a click shows it whole.
        def bang_cut(shell):
            rows = shell.locator('.output .clip')
            expect(rows).to_have_text([bang_long])
            assert rows.evaluate('(row) => row.scrollWidth > row.clientWidth'), 'not cut'
            rows.click()
            expect(shell.locator('.output .clip')).to_have_count(0)
            assert shell.locator('.output').evaluate('(o) => o.offsetHeight') > 3 * rows_height(shell), 'not whole'
        def rows_height(shell):
            return shell.locator('.command').evaluate('(c) => parseFloat(getComputedStyle(c).lineHeight)')
        bang_cut(other.locator('.item.shell').last)
        # As the full screen's, a `!` command's end waits for the user, as a turn's does.
        expect(other.locator('#status')).to_have_text(re.compile(r'^Waiting for you( \d+s)?$'))
        other.fill('#prompt', '!!echo kept from the model')
        other.click('#send')
        expect(other.locator('.item.shell.excluded .output')).to_have_text('kept from the model')
        # As Scramjet 2.340.4's: a `!!` command's `$` line dim, a `!` command's in the `!` color.
        def bang_lines_colored():
            colors = other.evaluate('''() => {
                const dim = document.createElement('span');
                dim.style.color = 'var(--dim)';
                document.body.append(dim);
                const colors = ['.item.shell:not(.excluded) .command', '.item.shell.excluded .command', 'body > span:last-child']
                    .map((q) => getComputedStyle(document.querySelector(q)).color);
                dim.remove();
                return colors;
            }''')
            assert colors[0] != colors[1] and colors[1] == colors[2], colors
        bang_lines_colored()
        other.fill('#prompt', '!sleep 30')
        other.click('#send')
        expect(other.locator('#cancel')).to_be_visible()
        expect(other.locator('#status')).to_contain_text('! command')
        shot(other, 'bang-running')
        # Escape stops it, as in the full screen.
        other.keyboard.press('Escape')
        expect(other.locator('.item.shell').last.locator('.ended.cancelled')).to_have_text('(cancelled)')
        shot(other, 'bang')
        expect(other.locator('#cancel')).to_be_hidden()
        # Reopened, the three are where they went in, as the full screen's replay shows them.
        home_rail.locator('.action').click()
        other.click('#refresh')
        other.click('#saved li.session')
        shells = other.locator('.item.shell')
        expect(shells.locator('.command')).to_have_text(['$ echo ' + bang_long, '$ echo kept from the model', '$ sleep 30'])
        bang_cut(shells.nth(0))
        expect(other.locator('.item.shell.excluded .output')).to_have_text('kept from the model')
        bang_lines_colored()
        expect(shells.nth(2).locator('.ended.cancelled')).to_have_text('(cancelled)')
        expect(other.locator('.item.agent').last).to_contain_text('Counted once more.')
        # Cancelled before its reply ends, a prompt leaves the conversation and goes back before the
        # box's text, as the full screen's (Scramjet 2.452.0); a reload leaves it out too, and the
        # rail says the reply before it again.
        other.fill('#prompt', 'TAKEBACK-JOURNEY say it')
        other.click('#send')
        expect(other.locator('.item.user').last).to_have_text('TAKEBACK-JOURNEY say it')
        expect(other.locator('.item.agent').last).to_contain_text('Too')
        expect(other.locator('#cancel')).to_be_visible()
        other.fill('#prompt', 'kept draft')
        other.keyboard.press('Escape')
        expect(other.locator('#cancel')).to_be_hidden()
        expect(other.locator('#prompt')).to_have_value('TAKEBACK-JOURNEY say it\n\nkept draft')
        expect(other.locator('#transcript')).not_to_contain_text('TAKEBACK-JOURNEY')
        expect(other.locator('#transcript')).not_to_contain_text('Stopped')
        expect(other.locator('.item.agent').last).to_contain_text('Counted once more.')
        expect(other.locator('#rail-machines li.session.current .outcome')).to_have_text('Counted once more.')
        other.reload()
        expect(other.locator('.item.agent').last).to_contain_text('Counted once more.')
        expect(other.locator('#transcript')).not_to_contain_text('TAKEBACK-JOURNEY')
        other.fill('#prompt', '')
        # Every command offered, the longest descriptions cut at the page's width rather than widening it.
        other.type('#prompt', '/')
        expect(other.locator('#commands')).to_be_visible()
        assert other.evaluate('document.documentElement.scrollWidth <= innerWidth'), other.evaluate('document.documentElement.scrollWidth')
        other.fill('#prompt', '')
        other.type('#prompt', '/comp')
        expect(other.locator('#commands li').first).to_contain_text('/compact')
        other.fill('#prompt', '/compact keep the images')
        other.click('#send')
        # While it runs, the full screen's status line alone: no frame until it is made.
        expect(other.locator('#status')).to_have_text(re.compile(r'^[\u2800-\u28ff] Compacting context( \d+s)? \(Esc to cancel\)$'))
        expect(other.locator('.compaction')).to_have_count(0)
        # As the full screen shows it: the size before, the summary open; the context unknown until the next reply.
        expect(other.locator('.compaction .top')).to_have_text('compaction')
        expect(other.locator('.compaction .heading')).to_have_text(re.compile(r'^The context was about [\d.]+k? tokens; kept the last \d+ items$'))
        expect(other.locator('.compaction .md')).to_contain_text('Summary of the conversation so far.')
        expect(other.locator('#usage')).to_contain_text('?/200k (?%)')
        # Its first 10 rows as drawn, counted as the full screen's wrapped rows.
        expect(other.locator('.compaction .more')).to_have_text(re.compile(r'^\u2026 \((\d+) more lines, (\d+) total, show all\)$'))
        more, total = map(int, re.findall(r'\d+', other.inner_text('.compaction .more')))
        assert total - more == 10, (more, total)
        row = other.evaluate("parseFloat(getComputedStyle(document.querySelector('.compaction .md')).lineHeight)")
        assert abs(other.evaluate("document.querySelector('.compaction .md').clientHeight") - 10 * row) < 1
        assert other.evaluate("document.querySelector('.compaction .md').scrollHeight") > 10 * row
        other.click('.compaction .more')
        expect(other.locator('.compaction .md')).to_contain_text('</modified-files>')
        expect(other.locator('.compaction .more')).to_have_count(0)
        # Within a pixel a row in WebKit, which lays a row out a whole pixel high (18 for 18.9).
        assert abs(other.evaluate("document.querySelector('.compaction .md').clientHeight") - total * row) < (total if WEBKIT else 1)
        expect(other.locator('#cancel')).to_be_hidden()
        asked = scripted_provider.BODIES[-1].decode()
        assert 'from the page' in asked and 'kept from the model' not in asked, asked[-2000:]
        assert 'keep the images' in asked, asked[-2000:]
        assert 'TAKEBACK-JOURNEY' not in asked, asked[-2000:]
        shot(other, 'compacted')
        # Opened again from the saved list, it starts at the compaction, as the terminal shows it.
        home_rail.locator('.action').click()
        other.click('#refresh')
        other.click('#saved li.session')
        expect(other.locator('.compaction .heading')).to_have_text('The earlier conversation is summarized')
        expect(other.locator('.item.user')).to_have_count(0)
        expect(other.locator('.compaction .md')).to_contain_text('Summary of the conversation so far.')
        # The tree: back to the images' prompt to edit it, leaving the compaction behind.
        other.fill('#prompt', '/tree')
        other.click('#send')
        expect(other.locator('#tree-pane')).to_be_visible()
        rows = other.locator('#tree-list li')
        expect(rows.filter(has_text='What is in these?')).to_have_count(1)
        # Its keys beside its title and under it, as the full screen's `header_lines`.
        head = other.locator('#tree-head .line')
        expect(head.first).to_have_text(re.compile(r'^Session Tree  ↑↓ move · '))
        assert 2 <= head.count() <= 3 and all(line.startswith('  ') for line in head.all_text_contents()[1:]), head.all_text_contents()
        expect(other.locator('#tree-list li.chosen')).to_contain_text('[compaction')
        expect(other.locator('#tree-list li.chosen')).to_be_in_viewport()
        # The conversation, shrunk by the tree in the box's place, still shows its end.
        until(other, "() => { const v = document.getElementById('transcript'); "
                     "return v.scrollHeight - v.scrollTop - v.clientHeight < 2; }")
        expect(rows.filter(has_text='What is in these?')).to_contain_text('\u2022 user: [Image #1]')
        # The prompt taken back stays as a branch left, after the compaction.
        expect(rows.filter(has_text='TAKEBACK-JOURNEY')).to_have_count(1)
        expect(other.locator('#tree-position')).to_have_text(re.compile(r'^\((\d+)/(\d+)\)$'))
        at_compaction = re.match(r'^\((\d+)/', other.locator('#tree-position').inner_text()).group(1)
        shot(other, 'tree')
        # The search keeps the matching rows, Escape clears it first, then Ctrl+O's filters.
        other.locator('#tree-search').press_sequentially('these')
        expect(rows).to_have_count(1)
        expect(other.locator('#tree-position')).to_have_text('(1/1)')
        other.keyboard.press('Escape')
        expect(other.locator('#tree-pane')).to_be_visible()
        expect(rows.filter(has_text='What is in these?')).to_have_count(1)
        assert rows.count() > 1
        expect(other.locator('#tree-head')).to_contain_text('Tab filters')
        other.keyboard.press('Tab')
        expect(other.locator('#tree-position')).to_contain_text('[no-tools]')
        other.keyboard.press('Control+o')
        expect(other.locator('#tree-position')).to_contain_text('[user]')
        expect(rows.filter(has_not_text='user: ')).to_have_count(0)
        other.keyboard.press('Shift+Tab')
        expect(other.locator('#tree-position')).to_contain_text('[no-tools]')
        other.select_option('#tree-filter', 'default')
        images_row = 1 + other.evaluate("[...document.querySelectorAll('#tree-list li')]"
                                        ".findIndex((li) => li.textContent.includes('What is in these?'))")
        other.click('#tree-close')
        # `/tree N` goes to the Nth row at once, as the full screen's; at the current one it stays.
        for typed, said in [('/tree 0', 'Error: /tree requires a positive entry number'),
                            ('/tree 999', 'Error: no entry numbered 999 (/tree lists them)'),
                            ('/tree ' + at_compaction, 'Already at this point')]:
            other.fill('#prompt', typed)
            other.click('#send')
            expect(other.locator('#transcript .item').last).to_have_text(said)
        expect(other.locator('.compaction')).to_have_count(1)
        other.fill('#prompt', '/tree %d' % images_row)
        other.click('#send')
        expect(other.locator('#prompt')).to_have_value(re.compile(r'What is in these\?'))
        expect(other.locator('.item.user')).to_have_count(3)
        expect(other.locator('.compaction')).to_have_count(0)
        # As the full screen's: the conversation gone back to, no banner, then what was done.
        expect(other.locator('#transcript .item.banner')).to_have_count(0)
        expect(other.locator('#transcript .item').last).to_have_text('\u2713 Navigated to selected point')
        other.fill('#prompt', 'What changed?')
        other.evaluate('window.notified = []; window.outOfSight = true')
        # Ctrl+S, the follow-up's key, sends between turns, as the full screen's.
        other.press('#prompt', 'Control+s')
        if not WEBKIT:
            until(other, 'window.notified.length > 0')
            assert other.evaluate('window.notified')[-1]['body'] == 'Waiting for your answer', other.evaluate('window.notified')
            expect(other).to_have_title('(1) Flightdeck')
        # The turn ends on a question the next message answers, still known after a reload.
        expect(other.locator('#asked')).to_contain_text('Which change do you mean?')
        expect(other.locator('.item.tool').last.locator('.asked')).to_have_text('Which change do you mean?')
        expect(other.locator('#prompt')).to_have_attribute('placeholder', 'Your answer')
        expect(other.locator('#rail-waiting li.session .asks')).to_have_text(re.compile(r' \u00b7 Which change do you mean\?$'))
        expect(home_rail.locator('.mark')).to_have_text('?')
        other.reload()
        expect(other.locator('#asked')).to_contain_text('Which change do you mean?')
        shot(other, 'question')
        other.fill('#prompt', 'The tree')
        other.click('#send')
        expect(other.locator('#asked')).to_be_hidden()
        expect(other.locator('#rail-waiting li.session')).to_have_count(0)
        expect(other.locator('.item.agent').last).to_contain_text('No more replies.')
        # The rail marks the turn done and says how long ago.
        expect(home_rail.locator('.mark')).to_have_text('\u2713')
        expect(home_rail.locator('.age')).to_have_text('now')
        assert 'The tree' in scripted_provider.BODIES[-1].decode()
        # The prompt left stays in the tree, off the current branch; a label; a fork before "Again".
        other.click('#tree-open')
        expect(rows.filter(has_text='user: What changed?').locator('.t-path')).to_have_text('\u2022 ')
        expect(rows.filter(has_text='user: What is in these?').locator('.t-path')).to_have_count(0)
        # Two branchings: here, and the prompt taken back.
        expect(rows.filter(has_text='\u251c')).to_have_count(2)
        expect(rows.filter(has_text='\u2514')).to_have_count(2)
        # Enter where the conversation already ends goes nowhere, as the full screen's.
        other.locator('#tree-search').press('Enter')
        expect(other.locator('#tree-pane')).to_be_hidden()
        expect(other.locator('#transcript .item').last).to_have_text('Already at this point')
        other.click('#tree-open')
        rows.filter(has_text='Again').click()
        # Shift+L edits the label, as the full screen's: Escape leaves it and the tree, Enter saves it.
        other.locator('#tree-search').press('Shift+L')
        expect(other.locator('#tree-label')).to_be_focused()
        other.keyboard.type('dropped')
        other.keyboard.press('Escape')
        expect(other.locator('#tree-pane')).to_be_visible()
        expect(other.locator('#tree-search')).to_be_focused()
        expect(other.locator('#tree-search')).to_have_value('')
        expect(other.locator('#tree-label')).to_have_value('')
        other.locator('#tree-search').press('Shift+L')
        other.keyboard.type('checkpoint')
        other.keyboard.press('Enter')
        expect(rows.filter(has_text='Again').locator('.t-label')).to_have_text('[checkpoint] ')
        expect(other.locator('#tree-search')).to_be_focused()
        shot(other, 'tree-branch')
        # The fork's answer before the stream's word of it: the page names the new session itself.
        other.evaluate('source.close()')
        other.click('#tree-fork')
        expect(other.locator('#tree-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_have_value('Again')
        # Text put in for the user is undone too, as the full screen's.
        if UNDO:
            other.keyboard.press(UNDO)
            expect(other.locator('#prompt')).not_to_have_value('Again')
            other.keyboard.press(REDO)
            expect(other.locator('#prompt')).to_have_value('Again')
        expect(home_rail).to_have_count(1)
        expect(home_rail.locator('.where')).to_have_count(0)
        other.evaluate('connect()')
        expect(other.locator('.item.user')).to_have_count(2)
        expect(home_rail).to_have_count(1)
        # Reloaded, the page shows the fork once, as it is now.
        other.reload()
        expect(home_rail).to_have_count(1)
        expect(other.locator('.item.user')).to_have_count(2)
        expect(other.locator('.item.agent').last).to_have_text('Goodbye.')
        # Then, as the full screen's, what was done and where the new session is saved, and no banner.
        forked = other.locator('#transcript .item').last
        expect(forked).to_have_text(re.compile(r'^\u2713 Forked to new session \u00b7 \S.*\nsession /\S+\.jsonl$'))
        expect(forked).to_have_class(re.compile(r'\bnotice\b'))
        expect(other.locator('#transcript .item.banner')).to_have_count(0)
        shot(other, 'forked')
        # The fork goes on, then back to its first answer, the branch left summarized (the script
        # has run out: its reply is the summary).
        other.fill('#prompt', 'Again, in the fork')
        other.click('#send')
        expect(other.locator('.item.user')).to_have_count(3)
        expect(other.locator('.item.agent').last).to_contain_text('No more replies.')
        other.click('#tree-open')
        rows.filter(has_text='The command printed hello').click()
        expect(other.locator('#tree-fork')).to_be_hidden()
        # Shift+S goes back with a summary, a key rather than the search's text, as the full screen's.
        # Summarizing, the full screen's status line and no frame; Escape cancels, nothing moves, and
        # the tree opens again at the entry chosen.
        frames = other.locator('.item.compaction').count()
        other.locator('#tree-search').press('Shift+S')
        expect(other.locator('#status')).to_contain_text(re.compile(r'Summarizing branch \d+s \(Esc to cancel\)'))
        expect(other.locator('.item.compaction')).to_have_count(frames)
        shot(other, 'branch-summarizing')
        other.keyboard.press('Escape')
        expect(other.locator('.item.notice').last).to_have_text('Branch summarization cancelled')
        expect(other.locator('#tree-pane')).to_be_visible()
        expect(other.locator('#tree-list li.chosen')).to_contain_text('The command printed hello')
        expect(other.locator('#status')).not_to_contain_text('Summarizing')
        expect(other.locator('.item.user')).to_have_count(3)
        other.click('#tree-close')
        other.click('#tree-open')
        rows.filter(has_text='The command printed hello').click()
        # Shift+P asks for the summary's instructions; Escape there goes back to the tree.
        other.locator('#tree-search').press('Shift+P')
        expect(other.locator('#tree-focus')).to_be_focused()
        expect(other.locator('#tree-search')).to_have_value('')
        other.keyboard.press('Escape')
        expect(other.locator('#tree-instructions')).to_be_hidden()
        expect(other.locator('#tree-pane')).to_be_visible()
        other.locator('#tree-search').press('Shift+P')
        other.fill('#tree-focus', 'keep the greeting')
        shot(other, 'tree-instructions')
        other.locator('#tree-focus').press('Enter')
        expect(other.locator('.item.compaction .top')).to_have_text('branch')
        assert 'keep the greeting' in scripted_provider.BODIES[-1].decode(), scripted_provider.BODIES[-1][-400:]
        expect(other.locator('.item.compaction .heading')).to_have_text('The branch this conversation came back from is summarized')
        expect(other.locator('.item.compaction .md')).to_contain_text('No more replies.')
        expect(other.locator('.item.user')).to_have_count(1)
        # The bar's figures as the full screen's: the context's gauge and fill, no token counts.
        expect(other.locator('#usage')).to_contain_text(re.compile(r'^(\d+tok/s \u00b7 )?[\u2501\u2578]{10} [\d.]+k/200k \(\d+\.\d%\)'))
        expect(other.locator('#usage')).not_to_contain_text('\u2191')
        expect(other.locator('#figures .between').last).to_be_visible()
        expect(other.locator('#options .mark')).to_have_text('\u258c')
        expect(other.locator('#options .drawn')).to_have_text(['scripted'])
        # The directory with its Git branch, as the full screen's footer, read again after a checkout.
        repo = os.path.join(work, 'home', 'project')
        git = lambda *args: subprocess.run(['git', *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
        checked_out = git('symbolic-ref', '--short', 'HEAD')
        expect(other.locator('#place-text')).to_have_text(repo + ' (' + checked_out + ')')
        expect(other.locator('#place-pull')).to_be_hidden()
        git('symbolic-ref', 'HEAD', 'refs/heads/flightdeck-topic')
        expect(other.locator('#place-text')).to_have_text(repo + ' (flightdeck-topic)', timeout=10000)
        # Its open pull request after it, as the full screen's footer, once `gh` has listed it.
        expect(other.locator('#place-pull')).to_have_text('PR #7', timeout=15000)
        expect(other.locator('#place-pull').locator('xpath=preceding-sibling::span[1]')).to_have_text(' \u00b7 ')
        # The rail's line for the project: its directory's name, its branch and pull request, a `+`.
        project_line = other.locator('#rail-machines li.project[title="%s"]' % repo)
        expect(project_line.locator('.pname')).to_have_text('project')
        expect(project_line.locator('.branch')).to_have_text('flightdeck-topic')
        expect(project_line.locator('.pull')).to_have_text('PR #7')
        expect(project_line.locator('button.new')).to_have_count(1)
        shot(other, 'pull-request')
        git('symbolic-ref', 'HEAD', 'refs/heads/' + checked_out)
        expect(other.locator('#place-text')).to_have_text(repo + ' (' + checked_out + ')', timeout=10000)
        expect(other.locator('#place-pull')).to_be_hidden()
        # Up recalls the file's prompts, as the full screen's: the branch left's too, the replayed ones once.
        own_recalled = other.evaluate('own(sessions.get(current))')
        assert len(own_recalled) == len(set(own_recalled)), own_recalled
        other.fill('#prompt', '')
        other.press('#prompt', 'ArrowUp')
        expect(other.locator('#prompt')).to_have_value('Again, in the fork')
        other.press('#prompt', 'ArrowDown')
        expect(other.locator('#prompt')).to_have_value('')
        shot(other, 'branch-summarized')
        # /rename alone in a fork, never named: its usage, in the text's color, as the full screen's `say`.
        other.fill('#prompt', '/rename')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Usage: /rename <name>')
        expect(other.locator('.item.notice').last).to_have_class(re.compile(r'\bsaid\b'))
        # /fork as the full screen's: a picker of the session's prompts on every branch (the last on the
        # branch just left), in the file's order, the last selected; Escape leaves it, and /fork N names one the list has, or says so.
        other.fill('#prompt', '/fork')
        other.click('#send')
        expect(other.locator('#pick-pane')).to_be_visible()
        expect(other.locator('#pick-head')).to_contain_text('Fork from message')
        expect(other.locator('#pick-head')).to_contain_text('\u2191\u2193 move \u00b7 Enter select \u00b7 Esc cancel')
        expect(other.locator('#pick-query')).to_be_hidden()
        expect(other.locator('#pick-list li').last).to_have_text('\u203a Again, in the fork')
        expect(other.locator('#pick-list li.chosen')).to_have_text('\u203a Again, in the fork')
        other.keyboard.press('ArrowDown')
        expect(other.locator('#pick-list li').first).to_have_class('chosen')
        shot(other, 'fork')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        other.fill('#prompt', '/fork 99')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Error: no message numbered 99 (/fork lists them)')
        other.fill('#prompt', '/fork none')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Error: /fork requires a positive message number')
        # /branch (typed as its alias /clone): the whole conversation goes on in a new session,
        # named; then /usage (typed as /cost).
        other.type('#prompt', '/bra')
        expect(other.locator('#commands li').first).to_contain_text('/branch')
        other.fill('#prompt', '/clone kept copy')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_contain_text('Cloned to new session')
        expect(other.locator('#title')).to_have_text('kept copy')
        expect(home_rail).to_have_count(1)
        expect(other.locator('.item.compaction .top')).to_have_text('branch')
        expect(other.locator('.item.compaction .heading')).to_have_text('The branch this conversation came back from is summarized')
        # /usage as the full screen's: a summary in the conversation's place, on the session's
        # provider's tab, Tab and the arrows (or a press) moving to every provider's.
        other.fill('#prompt', '/cost')
        other.click('#send')
        usage = other.locator('#report .usage-report')
        expect(other.locator('#report-title')).to_have_text('Usage')
        expect(other.locator('#report-keys')).to_have_text('d details \u00b7 Tab provider \u00b7 Up/Down/PgUp/PgDn scroll \u00b7 Esc close')
        expect(other.locator('#report-tabs button.chosen')).to_have_text('scripted')
        assert other.locator('#report-tabs button').all_text_contents()[:2] == ['All', 'scripted']
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 scripted')
        expect(usage).to_contain_text(re.compile(r'Today [\d.]+k? tokens   This week [\d.]+k? tokens   Last 30 days [\d.]+k? tokens'))
        expect(usage).to_contain_text(re.compile(r'(All|Most) of it went to +(scripted|small|thinker)  [\d.]+k? tokens \(\d+%\)'))
        expect(other.locator('#transcript')).to_be_hidden()
        expect(other.locator('#report')).to_be_focused()
        other.keyboard.press('ArrowLeft')
        expect(other.locator('#report-tabs button.chosen')).to_have_text('All')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 All')
        other.keyboard.press('Tab')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 scripted')
        other.locator('#report-tabs button', has_text='All').click()
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 All')
        expect(other.locator('#report')).to_be_focused()
        shot(other, 'usage')
        # d its details as far as `usage` sends them, on every tab until d again (or Summary).
        other.keyboard.press('d')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 All \u00b7 details')
        expect(other.locator('#report-keys')).to_have_text('d summary \u00b7 Tab provider \u00b7 Up/Down/PgUp/PgDn scroll \u00b7 Esc close')
        assert usage.locator('div').nth(2).text_content() == ' ' * 14 + '  Requests    Input   Output  Cached       Cost'
        expect(usage.locator('div', has_text=re.compile(r'^Today +\d+ +[\d.]+k? +[\d.]+k? +(\d+%|-) +\$\?$'))).to_have_count(1)
        expect(usage.locator('div', has_text=re.compile(r'^scripted +\d+ '))).to_have_count(1)
        expect(usage.locator('div', has_text=re.compile(r'^scripted/scripted +\d+ '))).to_have_count(1)
        other.keyboard.press('Tab')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 scripted \u00b7 details')
        expect(usage).not_to_contain_text('Providers, last 30 days')
        shot(other, 'usage-details')
        other.click('#report-details')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 scripted')
        expect(other.locator('#report-details')).to_have_text('Details')
        other.keyboard.press('Escape')
        expect(other.locator('#report')).to_be_hidden()
        other.fill('#prompt', '/usage details')
        other.click('#send')
        expect(usage.locator('div').first).to_have_text('Usage \u00b7 scripted \u00b7 details')
        other.keyboard.press('Escape')
        expect(other.locator('#report')).to_be_hidden()
        expect(other.locator('#transcript')).to_be_visible()
        # The session's panel beside the conversation (1280px), at its tokens; the panel renames
        # the session, and its link leads to the machine's usage.
        expect(other.locator('#panel')).to_be_hidden()
        other.click('#usage')
        expect(other.locator('#panel')).to_be_visible()
        expect(other.locator('#transcript')).to_be_visible()
        expect(other.locator('#panel-toggle')).to_be_hidden()
        expect(other.locator('#usage-body')).to_contain_text(re.compile(r'[\d.]+k? in \u00b7 [\d.]+k? out'))
        expect(other.locator('#usage-body')).to_contain_text('Context ')
        expect(other.locator('#panel-name')).to_have_text('kept copy')
        expect(other.locator('#mcp-body .mcp-server')).to_have_count(2)
        expect(other.locator('#sandbox-body').get_by_label('Can change', exact=True)).to_be_visible()
        shot(other, 'panel')
        # Narrower than 1200px it takes the conversation's place.
        other.set_viewport_size({'width': 1000, 'height': 800})
        expect(other.locator('#transcript')).to_be_hidden()
        expect(other.locator('#panel-hide')).to_be_visible()
        other.set_viewport_size({'width': 1280, 'height': 800})
        expect(other.locator('#transcript')).to_be_visible()
        other.fill('#panel-rename', 'kept, renamed')
        other.press('#panel-rename', 'Enter')
        expect(other.locator('#panel-said')).to_have_text('Renamed.')
        expect(other.locator('#panel-name')).to_have_text('kept, renamed')
        expect(other.locator('#crumbs b')).to_have_text('kept, renamed')
        other.click('#panel-hide')
        expect(other.locator('#panel')).to_be_hidden()
        expect(other.locator('#prompt')).to_be_focused()
        other.click('#panel-toggle')
        expect(other.locator('#panel')).to_be_visible()
        other.click('#panel-machine')
        expect(other.locator('#panel')).to_be_hidden()
        expect(other.locator('#machine-usage tr').filter(has_text='Today')).to_be_visible()
        expect(other.locator('#machine-usage tr').filter(has_text='scripted/scripted')).to_be_visible()
        other.go_back()
        expect(other.locator('#panel')).to_be_visible()
        other.click('#panel-hide')
        # /rename, /export as a download and as a file on the machine, /reload. /rename alone in
        # a session named (by the panel) says its name, as the full screen's, dim.
        other.fill('#prompt', '/rename')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Session name: kept, renamed')
        expect(other.locator('.item.notice').last).not_to_have_class(re.compile(r'\bsaid\b'))
        other.fill('#prompt', '/rename renamed copy')
        other.click('#send')
        expect(other.locator('#title')).to_have_text('renamed copy')
        expect(other.locator('.item.notice').last).to_have_text('Session name set: renamed copy')
        # The full screen's words, in the text's color for its `say` and dim for its muted ones.
        assert other.evaluate("(() => { const notes = [...document.querySelectorAll('#transcript .item.notice')];"
                              " const plain = notes.find((note) => note.textContent === 'Usage: /rename <name>');"
                              " return getComputedStyle(plain).color !== getComputedStyle(notes.at(-1)).color; })()"), 'weights'
        # Every page learns it was named, and the server keeps it for a page loaded later.
        assert other.evaluate("api('/api/state').then((state) => state.sessions.find((s) => s.sessionId === current).named)") is True
        expect(home_rail.first).to_contain_text('renamed copy')
        with other.expect_download() as downloaded:
            other.fill('#prompt', '/export')
            other.click('#send')
        download = downloaded.value
        assert download.suggested_filename.startswith('scramjet-session-'), download.suggested_filename
        with open(download.path(), encoding='utf-8') as file:
            html = file.read()
        assert '<html' in html and 'Run a command' in html, html[:200]
        assert not glob.glob(os.path.join(tempfile.gettempdir(), 'flightdeck-export-*'))
        expect(other.locator('.item.notice').last).to_have_text(re.compile(r'^Session exported to: scramjet-session-\S+\.html \(downloaded\)$'))
        other.fill('#prompt', '/export exported.html')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_contain_text('exported.html')
        written = other.locator('.item.notice').last.text_content().removeprefix('Session exported to: ')
        assert os.path.isfile(written), written
        os.remove(written)
        other.fill('#prompt', '/reload')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text(
            'Reloaded settings, providers, command sets, agents, skills and context files')
        shot(other, 'renamed-exported')
        # /status, /model and /autopilot run in the page; the agent's own screen's others are named so.
        other.fill('#prompt', '/status')
        other.click('#send')
        status = other.locator('.item.notice').last
        # As the full screen's Session Info: its name, file, id, then the session's tokens.
        expect(status.locator('.heading').first).to_have_text('Session Info')
        expect(status.locator('.heading', has_text='Tokens')).to_have_count(1)
        # Its rows as shown, once the browser has drawn the item (`content-visibility` in app.css).
        expect(status).to_contain_text(re.compile(r'\nName: renamed copy\nFile: \S+\.jsonl\nID: \S+\n'), use_inner_text=True)
        expect(status).to_contain_text(re.compile(r'\nTokens\nInput: [\d,]+\nOutput: [\d,]+\nTotal: [\d,]+'),
                                       use_inner_text=True)
        # The scripted model's cost is not known (`usage_update`'s `unpriced`), as the full screen says.
        expect(status).to_contain_text(re.compile(r'\nCost\nTotal: unknown'), use_inner_text=True)
        assert other.evaluate("[dollars(0.5, true, 3), dollars(0.5, false, 3), dollars(0, true, 3), spent(0.5, true)]") == \
            ['$0.500+?', '$0.500', None, '$0.5000 + unknown'], 'dollars'
        # /model as the full screen's: one named exactly is set; otherwise its picker opens in the
        # box's place, the models under their provider, the current one marked, the selected one's
        # name under them, searched with what was typed; a provider's models from A to Z.
        notices = other.locator('.item.notice').count()
        other.fill('#prompt', '/model')
        other.click('#send')
        picked = other.locator('#pick-list li')
        expect(other.locator('#pick-head')).to_have_text('Select model  \u2191\u2193 move \u00b7 Enter select \u00b7 Esc cancel')
        expect(other.locator('#prompt')).to_be_hidden()
        expect(picked).to_have_text(['  scripted', '\u203a   scripted \u2713', '    small', '    thinker'])
        expect(other.locator('#pick-note')).to_have_text('Scripted model')
        expect(other.locator('#pick-search')).to_be_focused()
        other.keyboard.press('ArrowUp')
        expect(picked.nth(3)).to_have_class('chosen')
        expect(other.locator('#pick-note')).to_have_text('Thinking model')
        other.keyboard.press('ArrowDown')
        expect(picked.nth(1)).to_have_class('chosen')
        other.keyboard.type('thin')
        expect(picked).to_have_text(['  scripted', '\u203a   thinker'])
        expect(other.locator('#pick-note')).to_have_text('Thinking model')
        shot(other, 'model-picker')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_be_focused()
        assert other.locator('.item.notice').count() == notices, 'a cancelled pick said something'
        # A list longer than its rows scrolls, its position shown, a heading kept atop its rows.
        other.evaluate("""openPicker(current, {title: 'Long', keys: 'Esc cancel', visible: 10, query: '', choose: () => {},
          rows: ['a', 'b'].flatMap((g) => [{heading: true, label: '  ' + g},
            ...Array.from({length: 15}, (_, n) => ({label: '  ' + g + n, value: g + n, text: haystack(g + n, 2)}))])})""")
        expect(other.locator('#pick-position')).to_have_text('(1/30)')
        other.keyboard.press('PageDown')
        expect(other.locator('#pick-position')).to_have_text('(11/30)')
        for _ in range(3):
            other.keyboard.press('PageDown')
        expect(other.locator('#pick-position')).to_have_text('(30/30)')
        top = other.evaluate("[document.querySelector('#pick-list').getBoundingClientRect().top,"
                             " document.querySelectorAll('#pick-list li.heading')[1].getBoundingClientRect().top]")
        assert abs(top[0] - top[1]) < 1, top
        other.keyboard.press('ArrowDown')
        expect(other.locator('#pick-position')).to_have_text('(1/30)')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        other.fill('#prompt', '/model nope')
        other.click('#send')
        expect(other.locator('#pick-search')).to_have_value('nope')
        expect(picked).to_have_count(0)
        expect(other.locator('#pick-none')).to_have_text('No matching models')
        other.click('#pick-close')
        expect(other.locator('#prompt')).to_be_visible()
        other.fill('#prompt', '/model smal')
        other.click('#send')
        expect(picked).to_have_text(['  scripted', '\u203a   small'])
        other.keyboard.press('Enter')
        expect(other.locator('.item.notice').last).to_have_text(re.compile(r'^\u2713 Model set to small\b'))
        other.fill('#prompt', '/model scripted/scripted')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('\u2713 Model set to scripted')
        # /hotkeys (and /help) as the full screen's picker in the message box's place, with the
        # page's own keys; an alias typed in full lists its command first, and Enter on the list sends it.
        other.fill('#prompt', '')
        other.type('#prompt', '/help')
        expect(other.locator('#commands li').first).to_contain_text('/hotkeys')
        other.keyboard.press('Enter')
        expect(other.locator('#pick-pane')).to_be_visible()
        expect(other.locator('#prompt')).to_be_hidden()
        expect(other.locator('#pick-head')).to_contain_text('Keyboard shortcuts')
        expect(other.locator('#pick-head')).to_contain_text('\u2191\u2193 move \u00b7 Esc close')
        headings = other.locator('#pick-list li.heading')
        expect(headings).to_have_text(['  Editing', '  Other', '  Lists', '  In next steps and questions', '  In approvals', '  In /tree'])
        expect(other.locator('#pick-list li.chosen .column')).to_have_text('Enter')
        expect(other.locator('#pick-note')).to_contain_text("Send message (during a turn: steer)\nFlightdeck's key: Scramjet's keybindings do not change it.")
        # Its keys in one column, as wide as the widest.
        lefts = other.evaluate("[...document.querySelectorAll('#pick-list li:not(.heading) .column')].map(c => c.getBoundingClientRect().right)")
        assert len(set(round(x) for x in lefts)) == 1, lefts
        other.keyboard.type('redo')
        expect(other.locator('#pick-list li.chosen')).to_have_text('\u203a   Ctrl+Y  Redo what undo took back')
        expect(other.locator('#pick-list li').first).to_have_text('  Editing')
        # Enter changes no key: the picker stays, Escape closes it.
        other.keyboard.press('Enter')
        expect(other.locator('#pick-pane')).to_be_visible()
        other.fill('#pick-search', 'ctrl+o')
        expect(other.locator('#pick-list li.chosen .column')).to_have_text(re.compile('Ctrl\\+O'))
        shot(other, 'hotkeys')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_be_visible()
        # /system-prompt as the full screen's: the instructions part by part, then the tools, in the
        # conversation's place until Escape, its title and keys in the message box's.
        other.fill('#prompt', '')
        other.type('#prompt', '/system')
        expect(other.locator('#commands li').first).to_contain_text('/system-prompt')
        other.keyboard.press('Enter')
        report = other.locator('#report .report-text')
        # This branch has sent no request yet: what its next one sends.
        expect(report).to_contain_text('No request has been sent yet: what the next request sends, its instructions, then its tools.')
        expect(other.locator('#transcript')).to_be_hidden()
        expect(other.locator('#report-title')).to_have_text('System prompt')
        expect(other.locator('#report-pane')).to_be_visible()
        expect(other.locator('#prompt')).to_be_hidden()
        expect(report.locator('.heading').first).to_have_text(re.compile(r'^── Opening · \d+(\.\d)?k? tokens ──$'))
        expect(report.locator('.heading', has_text=re.compile(r'AGENTS\.md · '))).not_to_have_count(0)
        expect(report.locator('.heading', has_text=re.compile(r'^── Tool read · \d+ tokens ──$'))).to_have_count(1)
        expect(report).to_contain_text('"name": "read"')
        # Its text in the text's color, a list item's later rows under its text.
        colors = other.evaluate("[getComputedStyle(document.querySelector('#report .report-text')).color,"
                                " getComputedStyle(document.body).color]")
        assert colors[0] == colors[1], colors
        assert other.locator('#report .line[style*="--hang: 2ch"]').count() > 0, 'hung'
        deep = other.locator('#report .line', has_text='- a deep item')
        assert 'hang: 30ch' in (deep.get_attribute('style') or ''), deep.get_attribute('style')
        # Narrowed, the deep item's indentation is past half the columns: its rows start at the first.
        width = other.viewport_size
        other.set_viewport_size({'width': 500, 'height': width['height']})
        until(other, "!(document.evaluate(\"//div[@id='report']//span[contains(., '- a deep item')]\", document, null, 9).singleNodeValue.getAttribute('style') || '').includes('30ch')")
        other.set_viewport_size(width)
        until(other, "(document.evaluate(\"//div[@id='report']//span[contains(., '- a deep item')]\", document, null, 9).singleNodeValue.getAttribute('style') || '').includes('30ch')")
        expect(other.locator('#report')).to_be_focused()
        other.keyboard.press('PageDown')
        until(other, "document.querySelector('#report').scrollTop > 0")
        shot(other, 'system-prompt')
        other.keyboard.press('Escape')
        expect(other.locator('#report')).to_be_hidden()
        expect(other.locator('#transcript')).to_be_visible()
        expect(other.locator('#prompt')).to_be_focused()
        expect(other.locator('.item').last).to_be_in_viewport()
        other.fill('#prompt', '/system-prompt')
        other.click('#send')
        expect(report).to_be_visible()
        other.click('#report-close')
        expect(other.locator('#report')).to_be_hidden()
        expect(other.locator('#prompt')).to_be_visible()
        # /release-notes (and /changelog) as the full screen's Changelog, of this Flightdeck: every
        # version whole as a reply, d its titles alone.
        other.fill('#prompt', '')
        other.type('#prompt', '/changelog')
        expect(other.locator('#commands li').first).to_contain_text('/release-notes')
        other.keyboard.press('Enter')
        expect(other.locator('#report-title')).to_have_text('Changelog')
        expect(other.locator('#report-keys')).to_have_text('d titles \u00b7 Up/Down/PgUp/PgDn scroll \u00b7 Esc close')
        notes = other.locator('#report > .item.agent.md')
        version = other.evaluate('fetch("/api/state").then((r) => r.json()).then((s) => s.version)')
        expect(notes.locator('h2').first).to_have_text(re.compile(r'^' + re.escape(version) + ' \u2014 '))
        expect(notes.locator('h3').first).to_have_text(re.compile(r'^(Added|Changed|Fixed)$'))
        assert 'Unreleased' not in notes.text_content()
        other.keyboard.press('d')
        expect(other.locator('#report-keys')).to_have_text('d details \u00b7 Up/Down/PgUp/PgDn scroll \u00b7 Esc close')
        expect(notes.locator('li').first).to_have_text(re.compile(r'^' + re.escape(version) + ' \u2014 '))
        expect(notes.locator('li strong').first).to_have_text(version)
        expect(notes.locator('h3')).to_have_count(0)
        shot(other, 'release-notes')
        other.click('#report-details')
        expect(notes.locator('h3').first).to_be_visible()
        expect(other.locator('#report')).to_be_focused()
        other.keyboard.press('Escape')
        expect(other.locator('#report')).to_be_hidden()
        expect(other.locator('#report-details')).to_be_hidden()
        # Shift+Tab and Ctrl+L as the full screen's: the next thinking level, the model list.
        other.locator('#prompt').focus()
        other.keyboard.press('Shift+Tab')
        expect(other.locator('.item.notice').last).to_have_text('Current model does not support thinking')
        expect(other.locator('#prompt')).to_be_focused()
        other.fill('#prompt', '/effort high')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Current model does not support thinking')
        other.keyboard.press('Control+l')
        model = other.locator('#options select[data-option=model]')
        expect(other.locator('#pick-head b')).to_have_text('Select model')
        other.keyboard.type('thinker')
        other.keyboard.press('Enter')
        expect(model).to_have_value('scripted/thinker')
        level = other.locator('#options select[data-option=thought_level]')
        expect(level.locator('option')).to_have_count(5)
        levels = level.evaluate('s => [...s.options].map(o => o.value)')
        assert levels == ['none', 'minimal', 'low', 'medium', 'high'], levels
        other.locator('#prompt').focus()
        at = levels.index(level.input_value())
        for step in range(1, len(levels) + 1):
            other.keyboard.press('Shift+Tab')
            expect(level).to_have_value(levels[(at + step) % len(levels)])
        expect(other.locator('#prompt')).to_be_focused()
        # The bar names the model and level, its mark and the prompt's rules in the level's color.
        shown_level = 'thinking off' if levels[at] == 'none' else levels[at]
        expect(other.locator('#options .drawn')).to_have_text(['thinker', ' \u2022 ' + shown_level])
        expect(other.locator('#prompt-form')).to_have_class(re.compile(r'\blevel-' + ('off' if levels[at] == 'none' else levels[at]) + r'\b'))
        shot(other, 'bar-level')
        # During a turn each press advances from the last one, shown at once, as the full screen's,
        # though `scramjet acp` answers each only at the reply's next look for a pause.
        drawn = lambda value: ' \u2022 ' + ('thinking off' if value == 'none' else value)
        other.fill('#prompt', 'LEVEL-JOURNEY')
        other.click('#send')
        expect(other.locator('.item.agent').last).to_contain_text('Answered at')
        other.locator('#prompt').focus()
        other.keyboard.press('Shift+Tab')
        other.keyboard.press('Shift+Tab')
        expect(other.locator('#options .drawn').last).to_have_text(drawn(levels[(at + 2) % len(levels)]))
        assert '(Esc to interrupt)' in other.locator('#status').text_content(), 'the turn ended before both presses'
        expect(other.locator('.item.agent').last).to_have_text('Answered at the level it had, word by word, slowly, so that the journey presses twice meanwhile.', timeout=15000)
        expect(level).to_have_value(levels[(at + 2) % len(levels)])
        expect(other.locator('#options .drawn').last).to_have_text(drawn(levels[(at + 2) % len(levels)]))
        for step in range(len(levels) - 2):
            other.keyboard.press('Shift+Tab')
        expect(level).to_have_value(levels[at])
        # /effort as the full screen's: a level by name (`off` for `none`), alone the list focused.
        named = 'off, minimal, low, medium, high'
        other.fill('#prompt', '/effort nope')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text(
            'Error: scripted/thinker takes no thinking level nope; it takes ' + named)
        for word, value in (('off', 'none'), ('high', 'high')):
            other.fill('#prompt', '/effort ' + word)
            other.click('#send')
            expect(other.locator('.item.notice').last).to_have_text('Thinking level: ' + word)
            expect(level).to_have_value(value)
        # Alone, its picker, the current level marked, saying nothing once chosen.
        notices = other.locator('.item.notice').count()
        other.fill('#prompt', '/effort')
        other.click('#send')
        expect(other.locator('#pick-head')).to_have_text('Thinking level  \u2191\u2193 move \u00b7 Enter select \u00b7 Esc back')
        expect(other.locator('#pick-query')).to_be_hidden()
        expect(picked).to_have_text(['  off', '  minimal', '  low', '  medium', '\u203a high \u2713'])
        expect(other.locator('#pick-note')).to_be_hidden()
        shot(other, 'level-picker')
        picked.nth(at).click()
        expect(other.locator('#pick-pane')).to_be_hidden()
        expect(level).to_have_value(levels[at])
        assert other.locator('.item.notice').count() == notices, 'a pick said something'
        model.select_option('scripted/scripted')
        # A model without levels names none, as the full screen's bar.
        expect(level).to_have_count(0)
        expect(other.locator('#options .drawn')).to_have_text(['scripted'])
        # On a small window a turn compacts between its calls: refused, it is the full screen's error
        # line and no frame; made, its frame between the calls.
        model.select_option('scripted/small')
        for prompt in ('MIDTURN-FAIL', 'MIDTURN-MADE'):
            other.fill('#prompt', prompt)
            other.click('#send')
            expect(other.locator('#ask-title')).to_have_text('Allow: bash')
            other.click('#ask-buttons button.primary')
            expect(other.locator('.item.agent').last).to_have_text(re.compile(r'^Counted, (un)?compacted\.$'))
        refused = other.locator('.item.notice.error', has_text='automatic compaction failed')
        expect(refused).to_have_text('Error: automatic compaction failed: provider: the model returned no summary')
        expect(other.locator('.item.compaction .heading', has_text=re.compile(r'^Compact'))).to_have_count(0)
        made = other.locator('.item.compaction').last
        expect(made.locator('.heading')).to_have_text(re.compile(
            r"^The context was about [\d.]+k tokens; kept the last \d+ itemsAutomatic: the context was nearing the model's window\.$"))
        expect(made.locator('.heading .why')).to_have_text("Automatic: the context was nearing the model's window.")
        expect(made.locator('.md')).to_contain_text('Count once before.')
        expect(made.locator('.md')).to_contain_text('Count for MIDTURN-MADE.')
        assert made.evaluate("n => n.previousElementSibling.matches('.tool') && n.nextElementSibling.matches('.agent')"), 'not between'
        shot(other, 'compacted-midturn')
        # /compact refused: the full screen's `Error:` line alone.
        other.fill('#prompt', '/compact REFUSED-COMPACT')
        other.click('#send')
        expect(other.locator('.item').last).to_have_text(re.compile(r'^Error: .*no summary$'))
        expect(other.locator('.item.compaction .heading', has_text=re.compile(r'^Compact'))).to_have_count(0)
        model.select_option('scripted/scripted')
        other.fill('#prompt', '/autopilot on')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Autopilot is on')
        expect(other.locator('#place-autopilot input[type=checkbox]')).to_be_checked()
        # The countdown as the full screen's keys line ends; any key stops it, the list staying.
        other.fill('#prompt', '/scramjet:troubleshoot COUNTDOWN-JOURNEY')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Select next step')
        expect(other.locator('#ask-buttons .keys')).to_have_text(re.compile(r'^↑↓ move · Enter select · .* · Esc cancel · auto-selects in [123]s$'))
        other.keyboard.press('ArrowDown')
        expect(other.locator('#ask-buttons .keys')).to_have_text(re.compile(r'^↑↓ move · .* · Esc cancel$'))
        expect(other.locator('#ask-buttons button', has_text='Hold')).to_have_count(0)
        time.sleep(3.5)
        expect(other.locator('#ask-title')).to_have_text('Select next step')
        other.keyboard.press('Escape')
        expect(other.locator('#ask-pane')).to_be_hidden()
        # Its record as the full screen's: muted at the first column, a step's later rows under its text.
        record = other.locator('.item.notice.record').last
        expect(record).to_contain_text('Cancelled')
        assert record.evaluate("n => [n.textContent.split('\\n')[0], getComputedStyle(n).paddingLeft,"
                               " n.querySelector('.line + .line').style.getPropertyValue('--hang')]") == [
            'Next step (from scramjet:troubleshoot):', '0px', '2ch']
        other.fill('#prompt', '/autopilot off')
        other.click('#send')
        expect(other.locator('#place-autopilot input[type=checkbox]')).not_to_be_checked()
        other.fill('#prompt', '/settings')
        other.click('#send')
        expect(other.locator('.item.failed-turn').last).to_have_text(
            "/settings runs only on Scramjet's own screen, not from Flightdeck.")
        for typed in ('/goal the tests pass', '/loop 5m check'):
            other.fill('#prompt', typed)
            other.click('#send')
            expect(other.locator('.item.failed-turn').last).to_have_text(
                typed.split()[0] + " runs only on Scramjet's own screen, not from Flightdeck.")
        other.fill('#prompt', '/theme')
        other.click('#send')
        expect(other.locator('.item.failed-turn').last).to_have_text(
            "/theme runs only on Scramjet's own screen; Flightdeck takes the browser's light or dark scheme.")
        shot(other, 'typed-builtins')
        # /mcp: the full screen's MCP Servers block; its actions said in the conversation, as there.
        other.fill('#prompt', '/mcp')
        other.click('#send')
        block = other.locator('.item.mcp-info').last
        expect(block.locator('.heading')).to_have_text('MCP Servers')
        notes = block.locator('.server').filter(has_text='notes')
        broken = block.locator('.server').filter(has_text='broken')
        expect(notes.locator('div').first).to_have_text('notes \u00B7 1 tool')
        expect(notes.locator('.field').nth(0)).to_have_text('Command: ' + sys.executable)
        expect(notes).to_contain_text('About: Notes for the journey')
        expect(notes).to_contain_text('Tools: lookup')
        expect(notes).to_contain_text('Offered: in the tool list, as mcp__notes__TOOL')
        expect(broken.locator('div').first).to_have_text('broken \u00B7 not available')
        expect(broken.locator('.field').nth(1)).to_have_text('Error: it ended before it answered; it wrote:')
        expect(broken.locator('.field.more')).to_have_text('nothing to serve')
        shot(other, 'mcp')
        said = other.locator('.item.notice').last
        for typed, answer in [('/mcp disable notes', 'Disabled MCP server notes'),
                              ('/mcp disable notes', 'MCP server notes is already disabled'),
                              ('/mcp reconnect notes', 'Error: MCP server notes is disabled; /mcp enable notes starts it'),
                              ('/mcp enable nothing', 'Error: no MCP server named nothing'),
                              ('/mcp enable all', 'Enabled MCP server notes'),
                              ('/mcp enable', 'All MCP servers are already enabled'),
                              ('/mcp reconnect notes', 'Reconnected to notes (1 tool)')]:
            other.fill('#prompt', typed)
            other.click('#send')
            expect(said).to_have_text(answer)
            if typed == '/mcp disable notes':
                with open(os.path.join(work, 'home', 'config', 'scramjet', 'settings.json')) as file:
                    assert json.load(file)['disabledMcpServers'] == ['notes']
        with open(os.path.join(work, 'home', 'config', 'scramjet', 'settings.json')) as file:
            assert 'disabledMcpServers' not in json.load(file)
        # The panel's servers and their buttons: one disabled and enabled again, all reconnected.
        other.click('#panel-toggle')
        other.locator('#panel-mcp').scroll_into_view_if_needed()
        expect(other.locator('#mcp-count')).to_have_text('2')
        notes = other.locator('#mcp-body .mcp-server').filter(has_text='notes')
        broken = other.locator('#mcp-body .mcp-server').filter(has_text='broken')
        other.click('#mcp-reconnect-all')
        expect(other.locator('#mcp-reconnect-all')).to_be_enabled()
        expect(other.locator('#mcp-note')).to_have_text('')
        expect(notes.locator('h3')).to_have_text('notes · 1 tool')
        expect(broken.locator('h3')).to_have_text('broken · not available')
        expect(broken.locator('.mcp-error')).to_contain_text('nothing to serve')
        notes.get_by_role('button', name='Disable').click()
        expect(notes.locator('h3')).to_have_text('notes · disabled')
        other.fill('#prompt', '/mcp enable notes')
        other.click('#send')
        expect(said).to_have_text('Enabled MCP server notes')
        expect(notes.get_by_role('button', name='Disable')).to_be_visible()
        notes.get_by_role('button', name='Reconnect').click()
        expect(notes.locator('h3')).to_have_text('notes · 1 tool')
        other.click('#panel-hide')
        expect(other.locator('#panel')).to_be_hidden()
        other.fill('#prompt', '/mcp restart')
        other.click('#send')
        expect(said).to_have_text('Usage: /mcp [reconnect|enable|disable [SERVER|all]]')
        # The panel's sandbox: the full screen's rows. Turned on, a directory made writable and taken back, the
        # network off, the reach kept to the project, a path hidden, subagents' rows, a reset, then none.
        # `/sandbox MODE` and `/add-dir` say what they did in the conversation, as the full screen's.
        extra = os.path.realpath(os.path.join(work, 'extra'))
        os.makedirs(extra, exist_ok=True)
        note = other.locator('#sandbox-note')
        sandbox = other.locator('#sandbox-body')
        mode = sandbox.get_by_label('Can change', exact=True)
        reach = sandbox.get_by_label('Can read', exact=True)
        network = sandbox.get_by_label('Commands reach the network', exact=True)
        listed = sandbox.locator('.sandbox-row.listed')
        said = other.locator('.item.notice').last
        other.fill('#prompt', '/sandbox workspace-write')
        other.click('#send')
        expect(said).to_have_text('Sandbox: workspace-write')
        expect(said).not_to_have_class(re.compile(r'\bsaid\b'))
        expect(other.locator('#panel')).to_be_hidden()
        other.click('#panel-toggle')
        other.locator('#panel-sandbox').scroll_into_view_if_needed()
        expect(other.locator('#place-sandbox')).to_have_text('sandbox workspace-write')
        expect(mode).to_have_value('workspace-write')
        expect(sandbox.locator('.sandbox-row', has=other.get_by_label('Can change', exact=True))).to_contain_text('(set here)')
        # A write grant's choices with the notes the full screen draws under them (Scramjet 2.450.0's).
        other.fill('#prompt', 'Write outside (GRANT-JOURNEY)')
        other.click('#send')
        granting = other.locator('#ask-buttons button.step')
        expect(granting.first).to_have_text('Allow for this session/sandbox remove DIR takes it back')
        expect(granting.last).to_have_text('Denythey stay read-only')
        expect(granting.last.locator('.reason')).to_have_text('they stay read-only')
        shot(other, 'grant')
        granting.last.click()
        expect(other.locator('.item.agent').last).to_have_text('Left alone.')
        other.fill('#prompt', '/add-dir ' + extra)
        other.click('#send')
        expect(said).to_have_text(extra + ' is writable for this session')
        expect(listed.filter(has_text=extra).get_by_role('button')).to_have_text('Make read-only')
        shared = os.path.realpath(os.path.join(work, 'home', 'shared'))
        expect(listed.filter(has_text=shared)).to_contain_text(shared + ' (every project)')
        kept = os.path.realpath(os.path.join(work, 'kept'))
        os.makedirs(kept, exist_ok=True)
        sandbox.get_by_label('Another directory the agent may change in this project', exact=True).fill(kept)
        sandbox.get_by_role('button', name='Make writable').click()
        expect(note).to_have_text(kept + ' is writable in this project')
        expect(listed.filter(has_text=kept)).to_contain_text(kept + ' (set here)')
        listed.filter(has_text=shared).get_by_role('button', name='Make read-only here').click()
        expect(note).to_have_text(shared + ' is no longer writable in this project; read-only again')
        expect(listed.filter(has_text=shared)).to_contain_text(shared + ' (taken out here)')
        listed.filter(has_text=shared).get_by_role('button', name='Put back').click()
        expect(note).to_have_text(shared + ' is writable in this project')
        network.uncheck()
        expect(note).to_have_text('Sandbox: no network')
        expect(network).not_to_be_checked()
        mode.select_option('read-only')
        expect(note).to_have_text('Sandbox: read-only')
        expect(sandbox).to_contain_text('Commands read but change no file')
        reach.select_option('project')
        expect(note).to_have_text('Can read: this project and your tools')
        expect(sandbox.locator('.sandbox-row', has=other.get_by_label('Can read', exact=True))).to_contain_text('(set here)')
        drafts = os.path.realpath(os.path.join(work, 'drafts'))
        sandbox.get_by_label('A file or directory to hide from the tools', exact=True).fill(drafts)
        sandbox.get_by_role('button', name='Hide', exact=True).click()
        expect(note).to_contain_text("is hidden from the agent's tools")
        expect(listed.filter(has_text=drafts)).to_contain_text(drafts + ' (set here)')
        # Subagents' rows, open across the changes made in them.
        subagents = sandbox.locator('.sandbox-row', has_text='Subagents')
        expect(subagents).to_contain_text('change nothing \u00b7 reads as the main agent \u00b7 network off')
        subagents.get_by_role('button', name='Open \u25b8').click()
        theirs = sandbox.locator('.subagents')
        expect(theirs.locator('h3')).to_have_text("Subagents' sandbox")
        sandbox.get_by_label('Subagents: Can change', exact=True).select_option('workspace-write')
        expect(note).to_have_text("Subagents' sandbox changed")
        expect(subagents).to_contain_text('can change where they work')
        expect(subagents).to_contain_text('(set here)')
        theirs.locator('.sandbox-row', has_text='Hidden').get_by_role('button', name='Give them their own').click()
        expect(note).to_have_text('Subagents have a list of their own')
        expect(theirs.get_by_role('button', name='Same as the main agent')).to_have_count(1)
        shot(other, 'sandbox')
        theirs.get_by_role('button', name='Same as the main agent').click()
        expect(note).to_have_text("Subagents take the main agent's list")
        subagents.get_by_role('button', name='Close \u25be').click()
        expect(theirs).to_have_count(0)
        listed.filter(has_text=drafts).get_by_role('button', name='Show again').click()
        expect(note).to_contain_text('is no longer hidden')
        listed.filter(has_text=extra).get_by_role('button', name='Make read-only').click()
        expect(note).to_have_text(extra + ' is read-only again')
        other.fill('#prompt', '/add-dir ' + os.path.join(work, 'nowhere'))
        other.click('#send')
        expect(said).to_contain_text('No such file')
        expect(said).to_have_class(re.compile(r'\bsaid\b'))
        expect(mode).to_have_value('read-only')
        # Reset on a second press: the project's rows and grants forgotten, the session's kept.
        reset = sandbox.get_by_role('button', name='Reset this project')
        reset.click()
        expect(sandbox.get_by_role('button', name='Reset it to the defaults?')).to_be_visible()
        sandbox.get_by_role('button', name='Reset it to the defaults?').click()
        expect(note).to_have_text("This project's sandbox follows every project's default again")
        expect(reach).to_have_value('everything')
        expect(listed.filter(has_text=kept)).to_have_count(0)
        expect(sandbox.get_by_role('button', name='Reset this project')).to_have_count(0)
        other.fill('#prompt', '/sandbox read-only')
        other.click('#send')
        expect(said).to_have_text('Sandbox: read-only')
        expect(mode).to_have_value('read-only')
        network.uncheck()
        expect(note).to_have_text('Sandbox: no network')
        other.fill('#prompt', '/sandbox off')
        other.click('#send')
        # With none, commands stay off the network as turned off above, which is changed here still.
        expect(said).to_have_text("No sandbox: the agent's tools run with your access, commands off the network")
        expect(sandbox.locator('p.reason').first).to_contain_text("The agent's tools run with your access")
        expect(other.locator('#place-sandbox')).to_be_hidden()
        expect(network).not_to_be_checked()
        network.check()
        expect(note).to_have_text('Commands reach the network')
        expect(network).to_be_checked()
        # `/sandbox` alone: the full screen's screen in the message box's place, each change said in the
        # conversation and the screen drawn again at its row, the panel following.
        head = other.locator('#held #pick-head')
        rows = other.locator('#pick-list li')
        chosen = other.locator('#pick-list li.chosen')
        other.fill('#prompt', '/sandbox')
        other.click('#send')
        for part in ['Sandbox', '\u2191\u2193 move \u00b7 Enter change', 'Ctrl+S save for every project', 'Esc close']:
            expect(head).to_contain_text(part)
        expect(rows.first).to_have_text('\u203a Can change     anything, no sandbox')
        expect(other.locator('#pick-note')).to_have_text(
            "No sandbox: the agent's tools run with your access. Enter chooses.")
        expect(rows.filter(has_text='Subagents')).to_contain_text('change nothing \u00b7 reads as the main agent \u00b7 network off')
        other.keyboard.press('Enter')
        expect(head).to_have_text('Can change  \u2191\u2193 move \u00b7 Enter select \u00b7 Esc back')
        expect(chosen).to_have_text('\u203a anything, no sandbox \u2713')
        other.keyboard.press('Escape')
        expect(chosen).to_contain_text('Can change')
        other.keyboard.press('Enter')
        other.keyboard.press('ArrowUp')
        expect(other.locator('#pick-note')).to_have_text(
            "The project and Also writable's directories, but Git's hooks and config, .scramjet, .agents.")
        other.keyboard.press('Enter')
        expect(said).to_have_text('Sandbox: workspace-write')
        expect(chosen).to_have_text('\u203a Can change     this project (set here)')
        expect(mode).to_have_value('workspace-write')
        expect(other.locator('#place-sandbox')).to_have_text('sandbox workspace-write')
        other.keyboard.press('ArrowDown')
        other.keyboard.press('ArrowDown')
        other.keyboard.press('Enter')
        expect(said).to_have_text('Sandbox: no network')
        expect(chosen).to_contain_text('Network        off')
        expect(network).not_to_be_checked()
        # Writable directories once something confines writes, the default's marked.
        expect(rows.filter(has_text=shared)).to_contain_text('Also writable  ' + shared + ' (every project)')
        rows.filter(has_text='Hidden').click()
        expect(head).to_have_text('Path to hide  Enter submit \u00b7 Esc cancel')
        expect(other.locator('#pick-search')).to_be_focused()
        other.keyboard.press('Escape')
        expect(chosen).to_contain_text('Hidden         Add\u2026')
        other.keyboard.press('Enter')
        other.keyboard.type(drafts)
        other.keyboard.press('Enter')
        expect(said).to_contain_text("is hidden from the agent's tools")
        expect(chosen).to_contain_text('Hidden         ' + drafts + ' (set here)')
        expect(listed.filter(has_text=drafts)).to_contain_text(drafts + ' (set here)')
        shot(other, 'sandbox-screen')
        # Subagents' screen, and back to the main one at its row.
        rows.filter(has_text='Subagents').click()
        expect(head).to_contain_text("Subagents' sandbox")
        expect(head).to_contain_text('Esc back')
        other.keyboard.press('Enter')
        expect(said).to_have_text("Subagents' sandbox changed")
        expect(chosen).to_have_text('\u203a Can change     where they work (set here)')
        other.keyboard.press('Escape')
        expect(head).not_to_contain_text("Subagents'")
        expect(chosen).to_contain_text('Subagents      can change where they work')
        # Ctrl+R asks first; Ctrl+S saves the defaults the reset left.
        expect(head).to_contain_text('Ctrl+R reset this project')
        other.keyboard.press('Control+r')
        expect(head).to_have_text('Reset this project  \u2191\u2193 move \u00b7 Enter select \u00b7 Esc back')
        expect(chosen).to_have_text('\u203a Reset this project to the defaults')
        other.keyboard.press('Enter')
        expect(said).to_have_text("This project's sandbox follows every project's default again")
        expect(head).not_to_contain_text('Ctrl+R')
        expect(rows.first).to_contain_text('Can change     anything, no sandbox')
        other.keyboard.press('Control+s')
        expect(said).to_have_text('Saved as the default for every project')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_be_focused()
        expect(network).to_be_checked()
        other.click('#panel-hide')
        expect(other.locator('#panel')).to_be_hidden()
        other.fill('#prompt', '/sandbox open')
        other.click('#send')
        expect(other.locator('.item.failed-turn').last).to_contain_text('Usage: /sandbox')
        # A session whose profile sets its reach: its rows shown, none of them able to change it.
        profiled = other.evaluate('''([cwd, extra]) => rpc('session/new', {cwd, mcpServers: [],
            _meta: {[META]: {profile: {writable: true, allowWrite: [extra], network: false}}}})''',
                                  [os.path.join(work, 'home', 'project'), extra])['sessionId']
        before = other.url
        other.evaluate('id => { location.hash = location.hash.replace(/[^/]+$/, id); }', profiled)
        expect(other).to_have_url(re.compile(r'/s/%s$' % re.escape(profiled)))
        # Its screen shows the rows; a change is refused, as by the panel.
        other.fill('#prompt', '/sandbox')
        other.click('#send')
        expect(rows.first).to_contain_text('Can change     this project')
        other.keyboard.press('Enter')
        other.keyboard.press('ArrowUp')
        other.keyboard.press('ArrowUp')
        other.keyboard.press('Enter')
        expect(said).to_have_text("the session's profile sets its reach: resume it with another profile")
        expect(chosen).to_contain_text('Can change     this project')
        other.keyboard.press('Escape')
        other.click('#panel-toggle')
        other.locator('#panel-sandbox').scroll_into_view_if_needed()
        expect(sandbox.locator('p.reason').first).to_have_text(
            "This session's profile sets its sandbox: shown here, changed by none of these rows.")
        expect(mode).to_have_value('workspace-write')
        expect(mode).to_be_disabled()
        expect(network).not_to_be_checked()
        expect(network).to_be_disabled()
        expect(listed.filter(has_text=extra).get_by_role('button')).to_be_disabled()
        expect(listed.filter(has_text=extra).get_by_role('button')).to_have_attribute('title', "This session's profile grants it.")
        expect(sandbox.locator('input[type=text]').first).to_be_disabled()
        shot(other, 'sandbox-profile')
        other.evaluate("id => rpc('session/close', {sessionId: id})", profiled)
        other.goto(before)
        expect(other).to_have_url(before)
        # The saved list: a second page, a filter, a session deleted on a second press.
        first = min(glob.glob(os.path.join(work, 'home', 'state', 'scramjet', 'sessions', '*', '*.jsonl')),
                    key=os.path.getmtime)
        for n in range(50):
            copy = os.path.join(os.path.dirname(first), '1000000000%03d-1.jsonl' % n)
            shutil.copyfile(first, copy)
            if n in (48, 49):
                # The newest three a next steps' chain, each started by the one before.
                with open(copy) as f:
                    header, rest = f.readline(), f.read()
                header = json.loads(header)
                header.update(parentSession=copy.replace('%03d-1' % n, '%03d-1' % (n - 1)), nextStep=True)
                if n == 48:
                    # Its latest `completed` report, which `/resume` labels a chain's step by.
                    arguments = json.dumps({'status': 'completed', 'summary': 'Step two done\nand more'})
                    rest += json.dumps({'type': 'function_call', 'name': 'handoff', 'call_id': 'h48',
                                        'arguments': arguments}) + '\n'
                    rest += json.dumps({'type': 'function_call_output', 'call_id': 'h48', 'output': 'Reported.'}) + '\n'
                with open(copy, 'w') as f:
                    f.write(json.dumps(header) + '\n' + rest)
            elif n == 44:
                with open(copy, 'a') as f:
                    f.write(json.dumps({'type': 'session_info', 'name': 'the fork source'}) + '\n')
            elif n == 45:
                # Forked from 044: a `parentSession` without `nextStep`.
                with open(copy) as f:
                    header, rest = json.loads(f.readline()), f.read()
                header.update(parentSession=copy.replace('045-1', '044-1'))
                with open(copy, 'w') as f:
                    f.write(json.dumps(header) + '\n' + rest)
            os.utime(copy, (1600000000 + n, 1600000000 + n))
        # The saved list is the machine's place, the session's line leading there.
        other.click('#crumbs button')
        assert re.search(r'#/m/[^/]+$', other.url), other.url
        other.click('#refresh')
        saved = other.locator('#saved li.session')
        expect(saved).to_have_count(50)
        shot(other, 'saved-chain')
        for n, label in (('049', 'chain 3/3'), ('048', 'chain 2/3'), ('047', 'chain 1/3')):
            other.fill('#saved-filter', '"1000000000%s"' % n)
            expect(saved.locator('.where')).to_have_text(re.compile(r' · %s · \d+ items · \d+y$' % label))
        # A chain's step by its summary's first line, as `/resume`'s; a name given in the warning color.
        other.fill('#saved-filter', '"1000000000048"')
        expect(saved.locator('.name')).to_have_text('Step two done')
        other.fill('#saved-filter', '"1000000000044"')
        expect(saved.locator('.name')).to_have_text('the fork source')
        expect(saved).to_have_class(re.compile(r'\bnamed\b'))
        warn = other.evaluate('''() => { const s = document.createElement('span'); s.style.color = 'var(--warn)';
            document.body.append(s); const color = getComputedStyle(s).color; s.remove(); return color; }''')
        expect(saved.locator('.name')).to_have_css('color', warn)
        other.fill('#saved-filter', '"1000000000046"')
        expect(saved.locator('.where')).to_have_text(re.compile(r' · \d+y$'))
        expect(saved.locator('.where')).not_to_contain_text('chain')
        # Unquoted, `06` matches 006, 016 … 046 fuzzily, equally, so the newest first, as `/resume`;
        # every word must match, the first keeping to the copies.
        other.fill('#saved-filter', '10000000000 06')
        expect(saved.first.locator('.where')).to_have_attribute(
            'title', re.compile(re.escape(other.evaluate('new Date(1600000046000).toLocaleString()')) + '$'))
        assert saved.count() > 1, saved.count()
        # `3` is better in 030–039 (its place earlier) than in 043: best first, then `recent` in the list's order.
        sort = other.locator('#saved-sort')
        expect(sort).to_be_visible()
        expect(sort.locator('button.chosen')).to_have_text('threaded')
        other.fill('#saved-filter', '3')
        when_js = '''(n) => new Date(1600000000000 + n * 1000).toLocaleString()'''
        def first_copy():
            return other.evaluate('''() => [...document.querySelectorAll('#saved li.session .where')]
                .map((w) => w.title.split('\\n').pop()).find((when) => when.includes('2020'))''')
        assert first_copy() == other.evaluate(when_js, 39), first_copy()
        sort.get_by_role('button', name='recent').click()
        expect(sort.locator('button.chosen')).to_have_text('recent')
        assert first_copy() == other.evaluate(when_js, 43), first_copy()
        shot(other, 'saved-recent')
        sort.get_by_role('button', name='threaded').click()
        other.fill('#saved-filter', '')
        # Shown without a query while a fork is listed: `threaded` puts 045 under 044, as `/resume`.
        expect(sort).to_be_visible()
        forks_js = '''() => [...document.querySelectorAll('#saved li.session')].map((li) => [
            li.querySelector('.where').title.split('\\n').pop(),
            [...li.querySelectorAll('.tree > span')].map((s) => s.className).join(' ')])'''
        def fork_rows():
            rows = other.evaluate(forks_js)
            whens = [other.evaluate(when_js, n) for n in (44, 45)]
            return [next(row for row in rows if row[0] == when) for when in whens], [row[0] for row in rows].index(whens[0]) - [row[0] for row in rows].index(whens[1])
        (source, fork), apart = fork_rows()
        assert source[1] == '' and fork[1] == 'blank elbow' and apart == -1, (source, fork, apart)
        shot(other, 'saved-fork')
        sort.get_by_role('button', name='relevance').click()
        (source, fork), apart = fork_rows()
        assert source[1] == '' and fork[1] == '' and apart == 1, (source, fork, apart)
        sort.get_by_role('button', name='threaded').click()
        # `/resume`'s Ctrl+N: the named ones alone, 044 among them without its unnamed fork under it.
        show = other.locator('#saved-named')
        expect(show.locator('button.chosen')).to_have_text('all')
        show.get_by_role('button', name='named').click()
        expect(saved.filter(has_text='the fork source')).to_have_count(1)
        assert 1 < saved.count() < 50, saved.count()
        assert saved.count() == other.locator('#saved li.session.named').count()
        expect(saved.locator('.tree')).to_have_count(0)
        shot(other, 'saved-named')
        other.fill('#saved-filter', '"1000000000045"')
        expect(other.locator('#saved')).to_contain_text('None matches.')
        other.fill('#saved-filter', '')
        show.get_by_role('button', name='all').click()
        expect(saved).to_have_count(50)
        # The chain threaded where its newest step is, each step under the one before, then folded.
        rows_js = '''() => [...document.querySelectorAll('#saved li.session')].map((li) => [
            li.querySelector('.mark').textContent, li.querySelector('.where').textContent.split(' · ')[1] || '',
            [...li.querySelectorAll('.tree > span')].map((s) => s.className).join(' '),
            li.querySelectorAll('button.action').length, li.querySelector('.where').textContent.split(' · ').pop()])'''
        def chain_rows():
            rows = other.evaluate(rows_js)
            at = next(i for i, row in enumerate(rows) if row[1].startswith('chain'))
            return len(rows), [row[:4] for row in rows[at:at + 4]], rows[at - 1]
        chains = other.locator('#saved-chains')
        expect(chains.locator('button.chosen')).to_have_text('flat')
        chains.get_by_role('button', name='threaded').click()
        expect(saved).to_have_count(50)
        count, rows, before = chain_rows()
        assert rows[:3] == [['', 'chain 1/3', '', 2], ['', 'chain 2/3', 'blank elbow', 2],
                            ['', 'chain 3/3', 'blank blank elbow', 2]], rows
        assert not re.match(r'\d+y$', before[4]), before
        shot(other, 'saved-threaded')
        chains.get_by_role('button', name='folded').click()
        expect(saved).to_have_count(48)
        count, rows, _ = chain_rows()
        assert rows[0] == ['⊞', 'chain of 3', '', 0] and not rows[1][1].startswith('chain'), rows
        saved.filter(has_text='chain of 3').click()
        expect(saved).to_have_count(51)
        count, rows, _ = chain_rows()
        assert rows == [['⊟', 'chain of 3', '', 0], ['', 'chain 3/3', 'blank tee', 2],
                        ['', 'chain 2/3', 'blank tee', 2], ['', 'chain 1/3', 'blank elbow', 2]], rows
        shot(other, 'saved-folded')
        other.fill('#saved-filter', '"1000000000047"')
        expect(saved).to_have_count(2)
        expect(saved.locator('.tree')).to_have_count(0)
        # The step first: its id starts its text, where the chain's row has it after its newer steps'.
        expect(saved.first.locator('.where')).to_contain_text('chain 1/3')
        saved.filter(has_text='chain of 3').click()
        expect(saved).to_have_count(1)
        expect(saved.locator('.where')).to_contain_text('chain of 3')
        other.fill('#saved-filter', '')
        chains.get_by_role('button', name='flat').click()
        expect(saved).to_have_count(50)
        other.click('#saved-more')
        expect(saved).to_have_count(53)
        expect(other.locator('#saved-more')).to_be_hidden()
        # Its name the best match of those whose text holds the letters in order.
        other.fill('#saved-filter', 'renamed')
        expect(saved.first).to_contain_text('Open here')
        expect(saved.locator('.where').first).to_have_text(re.compile(r' · (now|\d+m)$'))
        expect(saved.first.locator('button')).to_have_count(0)
        other.fill('#saved-filter', 're:^1000000000007')
        expect(saved).to_have_count(1)
        expect(saved.locator('.where').first).to_have_text(re.compile(r' · \d+y$'))
        expect(saved.locator('.where').first).to_have_attribute('title', re.compile('2020'))
        # Renamed as `/resume`'s Ctrl+R: its name given, else an empty box; Enter names it, its
        # whitespace folded, without any page seeing it opened.
        rail_before = home_rail.count()
        saved.get_by_role('button', name='Rename').click()
        box = saved.locator('input.name')
        expect(box).to_be_focused()
        expect(box).to_have_value('')
        box.press('Enter')
        expect(box).to_be_visible()
        box.fill('  the  renamed   one ')
        box.press('Enter')
        expect(saved.locator('.name')).to_have_text('the renamed one')
        expect(saved.first).to_have_class(re.compile(r'\bnamed\b'))
        with open(copy.replace('049', '007')) as f:
            assert 'the renamed one' in f.read()
        assert home_rail.count() == rail_before
        for p in (page, other):
            assert not p.evaluate("id => sessions.has(id)", '1000000000007-1')
        other.click('#refresh')
        other.click('#saved-more')
        expect(other.locator('#saved-more')).to_be_hidden()
        expect(saved.locator('.name')).to_have_text('the renamed one')
        saved.get_by_role('button', name='Rename').click()
        expect(box).to_have_value('the renamed one')
        shot(other, 'saved-rename')
        box.press('Escape')
        expect(box).to_have_count(0)
        expect(saved.locator('.name')).to_have_text('the renamed one')
        saved.locator('button', has_text='Delete').click()
        expect(saved.locator('button', has_text='Delete')).to_have_text('Delete it?')
        assert os.path.exists(copy.replace('049', '007'))
        shot(other, 'saved-delete')
        saved.locator('button', has_text='Delete').click()
        expect(other.locator('#saved')).to_contain_text('None matches.')
        assert not os.path.exists(copy.replace('049', '007'))
        # A chain's last step reopened: its earlier steps above its conversation, as the full
        # screen's `[session]` blocks, the first first; one pressed opens that step.
        other.fill('#saved-filter', '"1000000000049"')
        saved.first.click()
        earlier = other.locator('#transcript .item.earlier')
        expect(earlier).to_have_count(2)
        expect(earlier.locator('.label')).to_have_text(['session', 'session'])
        expect(earlier.locator('.heading')).to_have_text([re.compile(r'^\S.* · 01/9/\d+ \d\d:\d\d, \d+m \d\ds$')] * 2)
        assert other.locator('#transcript .item.banner + .earlier-sessions').count() == 1
        # Each with its step's summary under it, as the full screen's block; the first has none.
        expect(earlier.nth(1).locator('.md')).to_have_text(re.compile(r'^Step two done\s+and more$'))
        expect(earlier.first.locator('.md')).to_be_empty()
        earlier.first.evaluate('n => n.scrollIntoView()')
        # Items scrolled into sight are painted a frame later (`content-visibility: auto`).
        other.evaluate('() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
        shot(other, 'chain-earlier')
        earlier.first.locator('button').click()
        expect(other).to_have_url(re.compile(r'/s/1000000000047-1$'))
        expect(other.locator('#transcript .item.user').first).to_be_visible()
        expect(earlier).to_have_count(0)
        for n in ('047', '049'):
            other.evaluate("id => rpc('session/close', {sessionId: id})", '1000000000%s-1' % n)
        expect(home_rail).to_have_count(1)
        expect(other.locator('#sessions')).to_be_visible()
        # Reopened from the list, a session knows its name was given (`session/list`'s `named`),
        # as the full screen's `/rename` alone and `/status` show it.
        other.fill('#saved-filter', '"1000000000044"')
        saved.first.click()
        expect(other.locator('#transcript .item.user').first).to_be_visible()
        other.fill('#prompt', '/rename')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_have_text('Session name: the fork source')
        other.fill('#prompt', '/status')
        other.click('#send')
        expect(other.locator('.item.notice').last).to_contain_text(re.compile(r'\nName: the fork source\n'), use_inner_text=True)
        other.evaluate("id => rpc('session/close', {sessionId: id})", '1000000000044-1')
        expect(home_rail).to_have_count(1)
        expect(other.locator('#sessions')).to_be_visible()
        other.fill('#saved-filter', '')
        expect(saved).to_have_count(52)
        home_rail.click()
        # What's new, as the full screen's after an update: the first session started after the
        # version this browser recorded changed shows the newer ones.
        before = other.evaluate('api("/api/changelog").then((r) => r.versions[1].heading.split(" ")[0])')
        other.evaluate("v => localStorage.setItem('changelogVersion', v)", before)
        # /new in this project, named; /resume shows the saved list filtered.
        other.fill('#prompt', '/new fresh one')
        other.click('#send')
        expect(other.locator('#title')).to_have_text('fresh one')
        expect(other.locator('#report-title')).to_have_text("What's new")
        expect(other.locator('#report-keys')).to_have_text('d titles \u00b7 Up/Down/PgUp/PgDn scroll \u00b7 Esc close')
        expect(other.locator('#report > .item.agent.md h2')).to_have_text([re.compile(r'^' + re.escape(version) + ' \u2014 ')])
        expect(other.locator('#report')).to_be_focused()
        assert other.evaluate("localStorage.getItem('changelogVersion')") == version
        shot(other, 'whats-new')
        other.keyboard.press('Escape')
        expect(other.locator('#report')).to_be_hidden()
        expect(home_rail).to_have_count(2)
        other.fill('#prompt', '/resume renamed')
        other.click('#send')
        expect(other.locator('#sessions')).to_be_visible()
        expect(other.locator('#saved-filter')).to_have_value('renamed')
        expect(saved.first).to_contain_text('Open here')
        home_rail.filter(has_text='fresh one').locator('button').click()
        expect(home_rail).to_have_count(1)
        other.fill('#saved-filter', '')
        # A session in another project; then the projects known are offered for the next one.
        home_project = other.locator('#cwd').input_value()
        second = os.path.join(os.path.dirname(home_project), 'second')
        os.makedirs(second, exist_ok=True)
        other.fill('#cwd', second)
        # Not again, nor after going back to an older version: the newer one recorded stays.
        other.evaluate("localStorage.setItem('changelogVersion', '99.0.0')")
        other.click('#new-form button')
        expect(other.locator('#title')).to_have_text('second')
        other.wait_for_timeout(500)
        expect(other.locator('#report')).to_be_hidden()
        assert other.evaluate("localStorage.getItem('changelogVersion')") == '99.0.0'
        # /exit (here its other name, /quit) closes the session, as quitting the full screen.
        other.fill('#prompt', '')
        other.type('#prompt', '/quit')
        expect(other.locator('#commands li').first).to_contain_text('\u2192 /exit')
        expect(other.locator('#commands li').first).to_contain_text('Close this session (it stays saved)')
        other.keyboard.press('Enter')
        expect(other.locator('#sessions')).to_be_visible()
        expect(home_rail).to_have_count(1)
        expect(home_rail.filter(has_text='second')).to_have_count(0)
        chips = other.locator('#projects button')
        expect(chips).to_have_text(['second', os.path.basename(home_project)])
        expect(chips.first).to_have_class('small chosen')
        shot(other, 'projects')
        chips.nth(1).click()
        expect(other.locator('#cwd')).to_have_value(home_project)
        expect(chips.nth(1)).to_have_class('small chosen')
        home_rail.click()
        # A subagent call as the full screen's cards (`children.rs`): the heading `parallel` and how far
        # they got, each child under an inset rule with its model, effort and time, its task, latest
        # calls, reply and usage in words, then the total.
        other.fill('#prompt', 'Delegate to the reviewers')
        other.click('#send')
        card = other.locator('.item.tool').last
        rows = card.locator('.children')
        expect(card.locator('.output')).to_be_hidden()
        expect(card.locator('summary .tool-name')).to_have_text('parallel')
        expect(card.locator('summary .name')).to_be_empty()
        expect(card.locator('summary .took')).to_have_text(re.compile('^1 of 2 done'))
        # A title's later lines wrapped as `Wrap`, as other calls' headings show them: a numbered line goes on under its text.
        hangs = card.locator('summary .rest').evaluate(
            "(rest) => { restView(rest, '1. reviewer Look\\n  plain');"
            " const hangs = [...rest.children].map((line) => line.style.getPropertyValue('--hang'));"
            " const count = rest.children.length; restView(rest, ''); return [hangs, count]; }")
        assert hangs == [['3ch', '2ch'], 2], hangs
        heads = rows.locator('.child-head')
        expect(heads.nth(0)).to_contain_text('reviewer')
        expect(heads.nth(0).locator('.state')).to_have_attribute('aria-label', 'done')
        expect(heads.nth(0).locator('.right')).to_have_text('scripted \u00b7 medium')
        expect(heads.nth(1).locator('.state')).to_have_attribute('aria-label', 'running')
        expect(heads.nth(1).locator('.right')).to_have_text(re.compile('^scripted \u00b7 medium \u00b7 \\d+s$'))
        child = rows.locator('.inset').first
        expect(child.locator(':scope > div').first).to_have_text('Look at the files (TASK-A)')
        expect(child.locator('.call')).to_have_text('  \u2713 ls .')
        expect(child.locator('.md')).to_have_text('Two files: notes.txt and docs.')
        expect(child.locator(':scope > .muted').last).to_have_text(re.compile('^2 turns \u00b7 .* in \u00b7 .* out$'))
        expect(rows.locator('.inset').nth(1).locator(':scope > div')).to_have_text(['Read the notes (TASK-B)'])
        expect(card.locator('summary .took')).to_have_text(re.compile('^2 tasks \u00b7 \\d+\\.\\ds$'), timeout=30000)
        expect(heads.nth(1).locator('.right')).to_have_text(re.compile('^scripted \u00b7 medium \u00b7 \\d+\\.\\ds$'))
        expect(rows.locator(':scope > .muted').last).to_have_text(re.compile('^Total: 3 turns \u00b7 '))
        expect(other.locator('.item.agent').last).to_have_text('Both reviewers are done.')
        other.keyboard.press('Control+o')
        expect(rows.locator('.md')).to_have_count(2)
        other.keyboard.press('Control+o')
        # The heading of a chain and of one child, a provider's error lifted out, as Scramjet's tests have them.
        checked = other.evaluate(r"""() => {
          const run = (state, more) => ({agent: 'scout', model: 'gpt-6-luna', effort: 'low', task: 'T', state, ...more});
          const failed = {failed: {reason: null, message: 'No'}};
          const chain = 'chain (3 steps)\n1. scout one';
          const heading = (mode, runs, title) => subagentHeading({mode, runs}, title).join(' | ');
          return [heading('single', [run('done')], ''), heading('chain', [run('done'), run('running')], chain),
            heading('chain', [run('done'), run(failed)], chain), heading('chain', [run('done'), run('done'), run('done')], chain),
            heading('chain', [run('done'), run('waiting'), run('waiting')], chain), heading('parallel', [run('done'), run('done')], ''),
            providerReadable('provider: anthropic/claude-haiku-5-5: HTTP 529 <unknown status code>: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}} (after 3 retries)'),
            providerReadable('HTTP 429 Too Many Requests: {"error":{"code":429,"message":"Quota exceeded.","status":"RESOURCE_EXHAUSTED","details":[{"a":1}]}}'),
            providerReadable('HTTP 400 Bad Request: {"error":{"message":"no","code":7}}'),
            providerReadable('Unknown agent: {"nope"}'), childUsage({turns: 2, input_tokens: 12400, cached_input_tokens: 8000,
              cache_write_tokens: 2400, output_tokens: 950, cost: 0.01234})];
        }""")
        assert checked == ['scout | gpt-6-luna \u00b7 low', 'chain | step 2 of 3', 'chain | stopped at step 2 of 3', 'chain | 3 steps',
                           'chain | step 1 of 3', 'parallel | 2 tasks',
                           'provider: anthropic/claude-haiku-5-5: HTTP 529 <unknown status code>: Overloaded (overloaded_error) (after 3 retries)',
                           'HTTP 429 Too Many Requests: Quota exceeded. (RESOURCE_EXHAUSTED) {"error":{"details":[{"a":1}]}}',
                           'HTTP 400 Bad Request: no {"error":{"code":7}}', 'Unknown agent: {"nope"}',
                           '2 turns \u00b7 2.0k in \u00b7 950 out \u00b7 8.0k cached \u00b7 2.4k written to cache \u00b7 $0.0123'], checked
        card.scroll_into_view_if_needed()
        shot(other, 'subagents')
        # Its last five rows as wrapped, as the full screen's: a long line that does not fit with the two after it left out.
        other.fill('#prompt', 'Echo a long line (WRAP-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-pane')).to_be_visible()
        other.click('#ask-buttons button.primary')
        expect(other.locator('.item.agent').last).to_have_text('Echoed.')
        expect(other.locator('.item.tool').last.locator('.output')).to_have_text('\u2026 (3 earlier lines, show all)\nx\ny')
        # Shown whole, the long line's later rows go under its list item's text, and the quoted
        # one's repeat its border, as `Wrap`'s.
        other.locator('.item.tool').last.locator('.more').click()
        lines = other.locator('.item.tool').last.locator('.output .line')
        expect(lines.nth(1)).to_have_attribute('style', '--hang: 4ch;')
        expect(lines.nth(2)).to_have_class(re.compile(r'\bbordered\b'))
        expect(lines.nth(2)).to_have_attribute('style', re.compile(r'^--hang: 2ch; background-position: calc\(0\.5ch - 0\.25px\) 1lh;'))
        # A long output previewed as the full screen does, a command's last five lines, then whole.
        other.fill('#prompt', 'Count to twelve (PREVIEW-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-pane')).to_be_visible()
        other.click('#ask-buttons button.primary')
        counted = other.locator('.item.tool').last
        expect(counted.locator('.output')).to_have_text('\u2026 (7 earlier lines, show all)\n8\n9\n10\n11\n12')
        expect(other.locator('.item.agent').last).to_have_text('Counted.')
        shot(other, 'preview')
        counted.locator('.more').click()
        expect(counted.locator('.output')).to_have_text('\n'.join(str(n) for n in range(1, 13)))
        # Ctrl+O as the full screen's: every output whole, then every preview again, the one shown whole too.
        other.locator('#prompt').focus()
        other.keyboard.press('Control+o')
        expect(counted.locator('.output')).to_have_text('\n'.join(str(n) for n in range(1, 13)))
        other.keyboard.press('Control+o')
        expect(counted.locator('.output')).to_have_text('\u2026 (7 earlier lines, show all)\n8\n9\n10\n11\n12')
        expect(counted.locator('.more')).to_have_attribute('title', 'Ctrl+O shows every output whole')
        other.keyboard.press('Control+o')
        expect(counted.locator('.output')).to_have_text('\n'.join(str(n) for n in range(1, 13)))
        other.keyboard.press('Control+o')
        # A Claude Code command's prompt as sent, once its `!` line has run (Scramjet 2.396.0).
        other.fill('#prompt', '/claude:stamp')
        other.click('#send')
        # Asked first, in a message of its own rather than the last turn's reply.
        expect(other.locator('#ask-pane')).to_be_visible()
        # `scramjet acp` names the session's last call, finished long since: only what it asks shows.
        expect(other.locator('#ask-title')).to_have_text('Allow this tool call?')
        expect(other.locator('#ask-body .md')).to_contain_text('/claude:stamp runs this command before its prompt is sent:')
        expect(other.locator('#ask-body .md pre')).to_contain_text('echo stamped-by-shell')
        expect(other.locator('#ask-body')).not_to_contain_text('seq 1 12')
        shot(other, 'claude-command-asks')
        # The rail too names its command, not the finished call's.
        asks = other.locator('#rail-waiting li.session .asks')
        expect(asks).to_have_text(re.compile(r' \u00b7 Allow: echo stamped-by-shell$'))
        expect(other.locator('.item.agent').last).to_contain_text('/claude:stamp runs this command')
        expect(other.locator('.item.agent').nth(-2)).to_have_text('Counted.')
        other.click('#ask-buttons button.primary')
        expect(other.locator('.item.agent').last).to_have_text('Stamped.')
        stamp = other.locator('.item.sent').last
        expect(other.locator('.item.user').last).to_have_text('/claude:stamp')
        expect(stamp.locator('.heading')).to_contain_text('sent as 1 line')
        stamp.locator('.more').click()
        expect(stamp.locator('.md')).to_contain_text('STAMP-JOURNEY at stamped-by-shell')
        shot(other, 'claude-command')
        # The rail says what a working session does now: its running call.
        other.fill('#prompt', 'Wait for a file (WORKING-JOURNEY)')
        other.click('#send')
        # The call being written, as the full screen's status line.
        expect(other.locator('#status')).to_have_text(re.compile(r'^[\u2800-\u28ff] Preparing bash( \d+s)? \(Esc to interrupt\)$'))
        expect(other.locator('#ask-pane')).to_be_visible()
        other.click('#ask-buttons button.primary')
        expect(other.locator('.tool.in_progress')).to_have_count(1)
        # A shell call's time at its heading's right, as the full screen's: whole seconds while it runs.
        expect(other.locator('.tool.in_progress .took')).to_have_text(re.compile(r'^\d\d?s$'), timeout=5000)
        doing = home_rail.locator('.doing')
        expect(doing).to_have_text(re.compile(r'^Running bash while \[ ! -e go-working \]; do sleep 0\.1; done( \d+s)?$'), timeout=15000)
        shot(other, 'rail-working')
        open(os.path.join(home_project, 'go-working'), 'w').close()
        expect(doing).to_have_count(0, timeout=15000)
        expect(other.locator('.item.agent').last).to_have_text('Worked.')
        waited = other.locator('.tool.completed').last
        expect(waited.locator('.took')).to_have_text(re.compile(r'^\d+\.\ds$'))
        took = waited.locator('.took').text_content()
        shot(other, 'took')
        # Timed by the server's relay, so a reload shows the same.
        other.reload()
        expect(other.locator('.item.agent').last).to_have_text('Worked.')
        expect(other.locator('.tool.completed:not([data-tool]) .took:not(:empty)')).to_have_text([took])
        # Reopened from its file, as long as it saved the run: within a tenth or two of the relay's.
        name = other.locator('#place-name').text_content()
        other.locator('#rail li.session.current .action').click()
        other.click('#refresh')
        other.fill('#saved-filter', '"%s"' % name)
        other.locator('#saved li.session').first.click()
        expect(other.locator('.item.agent').last).to_have_text('Worked.')
        saved = other.locator('.tool.completed:not([data-tool]) .took:not(:empty)')
        expect(saved).to_have_count(1)
        assert abs(float(saved.text_content()[:-1]) - float(took[:-1])) <= 0.3, (saved.text_content(), took)
        other.eval_on_selector('#saved-filter', "(box) => { box.value = ''; box.dispatchEvent(new Event('input')); }")
        # An approval shows the call as its card would, whole: an edit's diff, a write's file, and
        # the input as JSON only for an MCP tool's call.
        other.fill('#prompt', 'Change things outside (OUTSIDE-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Allow: edit')
        expect(other.locator('#ask-body .diff .path')).to_have_text('../outside.txt')
        expect(other.locator('#ask-body .diff .del')).to_have_text(['-old line'])
        expect(other.locator('#ask-body .diff .add')).to_have_text(['+new line', '+and another'])
        expect(other.locator('#ask-body')).to_contain_text('edit outside the project: ../outside.txt')
        expect(other.locator('#ask-body')).not_to_contain_text('"edits"')
        shot(other, 'approve-edit')
        other.click('#ask-buttons button.primary')
        expect(other.locator('#ask-title')).to_have_text('Allow: write')
        expect(other.locator('#ask-body pre code')).to_have_text('print("made")')
        expect(other.locator('#ask-body .path')).to_have_text('../made.py')
        expect(other.locator('#ask-body')).not_to_contain_text('"content"')
        other.click('#ask-buttons button.primary')
        expect(other.locator('#ask-title')).to_contain_text('notes')
        expect(other.locator('#ask-body')).to_contain_text('Call lookup on MCP server notes')
        expect(other.locator('#ask-body')).to_contain_text('"note": "first"')
        shot(other, 'approve-mcp')
        other.click('#ask-buttons button.primary')
        # What Scramjet shows before it asks goes in the call's card, as there, not after the reply
        # and not again in the dialog, its title the dialog's heading as the prompt's first line there.
        expect(other.locator('#ask-title')).to_have_text('Call lookup on MCP server notes')
        expect(other.locator('#ask-body')).to_be_empty()
        expect(other.locator('.item.tool').last.locator('.asked')).to_contain_text("The call's arguments in full:")
        expect(other.locator('.item.tool').last.locator('.asked code')).to_contain_text('"note": "second second')
        expect(other.locator('.item.agent').last).to_have_text('Looking up more.')
        shot(other, 'approve-mcp-shown')
        other.click('#ask-buttons button.primary')
        expect(other.locator('.item.agent').last).to_have_text('Done outside.')
        with open(os.path.join(work, 'home', 'outside.txt')) as file:
            assert file.read() == 'kept\nnew line\nand another\n'
        # A question as the full screen asks it: its heading, the message rendered, each option's description.
        other.fill('#prompt', 'Pick a file (PICK-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Choose an option')
        # Its message under its call's heading, as there, not a reply and not again in the dialog.
        question = other.locator('.item.tool').last
        expect(question.locator('.asked strong')).to_have_text('file')
        expect(other.locator('.item.agent').last).to_have_text('Done outside.')
        expect(other.locator('#ask-body')).to_be_empty()
        expect(other.locator('#rail-waiting li.session .asks')).to_contain_text('Which file should I change?')
        choices = other.locator('#ask-buttons button.step')
        expect(choices).to_have_count(2)
        expect(choices.first.locator('.reason')).to_have_text('The notes')
        expect(other.locator('#ask-buttons button.step.primary')).to_have_text('lines.rs')
        shot(other, 'pick')
        # As in the full screen's list: Down from the dialog's start selects the recommended option, and wraps.
        # The last row, as the full screen's, is a field for an answer of the user's own.
        typed = other.locator('#ask-buttons input.typed')
        expect(typed).to_have_attribute('placeholder', 'Type something.')
        other.keyboard.press('ArrowDown')
        expect(choices.nth(1)).to_be_focused()
        other.keyboard.press('ArrowDown')
        expect(typed).to_be_focused()
        expect(other.locator('#ask-buttons .keys')).to_have_text('↑↓ move · Enter send · Esc cancel')
        other.keyboard.press('Enter')
        expect(other.locator('#ask-pane')).to_be_visible()
        other.keyboard.press('ArrowDown')
        expect(choices.first).to_be_focused()
        expect(other.locator('#ask-buttons .keys')).to_have_text('↑↓ move · Enter select · Esc cancel')
        other.keyboard.press('Enter')
        expect(other.locator('.item.agent').last).to_have_text('Picked.')
        expect(question.locator('pre.output')).to_have_text('\u2192 notes.txt \u2014 The notes\n  lines.rs')
        expect(other.locator('#rail-machines li.session.current .outcome')).to_have_text('Picked.')
        assert 'notes.txt' in scripted_provider.BODIES[-1].decode(), scripted_provider.BODIES[-1][-400:]
        # A confirm answered in words: a paste's newline becomes a space, and Enter sends it.
        other.fill('#prompt', 'Ask to confirm (TYPED-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Confirm')
        other.keyboard.press('ArrowUp')
        expect(other.locator('#ask-buttons button.step.primary')).to_be_focused()
        other.keyboard.press('ArrowUp')
        expect(typed).to_be_focused()
        typed.evaluate('''field => {
            const data = new DataTransfer();
            data.setData('text/plain', 'only the\\nold ones');
            const paste = new ClipboardEvent('paste', {bubbles: true, cancelable: true});
            Object.defineProperty(paste, 'clipboardData', {value: data});
            field.dispatchEvent(paste);
        }''')
        expect(typed).to_have_value('only the old ones')
        shot(other, 'typed')
        other.keyboard.press('Enter')
        expect(other.locator('.item.agent').last).to_have_text('Answered in words.')
        expect(other.locator('.item.tool').last.locator('pre.output')).to_have_text('Answer: only the old ones')
        assert '"typed":"only the old ones"' in scripted_provider.BODIES[-1].decode().replace('\\"', '"'), scripted_provider.BODIES[-1][-400:]
        other.fill('#prompt', 'Fail a command (FAILING-JOURNEY)')
        other.click('#send')
        other.click('#ask-buttons button.primary')
        expect(other.locator('.item.agent').last.locator('table')).to_be_visible()
        failing = other.locator('.item.tool.failed').last.locator('pre.output')
        assert failing.text_content() == '  out\nerr\nCommand exited with code 3', repr(failing.text_content())
        # The rail's last line from a reply opening with a table: its first row's cells, not its pipes.
        expect(other.locator('#rail-machines li.session.current .outcome')).to_have_text('File  Lines')
        # A publication's result as the full screen's: how it went, then what it would publish, whole once shown.
        other.fill('#prompt', 'Comment (COMMENT-JOURNEY)')
        other.click('#send')
        expect(other.locator('.item.agent').last).to_have_text('Said.')
        published = other.locator('.item.tool.failed').last.locator('pre.output')
        expect(published.locator('button.more')).to_have_text('\u2026 (the comment, 13 lines, show all)')
        published.locator('button.more').click()
        expect(published.locator('.md h2')).to_have_text(['Target', 'Comment'])
        expect(published.locator('.md pre code').last).to_have_text('Checked in **Flightdeck**:\n\n- the list is whole')
        # A suggested step as the full screen lists it, its session flipped to a fresh one before it runs.
        other.fill('#prompt', 'Suggest a step (OFFER-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Agent suggests a next step')
        steps = other.locator('#ask-buttons button.step')
        expect(steps).to_have_count(2)
        expect(steps.nth(0).locator('span').first).to_have_text('0: /scramjet:troubleshoot STEP-JOURNEY')
        expect(steps.nth(1).locator('span').first).to_have_text('1: /scramjet:bug the banner (fresh session)')
        expect(other.locator('#ask-buttons button.step.primary .reason')).to_have_text('[recommended] Report it')
        expect(other.locator('#ask-buttons .keys')).to_contain_text('Tab fresh session')
        # The selected step's session, as the full screen's `session:` line: the recommended one's.
        session_line = other.locator('#ask-buttons .route .session')
        expect(session_line).to_have_text('session: fresh')
        # The full screen's `→` row in its accent, its reason too: the recommended one until the keys move.
        color = lambda node: node.evaluate('n => getComputedStyle(n).color')
        assert color(steps.nth(1)) == color(steps.nth(1).locator('.reason')) != color(steps.nth(0))
        assert steps.nth(1).evaluate('n => getComputedStyle(n).fontWeight') == '400'
        # Up from the start selects the recommended step; Tab flips the selected step's session.
        other.keyboard.press('ArrowUp')
        expect(steps.nth(1)).to_be_focused()
        other.keyboard.press('Tab')
        expect(steps.nth(1).locator('span').first).to_have_text('1: /scramjet:bug the banner')
        expect(steps.nth(1)).to_be_focused()
        expect(session_line).to_have_text('session: this one')
        other.keyboard.press('ArrowUp')
        expect(session_line).to_have_text('session: this one')
        assert color(steps.nth(0)) == color(steps.nth(0).locator('.reason')) != color(steps.nth(1))
        other.keyboard.press('Tab')
        expect(session_line).to_have_text('session: fresh')
        expect(steps.nth(0).locator('span').first).to_have_text('0: /scramjet:troubleshoot STEP-JOURNEY (fresh session)')
        expect(other.locator('#ask-buttons label.fresh input').first).to_be_checked()
        # Left and Right change the step's model, round the list, as the full screen's.
        expect(other.locator('#ask-buttons .keys')).to_have_text('↑↓ move · Enter select · Tab fresh session · ←→ model · Esc cancel')
        # A model with no levels says it does not reason, as the full screen's `effort:` line.
        expect(other.locator('#ask-buttons .route .effort')).to_have_text('effort: off')
        chosen = other.locator('#ask-buttons select[data-route=model]')
        names = chosen.evaluate('s => [...s.options].map(o => o.value)')
        start = names.index(chosen.input_value())
        other.keyboard.press('ArrowLeft')
        expect(chosen).to_have_value(names[start - 1])
        expect(steps.nth(0)).to_be_focused()
        other.keyboard.press('ArrowRight')
        expect(chosen).to_have_value(names[start])
        while chosen.input_value() != 'scripted/thinker':
            other.keyboard.press('ArrowRight')
        expect(other.locator('#ask-buttons .route .effort')).to_be_hidden()
        expect(steps.nth(0).locator('span').first).to_have_text('0: /scramjet:troubleshoot STEP-JOURNEY (fresh session)')
        shot(other, 'suggested')
        steps.nth(0).click()
        expect(other.locator('.item.agent').last).to_have_text('The step ran.')
        expect(other.locator('#view')).to_contain_text('New session started')
        # The turn's end reaches the session under its new id: no stale `Working` (issue #3).
        expect(other.locator('#status')).to_have_text(re.compile(r'^Waiting for you'))
        expect(other.locator('#cancel')).to_be_hidden()
        # What the command sent, framed as the full screen's: its kind on the top rule.
        expect(other.locator('.item.sent .label').last).to_have_text('command')
        expect(other.locator('.item.sent .heading').last).to_contain_text('scramjet:troubleshoot, sent as')
        ran = scripted_provider.BODIES[-1].decode()
        assert 'STEP-JOURNEY' in ran and 'OFFER-JOURNEY' not in ran, ran[-400:]
        assert json.loads(ran)['model'] == 'thinker', ran[:200]
        # A text step goes into the message box, unsent, as into the full screen's editor.
        # With a model of levels, Shift+Tab cycles the step's effort, as the full screen's.
        other.locator('#options select[data-option=model]').select_option('scripted/thinker')
        other.fill('#prompt', 'Suggest a text (TEXT-STEP-JOURNEY)')
        other.click('#send')
        expect(other.locator('#ask-title')).to_have_text('Agent suggests a next step')
        expect(other.locator('#ask-buttons .keys')).to_contain_text('←→ model · Shift+Tab effort')
        effort = other.locator('#ask-buttons select[data-route=level]')
        efforts = [value for value in effort.evaluate('s => [...s.options].map(o => o.value)') if value != 'default']
        assert efforts == ['none', 'minimal', 'low', 'medium', 'high'], efforts
        was = efforts.index(effort.input_value()) if effort.input_value() in efforts else -1
        other.keyboard.press('Shift+Tab')
        expect(effort).to_have_value(efforts[(was + 1) % len(efforts)] if was >= 0 else efforts[0])
        other.keyboard.press('Shift+Tab')
        expect(effort).to_have_value(efforts[(was + 2) % len(efforts)] if was >= 0 else efforts[1])
        expect(other.locator('#ask-buttons label.fresh')).to_have_count(1)
        other.locator('#ask-buttons button.step').nth(1).focus()
        expect(other.locator('#ask-buttons .route .session')).to_have_text('session: this one · Tab edit first')
        expect(other.locator('#ask-buttons .keys')).to_contain_text('Tab fresh session or edit first')
        # Tab on a text step puts it in the message box unsent, as the full screen's.
        other.keyboard.press('Tab')
        expect(other.locator('#ask-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_have_value('Explain the change (EXPLAIN-JOURNEY)')
        expect(other.locator('#prompt')).to_be_focused()
        # Outside a command a `handoff` ends the turn (Scramjet 2.440.0): no reply after the step
        # Scramjet's ACP sends as text when asked to edit it.
        expect(other.locator('#transcript .item').last).to_have_text(re.compile(r'^\s*Next: Explain the change'))
        expect(other.locator('#transcript .item.tool').last.locator('.tool-name')).to_have_text('handoff')
        other.keyboard.press('Enter')
        expect(other.locator('#ask-title')).to_have_text('Agent suggests a next step')
        expect(other.locator('#ask-buttons .fresh button.edit')).to_have_count(1)
        shot(other, 'text-step')
        # Enter on a text step sends it at once (Scramjet 2.449.0), its reply after it.
        other.locator('#ask-buttons button.step').first.focus()
        other.keyboard.press('Enter')
        expect(other.locator('#ask-pane')).to_be_hidden()
        expect(other.locator('#transcript .item').last).to_have_text(re.compile(r'The text step ran\.'))
        expect(other.locator('#transcript .item.user').last).to_contain_text('Say it again (SENT-STEP-JOURNEY)')
        expect(other.locator('#prompt')).to_have_value('')
        other.locator('#options select[data-option=model]').select_option('scripted/scripted')
        # A session's prompts hold its message box, as the full screen's bar draws them: each left
        # for another session unanswered, that one showing none, and answered back in its own.
        other.fill('#prompt', 'Hold three prompts (HELD-JOURNEY)')
        other.click('#send')
        holder = other.url
        other.fill('#prompt', 'A draft kept')
        # The tree opened during the turn: the approval stacks under it, focused, and Escape answers
        # that one, not the tree, which takes the focus back and closes at the next Escape.
        other.click('#tree-open')
        expect(other.locator('#held #tree-pane')).to_be_visible()
        approval = other.locator('#held #ask-pane')
        expect(approval.locator('#ask-title')).to_have_text('Allow: bash', timeout=15000)
        expect(approval).to_be_focused()
        shot(other, 'held-approval')
        other.keyboard.press('Escape')
        expect(approval.locator('#ask-title')).to_have_text('Choose an option', timeout=15000)
        expect(approval).to_be_focused()
        other.locator('#tree-search').focus()
        other.keyboard.press('Escape')
        expect(other.locator('#tree-pane')).to_be_hidden()
        expect(approval).to_be_visible()
        approval.focus()
        expect(other.locator('#prompt-line')).to_be_hidden()
        expect(other.locator('#bar')).to_be_visible()
        expect(other.locator('dialog[open]')).to_have_count(0)
        shot(other, 'held-question')
        other.locator('#rail-machines > section').first.locator('h2 button.new').click()
        other.click('#new-form button')
        expect(other.locator('#prompt')).to_be_visible()
        other_session = other.url
        assert other_session != holder, other_session
        expect(other.locator('#held')).to_be_hidden()
        expect(other.locator('#ask-pane')).to_be_hidden()
        other.fill('#prompt', 'Typed elsewhere')
        expect(other.locator('#rail-waiting li.session')).to_have_count(1)
        other.click('#rail-waiting li.session')
        expect(approval.locator('#ask-title')).to_have_text('Choose an option')
        assert other.url == holder, other.url
        expect(other.locator('#prompt-line')).to_be_hidden()
        other.evaluate('to => { location.hash = to; }', other_session.split('#', 1)[1])
        expect(other.locator('#prompt')).to_have_value('Typed elsewhere')
        expect(other.locator('#ask-pane')).to_be_hidden()
        other.click('#rail-waiting li.session')
        approval.locator('#ask-buttons button.step', has_text='second').click()
        expect(approval.locator('#ask-title')).to_have_text('Agent suggests a next step')
        expect(approval.locator('#ask-buttons .keys')).to_contain_text('Esc cancel')
        shot(other, 'held-next-step')
        other.evaluate('to => { location.hash = to; }', other_session.split('#', 1)[1])
        expect(other.locator('#ask-pane')).to_be_hidden()
        other.click('#rail-waiting li.session')
        expect(approval.locator('#ask-title')).to_have_text('Agent suggests a next step')
        # Escape is the full screen's: the list dismissed, the box and its draft back.
        other.keyboard.press('Escape')
        expect(other.locator('#ask-pane')).to_be_hidden()
        expect(other.locator('#prompt')).to_have_value('A draft kept')
        expect(other.locator('#prompt')).to_be_focused()
        expect(other.locator('#rail-waiting li.session')).to_have_count(0)
        other.fill('#prompt', '')
        other.evaluate('to => { location.hash = to; }', other_session.split('#', 1)[1])
        other.locator('#rail li.session.current .action').click()
        other.evaluate('to => { location.hash = to; }', holder.split('#', 1)[1])
        expect(other.locator('#prompt')).to_be_visible()
        # A first turn the provider refuses: the full screen's `Error:` line, and the context
        # unknown from the prompt, as no reply reported it; reopened from its file, the same.
        other.locator('#rail-machines > section').first.locator('h2 button.new').click()
        other.click('#new-form button')
        expect(other.locator('#usage')).to_contain_text('0/200k (0.0%)')
        # A first `!` command: the full screen's 0 while it runs, as it reads the context when it
        # starts, unknown once it ends.
        other.fill('#prompt', '!sleep 1')
        other.click('#send')
        expect(other.locator('.item.shell .command')).to_have_text('$ sleep 1')
        expect(other.locator('.item.shell .output')).to_have_count(0)
        expect(other.locator('#usage')).to_contain_text('0/200k (0.0%)')
        expect(other.locator('.item.shell .output')).to_have_count(1)
        expect(other.locator('#usage')).to_contain_text('?/200k (?%)')
        other.fill('#prompt', 'Ask it (PROVIDER-REFUSES-JOURNEY)')
        other.click('#send')
        # Its provider and model named (Scramjet 2.482.0), the body's message lifted out until Ctrl+O.
        refused = 'Error: provider: scripted/scripted: HTTP 400 Bad Request: This model is not on your plan. (invalid_request_error)'
        expect(other.locator('.item.failed-turn').last).to_have_text(refused)
        other.keyboard.press('Control+o')
        expect(other.locator('.item.failed-turn').last).to_have_text(
            'Error: provider: scripted/scripted: HTTP 400 Bad Request: {"error": {"message": "This model is not on your plan.", '
            '"type": "invalid_request_error"}}')
        other.keyboard.press('Control+o')
        expect(other.locator('.item.failed-turn').last).to_have_text(refused)
        expect(other.locator('#usage')).to_contain_text('?/200k (?%)')
        name = other.locator('#place-name').text_content()
        other.locator('#rail li.session.current .action').click()
        other.click('#refresh')
        other.fill('#saved-filter', '"%s"' % name)
        other.locator('#saved li.session').first.click()
        expect(other.locator('.item.failed-turn')).to_have_text([refused])
        expect(other.locator('.item.agent')).to_have_count(0)
        expect(other.locator('#usage')).to_contain_text('?')
        other.eval_on_selector('#saved-filter', "(box) => { box.value = ''; box.dispatchEvent(new Event('input')); }")
        other.locator('#rail li.session.current .action').click()
        # A provider busy: the full screen's retry notice, the error and then the attempt and its wait.
        other.locator('#rail-machines > section').first.locator('h2 button.new').click()
        other.click('#new-form button')
        other.fill('#prompt', 'Ask it (PROVIDER-BUSY-JOURNEY)')
        other.click('#send')
        expect(other.locator('.item.agent').last).to_contain_text('Retried.')
        expect(other.locator('.item.notice.warning').last).to_have_text(re.compile(
            r'^scripted/scripted: HTTP 503 Service Unavailable: The server is busy\. \(invalid_request_error\)'
            r'\nRetrying \(1/\d+\) in [123]s \(Esc to cancel\)$'))
        other.locator('#rail li.session.current .action').click()
        other.evaluate('to => { location.hash = to; }', holder.split('#', 1)[1])
        expect(other.locator('#prompt')).to_be_visible()
        # Another machine, through home: a session there, a turn with its permission, a reload.
        other.locator('#rail .mname').filter(has_text=re.compile(r'^far$')).click()
        far_rail = other.locator('#rail-machines > section').nth(1)
        expect(far_rail.locator('li.empty')).to_have_text('None open.')
        expect(other.locator('#cwd')).to_have_value(far['project'])
        other.click('#new-form button')
        if far['acme']:
            # Its model's login is not made: the page offers the sign-in, stopped once, then made.
            expect(other.locator('#nav-note')).to_contain_text('not logged in to Acme')
            other.click('#nav-note button')
            expect(other.locator('#signin-list > button')).to_have_count(3)
            expect(other.locator('#signin-list > button', has_text='signed in')).to_have_count(0)
            acme = other.locator('#signin-list > button').filter(has_text='Acme')
            shot(other, 'sign-in-methods')
            acme.click()
            expect(other.locator('#ask-pane')).to_be_visible()
            expect(other.locator('#ask-title')).to_have_text('Sign in')
            expect(other.locator('#ask-body')).to_contain_text('Enter the code ACME-1234 on the Acme page')
            expect(other.locator('#ask-body a')).to_have_attribute('href', 'https://sign-in.example/device')
            other.locator('#ask-buttons button', has_text='Stop signing in').click()
            expect(other.locator('#ask-pane')).to_be_hidden()
            expect(other.locator('#nav-note')).to_have_text('Login cancelled')
            other.click('#new-form button')
            other.click('#nav-note button')
            acme.click()
            expect(other.locator('#ask-pane')).to_be_visible()
            expect(other.locator('#ask-body')).to_contain_text('ACME-1234')
            expect(other.locator('#ask-body')).not_to_contain_text('device code sign-in on')
            # A new code: the sign-in stopped and started again, its stop not told.
            other.locator('#ask-buttons button', has_text='New code').click()
            expect(other.locator('#ask-pane')).to_be_visible()
            expect(other.locator('#ask-body')).to_contain_text('ACME-1234')
            expect(other.locator('#nav-note')).to_have_text('Signing in to Acme\u2026')
            other.wait_for_timeout(500)
            expect(other.locator('#nav-note')).to_have_text('Signing in to Acme\u2026')
            shot(other, 'sign-in-page')
            open(os.path.join(far['acme'], 'go'), 'w').close()
            expect(other.locator('#ask-pane')).to_be_hidden()
            expect(other.locator('#nav-note')).to_have_text('\u2713 Logged in to Acme')
            other.click('#new-form button')
            # `/login` as the full screen's picker in the box's place: the sign-in made marked, its
            # note under the list, and an API key typed in a field of its own, never shown again.
            other.fill('#prompt', '/login')
            other.click('#send')
            expect(other.locator('#pick-pane')).to_be_visible()
            expect(other.locator('#pick-head')).to_have_text(re.compile(r'^Log in to\s+\u2191\u2193 move \u00b7 Enter log in \u00b7 Esc cancel$'))
            rows = other.locator('#pick-list li')
            expect(rows).to_have_text(['  Subscriptions', '\u203a   ChatGPT Plus/Pro (Codex Subscription)', '    GitHub Copilot',
                                       '    Acme \u2713 logged in', '  API keys', '    scripted \u2713 key in models.json',
                                       '    Anthropic', '    Google Gemini', '    OpenAI', '    OpenRouter',
                                       '  Local models', '    Ollama, llama.cpp, vLLM\u2026'])
            # An empty note still leaves its blank row, as `Picker::lines`.
            expect(other.locator('#pick-note')).to_be_visible()
            expect(other.locator('#pick-note')).to_have_text('')
            for _ in range(2):
                other.keyboard.press('ArrowDown')
            expect(other.locator('#pick-list li.chosen')).to_have_text('\u203a   Acme \u2713 logged in')
            expect(other.locator('#pick-note')).to_have_text('Logged in; logging in again replaces the saved login')
            # Copilot asks for its Enterprise server first, as the full screen does; Escape leaves it.
            other.keyboard.press('ArrowUp')
            other.keyboard.press('Enter')
            expect(other.locator('#pick-head')).to_have_text(re.compile(r'^GitHub Enterprise URL or domain \(empty for github\.com\)\s+Enter submit'))
            expect(other.locator('#pick-search')).to_be_focused()
            other.keyboard.press('Escape')
            expect(other.locator('#pick-pane')).to_be_hidden()
            expect(other.locator('#prompt')).to_be_focused()
            other.fill('#prompt', '/login')
            other.click('#send')
            other.locator('#pick-list li', has_text='scripted').click()
            expect(other.locator('#pick-head')).to_have_text(re.compile(r"^API key for scripted \(or a variable's name, or !command\)\s+Enter submit \u00b7 Esc cancel$"))
            expect(other.locator('#pick-search')).to_have_attribute('type', 'password')
            expect(other.locator('#pick-list li')).to_have_count(0)
            shot(other, 'api-key')
            other.keyboard.press('Enter')
            expect(other.locator('#pick-pane')).to_be_visible()
            other.keyboard.type('sk-flightdeck-journey')
            other.keyboard.press('Enter')
            expect(other.locator('#pick-pane')).to_be_hidden()
            expect(other.locator('.item.notice').last).to_have_text('\u2713 Saved the API key for scripted')
            auth = os.path.join(os.path.dirname(far['acme']), 'config/scramjet/auth.json')
            with open(auth, encoding='utf-8') as file:
                assert json.load(file)['scripted']['key'] == 'sk-flightdeck-journey'
            assert 'sk-flightdeck' not in other.content()
            assert other.locator('#pick-search').input_value() == ''
            other.fill('#prompt', '/login')
            other.click('#send')
            expect(other.locator('#pick-list li', has_text='scripted')).to_have_text('    scripted \u2713 key saved')
            for _ in range(3):
                other.keyboard.press('ArrowDown')
            expect(other.locator('#pick-note')).to_have_text('Saved in auth.json, as logins are; entering another replaces it')
            shot(other, 'login')
            other.click('#pick-close')
            # Its place has the sign-ins and the key too, and saves a key there.
            session_url = other.url
            other.evaluate("location.hash = '#/m/far'")
            expect(other.locator('#machine-line')).to_have_text(re.compile(r'^far \u25cf Scramjet '))
            expect(other.locator('#machine-line .update')).to_have_count(0)
            acme_row = other.locator('#providers li.session', has_text='Acme')
            expect(acme_row.locator('.name')).to_have_text('Acme \u2713 signed in')
            expect(acme_row.locator('button')).to_have_text(['Sign out'])
            expect(other.locator('#providers li.session', has_text='ChatGPT').locator('button')).to_have_text(['Sign in'])
            key = other.locator('#provider-keys .key-row').filter(has_text='scripted')
            expect(key).to_contain_text('key saved')
            key.locator('input').fill('sk-flightdeck-place')
            key.locator('button').click()
            expect(other.locator('#providers-said')).to_have_text('\u2713 Saved the API key for scripted')
            expect(key.locator('input')).to_have_value('')
            with open(auth, encoding='utf-8') as file:
                assert json.load(file)['scripted']['key'] == 'sk-flightdeck-place'
            assert 'sk-flightdeck' not in other.content()
            shot(other, 'far-place')
            other.go_back()
            assert other.url == session_url, other.url
            expect(other.locator('#prompt')).to_be_visible()
        # A session typed in a terminal of home's shows in the rail; pressed, read-only.
        held = start_terminal()
        zed = start_acp_client()
        far['terminals'] = [held, zed]
        other.fill('#prompt', 'Run a command over there')
        other.click('#send')
        expect(other.locator('#ask-body')).to_contain_text('echo hello from the agent')
        # Left unanswered, the approval waits atop the rail with what it asks; pressed, it opens
        # with its request.
        other.click('#brand')
        waiting = other.locator('#rail-waiting li.session').first
        expect(other.locator('#rail-waiting-count')).to_have_text('1')
        expect(waiting.locator('.mark')).to_have_text('?')
        expect(waiting.locator('.asks')).to_have_text(re.compile(r'^far \u00b7 Allow: echo hello from the agent  # and a comment'))
        terminals = other.locator('#rail-machines li.session.terminal')
        expect(terminals).to_have_count(2)
        expect(other.locator('#rail-machines .mname')).to_have_text([re.compile('.'), 'far'])
        typed = terminals.filter(has_text='TERMINAL-JOURNEY')
        expect(typed.locator('.name')).to_have_text('Fix the build from a terminal (TERMINAL-JOURNEY)')
        expect(typed.locator('.mark')).to_have_text('\u00b7')
        expect(typed.locator('.where .tag')).to_have_text('terminal')
        # Not yet followed, it says how its last turn came out as its file has it (`live_sessions`' `outcome`).
        expect(typed.locator('.where .outcome')).to_have_text('Typed in a terminal.')
        home_rows = home_rail
        expect(home_rows.first).to_be_visible()
        in_zed = terminals.filter(has_text='ZED-JOURNEY')
        expect(in_zed.locator('.where .tag')).to_have_text('Zed')
        shot(other, 'rail')
        # Pressed, it opens on its machine with its conversation and no message box, and follows
        # what is typed in the terminal, a reply's tool call with its result.
        typed.click()
        expect(other).to_have_url(HOME_SESSION)
        expect(other.locator('#watching')).to_have_text(re.compile(
            r'^Driven in its terminal \(process %d\): shown read-only here; answer and type there\.$' % held.pid))
        expect(other.locator('#prompt-form')).to_be_hidden()
        expect(other.locator('.item.user').first).to_have_text('Fix the build from a terminal (TERMINAL-JOURNEY)')
        expect(other.locator('.item.agent').last).to_have_text('Typed in a terminal.')
        held.stdin.write('List the files from the terminal (TERMINAL-AGAIN)\n')
        held.stdin.flush()
        running = other.locator('.tool.in_progress')
        expect(running).to_have_count(1)
        expect(running.locator('.state')).to_have_text('\u25cb')
        open(os.path.join(work, 'home', 'project', 'go-on'), 'w').close()
        expect(other.locator('.item.agent').last).to_have_text('Listed from the terminal.')
        expect(other.locator('.tool.in_progress')).to_have_count(0)
        expect(other.locator('.tool.completed')).to_have_count(1)
        expect(other.locator('.item.user').last).to_have_text('List the files from the terminal (TERMINAL-AGAIN)')
        terminal_row = other.locator('#rail li.session.watched')
        expect(terminal_row.locator('.tag')).to_have_text('terminal')
        # Followed, its row says how its last turn came out, as a session of the page's does.
        expect(terminal_row.locator('.where .outcome')).to_have_text('Listed from the terminal.')
        shot(other, 'terminal-watch')
        # Closed, it is no longer followed, and the rail has it as the terminal's again.
        terminal_row.locator('.action').click()
        expect(other.locator('#rail li.session.watched')).to_have_count(0)
        other.click('#brand')
        expect(typed).to_have_count(1)
        # Another ACP client's session opens read-only likewise, naming that client.
        in_zed.click()
        expect(other.locator('#watching')).to_have_text(re.compile(
            r'^Driven in Zed \(process %d\): shown read-only here; answer and type there\.$' % zed.pid))
        expect(other.locator('.item.agent').last).to_have_text('Typed in Zed.')
        expect(other.locator('#rail li.session.watched .tag')).to_have_text('Zed')
        other.locator('#rail li.session.watched .action').click()
        other.click('#brand')
        # The rail has what waits on the far machine; a machine's `+` leads to its start form.
        expect(other.locator('#rail-waiting li.session .asks')).to_contain_text('far \u00b7 Allow: echo hello from the agent')
        other.locator('#rail-machines > section').first.locator('h2 button.new').click()
        expect(other).to_have_url(re.compile(r'#/m/(?!far$)[^/]+$'))
        expect(other.locator('#cwd')).to_be_focused()
        other.go_back()
        # On a phone a bar atop the session: what waits on any machine, and above the status line the
        # first wait in another session; `? N` leads to the rail.
        expect(page.locator('#back')).to_be_visible()
        expect(page.locator('#where-machine')).to_be_hidden()
        page.click('#back')
        page.locator('#rail-machines > section').first.locator('li.session:not(.terminal, .saved)').first.click()
        expect(page.locator('#waits')).to_have_text(re.compile(r'^\? \d+$'))
        expect(page.locator('#elsewhere')).to_be_visible()
        expect(page.locator('#elsewhere')).to_contain_text('far \u00b7 ')
        expect(page.locator('#elsewhere')).to_contain_text('Allow: echo hello from the agent')
        expect(page.locator('#where-machine')).to_be_visible()
        # A tool name of half the width or more: its title's later rows go back under the output, as
        # Scramjet's `indent_of`, rather than down a narrow column after the name.
        long_name = page.locator('.tool > summary').filter(has_text='look_up_the_journey_notes').last
        expect(long_name).to_be_visible()
        assert long_name.evaluate("(s) => s.querySelector('.name').getBoundingClientRect().left"
                                  " - s.getBoundingClientRect().left < s.querySelector('.tool-name').offsetWidth"), \
            long_name.evaluate('(s) => s.outerHTML')
        # A call with no summary is titled by its tool's name: shown once, as the full screen's.
        asked = page.locator('.tool > summary').filter(has=page.locator('.tool-name', has_text='get_scramjet_user_input')).last
        expect(asked.locator('.name')).to_be_hidden()
        assert asked.evaluate("(s) => s.textContent.split('get_scramjet_user_input').length") == 2, asked.evaluate('(s) => s.outerHTML')
        # The bar's machine and session apart as ` › `, its last space kept.
        expect(page.locator('#where-machine')).to_be_visible()
        gap = page.evaluate('''() => { const machine = document.getElementById('where-machine'), range = document.createRange();
            range.selectNodeContents(machine);
            const cell = range.getBoundingClientRect().width / machine.textContent.length;
            return (document.getElementById('title').getBoundingClientRect().left - range.getBoundingClientRect().right) / cell; }''')
        assert abs(gap - 3) < 0.2, gap
        shot(page, 'phone-wait-elsewhere')
        # The phone's `⋯`: the session's panel in the conversation's place, `Hide` back to it.
        page.click('#more')
        expect(page.locator('#panel')).to_be_visible()
        expect(page.locator('#transcript')).to_be_hidden()
        expect(page.locator('#usage-body')).to_contain_text(' in \u00b7 ')
        shot(page, 'phone-panel')
        page.click('#panel-hide')
        expect(page.locator('#panel')).to_be_hidden()
        expect(page.locator('#transcript')).to_be_visible()
        page.click('#waits')
        expect(page.locator('#back')).to_be_hidden()
        expect(page.locator('#title')).to_have_text('Flightdeck')
        expect(page.locator('#rail')).to_be_visible()
        expect(page.locator('#rail-waiting li.session .asks')).to_have_text(re.compile(r'^far \u00b7 Allow: '))
        expect(page.locator('#sessions')).to_be_hidden()
        expect(page.locator('#home')).to_be_hidden()
        # Every session under its project's name, a fresh-session step's too, which this page learned of from its stream.
        projects = page.evaluate("[...document.querySelectorAll('#rail-machines li.project .pname')].map((n) => n.textContent)")
        assert all(projects), projects
        # Each row's age at the same right edge, whether or not it has a Close, a second line or asks.
        ends = page.evaluate("[...new Set([...document.querySelectorAll('#rail li.session .age')]"
                             ".filter((n) => n.textContent).map((n) => Math.round(n.getBoundingClientRect().right)))]")
        assert len(ends) == 1, ends
        shot(page, 'phone-rail')
        page.locator('#rail-machines li.session:not(.terminal)', has_text='STEP-JOURNEY').first.click()
        expect(page.locator('#view')).to_be_visible()
        expect(page.locator('#rail')).to_be_hidden()
        # Its back leads to the rail too, and the rail's machine to that machine's place.
        page.click('#back')
        expect(page).to_have_url(re.compile(r'#/$'))
        page.locator('#rail .mname').filter(has_text=re.compile(r'^far$')).click()
        expect(page.locator('#title')).to_have_text('far')
        expect(page.locator('#back')).to_be_visible()
        expect(page.locator('#rail')).to_be_hidden()
        # Its session's approval waits in the rail, not in a dialog over a place that is not that session.
        expect(page.locator('#ask-pane')).to_be_hidden()
        page.go_back()
        expect(page.locator('#rail-machines > section').nth(1).locator('li.session', has_text='over there')).to_be_visible()
        expect(page.locator('#ask-pane')).to_be_hidden()
        page.locator('#rail .mname').filter(has_text=re.compile(r'^(?!far$)')).click()
        expect(page.locator('#machine-usage table').first).to_be_visible()
        shot(page, 'phone-machine')
        page.go_back()
        page.go_back()
        expect(page.locator('.item.user', has_text='STEP-JOURNEY').first).to_be_visible()
        home_rows.first.click()
        expect(other).to_have_url(HOME_SESSION)
        expect(other.locator('#view')).to_be_visible()
        other.click('#brand')
        other.locator('#rail-waiting li.session').first.click()
        expect(other).to_have_url(FAR_SESSION)
        expect(other.locator('#ask-body')).to_contain_text('echo hello from the agent')
        other.click('#ask-buttons button.primary')
        expect(other.locator('.tool.completed')).to_be_visible()
        expect(other.locator('.item.agent').last).to_contain_text('streams slowly')
        other.reload()
        expect(other).to_have_url(FAR_SESSION)
        expect(other.locator('.item.user').first).to_contain_text('over there')
        expect(other.locator('#cancel')).to_be_hidden(timeout=30000)
        expect(other.locator('.item.agent').last).to_contain_text('word by word. This answer')
        with other.expect_download() as downloaded:
            other.fill('#prompt', '/export')
            other.click('#send')
        with open(downloaded.value.path(), encoding='utf-8') as file:
            assert 'over there' in file.read()
        shot(other, 'far-machine')
        # Back goes through `#/` to home's session, another machine's; forward returns.
        far_url = other.url
        assert '#/m/far/s/' in far_url, far_url
        other.go_back()
        expect(other).to_have_url(re.compile(r'#/$'))
        expect(other.locator('#view')).to_be_hidden()
        other.go_back()
        expect(other).to_have_url(HOME_SESSION)
        expect(other.locator('#view')).to_be_visible()
        other.go_forward()
        other.go_forward()
        expect(other).to_have_url(FAR_SESSION)
        expect(other.locator('.item.user').first).to_contain_text('over there')
        assert other.url == far_url, other.url
        # `#/`'s saved sessions: both machines' under one `project`, each row tagged with its machine.
        other.click('#brand')
        everywhere = other.locator('#everywhere li.session')
        groups = other.locator('#everywhere li.project')
        expect(groups.filter(has_text=re.compile(r'^project$'))).to_have_count(1)
        expect(groups.filter(has_text=re.compile(r'^project$'))).to_have_attribute('title', re.compile(r'(^|\n)far: '))
        far_row = everywhere.filter(has=other.locator('.tag', has_text=re.compile(r'^far$'))).filter(has_text='over there')
        expect(far_row).to_have_count(1)
        expect(far_row.locator('.outcome')).not_to_be_empty()
        expect(everywhere.filter(has_not=other.locator('.tag', has_text=re.compile(r'^far$'))).first).to_be_visible()
        # Those a terminal or another client holds say so, and are followed as the rail's are.
        zed_row = everywhere.filter(has_text='ZED-JOURNEY')
        expect(zed_row.locator('.tag').last).to_have_text('open in Zed')
        expect(zed_row.locator('.path')).to_have_text(os.path.join(work, 'home', 'project'))
        expect(everywhere.filter(has_text='TERMINAL-JOURNEY').locator('.tag').last).to_have_text('open in a terminal')
        expect(other.locator('#everywhere-note')).to_contain_text('a search looks through all of them')
        shot(other, 'desktop-everywhere')
        # A search reads every page: the oldest copy is past home's first; pressed, it reopens on home.
        other.fill('#everywhere-filter', '"1000000000000"')
        expect(everywhere).to_have_count(1)
        expect(other.locator('#everywhere-count')).to_have_text('1')
        expect(everywhere.locator('.tag')).not_to_have_text('far')
        expect(everywhere.locator('.age')).to_have_text(re.compile(r'^\d+y$'))
        other.fill('#everywhere-filter', 'zzzzqqqq')
        expect(other.locator('#everywhere li.empty')).to_have_text('None matches.')
        other.fill('#everywhere-filter', '"1000000000000"')
        everywhere.click()
        expect(other).to_have_url(re.compile(r'#/m/(?!far/)[^/]+/s/1000000000000-1$'))
        expect(other.locator('.item.user').first).to_be_visible()
        other.evaluate("id => rpc('session/close', {sessionId: id})", '1000000000000-1')
        # One open on the far machine, pressed from home, is shown there.
        other.click('#brand')
        other.fill('#everywhere-filter', '')
        expect(far_row.locator('.tag', has_text='open')).to_have_count(1)
        far_row.click()
        expect(other).to_have_url(FAR_SESSION)
        assert other.url == far_url, other.url
        # `/sandbox` there in its machine's words: on Windows the full screen's, which has no sandbox.
        other.fill('#prompt', '/sandbox')
        other.click('#send')
        far_rows = other.locator('#pick-list li')
        if far['acme']:
            expect(far_rows.first).to_have_text('\u203a Can change     anything, no sandbox')
        else:
            expect(far_rows.first).to_have_text('\u203a Can change     anything (Windows has no sandbox)')
            expect(far_rows.nth(2)).to_have_text('Network        on (nothing confines it on Windows)')
            other.keyboard.press('ArrowDown')
            other.keyboard.press('ArrowDown')
            expect(other.locator('#pick-note')).to_have_text('Commands reach the network as you can.')
            other.keyboard.press('Enter')
            expect(other.locator('.item.notice').last).to_have_text('Nothing confines commands on Windows: they reach the network')
            expect(other.locator('#pick-list li.chosen')).to_contain_text('Network')
        other.keyboard.press('Escape')
        expect(other.locator('#pick-pane')).to_be_hidden()
        # From `#/`, a session starts on another machine than the one shown, in its project.
        other.click('#brand')
        expect(other.locator('#start-machine')).to_have_value('far')
        other.select_option('#start-machine', '')
        home_project = os.path.join(work, 'home', 'project')
        expect(other.locator('#start-projects button', has_text='second')).to_be_visible()
        other.locator('#start-projects button[title="%s"]' % home_project).click()
        expect(other.locator('#start-cwd')).to_have_value(home_project)
        other.evaluate("v => localStorage.setItem('changelogVersion', v)", before)
        other.click('#start-form button')
        expect(other).to_have_url(HOME_SESSION)
        expect(other.locator('#report-title')).to_have_text("What's new")
        other.keyboard.press('Escape')
        expect(other.locator('#prompt')).to_be_visible()
        assert re.search(r'#/m/[^/]+/s/[^/]+$', other.url) and '#/m/far/' not in other.url, other.url
        expect(home_rail).to_have_count(2)
        # Up in a session with no prompts yet: those of the sessions this page showed before, the last left first.
        other.press('#prompt', 'ArrowUp')
        expect(other.locator('#prompt')).to_have_value('Run a command over there')
        other.press('#prompt', 'ArrowUp')
        expect(other.locator('#prompt')).not_to_have_value('Run a command over there')
        other.press('#prompt', 'ArrowDown')
        other.press('#prompt', 'ArrowDown')
        expect(other.locator('#prompt')).to_have_value('')
        other.go_back()
        other.go_back()
        expect(other).to_have_url(FAR_SESSION)
        assert other.url == far_url, other.url
        if far['acme']:
            # Signed out, the next prompt is refused unsent, with the sign-in offered.
            other.fill('#prompt', '/logout')
            other.click('#send')
            expect(other.locator('#pick-head')).to_have_text(re.compile(r'^Log out of\s+\u2191\u2193 move \u00b7 Enter log out'))
            expect(other.locator('#pick-list li')).to_have_text(['\u203a Acme'])
            expect(other.locator('#pick-note')).to_be_visible()
            other.keyboard.press('Enter')
            expect(other.locator('.item.notice').last).to_have_text('\u2713 Logged out of Acme')
            other.fill('#prompt', '/logout')
            other.click('#send')
            expect(other.locator('.item.notice').last).to_have_text(re.compile(r'^No saved logins to remove\. '))
            other.fill('#prompt', 'Refused')
            other.click('#send')
            expect(other.locator('.item.failed-turn').last).to_contain_text('not logged in to Acme')
            expect(other.locator('.item.failed-turn').last.locator('button')).to_have_text('Sign in')
            shot(other, 'signed-out')
        # That machine goes away, and comes back: the page says so, then reconnects.
        far['process'].terminate()
        far['process'].wait()
        far_down.append(True)
        other.reload()
        expect(other.locator('#machine-line')).to_contain_text('not reached: Cannot reach far')
        expect(far_rail.locator('.reason')).to_contain_text('Not reached: Cannot reach far')
        shot(other, 'far-unreachable')
        # `#/` offers only the machines reached to start on.
        other.click('#brand')
        expect(other.locator('#start-machine')).to_be_hidden()
        far['process'] = far['restart']()
        far_saved = far_rail.locator('li.session.saved').filter(has_text='over there')
        expect(far_saved).to_have_count(1, timeout=15000)
        expect(far_rail.locator('li.session:not(.saved)')).to_have_count(0)
        expect(other.locator('#link')).to_have_class('up')
        expect(far_rail.locator('.reason')).to_have_count(0)
        far_down.clear()
        # Its session, gone with its agent, pressed in the rail from `#/`: reopened on that machine.
        far_saved.click()
        expect(other).to_have_url(re.compile(r'#/m/far/s/'))
        expect(other.locator('.item.user').first).to_contain_text('over there')
        expect(far_rail.locator('li.session:not(.saved)')).to_have_count(1)
        # Home's sessions are where they were.
        other.locator('#rail .mname').first.click()
        expect(home_rail).to_have_count(2)
        # A long session reopened in seconds, followed to its end: drawing the footer at each of its
        # events, which lays the whole conversation out again, once took over a minute.
        write_long_session(os.path.join(os.path.dirname(first), '%d-1.jsonl' % (time.time() * 1000)),
                           home_project, 2000)
        other.click('#refresh')
        other.fill('#saved-filter', '"A long session"')
        started = time.time()
        other.click('#saved li.session')
        expect(other.locator('.item.agent').last).to_have_text('All 2000 calls done.', timeout=60000)
        took = time.time() - started
        assert took < 20, 'a session of 2000 calls took %.1fs to show' % took
        until(other, '''() => { const view = document.getElementById('transcript');
            return view.scrollHeight - view.scrollTop - view.clientHeight < 80; }''')
        expect(other.locator('#place-name')).to_have_text('A long session')
        # Its agent dies: the session stays shown, saying so, and reopens in the agent started anew.
        stop_home_agent()
        # Polled with `until`: Playwright's `expect` on so long a page missed it within its 5 s.
        until(other, "() => !document.getElementById('watching').hidden")
        expect(other.locator('.item.notice.error').last).to_have_text(
            re.compile(r'^The agent on \S+ exited( \(exit -?\d+\))?; this session is saved\.$'))
        expect(other.locator('#prompt-form')).to_be_hidden()
        expect(other.locator('#watching')).to_have_text('The agent exited. Reopen Reopen all 3')
        # The machine's other sessions are kept too, each to open again or close.
        stopped = other.locator('#rail li.session.stopped')
        expect(stopped).to_have_count(3)
        expect(stopped.locator('.mark')).to_have_text(['\u25A0'] * 3)
        expect(stopped.first.locator('.name')).to_have_text('A long session')
        shot(other, 'agent-exited')
        # A page loaded since learns of them from the machine's state alone.
        page.goto(url + '#/')
        page.reload()
        expect(page.locator('#rail-machines li.session.stopped .state')).to_have_text(['agent exited'] * 3)
        # Shown on another page too, it says it reopens while the first page's load runs, then is open there.
        page.locator('#rail-machines li.session', has_text='A long session').click()
        expect(page.locator('#watching')).to_have_text('The agent exited. Reopen Reopen all 3')
        # Recorded as it changes: that page may be too busy drawing the replay to be polled in time.
        page.evaluate('''() => {
            const watching = document.getElementById('watching');
            window.watchingSaid = [];
            new MutationObserver(() => window.watchingSaid.push(watching.textContent))
                .observe(watching, {childList: true, subtree: true, characterData: true});
        }''')
        other.locator('#watching button').first.click()
        until(page, "() => window.watchingSaid.includes('The agent exited. Reopening\u2026')")
        expect(other.locator('.item.agent').last).to_have_text('All 2000 calls done.', timeout=60000)
        expect(page.locator('#prompt-form')).to_be_visible(timeout=60000)
        expect(page.locator('#watching')).to_be_hidden()
        expect(page.locator('.item.agent').last).to_have_text('All 2000 calls done.')
        page.goto(url + '#/')
        expect(other.locator('#prompt-form')).to_be_visible()
        expect(other.locator('#watching')).to_be_hidden()
        expect(other.locator('.item.notice.error')).to_have_count(0)
        expect(stopped).to_have_count(2)
        # The session started from `#/` and never prompted: closed here, the other reopened.
        empty = stopped.filter(has_not_text='STEP-JOURNEY')
        empty.click()
        expect(other.locator('.item.notice.error').last).to_have_text(re.compile(
            r'^The agent on \S+ exited( \(exit -?\d+\))?; nothing was sent in this session, so nothing of it was saved\.$'))
        empty.hover()
        empty.locator('button.action').click()
        expect(stopped).to_have_count(1)
        expect(page.locator('#rail-machines li.session.stopped')).to_have_count(1, timeout=10000)
        stopped.click()
        expect(other.locator('.item.notice.error').last).to_have_text(
            re.compile(r'^The agent on \S+ exited( \(exit -?\d+\))?; this session is saved\.$'))
        expect(other.locator('#watching')).to_have_text('The agent exited. Reopen')
        other.click('#watching button')
        expect(other.locator('#prompt-form')).to_be_visible()
        expect(other.locator('.item.notice.error')).to_have_count(0)
        expect(stopped).to_have_count(0)
        open_here = lambda count: '''() => fetch('/api/state').then((reply) => reply.json())
            .then((state) => state.sessions.length === %d && state.sessions.every((s) => !s.exited))''' % count
        until(other, open_here(2), timeout=60)
        # It exits again with a third session open, never prompted: one press reopens all three, the
        # shown one still shown; the third has no file to load, so it is closed, saying why.
        other.click('#brand')
        other.select_option('#start-machine', '')
        other.fill('#start-cwd', home_project)
        other.click('#start-form button')
        expect(other.locator('#prompt')).to_be_visible()
        until(other, open_here(3), timeout=60)
        # Each session keeps its own unsent text and images, as two terminals do; an untouched one starts empty.
        other.fill('#prompt', 'Draft for the new one')
        other.evaluate(PASTE)
        expect(other.locator('#attached li')).to_have_count(1)
        other.locator('#rail li.session', has_text='A long session').click()
        expect(other.locator('#place-name')).to_have_text('A long session')
        expect(other.locator('#prompt')).to_have_value('')
        expect(other.locator('#attached')).to_be_hidden()
        other.fill('#prompt', 'Draft for the long one')
        other.go_back()
        expect(other.locator('#prompt')).to_have_value('Draft for the new one')
        expect(other.locator('#attached li')).to_have_count(1)
        other.go_forward()
        expect(other.locator('#place-name')).to_have_text('A long session')
        expect(other.locator('#prompt')).to_have_value('Draft for the long one')
        expect(other.locator('#attached')).to_be_hidden()
        other.fill('#prompt', '')
        stop_home_agent()
        expect(stopped).to_have_count(3)
        expect(other.locator('#watching')).to_have_text('The agent exited. Reopen Reopen all 3')
        other.locator('#watching button').last.click()
        expect(other.locator('.item.agent').last).to_have_text('All 2000 calls done.', timeout=60000)
        expect(stopped).to_have_count(0, timeout=60000)
        expect(other.locator('#prompt-form')).to_be_visible()
        expect(other.locator('#place-name')).to_have_text('A long session')
        expect(other.locator('.item.notice').last).to_have_text(
            'A session had nothing in it yet, so nothing was saved to reopen: it is closed.')
        until(other, open_here(2), timeout=60)
        expect(page.locator('#rail-machines li.session.stopped')).to_have_count(0, timeout=10000)
        shot(other, 'reopened-all')
        # A phone signs out at the rail's foot; the desktop stays signed in.
        page.goto(url + '#/')
        page.click('#rail-foot .signout')
        expect(page.locator('#login')).to_be_visible()
        other.reload()
        expect(other.locator('#rail')).to_be_visible()
        assert not errors, errors
        chromium.close()
    return shots


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--scramjet', default='scramjet')
    parser.add_argument('--windows-peer', metavar='SCRAMJET_EXE',
                        help="run the far machine on this machine's Windows, with this scramjet.exe "
                        "and scripts/build-windows.sh --release's flightdeck.exe (WSL with mirrored networking)")
    parser.add_argument('--dark', action='store_true', help='the browsers prefer a dark color scheme')
    parser.add_argument('mode', choices=['serve', 'browser', 'markdown'])
    arguments = parser.parse_args()
    # Killed, it still stops the servers it started (the `finally` below), once.
    def stopped(*_):
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        sys.exit(1)
    signal.signal(signal.SIGTERM, stopped)
    if arguments.mode == 'markdown':
        sys.exit(0 if markdown_only() else 1)
    work = tempfile.mkdtemp(prefix='flightdeck-try-')
    print('scratch:', work)
    if arguments.windows_peer:
        where = tempfile.mkdtemp(prefix='flightdeck-try-', dir=windows_temp())
        print('scratch on Windows:', where)
        far = peer(os.path.abspath(arguments.windows_peer), where, True)
    else:
        far = peer(arguments.scramjet, os.path.join(work, 'peer'), False)
    far, far_url, far_token, far_project, restart = far
    process, url, token, project = setup(arguments.scramjet, os.path.join(work, 'home'),
                                         peers=[('far', far_url, far_token)])
    acme = None if arguments.windows_peer else os.path.join(work, 'peer', 'acme')
    far = {'process': far, 'restart': restart, 'project': far_project, 'acme': acme}
    try:
        if arguments.mode == 'serve':
            print('url:', url)
            print('token:', token)
            print('project:', project)
            process.wait()
        else:
            home = os.path.join(work, 'home')
            start = lambda: terminal(arguments.scramjet, home)
            start_acp = lambda: acp_client(arguments.scramjet, home)
            scheme = 'dark' if arguments.dark else 'light'
            # Home's `scramjet acp`, its only child, killed: just after a load it was seen to outlive SIGTERM.
            stop_home_agent = lambda: subprocess.run(['pkill', '-KILL', '-P', str(process.pid)], check=True)
            for path in browser(url, token, work, far, scheme, start, start_acp, stop_home_agent):
                print('shot:', path)
            for log in ('home', 'peer'):
                log = os.path.join(work, log, 'flightdeck.log')
                if os.path.exists(log):
                    assert 'sk-flightdeck' not in open(log, encoding='utf-8').read(), log
            print('PASS')
    finally:
        for running in (process, far['process']):
            running.terminate()
            running.wait()
        for held in far.get('terminals', []):
            held.stdin.close()
            held.wait()


if __name__ == '__main__':
    main()
