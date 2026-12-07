// v4 features: tags on expenses and savings goals, through the API.
// Run through ./run_tests.sh (scratch data, no cloud sync).
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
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

async function testTags() {
    console.log('\n--- TEST 1: tags travel with an expense and come back canonical ---');
    const owner = await login(OWNER);
    const base = { date: '2026-06-03', amount: 321, category: 'Shopping & Miscellaneous', paidBy: 'Palash', paidTo: 'Tag Probe', paymentMethod: 'Cash', notes: 'tag probe' };
    const created = await api('/api/expenses', owner, { ...base, tags: ['#Trip', 'Diwali 2026', 'trip', '<b>x</b>'] });
    const id = created.json.data && created.json.data.id;
    assert(created.status === 200 && id, 'the expense is created');
    assert(JSON.stringify(created.json.data.tags) === JSON.stringify(['trip', 'diwali-2026', 'bxb']),
        `tags are stored lowercase, de-hashed, hyphenated, unique and stripped (${JSON.stringify(created.json.data.tags)})`);

    const list = (await api('/api/expenses', owner)).json.data || [];
    const stored = list.find(e => e.id === id);
    assert(stored && Array.isArray(stored.tags) && stored.tags.length === 3, 'the list endpoint returns the tags');

    const edited = await api('/api/expenses', owner, { ...stored, amount: 322, tags: undefined }, 'PUT');
    assert(edited.status === 200 && JSON.stringify(edited.json.data.tags) === JSON.stringify(stored.tags), 'an edit that does not mention tags keeps them');

    const cleared = await api('/api/expenses', owner, { ...edited.json.data, tags: [] }, 'PUT');
    assert(cleared.status === 200 && Array.isArray(cleared.json.data.tags) && cleared.json.data.tags.length === 0, 'an empty list clears them');

    const plain = await api('/api/expenses', owner, { ...base, paidTo: 'Tag Probe 2' });
    assert(plain.status === 200 && Array.isArray(plain.json.data.tags) && plain.json.data.tags.length === 0, 'an expense without tags gets an empty list, not undefined');

    for (const e of [id, plain.json.data && plain.json.data.id]) if (e) await api(`/api/expenses?id=${encodeURIComponent(e)}`, owner, null, 'DELETE');
}

async function testGoals() {
    console.log('\n--- TEST 2: savings goals are validated and stored in the household config ---');
    const owner = await login(OWNER);
    const before = (await api('/api/config', owner)).json.data || {};
    const original = Array.isArray(before.savingsGoals) ? before.savingsGoals : [];

    const bad = await api('/api/config', owner, { savingsGoals: [{ name: '', target: 0 }] });
    assert(bad.status === 422 && /name/i.test(bad.json.error || '') && /target/i.test(bad.json.error || ''), `an empty name and a zero target are refused (${bad.status})`);
    const badDate = await api('/api/config', owner, { savingsGoals: [{ name: 'Car', target: 5000, targetDate: 'next year' }] });
    assert(badDate.status === 422, 'a malformed date is refused');
    const notList = await api('/api/config', owner, { savingsGoals: { name: 'Car' } });
    assert(notList.status === 422, 'goals must be a list');

    const good = await api('/api/config', owner, { savingsGoals: [...original, { name: '  Emergency fund ', target: '60000', targetDate: '2027-06-01' }] });
    assert(good.status === 200, 'a valid goal is accepted');
    const after = (await api('/api/config', owner)).json.data || {};
    const goal = (after.savingsGoals || []).find(g => g.name === 'Emergency fund');
    assert(goal && goal.id && goal.target === 60000 && goal.saved === 0 && goal.targetDate === '2027-06-01' && goal.createdAt,
        `the stored goal has an id, numeric target, saved 0 and the date (${JSON.stringify(goal)})`);

    const funded = await api('/api/config', owner, { savingsGoals: (after.savingsGoals || []).map(g => g.id === goal.id ? { ...g, saved: 2500 } : g) });
    const again = (await api('/api/config', owner)).json.data || {};
    const g2 = (again.savingsGoals || []).find(g => g.id === goal.id);
    assert(funded.status === 200 && g2 && g2.saved === 2500 && g2.id === goal.id, 'adding money keeps the id and updates saved');

    const sections = await api('/api/config', owner, { dashboardUi: { ...(before.dashboardUi || {}), sections: { ...((before.dashboardUi || {}).sections || {}), goals: false } } });
    assert(sections.status === 200, "the 'goals' dashboard section is a known key");

    await api('/api/config', owner, { savingsGoals: original, dashboardUi: before.dashboardUi || {} });
    const restored = (await api('/api/config', owner)).json.data || {};
    assert((restored.savingsGoals || []).length === original.length, 'the config is restored');
}

(async () => {
    try {
        await testTags();
        await testGoals();
    } catch (e) {
        console.error('Suite crashed:', e);
        failed++;
    }
    console.log(`\n====================================================\nTest Results: ${passed} PASSED, ${failed} FAILED\n====================================================`);
    process.exit(failed ? 1 : 0);
})();
