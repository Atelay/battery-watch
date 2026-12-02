// The energy history window. A separate GTK program, started from the menu:
//   gjs -m history.js

import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import Gettext from 'gettext';
import system from 'system';

import * as Format from './format.js';
import * as Data from './historyData.js';
import {_, fill, formatDate, formatNumber, setTranslator} from './i18n.js';

const APP_ID = 'io.github.atelay.BatteryWatch';
const DOMAIN = 'battery-watch';
const FOLDER = GLib.build_filenamev([GLib.get_user_state_dir(), DOMAIN, 'history']);
const SETTINGS = GLib.build_filenamev([GLib.get_user_config_dir(), DOMAIN, 'settings.json']);
const HOUR = 3600;
const SHORTEST = 10 * 60;
const MARGIN = {left: 52, right: 16, top: 16, bottom: 34};

const COLORS = {
    light: {total: '#257de0', app: '#f47230', battery: '#00b894'},
    dark: {total: '#338ced', app: '#e76624', battery: '#00a888'},
};

function loadText(path) {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return new TextDecoder().decode(bytes);
    } catch {
        return '';
    }
}

// Reads the hourly files and reads again only those that change.
class Store {
    constructor() {
        this.files = new Map();
        this.records = [];
        this.bytes = 0;
    }

    refresh() {
        const seen = new Map();
        let changed = false;
        this.bytes = 0;
        try {
            const list = Gio.File.new_for_path(FOLDER).enumerate_children(
                'standard::name,standard::size,time::modified', Gio.FileQueryInfoFlags.NONE, null);
            for (let info = list.next_file(null); info; info = list.next_file(null)) {
                const name = info.get_name();
                if (!name.endsWith('.jsonl'))
                    continue;
                this.bytes += info.get_size();
                const stamp = `${info.get_size()} ${info.get_modification_date_time().to_unix()}`;
                let file = this.files.get(name);
                if (file?.stamp !== stamp) {
                    file = {stamp, records: Data.parse(loadText(`${FOLDER}/${name}`))};
                    changed = true;
                }
                seen.set(name, file);
            }
        } catch {
            // The folder appears together with the first record.
        }
        changed ||= seen.size !== this.files.size;
        this.files = seen;
        if (changed) {
            this.records = [...seen.values()].flatMap(f => f.records).sort((a, b) => a.t - b.t);
        }
        return changed;
    }
}

function loadSettings() {
    let data = {};
    try {
        data = JSON.parse(loadText(SETTINGS)) ?? {};
    } catch {
        // Defaults are used until the first change.
    }
    const days = Math.round(Number(data.keep_days ?? 1));
    return {
        ...data,
        record: data.record !== false,
        keep_days: Math.min(30, Math.max(1, days || 1)),
    };
}

function saveSettings(settings) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(SETTINGS), 0o700);
    GLib.file_set_contents(SETTINGS, `${JSON.stringify(settings)}\n`);
}

// The recorder also deletes old records, so it is started even when recording
// is off. It exits on its own when there is nothing left to do.
function startRecorder() {
    try {
        Gio.DBus.session.call('org.freedesktop.systemd1', '/org/freedesktop/systemd1',
            'org.freedesktop.systemd1.Manager', 'StartUnit',
            new GLib.Variant('(ss)', ['battery-watch-history.service', 'replace']),
            null, Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
                try {
                    bus.call_finish(result);
                } catch (e) {
                    console.warn(`Battery Watch: ${e.message}`);
                }
            });
    } catch (e) {
        console.warn(`Battery Watch: ${e.message}`);
    }
}

function clock(seconds, withDay = false) {
    const options = {hour: 'numeric', minute: '2-digit'};
    if (withDay)
        Object.assign(options, {day: 'numeric', month: 'short'});
    return formatDate(new Date(seconds * 1000), options);
}

function wattHours(value) {
    return fill(_('{n} Wh'), {n: formatNumber(value, value < 9.95 ? 1 : 0)});
}

