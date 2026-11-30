#!/usr/bin/env python3
"""Checks a release archive as `scripts/package.sh` makes it: it holds the program and the
licenses, and the program says the archive's version, serves its page, finds a newer release in
a local release list, and relays one turn of a real `scramjet acp` against a local scripted model: a bash call, whose output
must come back in the next request, then a reply that must reach the session's history.

    python3 scripts/smoke.py --scramjet PATH dist/flightdeck-VERSION-ARCH-OS.tar.gz

Standard library only (Python 3.8 and newer). Nothing reaches a provider, GitHub or the user's
settings: home, configuration and state are in a temporary directory. Exits 1 if a check fails."""

import http.server
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request


def stream(output):
    events = [{'type': 'response.created', 'response': {'id': 'r', 'status': 'in_progress', 'output': []}}]
    for index, item in enumerate(output):
        events.append({'type': 'response.output_item.added', 'output_index': index, 'item': item})
        events.append({'type': 'response.output_item.done', 'output_index': index, 'item': item})
    events.append({'type': 'response.completed', 'response': {
        'id': 'r', 'status': 'completed', 'output': output,
        'usage': {'input_tokens': 100, 'output_tokens': 10}}})
    return b''.join(b'data: %s\n\n' % json.dumps(event).encode() for event in events)


