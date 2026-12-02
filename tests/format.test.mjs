import assert from 'node:assert/strict';
import test from 'node:test';
import * as F from '../extension/format.js';
import {setTranslator} from '../extension/i18n.js';

const battery = {
    on_battery: true, system_w: 16, average_w: 16, hours_left: 2.5, percent: 60, energy_wh: 40,
    package_w: 6, today: {date: '2026-12-02', wall_kwh: 0},
    days: [{date: '2026-12-01', battery_avg_w: 12, battery_hours: 2, wall_kwh: 0}],
};
const plugged = {
    ...battery, on_battery: false, source: 'rough', hours_left: null, average_w: null,
    charge_w: 30, wall_w: 52.3, today: {date: '2026-12-02', wall_kwh: 0.214},
};

test('panel text', () => {
    assert.equal(F.panelText(null), 'no data');
    assert.equal(F.panelText(battery), '16 W · 2 h 30 min');
    assert.equal(F.panelText({...battery, system_w: null}), 'measuring…');
    assert.equal(F.panelText(plugged), '≈ 16 W');
    assert.equal(F.panelText({...plugged, system_w: null}), 'on mains');
});

test('numbers', () => {
    assert.equal(F.watts(3.14), '3.1 W');
    assert.equal(F.watts(9.96), '10 W');
    assert.equal(F.watts(null), '—');
    assert.equal(F.duration(1.999), '2 h');
    assert.equal(F.duration(0.3), '18 min');
});

test('menu header', () => {
    assert.deepEqual(F.summary(battery).lines, ['About 2 h 30 min left', 'Battery 60%',
        'CPU and GPU 6.0 W, screen and the rest 10 W']);
    const lines = F.summary(plugged).lines;
    assert.ok(lines.includes('Charging takes another 30 W'));
    assert.ok(lines.includes('About 0.21 kWh from the wall today'));
    assert.ok(lines.at(-1).startsWith('Rough estimate'));
});

test('gain, level and history', () => {
    assert.equal(F.gainHours(battery, 8), 2.5);
    assert.equal(F.gainHours(plugged, 8), 0);
    const g = {kind: 'app', name: 'Firefox', watts: 8, cpu: 10, gpu: 0};
    assert.equal(F.groupDetails(g, battery), 'high · ≈ 8.0 W · if closed: +2 h 30 min');
    assert.equal(F.groupDetails({...g, kind: 'desktop'}, battery), 'high · ≈ 8.0 W');
    assert.equal(F.level({watts: null, cpu: 30, gpu: 0}).text, 'moderate');
    assert.equal(F.usualWatts(battery), 12);
    assert.equal(F.dayLine(battery.days[0]), 'Dec 1: on battery 12 W, 2 h');
    assert.equal(F.groupName(g), 'Firefox');
    assert.equal(F.groupName({kind: 'docker', count: 1}), 'Docker: 1 container');
    assert.equal(F.groupName({kind: 'docker', count: 6}), 'Docker: 6 containers');
});

test('translated texts use the number format of their language', () => {
    const texts = {'en-US': 'de-DE', '{n} W': '{n} W', 'no data': 'keine Daten'};
    setTranslator({gettext: s => texts[s] ?? s, ngettext: (_one, many) => many});
    assert.equal(F.watts(3.14), '3,1 W');
    assert.equal(F.panelText(null), 'keine Daten');
    setTranslator(null);
    assert.equal(F.watts(3.14), '3.1 W');
});
