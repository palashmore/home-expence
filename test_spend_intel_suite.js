// spend_intel.js: what changed month over month, vendor profiles and
// subscription detection. Pure; needs no server.
const SI = require('./spend_intel.js');

let passed = 0, failed = 0;
function assert(cond, msg) {
    console.log(`  ${cond ? '✅ PASS' : '❌ FAIL'}: ${msg}`);
    if (cond) passed++; else failed++;
}
const isIncome = (e) => e.category === 'Salary (Income)';
const x = (date, amount, category, paidTo, extra) => Object.assign({ id: `${date}-${paidTo}-${amount}`, date, amount, category, paidTo }, extra || {});

const ledger = [
    // May
    x('2026-05-03', 400, 'Food Delivery', 'Zomato'),
    x('2026-05-10', 2000, 'Grocery', 'DMart'),
    x('2026-05-15', 649, 'Entertainment', 'Netflix'),
    x('2026-05-20', 1500, 'Petrol', 'HP Pump'),
    x('2026-05-25', 50000, 'Salary (Income)', 'Employer'),
    // June
    x('2026-06-02', 900, 'Food Delivery', 'Zomato'),
    x('2026-06-04', 700, 'Food Delivery', 'Swiggy'),
    x('2026-06-11', 2100, 'Grocery', 'DMart'),
    x('2026-06-15', 649, 'Entertainment', 'Netflix'),
    x('2026-06-18', 500, 'Petrol', 'HP Pump'),
    x('2026-06-19', 999, 'Shopping', 'Amazon', { isDeleted: true }),
    x('2026-06-25', 50000, 'Salary (Income)', 'Employer'),
    // July
    x('2026-07-14', 649, 'Entertainment', 'Netflix'),
    x('2026-07-14', 299, 'Recharge', 'Jio'),
    x('2026-07-20', 3000, 'Chef - Nilima', 'Nilima')
];

console.log('\n--- TEST 1: what changed ---');
{
    const c = SI.whatChanged(ledger, '2026-06', null, isIncome);
    assert(c.prevKey === '2026-05', `the previous month is derived (${c.prevKey})`);
    assert(c.up[0] && c.up[0].category === 'Food Delivery' && c.up[0].delta === 1200,
        `Food Delivery grew most: +1200 (${c.up[0] && c.up[0].category} ${c.up[0] && c.up[0].delta})`);
    assert(c.up[0].vendors.map(v => v.vendor).join(',') === 'Swiggy,Zomato',
        `the vendors behind it are listed by rise (${c.up[0].vendors.map(v => v.vendor + ':' + v.delta).join(',')})`);
    assert(c.down[0] && c.down[0].category === 'Petrol' && c.down[0].delta === -1000, 'Petrol fell by 1000');
    assert(!c.up.concat(c.down).some(r => r.category === 'Salary (Income)'), 'income is left out');
    assert(c.curTotal === 4849 && c.prevTotal === 4549, `deleted records and income are excluded from totals (${c.curTotal} vs ${c.prevTotal})`);
    const jan = SI.whatChanged(ledger, '2026-01', null, isIncome);
    assert(jan.up.length === 0 && jan.down.length === 0 && jan.curTotal === 0, 'an empty month compares cleanly');
    assert(SI.shiftMonth('2026-01', -1) === '2025-12' && SI.shiftMonth('2026-12', 1) === '2027-01', 'month arithmetic crosses years');
}

