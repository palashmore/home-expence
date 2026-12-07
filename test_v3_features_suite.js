// v3 features: recurring-bill auto-post, category budget alerts and the staff
// advance ledger. Run through ./run_tests.sh (scratch data, no cloud sync).
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const ADMIN = { username: 'admin', password: 'Admin@123' };
const OWNER = { username: 'palash', password: 'Palash@123' };

let passed = 0, failed = 0;
function assert(cond, msg) {
    console.log(`  ${cond ? '✅ PASS' : '❌ FAIL'}: ${msg}`);
    if (cond) passed++; else failed++;
}
async function login(u) {
    const res = await fetch(`${BASE_URL}/api/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', ...u })
    });
    const json = await res.json();
    if (!json.token) throw new Error(`login failed for ${u.username}`);
    return json.token;
}
const authed = (t) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` });
async function api(path, token, body, method) {
    const res = await fetch(`${BASE_URL}${path}`, {
        method: method || (body ? 'POST' : 'GET'), headers: authed(token),
        body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function testAutoPost() {
    console.log('\n--- TEST 1: a bill marked autoPost is recorded once on its due day ---');
    const notifications = require('./api/notifications.js');
    const today = new Date(2026, 5, 15);
    const bill = { id: 'bill-t', name: 'Test Rent', category: 'Rent', dueDay: 10, approxAmount: 5000, autoPost: true };
    const cfg = { recurringBills: [bill], familyMembers: ['Asha'], paymentMethods: ['Cash'], splitRules: ['Household Expense'] };
    const due = notifications.dueBillsToPost({ config: cfg, expenses: [], today });
    assert(due.length === 1 && due[0].amount === 5000 && due[0].billId === 'bill-t' && due[0].paidBy === 'Asha' && due[0].date === '2026-06-15',
        'past the due day with nothing recorded, the bill is posted with the household defaults');
    assert(notifications.dueBillsToPost({ config: cfg, expenses: [], today: new Date(2026, 5, 9) }).length === 0,
        'before the due day nothing is posted');
    assert(notifications.dueBillsToPost({ config: cfg, expenses: [{ date: '2026-06-12', billId: 'bill-t', amount: 5000 }], today }).length === 0,
        'already posted this month: not posted again');
    assert(notifications.dueBillsToPost({ config: cfg, expenses: [{ date: '2026-06-12', category: 'Rent', amount: 5000 }], today }).length === 0,
        'paid by hand this month: not posted');
    assert(notifications.dueBillsToPost({ config: { recurringBills: [{ ...bill, autoPost: false }] }, expenses: [], today }).length === 0,
        'a bill without autoPost is left to the reminder');

    // End to end through the scan, against the scratch data.
    const owner = await login(OWNER);
    const admin = await login(ADMIN);
    const before = (await api('/api/config', owner)).json.data || (await api('/api/config', owner)).json;
    const originalBills = Array.isArray(before.recurringBills) ? before.recurringBills : [];
    const live = { id: `bill-auto-${Date.now()}`, name: `AutoPost Probe ${Date.now()}`, category: 'Flat Maintenance', dueDay: 1, approxAmount: 1234.5, icon: '🏢', autoPost: true };
    const setCfg = await api('/api/config', owner, { recurringBills: [...originalBills, live] });
    assert(setCfg.status === 200 && (setCfg.json.data || {}).recurringBills.some(b => b.id === live.id && b.autoPost === true),
        'the autoPost flag survives the config save');

    const run1 = await api('/api/notifications?action=check_and_send', admin);
    const run2 = await api('/api/notifications?action=check_and_send', admin);
    const list = (await api('/api/expenses', owner)).json.data || [];
    const posted = list.filter(e => e.billId === live.id);
    assert(run1.status === 200 && Number(run1.json.result && run1.json.result.autoPosted) >= 1, `the first scan posted it (autoPosted=${run1.json.result && run1.json.result.autoPosted})`);
    assert(posted.length === 1 && Number(posted[0].amount) === 1234.5 && posted[0].paidTo === live.name,
        `exactly one expense exists after two scans (found ${posted.length})`);
    assert(run2.status === 200, 'the second scan still answers 200');

    for (const e of posted) await api(`/api/expenses?id=${encodeURIComponent(e.id)}`, owner, null, 'DELETE');
    await api('/api/config', owner, { recurringBills: originalBills });
}

async function testBudgetAlert() {
    console.log('\n--- TEST 2: crossing 80% of a category cap notifies the household ---');
    const owner = await login(OWNER);
    const catName = `Probe Cap ${Date.now()}`;
    const add = await api('/api/config', owner, { action: 'add_category', category: { name: catName, icon: '🧪', type: 'expense' } });
    assert(add.status === 200 || add.status === 201, `the probe category is created (${add.status})`);
    const cap = await api('/api/config', owner, { action: 'update_category_budget', categoryName: catName, monthlyBudgetCap: 1000 });
    assert(cap.status === 200, 'a cap of 1000 is set on it');

    const date = new Date().toISOString().slice(0, 10);
    const mk = (amount) => api('/api/expenses', owner, { date, amount, category: catName, paidBy: 'Palash', paidTo: 'Probe', paymentMethod: 'Cash', notes: 'cap probe' });
    const e1 = await mk(500);
    const e2 = await mk(350);
    const e3 = await mk(300);
    assert(e1.status === 200 && e2.status === 200 && e3.status === 200, 'three expenses are recorded (500, 350, 300)');

    const notifs = ((await api('/api/notifications?action=list_in_app', owner)).json.data || []);
    const alerts = notifs.filter(n => n.type === 'BUDGET_ALERT' && String(n.title).includes(catName));
    assert(alerts.some(n => /85%/.test(n.title)), `the 850 crossing raised an 80% alert (${alerts.map(n => n.title).join(' | ') || 'none'})`);
    assert(alerts.some(n => /over its monthly budget/.test(n.title)), 'the 1150 crossing raised the over-budget alert');
    assert(alerts.length === 2, `and nothing else (${alerts.length} alerts)`);

    for (const r of [e1, e2, e3]) {
        const id = r.json.data && r.json.data.id;
        if (id) await api(`/api/expenses?id=${encodeURIComponent(id)}`, owner, null, 'DELETE');
    }
}

async function testAdvances() {
    console.log('\n--- TEST 3: the staff advance ledger ---');
    const owner = await login(OWNER);
    const staff = 'Advance Probe Staff';
    const bad = await api('/api/attendance', owner, { action: 'saveAdvances', staff, advances: [{ date: '2026-06-01', amount: -5 }] });
    assert(bad.status === 422, `a negative advance is refused (${bad.status})`);
    const ok = await api('/api/attendance', owner, {
        action: 'saveAdvances', staff,
        advances: [{ date: '2026-06-01', amount: 3000, installment: 1000, note: 'festival' }]
    });
    assert(ok.status === 200 && ok.json.data[staff].advances.length === 1 && ok.json.data[staff].advances[0].installment === 1000,
        'a valid advance is stored with its instalment');
    const month = await api('/api/attendance', owner, { staff, month: '2026-06', days: {}, bonus: 0, notes: '', advanceRecovered: 1000 });
    assert(month.status === 200 && month.json.data[staff].months['2026-06'].advanceRecovered === 1000 && month.json.data[staff].advances.length === 1,
        'the month keeps what it recovered and the ledger survives a month save');
    const got = (await api('/api/attendance', owner)).json.data || {};
    assert(got[staff] && got[staff].advances[0].note === 'festival', 'the ledger reads back');
    const cleared = await api('/api/attendance', owner, { action: 'saveAdvances', staff, advances: [] });
    assert(cleared.status === 200 && cleared.json.data[staff].advances.length === 0, 'the ledger can be emptied');
}

(async () => {
    try {
        await testAutoPost();
        await testBudgetAlert();
        await testAdvances();
    } catch (e) {
        console.error('suite crashed:', e);
        failed++;
    }
    console.log(`\n====================================================\nTest Results: ${passed} PASSED, ${failed} FAILED\n====================================================`);
    process.exit(failed ? 1 : 0);
})();
