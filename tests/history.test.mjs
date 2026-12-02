import assert from 'node:assert/strict';
import test from 'node:test';
import * as H from '../extension/historyData.js';

const app = (key, watts) => ({key, name: key, watts, cpu: 10, gpu: 0});
const rec = (t, watts, peak, apps = [], more = {}) =>
    ({t, s: 60, watts, peak, battery: false, percent: 80, apps, ...more});

test('damaged lines are skipped', () => {
    const good = JSON.stringify(rec(60, 10, 12));
    assert.equal(H.parse(`${good}\n{"t": 1\n\nnull\n${good}\n`).length, 2);
});

test('a spike survives joining of points', () => {
    const records = Array.from({length: 1440}, (_, i) =>
        rec((i + 1) * 60, i === 700 ? 30 : 10, i === 700 ? 45 : 11));
    const points = H.points(records, 0, 86400, 100);
    assert.ok(points.length <= 101);
    assert.equal(Math.max(...points.map(p => p.peak)), 45);
    assert.equal(points.filter(p => p.gap).length, 1);
});

test('sleep breaks the line', () => {
    const points = H.points([rec(60, 10, 10), rec(120, 10, 10), rec(7200, 10, 10)], 0, 7200, 1000);
    assert.deepEqual(points.map(p => p.gap), [true, false, true]);
});

test('totals add up', () => {
    const records = [rec(60, 10, 12, [app('app:a', 2), app('docker', 1)]),
        rec(120, 20, 31, [app('app:a', 8)])];
    const sum = H.totals(records);
    assert.equal(sum.average, 15);
    assert.equal(sum.wh, 0.5);
    assert.equal(sum.highest.t, 120);
    assert.deepEqual(sum.apps.map(a => [a.key, a.kind, a.watts]),
        [['app:a', 'app', 5], ['docker', 'docker', 0.5]]);
    assert.equal(sum.rest, 9.5);
});

test('computers without sensors still get a list of apps', () => {
    const sum = H.totals([rec(60, null, null, [app('app:a', null)])]);
    assert.equal(sum.average, null);
    assert.equal(sum.apps[0].load, 10);
    assert.deepEqual(H.points([rec(60, null, null)], 0, 60, 10), []);
});

test('battery periods, nearest record and selected app', () => {
    const on = {battery: true};
    const records = [rec(60, 5, 5, [], on), rec(120, 5, 5, [app('app:a', 3)], on), rec(180, 5, 5),
        rec(600, 5, 5, [], on)];
    assert.deepEqual(H.batteryPeriods(records), [[0, 120], [540, 600]]);
    assert.equal(H.nearest(records, 100).t, 120);
    assert.equal(H.points(records, 0, 600, 1000, 'app:a')[1].app, 3);
});

test('axes', () => {
    assert.deepEqual(H.scale(31), {step: 10, top: 40});
    assert.deepEqual(H.scale(0.4), {step: 1, top: 1});
    const {step, ticks} = H.timeTicks(1796200000, 1796200000 + 86400, 8);
    assert.equal(step, 10800);
    assert.equal(ticks.length, 8);
    assert.deepEqual(H.clampRange(-50, 50, 0, 1000, 10), [0, 100]);
    assert.deepEqual(H.clampRange(990, 1090, 0, 1000, 10), [900, 1000]);
    assert.deepEqual(H.clampRange(0, 5000, 0, 1000, 10), [0, 1000]);
});
