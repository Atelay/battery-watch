import atexit
import importlib.machinery
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

sys.dont_write_bytecode = True
HELPERS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'helper')


def load(name):
    loader = importlib.machinery.SourceFileLoader(name.replace('-', '_'), f'{HELPERS}/{name}')
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(mod)
    return mod


powerd = load('battery-watch-powerd')
scan = load('battery-watch-scan')
record = load('battery-watch-record')
NOON = time.mktime((2026, 12, 2, 12, 0, 0, 0, 0, -1))


class FakeSys:
    """A laptop with a 67 Wh battery, RAPL and 50% brightness."""

    def __init__(self, rapl=True):
        self.root = tempfile.mkdtemp(prefix='battery-watch-test-')
        atexit.register(shutil.rmtree, self.root, ignore_errors=True)
        ps, rc = 'sys/class/power_supply', 'sys/class/powercap'
        self.put(f'{ps}/ADP0', type='Mains', online=0)
        self.put(f'{ps}/BAT0', type='Battery', status='Discharging', current_now=0,
                 voltage_now=16000000, voltage_min_design=16000000, charge_now=2000000,
                 charge_full=4000000, charge_full_design=5000000,
                 charge_control_end_threshold=80)
        self.put(f'{ps}/mouse', type='Battery', scope='Device', status='Discharging',
                 energy_full=1000000, energy_now=1000000, power_now=9000000)
        self.put('sys/class/backlight/x', max_brightness=400, actual_brightness=200)
        self.uj = {'package-0': 0, 'core': 0, 'uncore': 0}
        self.zones = {'package-0': 'intel-rapl:0', 'core': 'intel-rapl:0:0',
                      'uncore': 'intel-rapl:0:1'} if rapl else {}
        for name, zone in self.zones.items():
            self.put(f'{rc}/{zone}', name=name, energy_uj=0, max_energy_range_uj=10**12)
        if rapl:
            self.put(f'{rc}/intel-rapl-mmio:0', name='package-0', energy_uj=0)
        self.now = 1000.0

    def put(self, d, **files):
        os.makedirs(f'{self.root}/{d}', exist_ok=True)
        for k, v in files.items():
            with open(f'{self.root}/{d}/{k}', 'w') as f:
                f.write(f'{v}\n')

    def battery(self, status, watts, online):
        self.put('sys/class/power_supply/BAT0', status=status,
                 current_now=int(watts / 16 * 1e6))
        self.put('sys/class/power_supply/ADP0', online=online)

    def advance(self, seconds, **watts):
        self.now += seconds
        for name, w in watts.items():
            name = {'package': 'package-0', 'gpu': 'uncore'}.get(name, name)
            self.uj[name] = int((self.uj[name] + w * seconds * 1e6) % 10**12)
            self.put(f'sys/class/powercap/{self.zones[name]}', energy_uj=self.uj[name])


