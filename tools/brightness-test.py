#!/usr/bin/python3
"""Measure how many watts the screen takes at different brightness levels.

Takes about 3.5 minutes, Esc stops it. Shows a black and a white field on the
main screen, changes the brightness and restores it at the end or when stopped.
"""
import argparse
import json
import os
import signal
import subprocess
import sys
import time

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, Gio, GLib, Gtk

STATUS = '/run/battery-watch/status.json'
RESULT = os.path.expanduser('~/.local/state/battery-watch/brightness.txt')
PHASES = [('black', 'black', 30), ('white', 'white', 30), ('white', 'white', 60),
          ('white', 'white', 80), ('white', 'white', 100)]


def status():
    with open(STATUS) as f:
        return json.load(f)


class Brightness:
    def __init__(self):
        self.proxy = Gio.DBusProxy.new_for_bus_sync(
            Gio.BusType.SESSION, Gio.DBusProxyFlags.NONE, None,
            'org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power',
            'org.freedesktop.DBus.Properties', None)

    def get(self):
        return self.proxy.call_sync('Get', GLib.Variant(
            '(ss)', ('org.gnome.SettingsDaemon.Power.Screen', 'Brightness')),
            0, 3000, None).unpack()[0]

    def set(self, percent):
        self.proxy.call_sync('Set', GLib.Variant(
            '(ssv)', ('org.gnome.SettingsDaemon.Power.Screen', 'Brightness',
                      GLib.Variant('i', percent))), 0, 3000, None)


class Test:
    def __init__(self, seconds, brightness):
        self.seconds, self.brightness = seconds, brightness
        self.index, self.samples, self.rows, self.done = -1, [], [], False
        self.window = Gtk.Window()
        self.window.connect('key-press-event', self.on_key)
        self.window.connect('destroy', lambda *_: Gtk.main_quit())
        self.css = Gtk.CssProvider()
        Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), self.css, 800)
        display = self.window.get_display()
        primary = display.get_primary_monitor() or display.get_monitor(0)
        index = next(i for i in range(display.get_n_monitors())
                     if display.get_monitor(i) == primary)
        self.window.fullscreen_on_monitor(display.get_default_screen(), index)
        self.window.set_keep_above(True)
        self.window.show_all()
        self.window.present()
        self.window.get_window().set_cursor(
            Gdk.Cursor.new_for_display(display, Gdk.CursorType.BLANK_CURSOR))
        self.next_phase()
        GLib.timeout_add_seconds(5 if seconds > 20 else 1, self.sample)

    def on_key(self, _w, event):
        if event.keyval == Gdk.KEY_Escape:
            Gtk.main_quit()

    def next_phase(self):
        if self.index >= 0 and self.samples:
            name, _, percent = PHASES[self.index]
            n = len(self.samples)
            self.rows.append((name, percent, sum(s[0] for s in self.samples) / n,
                              sum(s[1] for s in self.samples) / n, n))
        self.index += 1
        self.samples = []
        if self.index >= len(PHASES):
            self.done = True
            Gtk.main_quit()
            return False
        _, color, percent = PHASES[self.index]
        self.css.load_from_data(f'window {{ background: {color}; }}'.encode())
        if self.brightness:
            self.brightness.set(percent)
        self.started = time.monotonic()
        GLib.timeout_add(int(self.seconds * 1000), self.next_phase)
        return False

    def sample(self):
        # The battery sensor lags, so the start of each step is skipped.
        if time.monotonic() - self.started > self.seconds * 0.4:
            st = status()
            if st['on_battery'] and st['system_w'] is not None:
                self.samples.append((st['system_w'], st['system_w'] - (st['package_w'] or 0)))
        return True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--seconds', type=float, default=40)
    ap.add_argument('--no-brightness', action='store_true', help='keep the brightness as it is (dry run)')
    ap.add_argument('--with-game', action='store_true', help='run with GeForce NOW open')
    args = ap.parse_args()
    if not status()['on_battery']:
        sys.exit('Unplug the charger: the battery sensor shows the draw only on battery.')
    if subprocess.run(['pgrep', '-x', 'GeForceNOW'], capture_output=True).returncode == 0 \
            and not (args.no_brightness or args.with_game):
        sys.exit('Close GeForce NOW first: it distorts the result.')
    brightness = None if args.no_brightness else Brightness()
    before = brightness.get() if brightness else None
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        GLib.unix_signal_add(GLib.PRIORITY_HIGH, sig, Gtk.main_quit)
    inhibit = None
    try:
        if brightness:
            inhibit = subprocess.Popen(['gnome-session-inhibit', '--inhibit', 'idle',
                                        '--inhibit-only'])
        test = Test(args.seconds, brightness)
        Gtk.main()
    finally:
        if brightness:
            brightness.set(before)
        if inhibit:
            inhibit.terminate()
    lines = ['Brightness  Picture  Whole laptop  Screen and the rest  Samples']
    for name, percent, system, rest, n in test.rows:
        lines.append(f'{percent:>9}%  {name:<7}  {system:>10.1f} W  {rest:>17.1f} W  {n:>7}')
    if not test.done:
        lines.append('Stopped early.')
    if before is not None:
        lines.append(f'Brightness restored to {before}%.')
    text = '\n'.join(lines)
    print(text)
    if not args.no_brightness:
        os.makedirs(os.path.dirname(RESULT), exist_ok=True)
        with open(RESULT, 'w') as f:
            f.write(text + '\n')


if __name__ == '__main__':
    main()
