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

console.log(`\n====================================================\nTest Results: ${passed} PASSED, ${failed} FAILED\n====================================================`);
process.exit(failed ? 1 : 0);