console.log('\n--- TEST 2: vendor profile ---');
{
    const p = SI.vendorProfile(ledger, 'zomato', isIncome);
    assert(p.vendor === 'Zomato' && p.count === 2 && p.total === 1300, `case-insensitive match, 2 payments, 1300 total (${p.vendor} ${p.count} ${p.total})`);
    assert(p.average === 650 && p.perMonth === 1 && p.first === '2026-05-03' && p.last === '2026-06-02', 'average, frequency, first and last are right');
    assert(p.months.length === 2 && p.months[1].key === '2026-06' && p.months[1].total === 900, 'the monthly series is oldest to newest');
    assert(p.recent[0].date === '2026-06-02', 'recent payments are newest first');
    const none = SI.vendorProfile(ledger, 'Nobody', isIncome);
    assert(none.count === 0 && none.total === 0 && none.average === 0 && none.last === null, 'an unknown vendor is an empty profile, not a crash');
    const del = SI.vendorProfile(ledger, 'Amazon', isIncome);
    assert(del.count === 0, 'a deleted payment is not counted');
}

console.log('\n--- TEST 3: subscriptions ---');
{
    const today = new Date(2026, 6, 20);
    const subs = SI.subscriptions(ledger, { today, bills: [], excludeCategories: ['Chef - Nilima'], isIncome });
    assert(subs.length === 1 && subs[0].vendor === 'Netflix' && subs[0].amount === 649,
        `Netflix 649 in three months is flagged, nothing else (${subs.map(s => s.vendor).join(',') || 'none'})`);
    assert(subs[0].months.join(',') === '2026-05,2026-06,2026-07' && subs[0].dueDay === 15 && subs[0].yearly === 7788,
        'with its months, usual day and yearly cost');
    const withBill = SI.subscriptions(ledger, { today, bills: [{ name: 'Netflix', category: 'Entertainment' }], isIncome });
    assert(withBill.length === 0, 'a vendor already in the bills list is not flagged');
    const twoMonths = SI.subscriptions(ledger, { today: new Date(2026, 5, 20), isIncome });
    assert(twoMonths.length === 0, 'two months are not enough');
    const stale = SI.subscriptions(ledger, { today: new Date(2027, 3, 1), isIncome });
    assert(stale.length === 0, 'outside the six-month window nothing is flagged');
}

