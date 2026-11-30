'use strict';

// Plans: which days are not worked. Queensland public holidays are worked out from the gazetted rules (no table to keep up to date),
// checked against the Queensland Government's published dates in planCalendar.test.js. Plus a plan's own shutdown periods.
// Christmas Eve is only a part-day holiday (6pm to midnight), so it stays a working day. See docs/plans.md.

const DAY = 86400000;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const iso = (d) => d.toISOString().slice(0, 10);
const dow = (d) => d.getUTCDay(); // 0 Sunday .. 6 Saturday
const add = (d, n) => new Date(d.getTime() + n * DAY);
const isWeekend = (d) => dow(d) === 0 || dow(d) === 6;

const HOLIDAY_SETS = ['none', 'qld', 'qld-ekka'];
const MAX_SHUTDOWNS = 10;
const MAX_SHUTDOWN_DAYS = 120;

/** Easter Sunday (Anonymous Gregorian algorithm). */
function easter(y) {
  const a = y % 19; const b = Math.floor(y / 100); const c = y % 100; const d = Math.floor(b / 4); const e = b % 4;
  const f = Math.floor((b + 8) / 25); const g = Math.floor((b - f + 1) / 3); const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4); const k = c % 4; const l = (32 + 2 * e + 2 * i - h - k) % 7; const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, month, day);
}
/** The first given weekday (0-6) of a month. */
const firstDow = (y, m, wd) => { let d = utc(y, m, 1); while (dow(d) !== wd) d = add(d, 1); return d; };

