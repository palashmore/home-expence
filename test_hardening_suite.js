// Server hardening: static allowlist, security headers, sign-in throttle and
// the ETag on the expense list.
//
// Before the allowlist, GET /data/users.json and /data/gharkhata.json were
// served to anyone - every password hash and every household's ledger - on
// the production URL as well, because vercel.json bundles data/ into the
// function. Run through ./run_tests.sh.
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const OWNER = { username: 'palash', password: 'Palash@123' };

let passed = 0, failed = 0;
function assert(cond, msg) {
    console.log(`  ${cond ? '✅ PASS' : '❌ FAIL'}: ${msg}`);
    if (cond) passed++; else failed++;
}

async function testStaticAllowlist() {
    console.log('\n--- TEST 1: only declared assets are served ---');
    for (const p of ['/data/users.json', '/data/gharkhata.json', '/data/households/H001/expenses.json', '/api/_storage.js', '/package.json', '/.env.example', '/test_password_suite.js']) {
        const res = await fetch(`${BASE_URL}${p}`);
        const body = await res.text();
        const ct = res.headers.get('content-type') || '';
        assert(ct.startsWith('text/html') && !body.includes('passwordHash') && !body.includes('"expenses"'), `${p} returns the app shell, not the file`);
    }
    for (const p of ['/styles.css', '/tracker_app.js', '/manifest.json', '/icon-192.png']) {
        const res = await fetch(`${BASE_URL}${p}`);
        assert(res.status === 200 && !(res.headers.get('content-type') || '').startsWith('text/html'), `${p} is still served as itself`);
    }
}

async function testSecurityHeaders() {
    console.log('\n--- TEST 2: security headers on page and API ---');
    for (const p of ['/', '/api/auth']) {
        const res = await fetch(`${BASE_URL}${p}`);
        const csp = res.headers.get('content-security-policy') || '';
        assert(csp.includes("default-src 'self'") && csp.includes("frame-ancestors 'none'"), `${p} carries a Content-Security-Policy`);
        assert(res.headers.get('x-content-type-options') === 'nosniff', `${p} carries X-Content-Type-Options`);
        assert(res.headers.get('x-frame-options') === 'DENY', `${p} carries X-Frame-Options`);
        assert(/microphone=\(self\)/.test(res.headers.get('permissions-policy') || ''), `${p} allows the microphone for voice entry, nothing else`);
        assert(!!res.headers.get('referrer-policy'), `${p} carries Referrer-Policy`);
    }
    // The worker proxies every page sub-resource through its own fetch(), which
    // the worker script's CSP governs; with the page policy applied, the CDN
    // scripts failed on every visit after the first.
    const sw = await fetch(`${BASE_URL}/sw.js`);
    assert(sw.status === 200 && !sw.headers.get('content-security-policy') && sw.headers.get('x-content-type-options') === 'nosniff',
        'sw.js carries the other headers but no Content-Security-Policy');
}

async function testLoginThrottle() {
    console.log('\n--- TEST 3: repeated failed sign-ins are throttled ---');
    const attempt = () => fetch(`${BASE_URL}/api/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', username: 'throttle-probe-nobody', password: 'wrong' })
    });
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await attempt()).status);
    assert(statuses.slice(0, 10).every(s => s === 401), `first 10 failures answer 401 (${statuses.slice(0, 10).join(',')})`);
    const last = await attempt();
    assert(statuses[10] === 429 && last.status === 429, `11th and later answer 429 (${statuses[10]}, ${last.status})`);
    assert(Number(last.headers.get('retry-after')) > 0, 'a Retry-After header says how long');
    // A different username from the same address is not affected.
    const other = await fetch(`${BASE_URL}/api/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', ...OWNER })
    });
    assert(other.status === 200, 'another account signs in normally from the same address');
}

async function testExpenseEtag() {
    console.log('\n--- TEST 4: an unchanged ledger answers 304 ---');
    const login = await fetch(`${BASE_URL}/api/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', ...OWNER })
    });
    const token = (await login.json()).token;
    const headers = { Authorization: `Bearer ${token}` };
    const first = await fetch(`${BASE_URL}/api/expenses`, { headers });
    const etag = first.headers.get('etag');
    const body = await first.json();
    assert(first.status === 200 && body.success && Array.isArray(body.data), 'the list still comes back as before');
    assert(!!etag && etag.startsWith('W/"'), `the list carries a weak ETag (${etag})`);
    const second = await fetch(`${BASE_URL}/api/expenses`, { headers: { ...headers, 'If-None-Match': etag } });
    assert(second.status === 304 && (await second.text()) === '', 'the same ETag answers 304 with an empty body');
    const stale = await fetch(`${BASE_URL}/api/expenses`, { headers: { ...headers, 'If-None-Match': 'W/"stale"' } });
    assert(stale.status === 200, 'a stale ETag gets the full list');
    const noAuth = await fetch(`${BASE_URL}/api/expenses`, { headers: { 'If-None-Match': etag } });
    assert(noAuth.status === 401, 'the ETag never bypasses authentication');
}

(async () => {
    try {
        await testStaticAllowlist();
        await testSecurityHeaders();
        await testLoginThrottle();
        await testExpenseEtag();
    } catch (e) {
        console.error('suite crashed:', e);
        failed++;
    }
    console.log(`\n====================================================\nTest Results: ${passed} PASSED, ${failed} FAILED\n====================================================`);
    process.exit(failed ? 1 : 0);
})();