const Chart = GObject.registerClass({
    Signals: {'picked': {}, 'moved': {}},
}, class BatteryWatchChart extends Gtk.DrawingArea {
    _init() {
        super._init({hexpand: true, content_height: 300, focusable: true});
        this.records = [];
        this.from = 0;
        this.to = 1;
        this.first = 0;
        this.last = 1;
        this.appKey = null;
        this.appName = '';
        this.selected = null;
        this.hover = null;
        this.set_draw_func((_area, cr, width, height) => {
            this._draw(cr, width, height);
            cr.$dispose();
        });
        this._connectPointer();
        this._connectKeys();
    }

    // Pointer events stop before the window is destroyed.
    release() {
        const list = this.observe_controllers();
        const controllers = Array.from({length: list.get_n_items()}, (_v, i) => list.get_item(i));
        controllers.forEach(c => this.remove_controller(c));
    }

    _timeAt(x) {
        const width = this.get_width() - MARGIN.left - MARGIN.right;
        return this.from + (x - MARGIN.left) / Math.max(1, width) * (this.to - this.from);
    }

    _recordAt(x) {
        const time = this._timeAt(x);
        const found = Data.nearest(Data.between(this.records, this.from, this.to), time);
        const near = Math.max(120, (this.to - this.from) / 60);
        return found && Math.abs(Data.middle(found) - time) < near ? found : null;
    }

    _connectPointer() {
        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_c, x) => {
            this._pointerX = x;
            this.hover = this._recordAt(x);
            this.queue_draw();
        });
        motion.connect('leave', () => {
            this.hover = null;
            this.queue_draw();
        });
        this.add_controller(motion);

        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', () => {
            this.grab_focus();
            this._dragStart = [this.from, this.to];
            this._dragged = false;
        });
        drag.connect('drag-update', (_g, dx) => {
            if (Math.abs(dx) < 5 && !this._dragged)
                return;
            this._dragged = true;
            const [from, to] = this._dragStart;
            const width = this.get_width() - MARGIN.left - MARGIN.right;
            const shift = -dx / Math.max(1, width) * (to - from);
            this.show(from + shift, to + shift);
            this.emit('moved');
        });
        drag.connect('drag-end', gesture => {
            if (this._dragged)
                return;
            const [, x] = gesture.get_start_point();
            this.pick(this._recordAt(x));
        });
        this.add_controller(drag);

        const scroll = new Gtk.EventControllerScroll({
            flags: Gtk.EventControllerScrollFlags.VERTICAL,
        });
        scroll.connect('scroll', (_c, _dx, dy) => {
            const at = this._timeAt(this._pointerX ?? this.get_width() / 2);
            const zoom = 1.2 ** dy;
            this.show(at - (at - this.from) * zoom, at + (this.to - at) * zoom);
            this.emit('moved');
            return true;
        });
        this.add_controller(scroll);
    }

    _connectKeys() {
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, key) => {
            const step = {[Gdk.KEY_Left]: -1, [Gdk.KEY_Right]: 1}[key];
            if (key === Gdk.KEY_Escape && this.selected) {
                this.pick(null);
                return true;
            }
            if (!step || this.records.length === 0)
                return false;
            const now = this.selected
                ? this.records.findIndex(r => r.t === this.selected.t) : this.records.length;
            const next = this.records[Math.min(this.records.length - 1, Math.max(0, now + step))];
            this.pick(next);
            const t = Data.middle(next);
            if (t < this.from || t > this.to) {
                const half = (this.to - this.from) / 2;
                this.show(t - half, t + half);
                this.emit('moved');
            }
            return true;
        });
        this.add_controller(keys);
    }

    show(from, to) {
        [this.from, this.to] = Data.clampRange(from, to, this.first, this.last, SHORTEST);
        this.queue_draw();
    }

    pick(record) {
        this.selected = record;
        this.queue_draw();
        this.emit('picked');
    }

    _text(cr, text, x, y, {align = 0, bold = false, alpha = 0.7, size = 9} = {}) {
        const layout = this.create_pango_layout(text);
        const font = this.get_pango_context().get_font_description().copy();
        font.set_size(size * Pango.SCALE);
        font.set_weight(bold ? Pango.Weight.BOLD : Pango.Weight.NORMAL);
        layout.set_font_description(font);
        const [w, h] = layout.get_pixel_size();
        this._ink(cr, alpha);
        cr.moveTo(x - w * align, y - h / 2);
        PangoCairo.show_layout(cr, layout);
        return [w, h];
    }

    _measure(text, size, bold) {
        const layout = this.create_pango_layout(text);
        const font = this.get_pango_context().get_font_description().copy();
        font.set_size(size * Pango.SCALE);
        font.set_weight(bold ? Pango.Weight.BOLD : Pango.Weight.NORMAL);
        layout.set_font_description(font);
        return layout.get_pixel_size()[0];
    }

    _ink(cr, alpha) {
        const c = this.get_color();
        cr.setSourceRGBA(c.red, c.green, c.blue, alpha);
    }

    _color(cr, hex, alpha = 1) {
        const c = new Gdk.RGBA();
        c.parse(hex);
        cr.setSourceRGBA(c.red, c.green, c.blue, alpha);
    }

    _draw(cr, width, height) {
        const dark = Adw.StyleManager.get_default().dark;
        const colors = dark ? COLORS.dark : COLORS.light;
        const surface = dark ? '#242424' : '#fafafa';
        const left = MARGIN.left;
        const right = width - MARGIN.right;
        const top = MARGIN.top;
        const bottom = height - MARGIN.bottom;
        // Half a point on each side keeps lines whole at the edges.
        const visible = Data.between(this.records, this.from - 120, this.to + 120);
        const points = Data.points(visible, this.from, this.to, (right - left) / 1.5, this.appKey);
        const scale = Data.scale(Math.max(1, ...points.map(p => p.peak)) * 1.02);
        const x = t => left + (t - this.from) / (this.to - this.from) * (right - left);
        const y = w => bottom - w / scale.top * (bottom - top);

        cr.setLineWidth(1);
        for (let w = 0; w <= scale.top; w += scale.step) {
            const line = Math.round(y(w)) + 0.5;
            this._ink(cr, w === 0 ? 0.3 : 0.1);
            cr.moveTo(left, line);
            cr.lineTo(right, line);
            cr.stroke();
            this._text(cr, w === scale.top ? Format.watts(w).replace(/[.,]0/, '') : `${w}`,
                left - 8, line, {align: 1});
        }
        const {step, ticks} = Data.timeTicks(this.from, this.to, Math.max(2, (right - left) / 90));
        for (const t of ticks) {
            const midnight = new Date(t * 1000).getHours() === 0 && step >= 900;
            const label = midnight || step >= 86400
                ? formatDate(new Date(t * 1000), {day: 'numeric', month: 'short'})
                : clock(t);
            this._ink(cr, 0.3);
            cr.moveTo(Math.round(x(t)) + 0.5, bottom);
            cr.lineTo(Math.round(x(t)) + 0.5, bottom + 4);
            cr.stroke();
            this._text(cr, label, x(t), bottom + 20, {align: 0.5, bold: midnight});
        }

        cr.save();
        cr.rectangle(left, 0, right - left, height);
        cr.clip();
        this._color(cr, colors.battery);
        for (const [from, to] of Data.batteryPeriods(visible)) {
            cr.rectangle(x(from), bottom + 5, x(to) - x(from), 4);
            cr.fill();
        }
        this._area(cr, points, p => p.watts, x, y, colors.total, 0.12);
        if (this.appKey)
            this._area(cr, points, p => p.app, x, y, colors.app, 0.35);
        this._line(cr, points, p => p.peak, x, y, colors.total, 0.6, 1);
        this._line(cr, points, p => p.watts, x, y, colors.total, 1, 2);
        if (this.appKey)
            this._line(cr, points, p => p.app, x, y, colors.app, 1, 2);
        cr.restore();

        for (const [record, alpha] of [[this.selected, 0.6], [this.hover, 0.35]]) {
            if (!record || (record.watts ?? null) === null)
                continue;
            const t = Data.middle(record);
            if (t < this.from || t > this.to)
                continue;
            this._ink(cr, alpha);
            cr.setLineWidth(1);
            cr.moveTo(Math.round(x(t)) + 0.5, top);
            cr.lineTo(Math.round(x(t)) + 0.5, bottom);
            cr.stroke();
            this._dot(cr, x(t), y(record.watts), colors.total, surface);
            if (this.appKey)
                this._dot(cr, x(t), y(Data.appWatts(record, this.appKey)), colors.app, surface);
        }
        if (this.hover)
            this._tooltip(cr, x(Data.middle(this.hover)), width, dark);
    }

    _runs(points) {
        const runs = [];
        for (const p of points) {
            if (p.gap)
                runs.push([]);
            runs[runs.length - 1].push(p);
        }
        return runs;
    }

    _line(cr, points, value, x, y, color, alpha, width) {
        this._color(cr, color, alpha);
        cr.setLineWidth(width);
        cr.setLineJoin(1);
        cr.setLineCap(1);
        for (const run of this._runs(points)) {
            cr.moveTo(x(run[0].t), y(value(run[0])));
            for (const p of run)
                cr.lineTo(x(p.t), y(value(p)));
            cr.stroke();
        }
    }

    _area(cr, points, value, x, y, color, alpha) {
        this._color(cr, color, alpha);
        for (const run of this._runs(points)) {
            cr.moveTo(x(run[0].t), y(0));
            for (const p of run)
                cr.lineTo(x(p.t), y(value(p)));
            cr.lineTo(x(run[run.length - 1].t), y(0));
            cr.fill();
        }
    }

    _dot(cr, x, y, color, surface) {
        this._color(cr, surface);
        cr.arc(x, y, 6, 0, 2 * Math.PI);
        cr.fill();
        this._color(cr, color);
        cr.arc(x, y, 4, 0, 2 * Math.PI);
        cr.fill();
    }

    _tooltip(cr, x, width, dark) {
        const r = this.hover;
        const lines = [[`${clock(r.t)}   ${Format.watts(r.watts)}`, true]];
        if ((r.peak ?? 0) >= (r.watts ?? 0) + 1)
            lines.push([fill(_('peak {power}'), {power: Format.watts(r.peak)}), false]);
        const apps = r.apps.slice(0, 3);
        if (this.appKey && !apps.some(a => a.key === this.appKey)) {
            const chosen = r.apps.find(a => a.key === this.appKey);
            if (chosen)
                apps.push(chosen);
        }
        for (const a of apps) {
            const name = appName({...a, kind: a.key.split(':')[0]});
            lines.push([a.watts === null ? name : `${Format.watts(a.watts)}   ${name}`, false]);
        }
        const w = Math.max(...lines.map(([text, bold]) => this._measure(text, 10, bold))) + 24;
        const h = lines.length * 20 + 14;
        const left = x + 14 + w > width ? x - 14 - w : x + 14;
        const top = MARGIN.top + 4;
        cr.newPath();
        for (const [cx, cy, a] of [[left + w - 8, top + 8, -1], [left + w - 8, top + h - 8, 0],
            [left + 8, top + h - 8, 1], [left + 8, top + 8, 2]])
            cr.arc(cx, cy, 8, a * Math.PI / 2, (a + 1) * Math.PI / 2);
        cr.closePath();
        this._color(cr, dark ? '#383838' : '#ffffff', 0.96);
        cr.fillPreserve();
        this._ink(cr, 0.15);
        cr.setLineWidth(1);
        cr.stroke();
        lines.forEach(([text, bold], i) => {
            this._text(cr, text, left + 12, top + 17 + i * 20,
                {bold, size: 10, alpha: bold ? 1 : 0.8});
        });
    }
});

