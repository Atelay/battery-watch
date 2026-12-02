import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Format from './format.js';

const STATUS_PATH = '/run/battery-watch/status.json';
const SCAN_PATH = '/usr/lib/battery-watch/battery-watch-scan';
const REFRESH_SECONDS = 5;
const STALE_SECONDS = 30;
const MAX_ROWS = 6;
const CONFIRM_SECONDS = 4;
const SAVER_BRIGHTNESS = 30;

const ProfilesProxy = Gio.DBusProxy.makeProxyWrapper(`
<node><interface name="net.hadess.PowerProfiles">
  <property name="ActiveProfile" type="s" access="readwrite"/>
</interface></node>`);

const BrightnessProxy = Gio.DBusProxy.makeProxyWrapper(`
<node><interface name="org.gnome.SettingsDaemon.Power.Screen">
  <property name="Brightness" type="i" access="readwrite"/>
</interface></node>`);

function verticalBox(params) {
    const box = new St.BoxLayout(params);
    box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
    return box;
}

// reactive: false сделал бы текст бледным, поэтому отключаем только нажатие.
const STATIC = {activate: false, hover: false, can_focus: false};

function staticItem() {
    return new PopupMenu.PopupBaseMenuItem(STATIC);
}

function makeButton(label) {
    return new St.Button({
        label, style_class: 'button bw-button', can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

const AppRow = GObject.registerClass(
class BatteryWatchAppRow extends PopupMenu.PopupBaseMenuItem {
    _init(onAction) {
        super._init(STATIC);
        this.group = null;
        this._icon = new St.Icon({icon_size: 28, y_align: Clutter.ActorAlign.CENTER});
        const box = verticalBox({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._name = new St.Label({style_class: 'bw-name'});
        this._details = new St.Label();
        box.add_child(this._name);
        box.add_child(this._details);
        this._button = makeButton('');
        this._button.connect('clicked', () => onAction(this.group));
        this.add_child(this._icon);
        this.add_child(box);
        this.add_child(this._button);
    }

    update(group, status, action, confirming) {
        this.group = group;
        this._name.text = group.name;
        this._details.text = Format.groupDetails(group, status);
        this._details.style_class = `bw-details ${Format.level(group).style}`;
        this._icon.gicon = iconFor(group);
        this._button.visible = action !== null;
        this._button.label = confirming ? 'Точно?' : action ?? '';
        if (confirming)
            this._button.add_style_class_name('bw-confirm');
        else
            this._button.remove_style_class_name('bw-confirm');
    }
});

function iconFor(group) {
    if (group.icon?.startsWith('/'))
        return Gio.FileIcon.new(Gio.File.new_for_path(group.icon));
    const fallback = {
        app: 'application-x-executable-symbolic',
        docker: 'package-x-generic-symbolic',
        desktop: 'video-display-symbolic',
    }[group.kind] ?? 'emblem-system-symbolic';
    return Gio.ThemedIcon.new_from_names(group.icon ? [group.icon, fallback] : [fallback]);
}

const Indicator = GObject.registerClass(
class BatteryWatchIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Battery Watch');
        this._cancellable = new Gio.Cancellable();
        this._status = null;
        this._groups = [];
        this._confirmKey = null;
        this._confirmId = 0;
        this._scan = null;

        const box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this._icon = new St.Icon({style_class: 'system-status-icon'});
        this._label = new St.Label({
            style_class: 'bw-panel-label', text: '…',
            y_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        this._buildMenu();
        this._connectServices();
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._startScan();
            else
                this._stopScan();
        });

        this._refresh();
        this._timerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT_IDLE, REFRESH_SECONDS, () => {
                this._refresh();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _buildMenu() {
        this.menu.box.add_style_class_name('bw-menu');

        const header = staticItem();
        const box = verticalBox({x_expand: true});
        this._title = new St.Label({style_class: 'bw-title'});
        this._lines = new St.Label({style_class: 'bw-line'});
        box.add_child(this._title);
        box.add_child(this._lines);
        header.add_child(box);
        this.menu.addMenuItem(header);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Что расходует больше всего'));
        this._placeholder = staticItem();
        this._placeholderLabel = new St.Label({text: 'Измеряю…'});
        this._placeholder.add_child(this._placeholderLabel);
        this.menu.addMenuItem(this._placeholder);
        this._list = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._list);
        this._rows = [];
        for (let i = 0; i < MAX_ROWS; i++) {
            const row = new AppRow(group => this._onAction(group));
            row.visible = false;
            this._rows.push(row);
            this._list.addMenuItem(row);
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem('Как сэкономить'));
        this._saver = new PopupMenu.PopupSwitchMenuItem('Режим энергосбережения', false);
        this._saver.connect('toggled', (_item, on) => {
            if (this._profiles)
                this._profiles.ActiveProfile = on ? 'power-saver' : 'balanced';
        });
        // Меню не должно закрываться от переключателя.
        this._saver.activate = () => this._saver.toggle();
        this.menu.addMenuItem(this._saver);

        this._dim = staticItem();
        this._dimLabel = new St.Label({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const dimButton = makeButton(`Убавить до ${SAVER_BRIGHTNESS}%`);
        dimButton.connect('clicked', () => {
            if (this._brightness)
                this._brightness.Brightness = SAVER_BRIGHTNESS;
        });
        this._dim.add_child(this._dimLabel);
        this._dim.add_child(dimButton);
        this.menu.addMenuItem(this._dim);

        this._tip = staticItem();
        this._tipLabel = new St.Label({style_class: 'bw-line'});
        this._tip.add_child(this._tipLabel);
        this.menu.addMenuItem(this._tip);

        this._days = new PopupMenu.PopupSubMenuMenuItem('Расход по дням');
        this.menu.addMenuItem(this._days);
        this._daysText = '';
    }

    _connectServices() {
        const ready = name => (proxy, error) => {
            if (this._cancellable.is_cancelled())
                return;
            if (error) {
                console.warn(`Battery Watch: ${name}: ${error.message}`);
                return;
            }
            this[name] = proxy;
            this[`${name}Id`] = proxy.connect('g-properties-changed', () => this._updateTips());
            this._updateTips();
        };
        new ProfilesProxy(Gio.DBus.system, 'net.hadess.PowerProfiles',
            '/net/hadess/PowerProfiles', ready('_profiles'), this._cancellable);
        new BrightnessProxy(Gio.DBus.session, 'org.gnome.SettingsDaemon.Power',
            '/org/gnome/SettingsDaemon/Power', ready('_brightness'), this._cancellable);
        this._updateTips();
    }

    _refresh() {
        const file = Gio.File.new_for_path(STATUS_PATH);
        file.load_contents_async(this._cancellable, (_file, result) => {
            let status = null;
            try {
                const [, bytes] = file.load_contents_finish(result);
                status = JSON.parse(new TextDecoder().decode(bytes));
                if (Date.now() / 1000 - status.time > STALE_SECONDS)
                    status = null;
            } catch (e) {
                if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    return;
            }
            this._status = status;
            this._update();
        });
    }

    _update() {
        const st = this._status;
        this._label.text = Format.panelText(st);
        this._icon.icon_name = this._iconName(st);
        if (!this.menu.isOpen)
            return;
        const {title, lines} = Format.summary(st);
        this._title.text = title;
        this._lines.text = lines.join('\n');
        this._updateTips();
        this._updateDays();
    }

    _iconName(st) {
        if (!st || !st.on_battery || st.percent === null)
            return 'ac-adapter-symbolic';
        return `battery-level-${Math.floor(st.percent / 10) * 10}-symbolic`;
    }

    _updateTips() {
        const profile = this._profiles?.ActiveProfile ?? null;
        this._saver.visible = profile !== null;
        this._saver.setToggleState(profile === 'power-saver');

        const bright = this._brightness?.Brightness ?? -1;
        this._dim.visible = bright > SAVER_BRIGHTNESS;
        this._dimLabel.text = `Яркость экрана ${bright}%`;

        const st = this._status;
        const usual = Format.usualWatts(st);
        const above = st?.on_battery && usual && st.average_w > usual * 1.3;
        this._tip.visible = Boolean(above);
        if (above)
            this._tipLabel.text = `Расход выше обычного: обычно ${Format.watts(usual)}`;
    }

    _updateDays() {
        const days = this._status?.days ?? [];
        const text = days.map(d => Format.dayLine(d)).reverse().join('\n');
        if (text === this._daysText)
            return;
        this._daysText = text;
        this._days.menu.removeAll();
        for (const line of text.split('\n')) {
            const item = staticItem();
            item.add_child(new St.Label({text: line, style_class: 'bw-line'}));
            this._days.menu.addMenuItem(item);
        }
        const health = this._status?.health;
        if (health) {
            const item = staticItem();
            item.add_child(new St.Label({
                text: `Ёмкость батареи: ${health}% от новой`, style_class: 'bw-line',
            }));
            this._days.menu.addMenuItem(item);
        }
    }

    // Список программ считает отдельный процесс, и только при открытом меню.
    _startScan() {
        this._stopScan();
        this._update();
        this._refresh();
        this._groups = [];
        this._showGroups('Измеряю…');
        try {
            const proc = Gio.Subprocess.new([SCAN_PATH], Gio.SubprocessFlags.STDOUT_PIPE);
            const stream = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()});
            this._scan = {proc, stream, cancellable: new Gio.Cancellable()};
            this._readScan(this._scan);
        } catch (e) {
            console.warn(`Battery Watch: ${e.message}`);
            this._showGroups('Не удалось получить список программ');
        }
    }

    _readScan(scan) {
        scan.stream.read_line_async(GLib.PRIORITY_DEFAULT, scan.cancellable, (stream, result) => {
            let groups;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (scan !== this._scan)
                    return;
                if (line === null) {
                    this._showGroups('Не удалось получить список программ');
                    return;
                }
                groups = JSON.parse(line).groups;
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`Battery Watch: ${e.message}`);
                return;
            }
            this._setGroups(groups);
            this._readScan(scan);
        });
    }

    _stopScan() {
        this._clearConfirm();
        if (!this._scan)
            return;
        const scan = this._scan;
        this._scan = null;
        scan.cancellable.cancel();
        scan.proc.force_exit();
    }

    _setGroups(groups) {
        const top = groups.slice(0, MAX_ROWS);
        // Пока курсор над списком, строки не меняются местами, чтобы не промахнуться.
        if (this._list.actor.get_children().some(c => c.visible && this._isUnderPointer(c))) {
            const fresh = new Map(groups.map(g => [g.key, g]));
            const kept = this._groups.map(g => fresh.get(g.key)).filter(g => g);
            if (kept.length === this._groups.length && kept.length > 0) {
                this._groups = kept;
                this._showGroups();
                return;
            }
        }
        this._groups = top;
        this._showGroups();
    }

    _isUnderPointer(actor) {
        const [x, y] = global.get_pointer();
        const [ax, ay] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return x >= ax && x < ax + w && y >= ay && y < ay + h;
    }

    _showGroups(message = null) {
        this._placeholder.visible = this._groups.length === 0;
        if (message)
            this._placeholderLabel.text = message;
        this._rows.forEach((row, i) => {
            const group = this._groups[i];
            row.visible = Boolean(group);
            if (group) {
                row.update(group, this._status, this._actionLabel(group),
                    this._confirmKey === group.key);
            }
        });
    }

    _windowedApps(group) {
        const pids = new Set(group.pids);
        const id = `${group.key.replace(/^app:/, '')}.desktop`;
        return Shell.AppSystem.get_default().get_running().filter(app =>
            app.get_n_windows() > 0 &&
            (app.get_id() === id || app.get_pids().some(pid => pids.has(pid))));
    }

    _actionLabel(group) {
        if (group.kind === 'docker')
            return group.containers.length > 0 ? 'Остановить' : null;
        if (group.kind !== 'app')
            return null;
        if (this._windowedApps(group).length > 0)
            return 'Закрыть';
        return this._stoppableUnits(group).length > 0 ? 'Завершить' : null;
    }

    // Терминал без окон не завершаем: в нём могут идти чужие задачи.
    _stoppableUnits(group) {
        return group.units.filter(u => /^(app-|snap\.).*\.scope$/.test(u));
    }

    _onAction(group) {
        if (!group)
            return;
        if (this._confirmKey !== group.key) {
            this._clearConfirm();
            this._confirmKey = group.key;
            this._confirmId = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, CONFIRM_SECONDS, () => {
                    this._confirmId = 0;
                    this._confirmKey = null;
                    this._showGroups();
                    return GLib.SOURCE_REMOVE;
                });
            this._showGroups();
            return;
        }
        this._clearConfirm();
        this._showGroups();
        if (group.kind === 'docker') {
            const names = group.containers;
            this._run(['docker', 'stop', ...names],
                'Контейнеры Docker остановлены',
                `Запустить снова: docker start ${names.join(' ')}`);
            return;
        }
        const apps = this._windowedApps(group);
        if (apps.length > 0) {
            // Обычное закрытие окон: программа сама спросит о несохранённом.
            apps.forEach(app => app.request_quit());
            return;
        }
        const units = this._stoppableUnits(group);
        if (units.length > 0) {
            this._run(['systemctl', '--user', 'kill', '--signal=SIGTERM', '--', ...units],
                `${group.name}: программа завершена`, '');
        }
    }

    _clearConfirm() {
        this._confirmKey = null;
        if (this._confirmId) {
            GLib.source_remove(this._confirmId);
            this._confirmId = 0;
        }
    }

    _run(argv, doneTitle, doneText) {
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
            proc.communicate_utf8_async(null, null, (_proc, result) => {
                try {
                    const [, , stderr] = proc.communicate_utf8_finish(result);
                    if (proc.get_successful())
                        Main.notify(doneTitle, doneText);
                    else
                        Main.notify('Не получилось', stderr.trim());
                } catch (e) {
                    Main.notify('Не получилось', e.message);
                }
            });
        } catch (e) {
            Main.notify('Не получилось', e.message);
        }
    }

    destroy() {
        this._cancellable.cancel();
        this._stopScan();
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        for (const name of ['_profiles', '_brightness']) {
            if (this[name])
                this[name].disconnect(this[`${name}Id`]);
            this[name] = null;
        }
        super.destroy();
    }
});

export default class BatteryWatchExtension extends Extension {
    enable() {
        this._indicator = new Indicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
