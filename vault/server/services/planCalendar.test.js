'use strict';
// node server/services/planCalendar.test.js   (no database needed)
// The expected dates are the Queensland Government's published list (qld.gov.au/recreation/travel/holidays/public, updated 16 Jan 2026).
const assert = require('node:assert/strict');
const c = require('./planCalendar');

const OFFICIAL = {
  2026: ['2026-01-01', '2026-01-26', '2026-04-03', '2026-04-04', '2026-04-05', '2026-04-06', '2026-04-25', '2026-05-04', '2026-08-12', '2026-10-05', '2026-12-25', '2026-12-26', '2026-12-28'],
  2027: ['2027-01-01', '2027-01-26', '2027-03-26', '2027-03-27', '2027-03-28', '2027-03-29', '2027-04-25', '2027-04-26', '2027-05-03', '2027-08-11', '2027-10-04', '2027-12-25', '2027-12-26', '2027-12-27', '2027-12-28'],
  2028: ['2028-01-01', '2028-01-03', '2028-01-26', '2028-04-14', '2028-04-15', '2028-04-16', '2028-04-17', '2028-04-25', '2028-05-01', '2028-08-16', '2028-10-02', '2028-12-25', '2028-12-26'],
  2029: ['2029-01-01', '2029-01-26', '2029-03-30', '2029-03-31', '2029-04-01', '2029-04-02', '2029-04-25', '2029-05-07', '2029-08-15', '2029-10-01', '2029-12-25', '2029-12-26'],
};
for (const [y, want] of Object.entries(OFFICIAL)) {
  assert.deepEqual(c.qldHolidays(Number(y), { ekka: true }).map((h) => h.date), want, `Queensland holidays ${y}`);
}
// Ekka only when asked for
assert.equal(c.qldHolidays(2026).some((h) => h.date === '2026-08-12'), false);
// Christmas on a Sunday (2022): Boxing Day Monday, extra day Tuesday
assert.deepEqual(c.qldHolidays(2022).filter((h) => h.date >= '2022-12-24').map((h) => h.date), ['2022-12-25', '2022-12-26', '2022-12-27']);
// Australia Day on a Sunday (2025 is a Sunday): the Monday instead
assert.equal(c.qldHolidays(2025).find((h) => h.name === 'Australia Day').date, '2025-01-27');

// the calendar
const cal = c.calendarFor({ holidays: 'qld', shutdowns: [{ from: '2026-12-24', to: '2027-01-08', label: 'Christmas shutdown' }] });
assert.equal(cal.offName('2026-12-25'), 'Christmas Day');                 // a holiday wins over the shutdown's name
assert.equal(cal.offName('2026-12-24'), 'Christmas shutdown');
assert.equal(cal.offName('2026-12-23'), undefined);
assert.equal(c.calendarFor({ holidays: 'none' }).offName('2026-12-25'), undefined);
assert.equal(c.calendarFor({}).offName('2026-12-25'), undefined, 'an old plan with nothing set has no holidays');
assert.deepEqual(Object.keys(c.namedDaysOff(c.calendarFor({ holidays: 'qld' }), '2026-12-20', '2027-01-05')), ['2026-12-25', '2026-12-26', '2026-12-28', '2027-01-01']);

// shutdown checks
const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
assert.deepEqual(c.cleanShutdowns([{ from: '2026-12-24', to: '2027-01-04', label: '  Xmas  ' }], isISO), [{ from: '2026-12-24', to: '2027-01-04', label: 'Xmas' }]);
assert.throws(() => c.cleanShutdowns([{ from: '2026-12-24', to: '2026-12-01' }], isISO), /end before/);
assert.throws(() => c.cleanShutdowns([{ from: '2026-01-01', to: '2026-12-31' }], isISO), /up to/);
assert.throws(() => c.cleanShutdowns('x', isISO), /list/);

// yearly shutdowns (templates): the same days every year, across New Year
{
  const y = c.calendarFor({ holidays: 'none', shutdowns: [{ from: '12-24', to: '01-05', label: 'Christmas', yearly: true }] });
  assert.equal(y.offName('2027-12-24'), 'Christmas');
  assert.equal(y.offName('2028-01-05'), 'Christmas');
  assert.equal(y.offName('2028-01-06'), undefined);
  assert.equal(y.offName('2027-12-23'), undefined);
  assert.equal(c.yearlyDays('12-24', '01-05'), 13);
  assert.deepEqual(c.toYearly({ from: '2026-12-24', to: '2027-01-08', label: 'X' }), { from: '12-24', to: '01-08', label: 'X', yearly: true });
  assert.deepEqual(c.cleanShutdowns([{ from: '12-24', to: '01-05', label: 'Christmas', yearly: true }], isISO), [{ from: '12-24', to: '01-05', label: 'Christmas', yearly: true }]);
  assert.throws(() => c.cleanShutdowns([{ from: '13-01', to: '01-05', yearly: true }], isISO), /yearly/);
  assert.throws(() => c.cleanShutdowns([{ from: '01-01', to: '12-01', yearly: true }], isISO), /up to/);
}

console.log('planCalendar: all passed');