class PowerdTest(unittest.TestCase):
    def run_ticks(self, mon, fs, n, **watts):
        for _ in range(n):
            fs.advance(5, **watts)
            out = mon.tick(fs.now, NOON + fs.now)
        return out

    def test_battery_power_and_time_left(self):
        fs = FakeSys()
        fs.battery('Discharging', 16, 0)
        st = self.run_ticks(powerd.Monitor(fs.root), fs, 3, package=6, core=3, gpu=1)
        self.assertEqual((st['system_w'], st['source'], st['on_battery']), (16, 'battery', True))
        self.assertEqual((st['package_w'], st['core_w'], st['gpu_w']), (6, 3, 1))
        self.assertEqual(st['hours_left'], 2)       # 32 Wh / 16 W
        self.assertEqual((st['percent'], st['health'], st['charge_limit']), (50, 80, 80))
        self.assertIsNone(st['wall_w'])

    def test_zero_right_after_unplug_is_not_reported(self):
        fs = FakeSys()
        fs.battery('Discharging', 0, 0)
        st = self.run_ticks(powerd.Monitor(fs.root), fs, 2, package=6)
        self.assertTrue(st['on_battery'])
        self.assertIsNone(st['system_w'])

    def test_plugged_in_uses_what_battery_taught(self):
        fs = FakeSys()
        mon = powerd.Monitor(fs.root)
        fs.battery('Full', 0, 1)
        st = self.run_ticks(mon, fs, 2, package=5)
        self.assertEqual((st['source'], st['system_w']), ('rough', 11))  # 5 + 4.5 + 1.5
        fs.battery('Discharging', 14, 0)
        self.run_ticks(mon, fs, 70, package=6)      # the rest = 8 W
        fs.battery('Charging', 30, 1)
        st = self.run_ticks(mon, fs, 2, package=10)
        self.assertEqual((st['source'], st['system_w'], st['charge_w']), ('estimate', 18, 30))
        self.assertEqual(st['wall_w'], round(48 / 0.88, 1))

    def test_wall_energy_and_daily_average(self):
        fs = FakeSys()
        mon = powerd.Monitor(fs.root)
        fs.battery('Discharging', 14, 0)
        self.run_ticks(mon, fs, 1, package=6)
        st = self.run_ticks(mon, fs, 720, package=6)
        self.assertEqual(st['today'], {'date': '2026-12-02', 'battery_hours': 1.0,
                                       'battery_avg_w': 14.0, 'wall_kwh': 0.0})
        fs.battery('Full', 0, 1)
        st = self.run_ticks(mon, fs, 720, package=6)
        self.assertAlmostEqual(st['today']['wall_kwh'], 14 / 0.88 / 1000, places=3)

    def test_suspend_gap_is_not_counted(self):
        fs = FakeSys()
        mon = powerd.Monitor(fs.root)
        fs.battery('Discharging', 14, 0)
        self.run_ticks(mon, fs, 2, package=6)
        fs.advance(3600, package=1)
        self.assertLess(mon.tick(fs.now, NOON)['today']['battery_hours'], 0.01)

    def test_counter_wraps(self):
        fs = FakeSys()
        fs.uj['package-0'] = 10**12 - 10**7
        fs.advance(0, package=0)
        st = self.run_ticks(powerd.Monitor(fs.root), fs, 4, package=6)
        self.assertEqual(st['package_w'], 6)

    def test_without_rapl_plugged_in_is_unknown(self):
        fs = FakeSys(rapl=False)
        fs.battery('Full', 0, 1)
        st = self.run_ticks(powerd.Monitor(fs.root), fs, 2)
        self.assertIsNone(st['system_w'])
        self.assertIsNone(st['wall_w'])

    def test_state_survives_restart_and_garbage(self):
        fs = FakeSys()
        path = f'{fs.root}/state.json'
        mon = powerd.Monitor(fs.root, path)
        fs.battery('Discharging', 14, 0)
        self.run_ticks(mon, fs, 70, package=6)
        mon.save()
        again = powerd.Monitor(fs.root, path)
        self.assertTrue(again.cal.ready)
        self.assertEqual(again.days, mon.days)
        for bad in ('{', '[]', '{"calibration": {"1": 5}}', '{"days": 3}'):
            with open(path, 'w') as f:
                f.write(bad)
            self.assertFalse(powerd.Monitor(fs.root, path).cal.ready)

    def test_power_now_batteries(self):
        fs = FakeSys()
        fs.put('sys/class/power_supply/BAT0', status='Discharging', power_now=20000000,
               energy_now=40000000, energy_full=50000000, energy_full_design=50000000)
        st = self.run_ticks(powerd.Monitor(fs.root), fs, 2, package=6)
        self.assertEqual((st['system_w'], st['hours_left']), (20, 2))


