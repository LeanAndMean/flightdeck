"""Takes the README's screenshots into docs/screens/: two machines ("desktop", and "laptop" started
with --ask) in scratch homes, a scripted model, a desktop's session and a phone's approval, in the
light and dark schemes. No real model, account or path of this machine is shown.

  cargo build
  uv run --no-project --with playwright python scripts/screens.py --scramjet PATH
"""
import argparse
import importlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
import scripted_provider  # noqa: E402

journey = importlib.import_module('try')

DATES = '''from datetime import date


def parse_day(text):
    """A day written as DD/MM/YYYY."""
    day, month, year = text.split('/')
    return date(int(year), int(day), int(month))
'''
TESTS = '''import unittest
from datetime import date

from dates import parse_day


class ParseDay(unittest.TestCase):
    def test_early_day(self):
        self.assertEqual(parse_day('03/04/2026'), date(2026, 4, 3))

    def test_late_day(self):
        self.assertEqual(parse_day('25/12/2026'), date(2026, 12, 25))
'''
FIX = 'The date parser fails on Christmas; find out why and fix it.'
BUILD = 'Rebuild the handbook and check its links.'
LIMIT = 'Add a rate limit to the login endpoint.'
KEYED = [
    ((FIX,), [
        [{'text': 'I will run the tests first.', 'pace': 0.05}, {'call': 'bash', 'arguments': {'command': 'python3 -m unittest'}}],
        [{'call': 'read', 'arguments': {'path': 'dates.py'}}],
        [{'text': '`parse_day` passes the day where `date` takes the month, so any day past the 12th fails.', 'pace': 0.05},
         {'call': 'edit', 'arguments': {'path': 'dates.py', 'edits': [
             {'oldText': 'date(int(year), int(day), int(month))', 'newText': 'date(int(year), int(month), int(day))'}]}}],
        [{'call': 'bash', 'arguments': {'command': 'python3 -m unittest'}}],
        [{'text': 'Fixed. `parse_day` in **dates.py** built `date(year, day, month)`, so the 25th was read as a month:\n\n'
                  '- the arguments are now in `date`\'s order\n- `python3 -m unittest`: both tests pass\n\n'
                  'Nothing else calls it with the month first.', 'pace': 0.05}],
    ]),
    ((BUILD,), [[{'text': 'Building it, then the link check.', 'pace': 0.05}, {'call': 'bash', 'arguments': {'command': 'make html'}}],
                [{'text': 'Built.'}]]),
    ((LIMIT,), [[{'text': 'I will see what the login tests cover before changing it.', 'pace': 0.05},
                 {'call': 'bash', 'arguments': {'command': 'cargo test login'}}],
                [{'text': 'Done.'}]]),
]
MODELS = [{'id': 'scripted', 'name': 'Scripted model', 'contextWindow': 200000, 'input': ['text', 'image']}]


def git(project, branch):
    subprocess.run(['git', 'init', '-q'], cwd=project, check=True)
    subprocess.run(['git', 'symbolic-ref', 'HEAD', 'refs/heads/' + branch], cwd=project, check=True)
    subprocess.run(['git', 'config', 'remote.origin.url', 'https://github.com/example/%s' % os.path.basename(project)],
                   cwd=project, check=True)