def serve(replies, bodies):
    """The model's replies, one per POST in turn; any GET is a release list naming v99.0.0."""
    replies = list(replies)

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.answer('application/json', json.dumps([{'tag_name': 'v99.0.0', 'prerelease': True,
                                                          'assets': []}]).encode())

        def do_POST(self):
            bodies.append(self.rfile.read(int(self.headers.get('Content-Length', 0))))
            self.answer('text/event-stream', replies.pop(0) if replies else stream([]))

        def answer(self, kind, body):
            self.send_response(200)
            self.send_header('Content-Type', kind)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def main():
    args = sys.argv[1:]
    if len(args) != 3 or args[0] != '--scramjet':
        sys.exit(__doc__)
    scramjet, archive = os.path.abspath(args[1]), args[2]
    found = re.fullmatch(r'flightdeck-(\d+\.\d+\.\d+)-[a-z0-9_]+-([a-z]+)\.tar\.gz', os.path.basename(archive))
    if not found:
        sys.exit('%s is not named as scripts/package.sh names archives' % archive)
    version, system = found.groups()
    if os.name == 'nt':
        # A program that fails to load (a missing DLL or entry point) exits rather than opening
        # a dialog and waiting: SEM_FAILCRITICALERRORS, inherited by the programs started here.
        import ctypes
        ctypes.windll.kernel32.SetErrorMode(0x0001)
    name = 'flightdeck.exe' if system == 'windows' else 'flightdeck'
    failed = []

    def check(label, good, detail=''):
        print('%s  %s' % ('PASS' if good else 'FAIL', label))
        if not good:
            failed.append(label)
            if detail:
                print('\n'.join('      ' + line for line in str(detail).strip().splitlines()))
        return good

    with tempfile.TemporaryDirectory(prefix='flightdeck-smoke-') as scratch:
        with tarfile.open(archive) as tar:
            members = sorted(tar.getnames())
            expected = sorted([name, 'flightdeck-licenses', 'flightdeck-licenses/LICENSE',
                               'flightdeck-licenses/THIRD_PARTY_NOTICES'])
            if not check('the archive holds %s and the licenses' % name, members == expected, repr(members)):
                sys.exit(1)
            tar.extractall(scratch, **({'filter': 'data'} if hasattr(tarfile, 'data_filter') else {}))
        binary = os.path.join(scratch, name)
        home, project = os.path.join(scratch, 'home'), os.path.join(scratch, 'project')
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(('XDG_', 'SCRAMJET', 'FLIGHTDECK'))}
        env.update(HOME=home, USERPROFILE=home, XDG_CONFIG_HOME=os.path.join(home, '.config'),
                   XDG_STATE_HOME=os.path.join(home, '.local', 'state'),
                   XDG_DATA_HOME=os.path.join(home, '.local', 'share'), SCRAMJET_OFFLINE='1')
        ran = subprocess.run([binary, '--version'], capture_output=True, encoding='utf-8', timeout=30, env=env)
        check('--version says flightdeck %s' % version,
              ran.returncode == 0 and ran.stdout.strip() == 'flightdeck %s' % version, ran.stdout + ran.stderr)

        marker = 'SMOKE-' + secrets.token_hex(4)
        bash = {'type': 'function_call', 'id': 'fc_0', 'call_id': 'call_0', 'name': 'bash', 'status': 'completed',
                'arguments': json.dumps({'command': 'echo %s-$((6*7))' % marker})}
        text = {'type': 'message', 'id': 'msg_1', 'role': 'assistant', 'status': 'completed',
                'content': [{'type': 'output_text', 'text': 'Smoke reply.', 'annotations': []}]}
        bodies = []
        port = serve([stream([bash]), stream([text])], bodies)
        env['FLIGHTDECK_RELEASES'] = 'http://127.0.0.1:%d/releases' % port
        config = os.path.join(home, '.config', 'scramjet')
        os.makedirs(config)
        os.makedirs(project)
        provider = {'baseUrl': 'http://127.0.0.1:%d/v1' % port, 'api': 'openai-responses', 'apiKey': 'scripted',
                    'models': [{'id': 'smoke', 'reasoning': False, 'contextWindow': 100000}]}
        with open(os.path.join(config, 'models.json'), 'w') as file:
            json.dump({'providers': {'smoke': provider}}, file)
        # The bash call runs unsandboxed: bubblewrap may not make its namespaces on a runner.
        with open(os.path.join(config, 'settings.json'), 'w') as file:
            json.dump({'hideCredentials': 'never'}, file)
        ran = subprocess.run([binary, 'token'], capture_output=True, encoding='utf-8', timeout=30, env=env)
        token = ran.stdout.strip()
        check('`flightdeck token` prints a token', ran.returncode == 0 and len(token) >= 32, ran.stderr)

        log = open(os.path.join(scratch, 'server.log'), 'w+', encoding='utf-8')
        server = subprocess.Popen([binary, '--listen', '127.0.0.1:0', '--scramjet', scramjet, '--project', project,
                                   '--', '--model', 'smoke/smoke'],
                                  cwd=project, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        try:
            address = None
            for _ in range(100):
                log.seek(0)
                address = re.search(r'http://(127\.0\.0\.1:\d+)/', log.read())
                if address or server.poll() is not None:
                    break
                time.sleep(0.1)
            log.seek(0)
            if not check('the server starts and says its address', address, log.read()):
                sys.exit(1)
            base = 'http://' + address.group(1)

            def call(path, body=None, bearer=True):
                request = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode())
                if bearer:
                    request.add_header('Authorization', 'Bearer ' + token)
                if body is not None:
                    request.add_header('Content-Type', 'application/json')
                try:
                    with urllib.request.urlopen(request, timeout=60) as response:
                        return response.status, response.headers, response.read()
                except urllib.error.HTTPError as error:
                    return error.code, error.headers, error.read()

            status, headers, page = call('/', bearer=False)
            check('the page is served under its Content Security Policy',
                  status == 200 and b'<html' in page.lower()
                  and "default-src 'none'" in (headers.get('Content-Security-Policy') or ''),
                  '%s %s' % (status, headers))
            status, _, said = call('/api/state', bearer=False)
            check('the API refuses a request without the token', status == 401, said)

            def state():
                status, _, said = call('/api/state')
                return json.loads(said) if status == 200 else {}

            for _ in range(100):
                found = state()
                if found.get('update'):
                    break
                time.sleep(0.1)
            check('the release check names a newer release', '99.0.0' in json.dumps(found.get('update')),
                  json.dumps(found)[:2000])

            status, _, said = call('/api/rpc', {'method': 'session/new', 'params': {'cwd': project, 'mcpServers': []}})
            session = json.loads(said).get('result', {}).get('sessionId') if status == 200 else None
            if not check('`scramjet acp` starts a session', session, said):
                sys.exit(1)
            prompt = {'sessionId': session, 'prompt': [{'type': 'text', 'text': 'Run the check.'}]}
            status, _, said = call('/api/rpc', {'method': 'session/prompt', 'params': prompt})
            check('the prompt is taken', status == 200, said)
            history = {}
            for _ in range(600):
                status, _, said = call('/api/history?session=' + session)
                history = json.loads(said) if status == 200 else {}
                if any(event.get('kind') == 'turn' for event in history.get('events', [])):
                    break
                time.sleep(0.1)
            events = history.get('events', [])
            turn = next((event for event in events if event.get('kind') == 'turn'), {})
            check('the turn ends well', turn.get('result', {}).get('stopReason') == 'end_turn', json.dumps(turn))
            check('both requests reach the model', len(bodies) == 2, len(bodies))
            check('the bash call\'s output comes back', len(bodies) == 2 and ('%s-42' % marker).encode() in bodies[1])
            check('the reply is in the history', 'Smoke reply.' in json.dumps(events), json.dumps(events)[-2000:])
        finally:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()
            if failed:
                log.seek(0)
                print('server log:\n' + log.read()[-4000:])
            log.close()
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