let installedApps = null;

function appInfo(key) {
    if (!key.startsWith('app:'))
        return null;
    installedApps ??= new Map(Gio.AppInfo.get_all().map(a => [a.get_id(), a]));
    return installedApps.get(`${key.slice(4)}.desktop`) ?? null;
}

function appName(group) {
    return appInfo(group.key)?.get_display_name() ??
        Format.groupName({...group, count: group.count ?? 0});
}

function appIcon(group) {
    const icon = appInfo(group.key)?.get_icon();
    if (icon)
        return icon;
    return Gio.ThemedIcon.new({
        app: 'application-x-executable-symbolic',
        docker: 'package-x-generic-symbolic',
        desktop: 'video-display-symbolic',
        rest: 'display-brightness-symbolic',
    }[group.kind] ?? 'emblem-system-symbolic');
}

const Swatch = GObject.registerClass(
class BatteryWatchSwatch extends Gtk.DrawingArea {
    _init(role, line) {
        super._init({content_width: 16, content_height: 12, valign: Gtk.Align.CENTER});
        this.set_draw_func((_area, cr, width, height) => {
            const colors = Adw.StyleManager.get_default().dark ? COLORS.dark : COLORS.light;
            const c = new Gdk.RGBA();
            c.parse(colors[role]);
            cr.setSourceRGBA(c.red, c.green, c.blue, line === 1 ? 0.6 : 1);
            cr.rectangle(0, (height - line) / 2, width, line);
            cr.fill();
            cr.$dispose();
        });
    }
});