def machine(scramjet, work, name, base, peers=(), ask=False):
    """A Flightdeck named `name` in its own home under `work`: its process, address and token."""
    home = os.path.join(work, name)
    config = os.path.join(home, '.config')
    os.makedirs(os.path.join(config, 'scramjet'), exist_ok=True)
    with open(os.path.join(config, 'scramjet', 'models.json'), 'w') as file:
        json.dump({'providers': {'scripted': {'baseUrl': base, 'api': 'openai-completions', 'apiKey': 'x', 'models': MODELS}}}, file)
    with open(os.path.join(config, 'scramjet', 'settings.json'), 'w') as file:
        json.dump({}, file)
    code = os.path.join(home, 'code')
    projects = {'desktop': ['weather', 'handbook'], 'laptop': ['api']}[name]
    for project in projects:
        os.makedirs(os.path.join(code, project), exist_ok=True)
    if name == 'desktop':
        weather = os.path.join(code, 'weather')
        for path, text in (('dates.py', DATES), ('test_dates.py', TESTS)):
            with open(os.path.join(weather, path), 'w') as file:
                file.write(text)
        git(weather, 'fix-dates')
        handbook = os.path.join(code, 'handbook')
        with open(os.path.join(handbook, 'Makefile'), 'w') as file:
            file.write('html:\n\t@for i in $$(seq 600); do [ -e .stop ] && break; sleep 0.2; done\n')
        git(handbook, 'main')
    else:
        git(os.path.join(code, 'api'), 'rate-limit')
    # The footer's pull request, as a scripted `gh` lists it for one branch.
    bin_dir = os.path.join(home, '.bin')
    os.makedirs(bin_dir, exist_ok=True)
    with open(os.path.join(bin_dir, 'gh'), 'w') as file:
        file.write('#!/bin/sh\ncase "$*" in *"--head fix-dates "*) echo \'[{"number":12}]\' ;; *) echo \'[]\' ;; esac\n')
    os.chmod(os.path.join(bin_dir, 'gh'), 0o755)
    env = dict(os.environ, **journey.scramjet_env(home))
    env.update(HOME=home, HOSTNAME=name, XDG_CONFIG_HOME=config, PATH=bin_dir + os.pathsep + env['PATH'],
               FLIGHTDECK_RELEASES=journey.release_list('old'))
    binary = os.path.join(ROOT, 'target/debug/flightdeck')
    token = subprocess.run([binary, 'token'], env=env, capture_output=True, text=True, check=True).stdout.strip()
    if peers:
        with open(os.path.join(config, 'flightdeck', 'peers.json'), 'w') as file:
            json.dump({'peers': [{'name': peer, 'url': url, 'token': secret} for peer, url, secret in peers]}, file)
    port = journey.free_port()
    held = ['setpriv', '--pdeathsig', 'TERM'] if shutil.which('setpriv') else []
    options = ['--', '--model', 'scripted/scripted'] + (['--ask'] if ask else [])
    process = subprocess.Popen(held + [binary, '--listen', '127.0.0.1:%d' % port, '--scramjet', scramjet,
                                       '--project', os.path.join(code, projects[0])] + options,
                               env=env, stderr=open(os.path.join(work, name + '.log'), 'a'), cwd=home)
    url = 'http://127.0.0.1:%d/' % port
    for _ in range(100):
        try:
            urllib.request.urlopen(url, timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    return process, url, token, code


def start(page, machine, project, prompt):
    page.goto(page.url.split('#')[0] + '#/m/' + machine)
    page.fill('#cwd', project)
    page.click('#new-form button')
    page.fill('#prompt', prompt)
    page.press('#prompt', 'Enter')


def shoot(url, token, codes, out, scheme):
    from playwright.sync_api import expect, sync_playwright
    suffix = '' if scheme == 'light' else '-dark'
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.environ.get('FLIGHTDECK_CHROMIUM'))
        desktop = chromium.new_context(viewport={'width': 1280, 'height': 800}, color_scheme=scheme).new_page()
        desktop.goto(url)
        desktop.fill('#token', token)
        desktop.click('#login-form button')
        expect(desktop.locator('#rail')).to_be_visible()
        start(desktop, 'laptop', os.path.join(codes['laptop'], 'api'), LIMIT)
        expect(desktop.locator('#rail-waiting li.session')).to_have_count(1)
        start(desktop, 'desktop', os.path.join(codes['desktop'], 'handbook'), BUILD)
        expect(desktop.locator('#rail li.session .asks, #rail li.session .doing').filter(has_text='make html')).to_have_count(1)
        start(desktop, 'desktop', os.path.join(codes['desktop'], 'weather'), FIX)
        expect(desktop.locator('.item.agent').last).to_contain_text('Nothing else calls it', timeout=30000)
        expect(desktop.locator('#rail li.project').filter(has_text='PR #12')).to_have_count(1, timeout=20000)
        desktop.wait_for_timeout(500)
        desktop.screenshot(path=os.path.join(out, 'desktop%s.png' % suffix))

        phone = chromium.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=2,
                                     color_scheme=scheme).new_page()
        phone.goto(url)
        phone.fill('#token', token)
        phone.click('#login-form button')
        phone.locator('#rail-waiting li.session').click()
        expect(phone.locator('#transcript')).to_contain_text('cargo test login')
        phone.wait_for_timeout(500)
        phone.screenshot(path=os.path.join(out, 'phone%s.png' % suffix))
        chromium.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--scramjet', default='scramjet')
    parser.add_argument('--out', default=os.path.join(ROOT, 'docs', 'screens'))
    arguments = parser.parse_args()
    os.makedirs(arguments.out, exist_ok=True)
    for scheme in ('light', 'dark'):
        # A fixed place, as the session's line and an approval show its whole path.
        work = '/tmp/flightdeck-screens'
        shutil.rmtree(work, ignore_errors=True)
        os.makedirs(work)
        base = scripted_provider.serve([], keyed=KEYED)
        laptop, laptop_url, laptop_token, laptop_code = machine(arguments.scramjet, work, 'laptop', base, ask=True)
        desktop, url, token, desktop_code = machine(arguments.scramjet, work, 'desktop', base,
                                                    peers=[('laptop', laptop_url, laptop_token)])
        try:
            shoot(url, token, {'desktop': desktop_code, 'laptop': laptop_code}, arguments.out, scheme)
        finally:
            open(os.path.join(desktop_code, 'handbook', '.stop'), 'w').close()
            for running in (desktop, laptop):
                running.terminate()
                running.wait()
            shutil.rmtree(work, ignore_errors=True)
    print('screens:', arguments.out)


if __name__ == '__main__':
    main()
