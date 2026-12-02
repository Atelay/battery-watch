// Texts and numbers. Free of GNOME Shell imports, so Node.js can test it.

import {_, fill, locale, ngettext} from './i18n.js';

function number(value, digits) {
    return value.toLocaleString(locale(),
        {minimumFractionDigits: digits, maximumFractionDigits: digits});
}

export function watts(value) {
    if (value === null || value === undefined)
        return '—';
    return fill(_('{n} W'), {n: number(value, value < 9.95 ? 1 : 0)});
}

export function duration(hours) {
    const total = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0)
        return fill(_('{m} min'), {m});
    return m === 0 ? fill(_('{h} h'), {h}) : fill(_('{h} h {m} min'), {h, m});
}

export function kwh(value) {
    return fill(_('{n} kWh'), {n: number(value, 2)});
}

// Text on the top panel.
export function panelText(st) {
    if (!st)
        return _('no data');
    if (st.system_w === null)
        return st.on_battery ? _('measuring…') : _('on mains');
    if (st.on_battery) {
        const left = st.hours_left === null ? '' : ` · ${duration(st.hours_left)}`;
        return `${watts(st.system_w)}${left}`;
    }
    return `≈ ${watts(st.system_w)}`;
}

// Top part of the menu: {title, lines}.
export function summary(st) {
    if (!st) {
        return {
            title: _('No data'),
            lines: [_('The measuring service is not running. Check it with:'),
                'systemctl status battery-watch'],
        };
    }
    const lines = [];
    const percent = st.percent === null
        ? '' : fill(_('Battery {percent}%'), {percent: st.percent});
    if (st.on_battery) {
        if (st.system_w === null)
            return {title: _('Measuring…'), lines: [percent]};
        if (st.hours_left !== null)
            lines.push(fill(_('About {time} left'), {time: duration(st.hours_left)}));
        lines.push(percent);
        lines.push(...breakdown(st));
        return {title: fill(_('Using {power}'), {power: watts(st.system_w)}), lines};
    }
    if (st.system_w === null) {
        return {
            title: _('On mains power'),
            lines: [percent,
                _('This computer has no processor power sensor,\nso power use is shown only on battery.'),
            ].filter(x => x),
        };
    }
    if (st.charge_w > 0.5)
        lines.push(fill(_('Charging takes another {power}'), {power: watts(st.charge_w)}));
    lines.push(fill(_('About {power} from the wall'), {power: watts(st.wall_w)}));
    lines.push(fill(_('About {energy} from the wall today'), {energy: kwh(st.today.wall_kwh)}));
    if (percent)
        lines.push(percent);
    lines.push(...breakdown(st));
    if (st.source === 'rough')
        lines.push(_('Rough estimate: run on battery for 5 minutes to refine it'));
    return {title: fill(_('Laptop uses ≈ {power}'), {power: watts(st.system_w)}), lines};
}

function breakdown(st) {
    if (st.package_w === null || st.system_w === null)
        return [];
    const rest = Math.max(0, st.system_w - st.package_w);
    return [fill(_('CPU and GPU {cpu}, screen and the rest {rest}'),
        {cpu: watts(st.package_w), rest: watts(rest)})];
}

// How much longer the battery lasts without this load.
export function gainHours(st, appWatts) {
    if (!st?.on_battery || !st.average_w || !st.energy_wh || !appWatts)
        return 0;
    const without = Math.max(st.average_w * 0.1, st.average_w - appWatts);
    return st.energy_wh / without - st.energy_wh / st.average_w;
}

export function groupName(group) {
    switch (group.kind) {
    case 'docker':
        return fill(ngettext('Docker: {n} container', 'Docker: {n} containers', group.count),
            {n: group.count});
    case 'desktop':
        return _('Desktop and display');
    case 'session':
        return _('Desktop background services');
    case 'system':
        return _('System');
    default:
        return group.name;
    }
}

export function level(group) {
    const w = group.watts;
    const load = group.cpu + 2 * group.gpu;
    const at = (watt, percent) => w === null ? load >= percent : w >= watt;
    if (at(4, 80))
        return {text: _('high'), style: 'bw-high'};
    if (at(1.5, 25))
        return {text: _('moderate'), style: 'bw-medium'};
    if (at(0.3, 5))
        return {text: _('low'), style: 'bw-low'};
    return {text: _('almost nothing'), style: 'bw-low'};
}

export function groupDetails(group, st) {
    const parts = [level(group).text];
    if (group.watts !== null)
        parts.push(`≈ ${watts(group.watts)}`);
    const gain = gainHours(st, group.watts);
    if (gain >= 2 / 60 && (group.kind === 'app' || group.kind === 'docker'))
        parts.push(fill(_('if closed: +{time}'), {time: duration(gain)}));
    return parts.join(' · ');
}

// Average draw on battery over the past days, to compare with the current one.
export function usualWatts(st) {
    const past = (st?.days ?? []).filter(d =>
        d.date !== st.today.date && d.battery_avg_w !== null);
    const hours = past.reduce((s, d) => s + d.battery_hours, 0);
    if (hours < 0.5)
        return null;
    return past.reduce((s, d) => s + d.battery_avg_w * d.battery_hours, 0) / hours;
}

export function dayLine(day) {
    const [year, month, date] = day.date.split('-').map(Number);
    const when = new Date(year, month - 1, date)
        .toLocaleDateString(locale(), {day: 'numeric', month: 'short'});
    const parts = [];
    if (day.battery_avg_w !== null) {
        parts.push(fill(_('on battery {power}, {time}'),
            {power: watts(day.battery_avg_w), time: duration(day.battery_hours)}));
    }
    if (day.wall_kwh >= 0.005)
        parts.push(fill(_('from the wall {energy}'), {energy: kwh(day.wall_kwh)}));
    return `${when}: ${parts.join('; ') || _('not enough data')}`;
}