class ScanTest(unittest.TestCase):
    def test_classify(self):
        u = '/user.slice/user-1000.slice/user@1000.service'
        uuid = '66fa4c32-3082-49ea-8f1f-da0ba406826c'
        cases = {
            f'{u}/app.slice/app-flatpak-com.nvidia.geforcenow-70204.scope':
                ('app', 'com.nvidia.geforcenow'),
            f'{u}/app.slice/app-cursor-3799.scope': ('app', 'cursor'),
            f'{u}/app.slice/app-gnome-org.gnome.Evolution\\x2dalarm\\x2dnotify-2311.scope':
                ('app', 'org.gnome.Evolution-alarm-notify'),
            f'{u}/app.slice/snap.telegram-desktop.telegram-desktop-{uuid}.scope':
                ('app', 'telegram-desktop_telegram-desktop'),
            f'{u}/app.slice/app-org.gnome.Terminal.slice/vte-spawn-{uuid}.scope':
                ('app', 'org.gnome.Terminal'),
            f'{u}/session.slice/org.gnome.Shell@x11.service': ('desktop', None),
            f'{u}/session.slice/pipewire.service': ('session', None),
            '/user.slice/user-1000.slice/session-1.scope': ('desktop', None),
            '/user.slice/user-1001.slice/user@1001.service/app.slice/app-x-1.scope':
                ('system', None),
            '/system.slice/cups.service': ('system', None),
            f'/system.slice/docker-{"a" * 64}.scope': ('docker', 'a' * 64),
            f'/docker/{"b" * 64}': ('docker', 'b' * 64),
        }
        for path, want in cases.items():
            self.assertEqual(scan.classify(path, 1000), want, path)

    def test_fdinfo_i915_and_xe(self):
        i915 = ('drm-driver:\ti915\ndrm-client-id:\t7\ndrm-engine-render:\t500 ns\n'
                'drm-engine-capacity-video:\t2\ndrm-engine-video:\t10 ns\n')
        self.assertEqual(scan.parse_fdinfo(i915), ('7', {'render': 500, 'video': 10}, {}))
        xe = 'drm-client-id:\t8\ndrm-cycles-rcs:\t50\ndrm-total-cycles-rcs:\t100\n'
        self.assertEqual(scan.parse_fdinfo(xe), ('8', {}, {'rcs': (50, 100)}))
        self.assertIsNone(scan.parse_fdinfo('pos:\t0\nflags:\t02\n'))

    def test_gpu_load(self):
        old, new = (1, {'render': 0, 'video': 0}, {}), (1, {'render': 10**9, 'video': 10**9}, {})
        self.assertAlmostEqual(scan.gpu_load(old, new, 2), 0.7)

    def test_watts_are_shared(self):
        scan.read_status = lambda: {'package_w': 10, 'core_w': 6, 'gpu_w': 2}
        rows = [{'cpu': 0.75, 'gpu': 0.0}, {'cpu': 0.25, 'gpu': 0.5}]
        self.assertEqual([r['watts'] for r in scan.Scanner.add_watts(rows)], [4.5, 3.5])

    def test_languages(self):
        self.assertEqual(scan.languages({'LANG': 'pt_BR.UTF-8'}), ['pt_BR', 'pt'])
        self.assertEqual(scan.languages({'LANGUAGE': 'uk:de', 'LANG': 'en_US.UTF-8'}),
                         ['uk', 'de', 'en_US', 'en'])
        self.assertEqual(scan.languages({'LANG': 'C.UTF-8'}), [])


class HistoryTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='battery-watch-test-')
        self.addCleanup(shutil.rmtree, self.dir)
        self.folder, self.settings = f'{self.dir}/history', f'{self.dir}/settings.json'
        self.status = {'on_battery': True, 'percent': 70, 'system_w': 11,
                       'minute': {'system_w': 12.5, 'peak_w': 31, 'core_w': None}}
        self.rows = [{'key': 'app:a', 'name': 'A', 'watts': 2.0, 'cpu': 9, 'gpu': 0, 'units': []},
                     {'key': 'system', 'name': 'System', 'watts': 0.01, 'cpu': 0.1, 'gpu': 0}]
        self.seen = []
        self.rec = record.Recorder(self, lambda: self.status, self.folder, self.settings)

    def sample(self, status):
        """Stands in for the scanner."""
        self.seen.append(status)
        return self.rows

    def lines(self):
        out = []
        for path in record.history_files(self.folder):
            with open(path) as f:
                out += [json.loads(line) for line in f]
        return out

    def test_one_line_a_minute(self):
        for i in range(3):
            self.assertTrue(self.rec.step(NOON + 60 * i, 60 * i))
        lines = self.lines()
        self.assertEqual([(r['t'] - int(NOON), r['s']) for r in lines], [(60, 60), (120, 60)])
        self.assertEqual((lines[0]['watts'], lines[0]['peak']), (12.5, 31))
        self.assertEqual(lines[0]['apps'],
                         [{'key': 'app:a', 'name': 'A', 'watts': 2.0, 'cpu': 9, 'gpu': 0}])
        self.assertEqual(self.seen[0]['system_w'], 12.5)

    def test_sleep_and_short_readings_are_left_out(self):
        self.rec.step(NOON, 0)
        self.rec.step(NOON + 7200, 60)      # two hours asleep
        self.rec.step(NOON + 7205, 65)      # five seconds later
        self.assertEqual(self.lines(), [])
        self.rec.step(NOON + 7265, 125)
        self.assertEqual(len(self.lines()), 1)

    def test_old_files_are_deleted(self):
        os.makedirs(self.folder)
        def put(name, hours):
            with open(f'{self.folder}/{name}', 'w') as f:
                f.write('')
            os.utime(f'{self.folder}/{name}', (NOON - hours * 3600,) * 2)
        put('2026-12-01_10.jsonl', 25)
        put('2026-12-01_14.jsonl', 22)
        put('notes.txt', 999)
        self.rec.step(NOON, 0)
        self.assertEqual(sorted(os.listdir(self.folder)), ['2026-12-01_14.jsonl', 'notes.txt'])
        put('2026-11-30_14.jsonl', 46)
        with open(self.settings, 'w') as f:
            f.write('{"keep_days": 2}')
        self.rec.step(NOON + 60, 60)
        self.assertIn('2026-11-30_14.jsonl', os.listdir(self.folder))

    def test_automatic_deletion_over_weeks(self):
        """Every record lives for the chosen number of days and at most an hour more."""
        for days in (1, 3, 30):
            shutil.rmtree(self.folder, ignore_errors=True)
            with open(self.settings, 'w') as f:
                json.dump({'keep_days': days}, f)
            rec = record.Recorder(self, lambda: self.status, self.folder, self.settings)
            written = []
            for i in range((days + 12) * 24 * 6):           # a step every 10 minutes
                wall = NOON + i * 600
                hour = i // 6
                if hour % 24 < 8 or 24 * 4 <= hour < 24 * 7:
                    continue        # switched off every night and for three days in a row
                rec.step(wall, i * 600)
                if os.path.exists(f'{self.folder}/{rec.file}'):
                    os.utime(f'{self.folder}/{rec.file}', (wall, wall))
                written.append(int(wall))
                if i % 30 == 5:         # the last step before the next deletion
                    kept = [r['t'] for r in self.lines()]
                    self.assertGreaterEqual(min(kept, default=wall), wall - days * 86400 - 3600)
                    fresh = [w for w in written if w > wall - days * 86400]
                    # The first reading after a start has nothing to compare with.
                    self.assertLessEqual(set(fresh) - set(kept), {written[0]})
            self.assertGreater(written[-1] - written[0], days * 86400)

    def test_recording_can_be_turned_off(self):
        with open(self.settings, 'w') as f:
            f.write('{"record": false}')
        self.assertFalse(self.rec.step(NOON, 0))
        self.assertEqual(self.seen, [])

    def test_damaged_settings_give_defaults(self):
        for text in ('', '[]', '{"keep_days": "x"}', '{"keep_days": null}'):
            with open(self.settings, 'w') as f:
                f.write(text)
            self.assertEqual(record.read_settings(self.settings), record.DEFAULTS)
        with open(self.settings, 'w') as f:
            f.write('{"keep_days": 500}')
        self.assertEqual(record.read_settings(self.settings)['keep_days'], 30)

    def test_service_publishes_the_last_minute(self):
        fs = FakeSys()
        mon = powerd.Monitor(fs.root)
        for watts in [10] * 11 + [40]:
            fs.battery('Discharging', watts, 0)
            fs.now += 5
            st = mon.tick(fs.now, NOON)
        self.assertEqual(st['minute']['peak_w'], 40)
        self.assertEqual(st['minute']['system_w'], 12.5)


