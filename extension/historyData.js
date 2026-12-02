// History records and chart maths. Free of GTK imports, so Node.js can test it.
//
// A record covers the `s` seconds before `t`. Times are in seconds.

const GAP = 150;

export function parse(text) {
    const records = [];
    for (const line of text.split('\n')) {
        try {
            const r = JSON.parse(line);
            if (Number.isFinite(r.t) && Number.isFinite(r.s) && Array.isArray(r.apps))
                records.push(r);
        } catch {
            // An unfinished or damaged line is skipped.
        }
    }
    return records;
}

export function middle(record) {
    return record.t - record.s / 2;
}

export function between(records, from, to) {
    return records.filter(r => middle(r) >= from && middle(r) <= to);
}

export function nearest(records, time) {
    let best = null;
    for (const r of records) {
        if (!best || Math.abs(middle(r) - time) < Math.abs(middle(best) - time))
            best = r;
    }
    return best;
}

export function appWatts(record, key) {
    return record.apps.find(a => a.key === key)?.watts ?? 0;
}

// At most `count` points for the chart. Each keeps the highest peak of the
// records it joins, so a spike stays visible at any zoom. `gap` marks points
// that start a new line, for example after sleep.
export function points(records, from, to, count, key = null) {
    const width = (to - from) / Math.max(1, count);
    const out = [];
    let cell = null;
    let last = null;
    for (const r of records) {
        if (r.watts === null || r.watts === undefined)
            continue;
        const t = middle(r);
        const index = Math.floor((t - from) / width);
        const gap = !last || t - last > GAP;
        if (!cell || cell.index !== index || gap) {
            cell = {index, gap, seconds: 0, t: 0, watts: 0, app: 0, peak: 0};
            out.push(cell);
        }
        cell.seconds += r.s;
        cell.t += t * r.s;
        cell.watts += r.watts * r.s;
        cell.app += (key ? appWatts(r, key) : 0) * r.s;
        cell.peak = Math.max(cell.peak, r.peak ?? r.watts);
        last = t;
    }
    return out.map(c => ({
        t: c.t / c.seconds, gap: c.gap, peak: c.peak,
        watts: c.watts / c.seconds, app: c.app / c.seconds,
    }));
}

// Periods on battery: [[from, to], ...].
export function batteryPeriods(records) {
    const out = [];
    for (const r of records) {
        if (!r.battery)
            continue;
        const last = out[out.length - 1];
        if (last && r.t - r.s - last[1] < GAP)
            last[1] = r.t;
        else
            out.push([r.t - r.s, r.t]);
    }
    return out;
}

// Totals for one record or for a period. `rest` is the energy that belongs to
// no app: the screen, memory, Wi-Fi.
export function totals(records) {
    const apps = new Map();
    let seconds = 0;
    let joules = 0;
    let shared = 0;
    let highest = null;
    for (const r of records) {
        const known = r.watts !== null && r.watts !== undefined;
        if (known) {
            seconds += r.s;
            joules += r.watts * r.s;
            if (!highest || (r.peak ?? r.watts) > (highest.peak ?? highest.watts))
                highest = r;
        }
        for (const a of r.apps) {
            const sum = apps.get(a.key) ?? {joules: 0, load: 0};
            sum.key = a.key;
            sum.name = a.name;
            sum.count = a.count;
            sum.joules += (a.watts ?? 0) * r.s;
            sum.load += (a.cpu + 2 * a.gpu) * r.s;
            apps.set(a.key, sum);
            if (known)
                shared += (a.watts ?? 0) * r.s;
        }
    }
    const time = records.reduce((sum, r) => sum + r.s, 0) || 1;
    return {
        seconds, highest,
        average: seconds ? joules / seconds : null,
        wh: joules / 3600,
        rest: seconds ? Math.max(0, joules - shared) / seconds : null,
        restWh: Math.max(0, joules - shared) / 3600,
        apps: [...apps.values()]
            .map(a => ({
                key: a.key, name: a.name, count: a.count, kind: a.key.split(':')[0],
                watts: a.joules / time, wh: a.joules / 3600, load: a.load / time,
            }))
            .sort((a, b) => b.watts - a.watts || b.load - a.load),
    };
}

// A round top value for the axis and the distance between its lines.
export function scale(top) {
    const step = [1, 2, 5, 10, 20, 50, 100, 200].find(s => top / s <= 5) ?? 500;
    return {step, top: Math.max(step, Math.ceil(top / step) * step)};
}

// Round clock times for the axis, in local time.
export function timeTicks(from, to, count) {
    const steps = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
    const step = steps.find(s => (to - from) / s <= count) ??
        Math.ceil((to - from) / count / 86400) * 86400;
    const ticks = [];
    const start = new Date(from * 1000);
    start.setHours(0, 0, 0, 0);
    for (let t = start.getTime() / 1000; t <= to; t += step) {
        if (t >= from)
            ticks.push(t);
    }
    return {step, ticks};
}

// Keep a time range inside the allowed limits.
export function clampRange(from, to, first, last, shortest) {
    const span = Math.min(Math.max(to - from, shortest), Math.max(last - first, shortest));
    const end = Math.min(last, Math.max(first + span, (from + to) / 2 + span / 2));
    return [end - span, end];
}
