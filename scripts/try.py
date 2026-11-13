"""Tries Flightdeck end to end in a scratch home: a scripted model, `scramjet acp` under `--ask`,
and Flightdeck in front of it on a free local port.

    python3 scripts/try.py --scramjet PATH serve      # prints the URL and token, then waits
    uv run --no-project --with playwright python scripts/try.py --scramjet PATH browser

`browser` drives headless Chromium through a journey (sign in, a session, a turn with a
permission, a reload in the middle of a turn, a saved session reopened) and saves screenshots
in the scratch directory, whose path is printed; it is removed only by hand. `FLIGHTDECK_CHROMIUM`
names a Chromium other than Playwright's own.
"""
import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import scripted_provider  # noqa: E402

SCRIPT = [
    [{'text': 'I will run it.'}, {'call': 'bash', 'arguments': {'command': 'echo hello from the agent'}}],
    [{'text': 'The command printed hello. ' + 'This answer streams slowly, word by word. ' * 6, 'pace': 0.15}],
    [{'text': 'Second answer.'}],
]


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def setup(scramjet, work):
    base = scripted_provider.serve(SCRIPT)
    config = os.path.join(work, 'config')
    os.makedirs(os.path.join(config, 'scramjet'))
    project = os.path.join(work, 'project')
    os.makedirs(project)
    subprocess.run(['git', 'init', '-q'], cwd=project, check=True)
    with open(os.path.join(config, 'scramjet/settings.json'), 'w') as file:
        json.dump({}, file)
    models = [{'id': 'scripted', 'name': 'Scripted model', 'contextWindow': 200000}]
    with open(os.path.join(config, 'scramjet/models.json'), 'w') as file:
        json.dump({'providers': {'scripted': {'baseUrl': base, 'api': 'openai-completions', 'apiKey': 'x',
                                              'models': models}}}, file)
    env = dict(os.environ, XDG_STATE_HOME=os.path.join(work, 'state'), XDG_CONFIG_HOME=config,
               XDG_DATA_HOME=os.path.join(work, 'data'), SCRAMJET_OFFLINE='1')
    port = free_port()
    binary = os.path.join(ROOT, 'target/debug/flightdeck')
    log = open(os.path.join(work, 'flightdeck.log'), 'w')
    process = subprocess.Popen([binary, '--listen', '127.0.0.1:%d' % port, '--scramjet', scramjet,
                                '--project', project, '--', '--model', 'scripted/scripted', '--ask'],
                               env=env, stderr=log, cwd=project)
    url = 'http://127.0.0.1:%d/' % port
    for _ in range(100):
        try:
            urllib.request.urlopen(url, timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    token = subprocess.run([binary, 'token'], env=env, capture_output=True, text=True, check=True).stdout.strip()
    return process, url, token, project


def browser(url, token, work):
    from playwright.sync_api import expect, sync_playwright
    shots = []

    def shot(page, name):
        path = os.path.join(work, '%02d-%s.png' % (len(shots) + 1, name))
        page.screenshot(path=path)
        shots.append(path)

    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.environ.get('FLIGHTDECK_CHROMIUM'))
        phone = chromium.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=2)
        page = phone.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        # Signed out, the page's first requests are refused: expected.
        page.on('console', lambda message: message.type == 'error' and '401' not in message.text
                and errors.append(message.text))
        page.goto(url)
        expect(page.locator('#login')).to_be_visible()
        page.fill('#token', 'wrong')
        page.click('#login-form button')
        expect(page.locator('#login-error')).to_contain_text('not this machine')
        page.fill('#token', token)
        page.click('#login-form button')
        expect(page.locator('#new-form')).to_be_visible()
        shot(page, 'signed-in')
        page.click('#new-form button')
        expect(page.locator('#prompt')).to_be_visible()
        expect(page.locator('#options select').first).to_have_value('scripted/scripted')
        page.fill('#prompt', 'Run a command')
        page.click('#send')
        expect(page.locator('#ask')).to_be_visible()
        expect(page.locator('#ask-body')).to_contain_text('echo hello from the agent')
        shot(page, 'permission')
        page.click('#ask-buttons button.primary')
        expect(page.locator('.tool.completed')).to_be_visible()
        expect(page.locator('.item.agent').last).to_contain_text('streams slowly')
        shot(page, 'streaming')
        # Back in the middle of the turn: the page reloads and catches up from the relay.
        page.reload()
        expect(page.locator('.item.user').first).to_contain_text('Run a command')
        expect(page.locator('.tool.completed')).to_be_visible()
        expect(page.locator('#cancel')).to_be_visible()
        expect(page.locator('#cancel')).to_be_hidden(timeout=30000)
        expect(page.locator('.item.agent').last).to_contain_text('word by word. This answer')
        assert page.locator('.item.agent').count() == 2, page.locator('.item.agent').count()
        page.click('.tool summary')
        shot(page, 'turn-done')
        # A second browser, a desktop's, sees the same session.
        desk = chromium.new_context(viewport={'width': 1280, 'height': 800})
        desk.add_cookies(phone.cookies())
        other = desk.new_page()
        other.goto(url)
        other.click('#open li.session')
        expect(other.locator('.item.user').first).to_contain_text('Run a command')
        other.fill('#prompt', 'Again')
        other.keyboard.press('Control+Enter')
        expect(page.locator('.item.agent').last).to_contain_text('Second answer.')
        expect(other.locator('.item.agent').last).to_contain_text('Second answer.')
        shot(other, 'desktop')
        # Closed, then reopened from the saved list: the replay shows the conversation.
        other.click('#open li.session button')
        expect(other.locator('#open')).to_contain_text('None yet.')
        other.click('#refresh')
        other.click('#saved li.session')
        expect(other.locator('.item.agent').last).to_contain_text('Second answer.')
        expect(other.locator('.item.user').first).to_contain_text('Run a command')
        shot(other, 'reopened')
        assert not errors, errors
        chromium.close()
    return shots


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--scramjet', default='scramjet')
    parser.add_argument('mode', choices=['serve', 'browser'])
    arguments = parser.parse_args()
    work = tempfile.mkdtemp(prefix='flightdeck-try-')
    process, url, token, project = setup(arguments.scramjet, work)
    print('scratch:', work)
    try:
        if arguments.mode == 'serve':
            print('url:', url)
            print('token:', token)
            print('project:', project)
            process.wait()
        else:
            for path in browser(url, token, work):
                print('shot:', path)
            print('PASS')
    finally:
        process.terminate()
        process.wait()


if __name__ == '__main__':
    main()