const Window = GObject.registerClass(
class BatteryWatchHistoryWindow extends Adw.ApplicationWindow {
    _init(application) {
        super._init({
            application, title: _('Energy history'),
            default_width: 980, default_height: 760, width_request: 560, height_request: 480,
        });
        this._store = new Store();
        this._follow = true;
        this._span = 24 * HOUR;
        this._settings = loadSettings();
        this._build();
        this._refresh(true);
        startRecorder();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, 20, () => {
            this._refresh(false);
            return GLib.SOURCE_CONTINUE;
        });
        this.connect('close-request', () => {
            GLib.source_remove(this._timer);
            Adw.StyleManager.get_default().disconnect(this._darkId);
            this._chart.release();
            return false;
        });
        this._darkId = Adw.StyleManager.get_default().connect('notify::dark',
            () => this._chart.queue_draw());
    }

    _build() {
        const header = new Adw.HeaderBar();
        const ranges = new Gtk.Box({css_classes: ['linked']});
        this._ranges = [];
        for (const [label, span] of [
            [fill(_('{h} h'), {h: 1}), HOUR], [fill(_('{h} h'), {h: 6}), 6 * HOUR],
            [fill(_('{h} h'), {h: 24}), 24 * HOUR], [_('All'), Infinity],
        ]) {
            const button = new Gtk.ToggleButton({label, active: span === this._span});
            button.connect('clicked', () => this._showLast(span));
            this._ranges.push([button, span]);
            ranges.append(button);
        }
        header.pack_start(ranges);
        header.pack_end(this._settingsButton());

        this._summary = new Gtk.Label({xalign: 0, hexpand: true, wrap: true, css_classes: ['title-4']});
        this._spike = new Gtk.Button({valign: Gtk.Align.CENTER});
        this._spike.connect('clicked', () => this._showSpike());
        const summary = new Gtk.Box({spacing: 12, margin_start: 18, margin_end: 18, margin_top: 12});
        summary.append(this._summary);
        summary.append(this._spike);

        this._chart = new Chart();
        this._chart.connect('picked', () => this._update());
        this._chart.connect('moved', () => {
            this._follow = this._chart.to >= this._chart.last - 1;
            this._span = this._chart.to - this._chart.from;
            this._update();
        });

        const legend = new Gtk.Box({spacing: 18, margin_start: 18, margin_end: 18});
        const item = (role, line, text) => {
            const box = new Gtk.Box({spacing: 6});
            const label = new Gtk.Label({label: text, css_classes: ['caption']});
            box.append(new Swatch(role, line));
            box.append(label);
            legend.append(box);
            return [box, label];
        };
        item('total', 3, _('Average for the minute'));
        item('total', 1, _('Highest within the minute'));
        item('battery', 4, _('On battery'));
        [this._appLegend, this._appLegendLabel] = item('app', 3, '');
        this._appLegend.visible = false;

        this._title = new Gtk.Label({
            xalign: 0, hexpand: true, wrap: true, css_classes: ['heading'],
        });
        this._back = new Gtk.Button({label: _('Show the whole period'), visible: false});
        this._back.connect('clicked', () => this._chart.pick(null));
        const title = new Gtk.Box({spacing: 12, margin_top: 6});
        title.append(this._title);
        title.append(this._back);
        const hint = new Gtk.Label({
            label: _('Click the chart to see a minute, click an app to see it on the chart. Scroll to zoom, drag to move.'),
            xalign: 0, wrap: true, css_classes: ['caption', 'dim-label'],
        });
        this._list = new Gtk.ListBox({
            css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE,
            valign: Gtk.Align.START,
        });
        this._list.connect('row-activated', (_l, row) => this._toggleApp(row.group));
        const details = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 8,
            margin_start: 18, margin_end: 18, margin_bottom: 18,
        });
        details.append(title);
        details.append(hint);
        details.append(this._list);
        const scroller = new Gtk.ScrolledWindow({
            child: details, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER,
        });

        const page = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        for (const part of [summary, this._chart, legend, scroller])
            page.append(part);
        this._empty = new Adw.StatusPage({
            icon_name: 'document-open-recent-symbolic', title: _('No history yet'),
            description: _('The first minute appears here soon.'),
        });
        this._stack = new Gtk.Stack();
        this._stack.add_named(page, 'page');
        this._stack.add_named(this._empty, 'empty');
        const view = new Adw.ToolbarView({content: this._stack});
        view.add_top_bar(header);
        this.set_content(view);
    }

    _settingsButton() {
        const list = new Gtk.ListBox({
            css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE,
            width_request: 360, margin_top: 6, margin_bottom: 6, margin_start: 6, margin_end: 6,
        });
        const save = () => {
            this._settings = {
                ...this._settings, record: record.active, keep_days: Math.round(days.value),
            };
            saveSettings(this._settings);
            startRecorder();
        };
        const record = new Adw.SwitchRow({
            title: _('Record history'), active: this._settings.record,
        });
        const days = new Adw.SpinRow({
            title: _('Days to keep'), subtitle: _('Older records are deleted automatically'),
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 30, step_increment: 1, page_increment: 7,
                value: this._settings.keep_days,
            }),
        });
        record.connect('notify::active', save);
        days.connect('notify::value', save);
        this._folderRow = new Adw.ActionRow({title: _('Open the log folder'), activatable: true});
        this._folderRow.add_suffix(new Gtk.Image({icon_name: 'folder-open-symbolic'}));
        this._folderRow.connect('activated', () => {
            GLib.mkdir_with_parents(FOLDER, 0o700);
            new Gtk.FileLauncher({file: Gio.File.new_for_path(FOLDER)}).launch(this, null, null);
        });
        for (const row of [record, days, this._folderRow])
            list.append(row);
        return new Gtk.MenuButton({
            icon_name: 'emblem-system-symbolic', popover: new Gtk.Popover({child: list}),
        });
    }

    _refresh(force) {
        if (!this._store.refresh() && !force)
            return;
        const {records} = this._store;
        this._folderRow.subtitle = GLib.format_size(this._store.bytes);
        this._stack.visible_child_name = records.length ? 'page' : 'empty';
        if (!records.length)
            return;
        const chart = this._chart;
        chart.records = records;
        chart.last = records[records.length - 1].t;
        chart.first = Math.min(records[0].t - records[0].s, chart.last - HOUR);
        if (this._follow)
            this._showLast(this._span);
        else
            this._update();
    }

    _showLast(span) {
        this._follow = true;
        this._span = span;
        const chart = this._chart;
        chart.show(Math.max(chart.first, chart.last - span), chart.last);
        this._update();
    }

    _showSpike() {
        const t = Data.middle(this._highest);
        const half = Math.min(HOUR / 2, (this._chart.to - this._chart.from) / 2);
        this._chart.show(t - half, t + half);
        this._follow = false;
        this._span = this._chart.to - this._chart.from;
        this._chart.pick(this._highest);
    }

    _toggleApp(group) {
        if (group.kind === 'rest')
            return;
        const off = this._chart.appKey === group.key;
        this._chart.appKey = off ? null : group.key;
        this._appLegend.visible = !off;
        this._appLegendLabel.label = appName(group);
        this._chart.queue_draw();
        this._update();
    }

    _update() {
        const chart = this._chart;
        for (const [button, span] of this._ranges)
            button.active = this._follow && this._span === span;

        const visible = Data.between(chart.records, chart.from, chart.to);
        const sum = Data.totals(visible);
        this._highest = sum.highest;
        const days = chart.to - chart.from > 24 * HOUR + 60 ||
            new Date(chart.from * 1000).getDate() !== new Date(chart.to * 1000).getDate();
        this._summary.label = [
            fill(_('Average {power}'), {power: Format.watts(sum.average)}),
            fill(_('used {energy}'), {energy: wattHours(sum.wh)}),
        ].join(' · ');
        this._spike.visible = sum.highest !== null;
        if (sum.highest) {
            this._spike.label = fill(_('Highest: {power} · {time}'), {
                power: Format.watts(sum.highest.peak ?? sum.highest.watts),
                time: clock(sum.highest.t, days),
            });
        }

        const one = chart.selected;
        this._back.visible = one !== null;
        if (one) {
            const parts = [clock(one.t, days), Format.watts(one.watts)];
            if ((one.peak ?? 0) > (one.watts ?? 0))
                parts.push(fill(_('peak {power}'), {power: Format.watts(one.peak)}));
            parts.push(one.battery ? _('On battery') : _('on mains'));
            if ((one.percent ?? null) !== null)
                parts.push(fill(_('Battery {percent}%'), {percent: one.percent}));
            this._title.label = parts.join(' · ');
        } else {
            this._title.label = `${clock(chart.from, days)} – ${clock(chart.to, days)}`;
        }
        this._fillList(one ? Data.totals([one]) : sum, one === null);
    }

    _fillList(sum, period) {
        const rows = sum.apps.filter(a => a.watts >= 0.05 || a.load >= 1).slice(0, 20);
        if (sum.rest) {
            rows.push({key: 'rest', kind: 'rest', watts: sum.rest, wh: sum.restWh});
            rows.sort((a, b) => b.watts - a.watts);
        }
        this._list.remove_all();
        const top = Math.max(0.1, ...rows.map(r => r.watts));
        for (const group of rows) {
            const chosen = group.key === this._chart.appKey;
            const row = new Adw.ActionRow({
                title: GLib.markup_escape_text(group.kind === 'rest'
                    ? _('Everything else: screen, memory, Wi-Fi') : appName(group), -1),
                activatable: group.kind !== 'rest',
            });
            row.group = group;
            row.add_prefix(new Gtk.Image({gicon: appIcon(group), pixel_size: 24}));
            if (chosen)
                row.add_suffix(new Swatch('app', 12));
            row.add_suffix(new Gtk.ProgressBar({
                fraction: group.watts / top, valign: Gtk.Align.CENTER, width_request: 160,
            }));
            const known = sum.average !== null || group.watts > 0;
            const value = known ? Format.watts(group.watts) : `${Math.round(group.load)}%`;
            row.add_suffix(new Gtk.Label({
                label: period && known ? `${value} · ${wattHours(group.wh)}` : value,
                xalign: 1, width_chars: period ? 16 : 8, css_classes: ['numeric'],
            }));
            this._list.append(row);
        }
    }
});

const folder = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
Gettext.bindtextdomain(DOMAIN, GLib.build_filenamev([folder, 'locale']));
Gettext.textdomain(DOMAIN);
setTranslator(Gettext.domain(DOMAIN));
GLib.set_prgname(APP_ID);
GLib.set_application_name('Battery Watch');

const application = new Adw.Application({application_id: APP_ID});
application.connect('activate', () => {
    (application.active_window ?? new Window(application)).present();
});
system.exit(await application.runAsync([system.programInvocationName, ...system.programArgs]));