/** Queensland public holidays in a year: [{ date, name }], weekend holidays included (they matter for a seven-day week). */
function qldHolidays(y, { ekka = false } = {}) {
  const out = [];
  const put = (d, name) => out.push({ date: iso(d), name });
  const taken = () => new Set(out.map((h) => h.date));
  // New Year's Day; on a weekend, an extra day on the Monday after
  const ny = utc(y, 1, 1); put(ny, "New Year's Day");
  if (isWeekend(ny)) put(add(ny, dow(ny) === 6 ? 2 : 1), "New Year's Day (additional)");
  // Australia Day: 26 January, or the Monday after when it is a weekend
  const au = utc(y, 1, 26); put(isWeekend(au) ? add(au, dow(au) === 6 ? 2 : 1) : au, 'Australia Day');
  const es = easter(y);
  put(add(es, -2), 'Good Friday'); put(add(es, -1), 'The day after Good Friday'); put(es, 'Easter Sunday'); put(add(es, 1), 'Easter Monday');
  // Anzac Day: 25 April, plus the Monday when it is a Sunday (not when it is a Saturday)
  const an = utc(y, 4, 25); put(an, 'Anzac Day');
  if (dow(an) === 0) put(add(an, 1), 'Anzac Day (additional)');
  put(firstDow(y, 5, 1), 'Labour Day');
  if (ekka) {
    // The show starts on the first Friday in August, or the second if the first is before 5 August; show day is the Wednesday after.
    let fri = firstDow(y, 8, 5); if (fri.getUTCDate() < 5) fri = add(fri, 7);
    put(add(fri, 5), 'Royal Queensland Show (Ekka, Brisbane)');
  }
  put(firstDow(y, 10, 1), "King's Birthday");
  // Christmas and Boxing Day; each on a weekend gets an extra day on the next weekday not already a holiday
  const xmas = utc(y, 12, 25); const box = utc(y, 12, 26);
  put(xmas, 'Christmas Day'); put(box, 'Boxing Day');
  for (const [d, name] of [[xmas, 'Christmas Day (additional)'], [box, 'Boxing Day (additional)']]) {
    if (!isWeekend(d)) continue;
    let e = add(d, 1); const have = taken();
    while (isWeekend(e) || have.has(iso(e))) e = add(e, 1);
    put(e, name);
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

const MMDD = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** Days in a yearly range 'MM-DD'..'MM-DD' (it may cross New Year), counted in a non-leap year. */
function yearlyDays(from, to) {
  const n = (md) => Math.round((Date.UTC(2001, Number(md.slice(0, 2)) - 1, Number(md.slice(3))) - Date.UTC(2001, 0, 1)) / DAY);
  return ((n(to) - n(from) + 365) % 365) + 1;
}
/** A dated shutdown as the same days every year ('2026-12-24'..'2027-01-08' -> '12-24'..'01-08'). */
const toYearly = (s) => ({ from: s.from.slice(5), to: s.to.slice(5), label: s.label, yearly: true });

/**
 * Checked shutdown periods. A dated one is { from, to, label } ('YYYY-MM-DD', from <= to); a yearly one, kept by templates, is
 * { from, to, label, yearly: true } in 'MM-DD' and may cross New Year (24 Dec to 5 Jan every year). Each is at most MAX_SHUTDOWN_DAYS long.
 */
function cleanShutdowns(list, isISO) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new Error('Shutdown periods must be a list.');
  if (list.length > MAX_SHUTDOWNS) throw new Error(`A plan can have up to ${MAX_SHUTDOWNS} shutdown periods.`);
  return list.map((s) => {
    const from = s && s.from; const to = s && s.to;
    const label = String((s && s.label) || 'Shutdown').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Shutdown';
    if (s && s.yearly) {
      if (!MMDD.test(from || '') || !MMDD.test(to || '')) throw new Error('A yearly shutdown needs a from and a to day, such as 12-24 and 01-05.');
      if (yearlyDays(from, to) > MAX_SHUTDOWN_DAYS) throw new Error(`A shutdown period can be up to ${MAX_SHUTDOWN_DAYS} days.`);
      return { from, to, label, yearly: true };
    }
    if (!isISO(from) || !isISO(to)) throw new Error('A shutdown period needs a from and a to date.');
    if (to < from) throw new Error('A shutdown period cannot end before it starts.');
    if ((Date.parse(to) - Date.parse(from)) / DAY + 1 > MAX_SHUTDOWN_DAYS) throw new Error(`A shutdown period can be up to ${MAX_SHUTDOWN_DAYS} days.`);
    return { from, to, label };
  }).sort((a, b) => (a.from < b.from ? -1 : 1));
}

/**
 * A plan's calendar: { workWeek, offName(iso) } where offName gives the name of a holiday or shutdown on that day (undefined on a
 * normal day). Weekends are not in it (the working week decides those). Holidays are worked out per year on first use.
 */
function calendarFor(plan = {}) {
  const set = HOLIDAY_SETS.includes(plan.holidays) ? plan.holidays : 'none';
  const shutdowns = Array.isArray(plan.shutdowns) ? plan.shutdowns : (typeof plan.shutdowns === 'string' ? JSON.parse(plan.shutdowns || '[]') : []);
  const years = new Map();
  const yearMap = (y) => {
    if (!years.has(y)) years.set(y, new Map(set === 'none' ? [] : qldHolidays(y, { ekka: set === 'qld-ekka' }).map((h) => [h.date, h.name])));
    return years.get(y);
  };
  return {
    workWeek: plan.workWeek === 'all' ? 'all' : 'weekdays',
    offName(day) {
      const h = yearMap(Number(day.slice(0, 4))).get(day);
      if (h) return h;
      for (const s of shutdowns) {
        if (s.yearly) {
          const md = day.slice(5); // a range may cross New Year: 12-24 .. 01-05
          if (s.from <= s.to ? (md >= s.from && md <= s.to) : (md >= s.from || md <= s.to)) return s.label || 'Shutdown';
        } else if (day >= s.from && day <= s.to) return s.label || 'Shutdown';
      }
      return undefined;
    },
  };
}

/** Every day from `from` to `to` that is not worked under this calendar and has a name (holidays and shutdowns): { iso: name }. */
function namedDaysOff(cal, from, to) {
  const out = {};
  if (!from || !to || to < from) return out;
  for (let d = new Date(Date.parse(from)), end = Date.parse(to); d.getTime() <= end; d = add(d, 1)) {
    const name = cal.offName(iso(d));
    if (name) out[iso(d)] = name;
  }
  return out;
}

module.exports = { toYearly, yearlyDays, qldHolidays, calendarFor, cleanShutdowns, namedDaysOff, easter, HOLIDAY_SETS, MAX_SHUTDOWNS, MAX_SHUTDOWN_DAYS };
