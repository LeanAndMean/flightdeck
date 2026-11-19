"""Photographs docs/shell/prototype.html, the shell's sketch, at a phone's and a desktop's size, in
both schemes, into a new scratch directory whose path it prints (removed only by hand).

    uv run --offline --no-project --with playwright python docs/shell/shoot.py

FLIGHTDECK_CHROMIUM points it at a Chromium of your own when Playwright's is not downloaded.
"""
import os
import pathlib
import tempfile

from playwright.sync_api import sync_playwright

PAGE = (pathlib.Path(__file__).parent / 'prototype.html').resolve().as_uri()
SCREENS = ['overview', 'session', 'details', 'machine']
SIZES = {'phone': {'width': 390, 'height': 844}, 'desktop': {'width': 1440, 'height': 860}}


def main():
    out = pathlib.Path(tempfile.mkdtemp(prefix='flightdeck-shell-'))
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=os.environ.get('FLIGHTDECK_CHROMIUM'))
        for scheme in ['light', 'dark']:
            for size, viewport in SIZES.items():
                page = chromium.new_page(viewport=viewport, color_scheme=scheme, device_scale_factor=2 if size == 'phone' else 1)
                for screen in SCREENS:
                    page.goto(PAGE + '#' + screen)
                    path = out / f'{size}-{screen}-{scheme}.png'
                    page.screenshot(path=path)
                    print('shot:', path)
                page.close()
        chromium.close()


if __name__ == '__main__':
    main()
