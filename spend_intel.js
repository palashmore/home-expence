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

    // Tags: free-form labels that cut across categories. One canonical form
    // on both sides of the API: lowercase, no '#', spaces to '-', at most 10.
    function normalizeTags(raw) {
        const parts = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,\n]/) : []);
        const out = [];
        for (const p of parts) {
            const t = String(p || '').trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '').slice(0, 24);
            if (t && !out.includes(t)) out.push(t);
            if (out.length >= 10) break;
        }
        return out;
    }
    function tagTotals(list) {
        const m = {};
        for (const e of (list || [])) {
            if (!e || e.isDeleted) continue;
            for (const t of (e.tags || [])) { m[t] = m[t] || { tag: t, total: 0, count: 0 }; m[t].total += amt(e); m[t].count++; }
        }
        return Object.values(m).sort((a, b) => b.total - a.total);
    }

    // One box for everything: every token must appear somewhere in the item.
    function search(q, o) {
        o = o || {};
        const tokens = String(q || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
        const empty = { expenses: [], vendors: [], tags: [], staff: [], bills: [] };
        if (!tokens.length) return empty;
        const hit = (hay) => { const h = String(hay).toLowerCase(); return tokens.every(t => h.includes(t)); };
        const items = (o.expenses || []).filter(e => e && !e.isDeleted);
        const hay = (e) => [e.date, e.amount, e.category, e.paidBy, vendorOf(e), e.notes || e.description, e.paymentMethod, (e.tags || []).map(t => '#' + t).join(' ')]
            .filter(v => v !== undefined && v !== null && v !== '').join(' ');
        const expenses = items.filter(e => hit(hay(e))).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, o.limit || 20);
        const vend = {};
        for (const e of items) {
            const v = vendorOf(e);
            if (!v || !hit(v)) continue;
            const k = v.toLowerCase();
            vend[k] = vend[k] || { vendor: v, count: 0, total: 0 };
            vend[k].count++; vend[k].total += amt(e);
        }
        const tagCount = {};
        for (const e of items) for (const t of (e.tags || [])) if (hit('#' + t)) tagCount[t] = (tagCount[t] || 0) + 1;
        return {
            expenses,
            vendors: Object.values(vend).sort((a, b) => b.count - a.count).slice(0, 5),
            tags: Object.keys(tagCount).map(t => ({ tag: t, count: tagCount[t] })).sort((a, b) => b.count - a.count).slice(0, 8),
            staff: (o.staff || []).filter(s => s && hit([s.name, s.shortName, s.category, s.role].filter(Boolean).join(' '))).slice(0, 5),
            bills: (o.bills || []).filter(b => b && hit([b.name, b.category].filter(Boolean).join(' '))).slice(0, 5)
        };
    }

    // Savings goals are funded from what a month left over.
    function monthSurplus(list, key, isIncome) {
        let income = 0, spend = 0;
        for (const e of (list || [])) {
            if (!e || e.isDeleted || monthKeyOf(e) !== key) continue;
            if (isIncome && isIncome(e)) income += amt(e); else spend += amt(e);
        }
        return { income, spend, surplus: income - spend };
    }
    function goalProgress(goal, today) {
        const target = Number(goal && goal.target) || 0;
        const saved = Number(goal && goal.saved) || 0;
        const remaining = Math.max(0, target - saved);
        const t = today || new Date();
        let monthsLeft = 0;
        if (goal && goal.targetDate) {
            const [y, m] = String(goal.targetDate).split('-').map(Number);
            monthsLeft = Math.max(0, (y - t.getFullYear()) * 12 + (m - 1 - t.getMonth()));
        }
        return {
            target, saved, remaining,
            pct: target > 0 ? Math.min(100, Math.round(saved / target * 100)) : 0,
            done: target > 0 && saved >= target,
            monthsLeft,
            perMonth: remaining > 0 ? (monthsLeft > 0 ? remaining / monthsLeft : remaining) : 0,
            overdue: !!(goal && goal.targetDate) && remaining > 0 && monthsLeft === 0 && String(goal.targetDate) < t.toISOString().slice(0, 10)
        };
    }

    // Speech to the quick-add line: number words become digits ("four eighty"
    // -> 480, "two thousand five hundred" -> 2500) and filler words go.
    const SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
    const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
    const SCALE = { hundred: 100, thousand: 1000, k: 1000, lakh: 100000, lakhs: 100000, lac: 100000, crore: 10000000 };
    const FILLER = new Set(['paid', 'spent', 'pay', 'add', 'rupees', 'rupee', 'rs', 'rupaye', 'rupaiya', 'ka', 'ke', 'ko', 'ki', 'me', 'mein', 'se', 'to', 'for', 'on', 'at', 'of', 'the', 'a', 'an', 'by', 'via', 'through', 'and', 'expense', 'entry']);
    function numberWordsToDigits(words) {
        // No scale word: spoken digits run together ("four eighty" is 480,
        // "twenty four" is 24, "twelve fifty" is 1250).
        if (!words.some(w => SCALE[w] !== undefined)) {
            let out = '';
            for (let i = 0; i < words.length; i++) {
                const w = words[i];
                if (TENS[w] !== undefined && i + 1 < words.length && SMALL[words[i + 1]] > 0 && SMALL[words[i + 1]] < 10) { out += TENS[w] + SMALL[words[i + 1]]; i++; }
                else out += (TENS[w] !== undefined ? TENS[w] : (SMALL[w] !== undefined ? SMALL[w] : w));
            }
            return out;
        }
        let total = 0, cur = 0;
        for (const w of words) {
            if (/^\d+(\.\d+)?$/.test(w)) cur += Number(w);
            else if (SMALL[w] !== undefined) cur += SMALL[w];
            else if (TENS[w] !== undefined) cur += TENS[w];
            else if (w === 'hundred') cur = (cur || 1) * 100;
            else { total += (cur || 1) * SCALE[w]; cur = 0; }
        }
        return String(total + cur);
    }
    function normalizeSpeech(text) {
        const words = String(text || '').toLowerCase().replace(/[^a-z0-9.\s]/g, ' ').split(/\s+/).filter(Boolean);
        const isNum = (w) => SMALL[w] !== undefined || TENS[w] !== undefined || SCALE[w] !== undefined || /^\d+(\.\d+)?$/.test(w);
        const out = [];
        for (let i = 0; i < words.length;) {
            if (!isNum(words[i])) { if (!FILLER.has(words[i])) out.push(words[i]); i++; continue; }
            const run = [];
            while (i < words.length && (isNum(words[i]) || (words[i] === 'and' && run.length && i + 1 < words.length && isNum(words[i + 1])))) { if (words[i] !== 'and') run.push(words[i]); i++; }
            out.push(numberWordsToDigits(run));
        }
        return out.join(' ');
    }

    // A custom date range as the user typed it: either end may be blank, and
    // they may be the wrong way round. Returns null when both are blank.
    function dateRange(from, to, today) {
        const ok = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v).getTime());
        let a = ok(from) ? String(from) : '';
        let b = ok(to) ? String(to) : '';
        if (!a && !b) return null;
        const t = today || new Date();
        const todayKey = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
        if (!a) a = b;
        if (!b) b = a > todayKey ? a : todayKey;
        if (a > b) [a, b] = [b, a];
        return { from: a, to: b };
    }

    const api = { whatChanged, vendorProfile, subscriptions, shiftMonth, normalizeTags, tagTotals, search, monthSurplus, goalProgress, normalizeSpeech, dateRange };
    root.SpendIntel = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
