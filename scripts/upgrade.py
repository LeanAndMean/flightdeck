#!/usr/bin/env python3
"""Checks installing and updating on this platform: this checkout's `install.sh` installs the
newest published release from GitHub, that program's `flightdeck update` replaces itself with the
archive given (offered by a local release list), and the new program's `flightdeck update` reads
GitHub's real release list and finds itself up to date.

    python3 scripts/upgrade.py [--previous VERSION] dist/flightdeck-VERSION-ARCH-OS.tar.gz

--previous names the newest release, which install.sh is then told to install (FLIGHTDECK_VERSION)
rather than reading GitHub's anonymous API, which answers a shared runner's address 403 once its
hourly allowance is spent; for the same reason a 403 or 429 from the real list counts as GitHub
reached over HTTPS. Standard library only
(Python 3.8 and newer); needs curl, tar and sh. Installs only into a temporary directory, under a
temporary home. Exits 1 if a check fails."""

import hashlib
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def serve(files):
    """GET /NAME answers files[NAME]; anything else 404."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = files.get(self.path.lstrip('/'))
            if body is None:
                self.send_error(404)
                return
            self.send_response(200)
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
    previous = None
    if len(args) == 3 and args[0] == '--previous':
        previous, args = args[1].lstrip('v'), args[2:]
    if len(args) != 1:
        sys.exit(__doc__)
    archive = args[0]
    name = os.path.basename(archive)
    found = re.fullmatch(r'flightdeck-(\d+\.\d+\.\d+)-[a-z0-9_]+-([a-z]+)\.tar\.gz', name)
    if not found or found.group(2) == 'windows':
        sys.exit('%s is not a Linux or macOS archive named as scripts/package.sh names them' % archive)
    version = found.group(1)
    failed = []

    def check(label, good, detail=''):
        print('%s  %s' % ('PASS' if good else 'FAIL', label))
        if not good:
            failed.append(label)
            if detail:
                print('\n'.join('      ' + line for line in str(detail).strip().splitlines()))
        return good

    with tempfile.TemporaryDirectory(prefix='flightdeck-upgrade-') as scratch:
        home, bin_dir = os.path.join(scratch, 'home'), os.path.join(scratch, 'bin')
        os.makedirs(home)
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(('XDG_', 'SCRAMJET', 'FLIGHTDECK'))}
        env.update(HOME=home, FLIGHTDECK_INSTALL_DIR=bin_dir)
        program = os.path.join(bin_dir, 'flightdeck')

        def run(command, extra=None):
            ran = subprocess.run(command, capture_output=True, encoding='utf-8', timeout=900,
                                 env=dict(env, **(extra or {})))
            return ran.returncode, ran.stdout + ran.stderr

        code, said = run(['sh', os.path.join(ROOT, 'install.sh')], {'FLIGHTDECK_VERSION': previous} if previous else None)
        installed = re.search(r'^Installed Flightdeck (\S+) as ', said, re.M)
        if not check('install.sh installs the newest release', code == 0 and installed, said):
            sys.exit(1)
        installed = installed.group(1)
        if previous:
            check('it is %s, the newest release' % previous, installed == previous, said)
        code, said = run([program, '--version'])
        check('the installed program says flightdeck %s' % installed,
              code == 0 and said.strip() == 'flightdeck %s' % installed, said)

        if installed == version:
            print('SKIP  flightdeck update from %s: it is already %s' % (installed, version))
        else:
            with open(archive, 'rb') as file:
                packed = file.read()
            sums = ('%s  %s\n' % (hashlib.sha256(packed).hexdigest(), name)).encode()
            files = {name: packed, 'SHA256SUMS': sums}
            port = serve(files)
            base = 'http://127.0.0.1:%d/' % port
            files['releases'] = json.dumps([{
                'tag_name': 'v' + version, 'prerelease': True, 'draft': False,
                'assets': [{'name': file, 'browser_download_url': base + file} for file in (name, 'SHA256SUMS')],
            }]).encode()
            code, said = run([program, 'update'], {'FLIGHTDECK_RELEASES': base + 'releases'})
            check('flightdeck %s updates itself to %s' % (installed, version),
                  code == 0 and 'Updated flightdeck: %s..%s' % (installed, version) in said, said)
            code, said = run([program, '--version'])
            check('the updated program says flightdeck %s' % version,
                  code == 0 and said.strip() == 'flightdeck %s' % version, said)
            left = sorted(set(os.listdir(bin_dir)) - {'flightdeck'})
            check('the update leaves nothing beside the program', not left, left)

        code, said = run([program, 'update'])
        limited = re.search(r'release list answered HTTP (403|429)$', said.strip())
        if limited:
            print('PASS  flightdeck %s reaches GitHub\'s release list over HTTPS (rate-limited: HTTP %s)'
                  % (version, limited.group(1)))
        else:
            check('flightdeck %s reads GitHub\'s release list and is up to date' % version,
                  code == 0 and 'flightdeck %s is up to date' % version in said, said)
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