class EnableTest(unittest.TestCase):
    """battery-watch-enable with stand-ins for gnome-extensions and gsettings."""

    def run_enable(self, enabled, shell_knows=False):
        home = tempfile.mkdtemp(prefix='battery-watch-test-')
        self.addCleanup(shutil.rmtree, home)
        stubs = {'gnome-extensions': f'exit {0 if shell_knows else 2}',
                 'gsettings': f'[ "$1" = set ] && echo "$4" > "{home}/list" || cat "{home}/list"'}
        for name, body in stubs.items():
            with open(f'{home}/{name}', 'w') as f:
                f.write(f'#!/bin/sh\n{body}\n')
            os.chmod(f'{home}/{name}', 0o755)
        with open(f'{home}/list', 'w') as f:
            f.write(f'{enabled}\n')
        env = {'HOME': home, 'PATH': f'{home}:/usr/bin:/bin'}
        lists = []
        for _ in range(2):      # the second run must change nothing
            subprocess.run([f'{HELPERS}/battery-watch-enable'], env=env, check=True)
            with open(f'{home}/list') as f:
                lists.append(f.read().strip())
        self.assertEqual(lists[0], lists[1])
        self.assertTrue(os.path.exists(f'{home}/.config/battery-watch/enabled-once'))
        return lists[0]

    def test_new_extension_joins_the_list(self):
        uuid = 'battery-watch@battery-watch'
        self.assertEqual(self.run_enable('@as []'), f"['{uuid}']")
        self.assertEqual(self.run_enable("['a@b', 'c@d']"), f"['a@b', 'c@d', '{uuid}']")
        self.assertEqual(self.run_enable(f"['{uuid}', 'a@b']"), f"['{uuid}', 'a@b']")

    def test_known_extension_is_enabled_by_the_shell(self):
        self.assertEqual(self.run_enable("['a@b']", shell_knows=True), "['a@b']")


if __name__ == '__main__':
    unittest.main()
