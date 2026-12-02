// Тексты и числа. Без зависимостей от GNOME Shell, чтобы проверять тестами.

export function watts(value) {
    if (value === null || value === undefined)
        return '—';
    const digits = value < 9.95 ? 1 : 0;
    return `${value.toFixed(digits).replace('.', ',')} Вт`;
}

export function duration(hours) {
    const total = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0)
        return `${m} мин`;
    return m === 0 ? `${h} ч` : `${h} ч ${m} мин`;
}

export function kwh(value) {
    return `${value.toFixed(2).replace('.', ',')} кВт·ч`;
}

// Текст на верхней панели.
export function panelText(st) {
    if (!st)
        return 'нет данных';
    if (st.system_w === null)
        return st.on_battery ? 'измеряю…' : 'от сети';
    if (st.on_battery) {
        const left = st.hours_left === null ? '' : ` · ${duration(st.hours_left)}`;
        return `${watts(st.system_w)}${left}`;
    }
    return `≈ ${watts(st.system_w)}`;
}

// Строки в верхней части меню: {title, lines}.
export function summary(st) {
    if (!st) {
        return {
            title: 'Нет данных',
            lines: ['Служба измерения не запущена. Проверьте:',
                'systemctl status battery-watch'],
        };
    }
    const lines = [];
    const percent = st.percent === null ? '' : `Батарея ${st.percent}%`;
    if (st.on_battery) {
        if (st.system_w === null)
            return {title: 'Измеряю…', lines: [percent]};
        if (st.hours_left !== null)
            lines.push(`Хватит примерно на ${duration(st.hours_left)}`);
        lines.push(percent);
        lines.push(...breakdown(st));
        return {title: `Расход ${watts(st.system_w)}`, lines};
    }
    if (st.system_w === null) {
        return {
            title: 'Питание от сети',
            lines: [percent, 'На этом компьютере нет датчика мощности процессора,',
                'поэтому расход виден только от батареи.'].filter(x => x),
        };
    }
    if (st.charge_w > 0.5)
        lines.push(`Ещё ${watts(st.charge_w)} идёт на зарядку`);
    lines.push(`Из розетки примерно ${watts(st.wall_w)}`);
    lines.push(`Сегодня из розетки примерно ${kwh(st.today.wall_kwh)}`);
    if (percent)
        lines.push(percent);
    lines.push(...breakdown(st));
    if (st.source === 'rough')
        lines.push('Оценка грубая: уточнится после 5 минут от батареи');
    return {title: `Ноутбук расходует ≈ ${watts(st.system_w)}`, lines};
}

function breakdown(st) {
    if (st.package_w === null || st.system_w === null)
        return [];
    const rest = Math.max(0, st.system_w - st.package_w);
    return [`Процессор и видеокарта ${watts(st.package_w)}, экран и остальное ${watts(rest)}`];
}

// Насколько дольше проработает батарея, если убрать эту нагрузку.
export function gainHours(st, appWatts) {
    if (!st?.on_battery || !st.average_w || !st.energy_wh || !appWatts)
        return 0;
    const without = Math.max(st.average_w * 0.1, st.average_w - appWatts);
    return st.energy_wh / without - st.energy_wh / st.average_w;
}

export function level(group) {
    const w = group.watts;
    const load = group.cpu + 2 * group.gpu;
    const at = (watt, percent) => w === null ? load >= percent : w >= watt;
    if (at(4, 80))
        return {text: 'много', style: 'bw-high'};
    if (at(1.5, 25))
        return {text: 'заметно', style: 'bw-medium'};
    if (at(0.3, 5))
        return {text: 'немного', style: 'bw-low'};
    return {text: 'почти ничего', style: 'bw-low'};
}

export function groupDetails(group, st) {
    const parts = [level(group).text];
    if (group.watts !== null)
        parts.push(`≈ ${watts(group.watts)}`);
    const gain = gainHours(st, group.watts);
    if (gain >= 2 / 60 && (group.kind === 'app' || group.kind === 'docker'))
        parts.push(`если закрыть: +${duration(gain)}`);
    return parts.join(' · ');
}

// Средний расход от батареи за прошлые дни, чтобы сравнить с текущим.
export function usualWatts(st) {
    const past = (st?.days ?? []).filter(d =>
        d.date !== st.today.date && d.battery_avg_w !== null);
    const hours = past.reduce((s, d) => s + d.battery_hours, 0);
    if (hours < 0.5)
        return null;
    return past.reduce((s, d) => s + d.battery_avg_w * d.battery_hours, 0) / hours;
}

export function dayLine(day) {
    const [, month, date] = day.date.split('-');
    const parts = [];
    if (day.battery_avg_w !== null)
        parts.push(`от батареи ${watts(day.battery_avg_w)}, ${duration(day.battery_hours)}`);
    if (day.wall_kwh >= 0.005)
        parts.push(`из розетки ${kwh(day.wall_kwh)}`);
    return `${date}.${month}: ${parts.join('; ') || 'мало данных'}`;
}
