import assert from 'node:assert/strict';
import test from 'node:test';
import * as F from '../extension/format.js';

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
    assert.equal(F.panelText(null), 'нет данных');
    assert.equal(F.panelText(battery), '16 Вт · 2 ч 30 мин');
    assert.equal(F.panelText({...battery, system_w: null}), 'измеряю…');
    assert.equal(F.panelText(plugged), '≈ 16 Вт');
    assert.equal(F.panelText({...plugged, system_w: null}), 'от сети');
});

test('numbers', () => {
    assert.equal(F.watts(3.14), '3,1 Вт');
    assert.equal(F.watts(9.96), '10 Вт');
    assert.equal(F.duration(1.999), '2 ч');
    assert.equal(F.duration(0.3), '18 мин');
});

test('menu header', () => {
    assert.deepEqual(F.summary(battery).lines, ['Хватит примерно на 2 ч 30 мин', 'Батарея 60%',
        'Процессор и видеокарта 6,0 Вт, экран и остальное 10 Вт']);
    const lines = F.summary(plugged).lines;
    assert.ok(lines.includes('Ещё 30 Вт идёт на зарядку'));
    assert.ok(lines.includes('Сегодня из розетки примерно 0,21 кВт·ч'));
    assert.ok(lines.at(-1).startsWith('Оценка грубая'));
});

test('gain, level and history', () => {
    assert.equal(F.gainHours(battery, 8), 2.5);
    assert.equal(F.gainHours(plugged, 8), 0);
    const g = {kind: 'app', watts: 8, cpu: 10, gpu: 0};
    assert.equal(F.groupDetails(g, battery), 'много · ≈ 8,0 Вт · если закрыть: +2 ч 30 мин');
    assert.equal(F.groupDetails({...g, kind: 'desktop'}, battery), 'много · ≈ 8,0 Вт');
    assert.equal(F.level({watts: null, cpu: 30, gpu: 0}).text, 'заметно');
    assert.equal(F.usualWatts(battery), 12);
    assert.equal(F.dayLine(battery.days[0]), '01.12: от батареи 12 Вт, 2 ч');
});