console.log('\n--- TEST 4: tags ---');
{
    const t = SI.normalizeTags('#Trip, Diwali 2026,,  medical ,trip, #Trip');
    assert(t.join(',') === 'trip,diwali-2026,medical', `tags are lowercased, de-hashed, hyphenated and unique (${t.join(',')})`);
    assert(SI.normalizeTags(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k']).length === 10, 'at most ten tags');
    assert(SI.normalizeTags('<script>alert(1)</script>').join(',') === 'scriptalert1script', 'only [a-z0-9_-] survive');
    assert(SI.normalizeTags(null).length === 0 && SI.normalizeTags(42).length === 0, 'junk input is an empty list');
    const tagged = [x('2026-07-01', 100, 'Food', 'A', { tags: ['trip'] }), x('2026-07-02', 250, 'Fuel', 'B', { tags: ['trip', 'car'] }), x('2026-07-03', 9, 'Food', 'C', { tags: ['trip'], isDeleted: true })];
    const totals = SI.tagTotals(tagged);
    assert(totals[0].tag === 'trip' && totals[0].total === 350 && totals[0].count === 2 && totals[1].tag === 'car', 'tag totals ignore deleted records and sort by total');
}

console.log('\n--- TEST 5: search ---');
{
    const list = ledger.concat([x('2026-07-21', 1200, 'Travel', 'IRCTC', { notes: 'Goa trip tickets', tags: ['trip'] })]);
    const staff = [{ name: 'Nilima Nikose', category: 'Chef - Nilima' }];
    const bills = [{ name: 'Netflix', category: 'Entertainment', dueDay: 15 }];
    const r = SI.search('netflix', { expenses: list, staff, bills, isIncome });
    assert(r.expenses.length === 3 && r.expenses[0].date === '2026-07-14', 'matching expenses come newest first');
    assert(r.vendors.length === 1 && r.vendors[0].count === 3 && r.vendors[0].total === 1947, 'the vendor is summarised once');
    assert(r.bills.length === 1 && r.staff.length === 0, 'the bill matches, staff do not');
    const two = SI.search('goa trip', { expenses: list });
    assert(two.expenses.length === 1 && two.expenses[0].paidTo === 'IRCTC', 'every word must match the same item');
    assert(SI.search('#tri', { expenses: list }).tags[0].tag === 'trip', 'tags are searchable with a hash');
    assert(SI.search('nilima', { expenses: list, staff }).staff.length === 1, 'staff match by name');
    assert(SI.search('   ', { expenses: list }).expenses.length === 0, 'blank input finds nothing');
}

console.log('\n--- TEST 6: savings goals ---');
{
    const m = SI.monthSurplus(ledger, '2026-06', isIncome);
    assert(m.income === 50000 && m.spend === 4849 && m.surplus === 45151, `June surplus is income minus spend (${m.surplus})`);
    const p = SI.goalProgress({ target: 60000, saved: 15000, targetDate: '2027-06-01' }, new Date(2026, 11, 8));
    assert(p.pct === 25 && p.remaining === 45000 && p.monthsLeft === 6 && p.perMonth === 7500 && !p.done && !p.overdue, 'progress, months left and the monthly need are right');
    const late = SI.goalProgress({ target: 1000, saved: 100, targetDate: '2026-01-01' }, new Date(2026, 11, 8));
    assert(late.overdue && late.monthsLeft === 0 && late.perMonth === 900, 'a missed date is overdue with the balance due now');
    const done = SI.goalProgress({ target: 1000, saved: 1200 }, new Date(2026, 11, 8));
    assert(done.done && done.pct === 100 && done.remaining === 0 && done.perMonth === 0, 'a reached goal is capped at 100%');
    assert(SI.goalProgress({ target: 0, saved: 0 }).pct === 0, 'a zero target does not divide by zero');
}

console.log('\n--- TEST 7: speech to the quick-add line ---');
{
    const n = SI.normalizeSpeech;
    assert(n('Zomato four eighty UPI dinner') === 'zomato 480 upi dinner', 'spoken digits run together: four eighty is 480');
    assert(n('paid five hundred rupees cash to DMart') === '500 cash dmart', 'filler words and "rupees" go, scale words multiply');
    assert(n('two thousand five hundred card Amazon') === '2500 card amazon', 'thousand and hundred add up');
    assert(n('twenty four hundred') === '2400' && n('twelve fifty') === '1250' && n('one lakh twenty thousand') === '120000', 'tens, hundreds and lakhs');
    assert(n('Swiggy 480 UPI') === 'swiggy 480 upi', 'digits already spoken as digits pass through');
    assert(n('one thousand and fifty petrol') === '1050 petrol', '"and" inside a number is ignored');
    assert(n('') === '' && n(null) === '', 'nothing said is an empty line');
}

console.log('\n--- TEST 8: custom date range ---');
{
    const today = new Date(2026, 11, 7);
    const r = SI.dateRange;
    assert(JSON.stringify(r('2026-12-01', '2026-12-05', today)) === '{"from":"2026-12-01","to":"2026-12-05"}', 'a normal pair is kept');
    assert(JSON.stringify(r('2026-12-05', '2026-12-01', today)) === '{"from":"2026-12-01","to":"2026-12-05"}', 'reversed dates are swapped');
    assert(JSON.stringify(r('2026-12-03', '', today)) === '{"from":"2026-12-03","to":"2026-12-07"}', 'a blank To runs up to today');
    assert(JSON.stringify(r('', '2026-11-20', today)) === '{"from":"2026-11-20","to":"2026-11-20"}', 'a blank From means that single day');
    assert(JSON.stringify(r('2027-01-10', '', today)) === '{"from":"2027-01-10","to":"2027-01-10"}', 'a future From with no To is that day, not a reversed range');
    assert(r('', '', today) === null && r('next week', 'soon', today) === null, 'nothing usable is null');
}

console.log(`\n====================================================\nTest Results: ${passed} PASSED, ${failed} FAILED\n====================================================`);
process.exit(failed ? 1 : 0);
