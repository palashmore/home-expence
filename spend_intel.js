// Spend intelligence: month-over-month changes, vendor profiles and
// subscription detection. Pure functions over the expense list with no DOM,
// so Node can test them (test_spend_intel_suite.js) and both dashboard
// designs render the same figures.
(function (root) {
    'use strict';

    const monthKeyOf = (e) => String((e && e.date) || '').slice(0, 7);
    const vendorOf = (e) => String((e && (e.paidTo || e.vendor)) || '').trim();
    const amt = (e) => Number(e && e.amount) || 0;
    const pad = (n) => String(n).padStart(2, '0');

    function spendItems(list, isIncome) {
        return (list || []).filter(e => e && !e.isDeleted && e.date && !(isIncome && isIncome(e)));
    }
    function sumBy(list, keyFn) {
        const m = {};
        for (const e of list) { const k = keyFn(e) || 'Other'; m[k] = (m[k] || 0) + amt(e); }
        return m;
    }
    function shiftMonth(key, delta) {
        const [y, m] = String(key).split('-').map(Number);
        const d = new Date(y, m - 1 + delta, 1);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    }

    // The categories that grew (and shrank) most from prevKey to curKey, each
    // rise with the vendors behind it.
    function whatChanged(list, curKey, prevKey, isIncome) {
        prevKey = prevKey || shiftMonth(curKey, -1);
        const items = spendItems(list, isIncome);
        const cur = items.filter(e => monthKeyOf(e) === curKey);
        const prev = items.filter(e => monthKeyOf(e) === prevKey);
        const cc = sumBy(cur, e => e.category);
        const pc = sumBy(prev, e => e.category);
        const rows = Object.keys(Object.assign({}, cc, pc)).map(cat => {
            const inCat = (e) => (e.category || 'Other') === cat;
            const cv = sumBy(cur.filter(inCat), vendorOf);
            const pv = sumBy(prev.filter(inCat), vendorOf);
            const vendors = Object.keys(Object.assign({}, cv, pv))
                .map(v => ({ vendor: v, delta: (cv[v] || 0) - (pv[v] || 0), current: cv[v] || 0 }))
                .filter(x => x.vendor && x.vendor !== 'Other' && x.delta > 0)
                .sort((a, b) => b.delta - a.delta)
                .slice(0, 3);
            return { category: cat, current: cc[cat] || 0, previous: pc[cat] || 0, delta: (cc[cat] || 0) - (pc[cat] || 0), vendors };
        });
        return {
            curKey,
            prevKey,
            curTotal: cur.reduce((s, e) => s + amt(e), 0),
            prevTotal: prev.reduce((s, e) => s + amt(e), 0),
            up: rows.filter(r => r.delta > 0).sort((a, b) => b.delta - a.delta).slice(0, 3),
            down: rows.filter(r => r.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 3)
        };
    }

    // Everything the household has paid one vendor: totals, average ticket,
    // how often, the last six months and the latest payments.
    function vendorProfile(list, vendor, isIncome) {
        const v = String(vendor || '').trim().toLowerCase();
        const items = spendItems(list, isIncome)
            .filter(e => vendorOf(e).toLowerCase() === v)
            .sort((a, b) => String(b.date).localeCompare(String(a.date)));
        const total = items.reduce((s, e) => s + amt(e), 0);
        const byMonth = sumBy(items, monthKeyOf);
        const keys = Object.keys(byMonth).sort();
        let span = 1;
        if (keys.length > 1) {
            const [y1, m1] = keys[0].split('-').map(Number);
            const [y2, m2] = keys[keys.length - 1].split('-').map(Number);
            span = (y2 - y1) * 12 + (m2 - m1) + 1;
        }
        const cats = sumBy(items, e => e.category);
        return {
            vendor: items.length ? vendorOf(items[0]) : String(vendor || '').trim(),
            count: items.length,
            total,
            average: items.length ? total / items.length : 0,
            perMonth: items.length / span,
            first: items.length ? items[items.length - 1].date : null,
            last: items.length ? items[0].date : null,
            topCategory: Object.keys(cats).sort((a, b) => cats[b] - cats[a])[0] || '',
            months: keys.slice(-6).map(k => ({ key: k, total: byMonth[k] })),
            recent: items.slice(0, 8)
        };
    }

    // Same vendor, same rounded amount, in at least minMonths distinct months
    // of the last `window` months, and not already a configured bill or an
    // excluded category (staff pay).
    function subscriptions(list, opts) {
        const o = Object.assign({ today: new Date(), window: 6, minMonths: 3, bills: [], excludeCategories: [], isIncome: null }, opts || {});
        const nowKey = `${o.today.getFullYear()}-${pad(o.today.getMonth() + 1)}`;
        const fromKey = shiftMonth(nowKey, -(o.window - 1));
        const billNames = o.bills.map(b => String((b && b.name) || '').trim().toLowerCase()).filter(Boolean);
        const billCats = o.bills.map(b => String((b && b.category) || '').trim().toLowerCase()).filter(Boolean);
        const excluded = new Set(o.excludeCategories.map(c => String(c).toLowerCase()));
        const groups = {};
        for (const e of spendItems(list, o.isIncome)) {
            const k = monthKeyOf(e);
            const v = vendorOf(e);
            if (!v || k < fromKey || k > nowKey) continue;
            const key = v.toLowerCase() + '|' + Math.round(amt(e));
            (groups[key] = groups[key] || []).push(e);
        }
        const out = [];
        for (const key of Object.keys(groups)) {
            const g = groups[key].sort((a, b) => String(a.date).localeCompare(String(b.date)));
            const months = Array.from(new Set(g.map(monthKeyOf)));
            if (months.length < o.minMonths) continue;
            const latest = g[g.length - 1];
            const vendor = vendorOf(latest);
            const vl = vendor.toLowerCase();
            const category = String(latest.category || '');
            if (excluded.has(category.toLowerCase())) continue;
            if (billNames.some(n => vl.includes(n) || n.includes(vl)) || billCats.includes(category.toLowerCase())) continue;
            const days = g.map(e => Number(String(e.date).slice(8, 10)) || 1).sort((a, b) => a - b);
            const amount = Math.round(amt(latest));
            out.push({ vendor, amount, category, months, lastDate: latest.date, dueDay: days[Math.floor(days.length / 2)], yearly: amount * 12 });
        }
        return out.sort((a, b) => b.months.length - a.months.length || b.amount - a.amount);
    }

    const api = { whatChanged, vendorProfile, subscriptions, shiftMonth };
    root.SpendIntel = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
