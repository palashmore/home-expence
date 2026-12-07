// Web Push Notification & Closed-App Mobile Alerts System (/api/notifications)
// Multi-Tenant Household-Scoped Device Push Dispatcher
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const crypto = require('crypto');
const cloudSync = require('./_cloud_sync');
const db = require('./_db');
const { authenticateRequest, sessionCan } = require('./auth');
const { PERMISSIONS: P } = require('./_permissions');
const storage = require('./_storage');
const paths = require('./_paths');

const DATA_DIR = paths.DATA_DIR;
const VAPID_FILE = path.join(DATA_DIR, 'vapid_keys.json');
const SUBS_FILE = path.join(DATA_DIR, 'push_subscriptions.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

// Resolve VAPID keys: environment first, then the on-disk file, and only as a
// last resort generate a throwaway pair.
//
// The env var matters on serverless. There the filesystem is read-only, so the
// write below silently fails and a fresh key pair is generated on every cold
// start. Every push subscription a device made is bound to the public key it
// saw, so the next cold start invalidates all of them and notifications stop
// arriving with no visible error. Setting VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY
// pins one pair for the life of the deployment.
let vapidKeys = null;
let vapidSource = 'generated';

if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapidKeys = {
        publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
        privateKey: process.env.VAPID_PRIVATE_KEY.trim()
    };
    vapidSource = 'environment';
} else {
    try {
        if (fs.existsSync(VAPID_FILE)) {
            vapidKeys = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
            vapidSource = 'data/vapid_keys.json';
        }
    } catch (e) {}
}

if (!vapidKeys || !vapidKeys.publicKey || !vapidKeys.privateKey) {
    vapidKeys = webpush.generateVAPIDKeys();
    vapidSource = 'generated';
    let persisted = false;
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(VAPID_FILE, JSON.stringify(vapidKeys, null, 2), 'utf8');
        persisted = true;
    } catch (e) {}

    if (!persisted) {
        console.warn(
            '[Push] VAPID keys were generated in memory and could not be saved. ' +
            'Push subscriptions will break on the next cold start. ' +
            'Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to fix this.'
        );
    }
}

const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@homeexpenses.local';

try {
    webpush.setVapidDetails(VAPID_SUBJECT, vapidKeys.publicKey, vapidKeys.privateKey);
    if (process.env.NODE_ENV !== 'test') {
        console.log(`[Push] VAPID keys loaded from ${vapidSource}.`);
    }
} catch (e) {
    console.warn('VAPID initialization notice:', e.message);
}

// High-Priority Web Push Options (RFC 8030 compliant: Urgency: high guarantees heads-up banners on Android/Chrome)
const HIGH_PRIORITY_PUSH_OPTIONS = {
    TTL: 86400, // 24 hours
    urgency: 'high',
    headers: {
        'Urgency': 'high',
        'Topic': 'household_updates'
    }
};

// Helper: Read subscriptions
async function readSubscriptions() {
    try {
        const cloudData = await cloudSync.readJson('push_subscriptions.json');
        if (Array.isArray(cloudData)) return cloudData;
    } catch (e) {}

    try {
        if (fs.existsSync(SUBS_FILE)) {
            const raw = fs.readFileSync(SUBS_FILE, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        }
    } catch (e) {}
    return [];
}

// Helper: Save subscriptions
async function writeSubscriptions(list) {
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SUBS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) {}
    try {
        await cloudSync.writeJson('push_subscriptions.json', list);
    } catch (e) {}
}

// In-App Notification File per Household
function getHouseholdNotifsFile(householdId) {
    let dir;
    try {
        dir = storage.getHouseholdDir ? storage.getHouseholdDir(householdId) : path.join(DATA_DIR, 'households', householdId);
    } catch (e) {
        dir = path.join(DATA_DIR, 'households', householdId || 'H001');
    }
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, 'notifications.json');
}

function getHouseholdInAppNotifications(householdId, limit = 50) {
    try {
        const file = getHouseholdNotifsFile(householdId);
        if (fs.existsSync(file)) {
            const raw = fs.readFileSync(file, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed.slice(0, limit);
        }
    } catch (e) {}
    return [];
}

function recordHouseholdInAppNotification({ householdId, title, body, url, tag, actor, actorUserId = null, type = 'activity', amount = null, eventId = null }) {
    try {
        const file = getHouseholdNotifsFile(householdId);
        let list = [];
        if (fs.existsSync(file)) {
            try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
        }
        if (!Array.isArray(list)) list = [];

        const newRecord = {
            id: eventId || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            eventId: eventId || undefined,
            householdId: householdId || 'H001',
            title,
            body,
            url: url || '/#tab-expenses',
            tag: tag || `notif-${Date.now()}`,
            actor: actor || 'System',
            actorUserId: actorUserId || undefined,
            type,
            amount,
            timestamp: new Date().toISOString(),
            // The person who did it already knows. It stays in their activity
            // feed but is not an unread alert for them.
            readBy: actorUserId ? [actorUserId] : []
        };

        list.unshift(newRecord);
        if (list.length > 100) list = list.slice(0, 100);

        fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
        return newRecord;
    } catch (err) {
        console.warn('Warning recording in-app notification:', err.message);
        return null;
    }
}

// Dispatch push notification to all stored device subscriptions
async function sendPushToAll(payload) {
    const subs = await readSubscriptions();
    if (!subs.length) return { delivered: 0, removed: 0, total: 0 };

    let delivered = 0;
    const remainingSubs = [];
    const stringified = JSON.stringify(payload);

    for (const sub of subs) {
        try {
            await webpush.sendNotification(sub, stringified, HIGH_PRIORITY_PUSH_OPTIONS);
            delivered++;
            remainingSubs.push(sub);
        } catch (err) {
            console.warn(`Push to ${sub.endpoint?.slice(0, 35)}... error:`, err.statusCode || err.message);
            if (err.statusCode !== 404 && err.statusCode !== 410) {
                remainingSubs.push(sub);
            }
        }
    }

    if (remainingSubs.length !== subs.length) {
        await writeSubscriptions(remainingSubs);
    }

    return { delivered, removed: subs.length - remainingSubs.length, total: subs.length };
}

// Dispatch push notification to ALL linked household members (including actor confirmation)
async function sendPushToHouseholdMembers({ householdId, title, body, url, tag, excludeUserId, excludeUsername, actor, type = 'activity', amount = null }) {
    // One id for one logical event. The in-app record, the push payload and any
    // local notification all carry it, so the client can recognise the same
    // event arriving by three routes and show it once. Deduplicating on title or
    // text could not: the actor sees a different title from everyone else.
    const eventId = `evt_${householdId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    // 1. Record In-App notification for the household
    recordHouseholdInAppNotification({
        eventId,
        householdId,
        title,
        body,
        url,
        tag,
        actor: actor?.name || actor?.username || 'Household Member',
        actorUserId: actor?.userId || null,
        type,
        amount
    });

    // 2. Dispatch Closed-App Web Push Notification to ALL linked household members (including actor's devices)
    const subs = await readSubscriptions();
    if (!subs.length) {
        return { delivered: 0, total: 0, reason: 'no_subscriptions_stored' };
    }

    const cleanExcludeUsername = (excludeUsername || '').toLowerCase().trim();
    const cleanExcludeUserId = (excludeUserId || '').trim();

    // Target strictly members who belong to this household (Zero cross-household leakage)
    const targetSubs = subs.filter(sub => {
        const subHId = sub.householdId || (sub.user && sub.user.householdId);
        return subHId === householdId;
    });

    if (!targetSubs.length) {
        return { delivered: 0, total: 0, reason: 'no_recipient_subscribers' };
    }

    let delivered = 0;
    const remainingEndpoints = new Set();

    for (const sub of targetSubs) {
        try {
            const isActor = (cleanExcludeUsername && sub.username && sub.username.toLowerCase() === cleanExcludeUsername) ||
                            (cleanExcludeUserId && sub.userId && sub.userId === cleanExcludeUserId);

            // Personalize title for the actor vs other linked members
            let personalTitle = title;
            if (isActor) {
                if (type === 'EXPENSE_CREATE') {
                    personalTitle = amount ? `💰 Expense Added: ₹${Number(amount).toLocaleString('en-IN')}` : '💰 Expense Added';
                } else if (type === 'EXPENSE_UPDATE') {
                    personalTitle = amount ? `✏️ Expense Updated: ₹${Number(amount).toLocaleString('en-IN')}` : '✏️ Expense Updated';
                } else if (type === 'EXPENSE_DELETE') {
                    personalTitle = amount ? `🗑️ Expense Deleted: ₹${Number(amount).toLocaleString('en-IN')}` : '🗑️ Expense Deleted';
                } else if (type === 'STAFF_ATTENDANCE') {
                    personalTitle = '👩‍🍳 Staff Attendance Updated';
                } else if (type === 'CONFIG_UPDATE') {
                    personalTitle = '⚙️ Household Settings Updated';
                }
            }

            // Generate unique alert tag so notifications stack in the notification shade like Snapchat & WhatsApp
            const alertTag = tag || `expense-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

            const payload = JSON.stringify({
                title: personalTitle,
                body,
                url: url || '/#tab-expenses',
                tag: alertTag,
                eventId,
                householdId,
                actorUserId: actor?.userId || null,
                icon: '/icon-192.png',
                badge: '/icon-192.png',
                silent: false,
                // A routine "expense added" must not pin itself to the screen
                // until somebody swipes it away, nor buzz for a second.
                requireInteraction: false,
                vibrate: [120],
                timestamp: Date.now()
            });

            await webpush.sendNotification(sub, payload, HIGH_PRIORITY_PUSH_OPTIONS);
            delivered++;
            remainingEndpoints.add(sub.endpoint);
        } catch (err) {
            console.warn(`[Push Error] to ${sub.endpoint?.slice(0, 35)}...:`, err.statusCode || err.message);
            // 404/410 means expired/uninstalled; keep only if not expired
            if (err.statusCode !== 404 && err.statusCode !== 410) {
                remainingEndpoints.add(sub.endpoint);
            }
        }
    }

    // Prune expired endpoints from global subscription store
    const cleanedSubs = subs.filter(s => {
        if (targetSubs.some(t => t.endpoint === s.endpoint)) {
            return remainingEndpoints.has(s.endpoint);
        }
        return true;
    });

    if (cleanedSubs.length !== subs.length) {
        await writeSubscriptions(cleanedSubs);
    }

    // "delivered" means the push service accepted the message for that
    // subscription. No server can know whether the handset displayed it, so
    // this is deliberately not called a delivery confirmation.
    return {
        accepted: delivered,
        failed: targetSubs.length - delivered,
        expired: targetSubs.length - remainingEndpoints.size,
        total: targetSubs.length
    };
}

// Background Reminder Scanner: Evaluates bills & staff cutoffs
// How many days before a due date reminders begin, and how they repeat.
// Daily from REMINDER_LEAD_DAYS before the due day, on the day itself, and
// daily while overdue - stopping the moment a matching payment exists.
const REMINDER_LEAD_DAYS = 5;
const OVERDUE_REMINDER_DAYS = 7;

// Tags already dispatched today, so a cron that runs more than once - or
// anyone hitting the endpoint by hand - cannot send the same reminder twice.
const sentReminderTags = new Map();

function reminderAlreadySent(tag) {
    const today = new Date().toISOString().slice(0, 10);
    for (const [k, day] of sentReminderTags) {
        if (day !== today) sentReminderTags.delete(k);
    }
    return sentReminderTags.get(tag) === today;
}

function markReminderSent(tag) {
    sentReminderTags.set(tag, new Date().toISOString().slice(0, 10));
}

function clampDueDay(dueDay, year, month) {
    const lastDay = new Date(year, month, 0).getDate();
    return Math.min(Math.max(1, Number(dueDay) || 1), lastDay);
}

// Does a payment for this bill already exist in the current month?
function billLooksPaid(bill, monthExpenses) {
    const bCat = String(bill.category || '').trim().toLowerCase();
    const bName = String(bill.name || '').trim().toLowerCase();
    return monthExpenses.some(e => {
        const cat = String(e.category || '').trim().toLowerCase();
        const paidTo = String(e.paidTo || e.vendor || '').trim().toLowerCase();
        if (cat && bCat && (cat === bCat || cat.includes(bCat))) return true;
        if (paidTo && bName && paidTo.includes(bName)) return true;
        return false;
    });
}

// Build the reminders due for ONE household. Pure, so it can be tested
// against a fixed date without sending anything.
function buildHouseholdReminders({ config, expenses, today = new Date() }) {
    const out = [];
    const bills = Array.isArray(config && config.recurringBills) ? config.recurringBills : [];
    const staff = Array.isArray(config && config.staff) ? config.staff : [];

    const day = today.getDate();
    const month = today.getMonth() + 1;
    const year = today.getFullYear();
    const stamp = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const monthExpenses = (expenses || []).filter(e => {
        if (!e.date || e.isDeleted) return false;
        const d = new Date(e.date);
        return !isNaN(d.getTime()) && (d.getMonth() + 1) === month && d.getFullYear() === year;
    });

    const money = (n) => `\u20B9${Number(n || 0).toLocaleString('en-IN')}`;

    for (const bill of bills) {
        if (!bill || bill.active === false) continue;
        if (billLooksPaid(bill, monthExpenses)) continue;

        const dueDay = clampDueDay(bill.dueDay, year, month);
        const daysUntil = dueDay - day;

        // Outside the window in either direction: nothing to say today.
        if (daysUntil > REMINDER_LEAD_DAYS) continue;
        if (daysUntil < -OVERDUE_REMINDER_DAYS) continue;

        const amount = Number(bill.approxAmount !== undefined ? bill.approxAmount : bill.budgetedAmount) || 0;
        const amountPart = amount > 0 ? ` of about ${money(amount)}` : '';

        let title;
        let body;
        if (daysUntil > 0) {
            title = `\u{1F4C5} ${bill.name} due in ${daysUntil} day${daysUntil === 1 ? '' : 's'}`;
            body = `Payment${amountPart} is due on day ${dueDay}. It has not been recorded yet.`;
        } else if (daysUntil === 0) {
            title = `\u23F0 ${bill.name} is due today`;
            body = `Payment${amountPart} is due today and has not been recorded yet.`;
        } else {
            title = `\u26A0\uFE0F ${bill.name} is ${-daysUntil} day${daysUntil === -1 ? '' : 's'} overdue`;
            body = `Payment${amountPart} was due on day ${dueDay} and has not been recorded.`;
        }

        out.push({
            title,
            body,
            url: '/#tab-expenses',
            // The date is in the tag, so one reminder per bill per day.
            tag: `bill-${String(bill.id || bill.name).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${stamp}`,
            type: 'BILL_REMINDER'
        });
    }

    // Staff payday reminders follow the same window, from each member's own
    // cycle day, and only for staff this household configured.
    for (const st of staff) {
        if (!st || st.active === false) continue;
        const cycleDay = Number(st.billingCycleDay);
        if (!cycleDay || cycleDay < 1) continue;

        const category = String(st.category || st.name || '').trim();
        if (!category) continue;
        if (monthExpenses.some(e => String(e.category || '').trim().toLowerCase() === category.toLowerCase())) continue;

        const payday = clampDueDay(cycleDay, year, month);
        const daysUntil = payday - day;
        if (daysUntil > REMINDER_LEAD_DAYS || daysUntil < -OVERDUE_REMINDER_DAYS) continue;

        const person = String(st.shortName || st.name || category).trim();
        const salary = Number(st.baseSalary) || 0;
        const salaryPart = salary > 0 ? ` (${money(salary)})` : '';

        out.push({
            title: daysUntil > 0
                ? `\u{1F9D1}\u200D\u{1F373} ${person}'s salary due in ${daysUntil} day${daysUntil === 1 ? '' : 's'}`
                : daysUntil === 0
                    ? `\u{1F9D1}\u200D\u{1F373} ${person}'s salary is due today`
                    : `\u26A0\uFE0F ${person}'s salary is ${-daysUntil} day${daysUntil === -1 ? '' : 's'} overdue`,
            body: `Payday is day ${payday}${salaryPart}. Check attendance and record the payment.`,
            url: '/#tab-staff',
            tag: `salary-${category.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${stamp}`,
            type: 'SALARY_REMINDER'
        });
    }

    return out;
}

// Bills marked autoPost are recorded as expenses on (or after) their due day,
// once per month, so nobody retypes the same rent or maintenance entry. Pure
// for one household; autoPostDueBills below persists and notifies.
function dueBillsToPost({ config, expenses, today = new Date() }) {
    const bills = Array.isArray(config && config.recurringBills) ? config.recurringBills : [];
    const day = today.getDate();
    const month = today.getMonth() + 1;
    const year = today.getFullYear();
    const monthExpenses = (expenses || []).filter(e => {
        if (!e.date || e.isDeleted) return false;
        const d = new Date(e.date);
        return !isNaN(d.getTime()) && (d.getMonth() + 1) === month && d.getFullYear() === year;
    });
    const first = (list, fallback) => (Array.isArray(list) && list.length && typeof list[0] === 'string') ? list[0] : fallback;
    const out = [];
    for (const bill of bills) {
        if (!bill || bill.active === false || bill.autoPost !== true) continue;
        const amount = Number(bill.approxAmount !== undefined ? bill.approxAmount : bill.budgetedAmount) || 0;
        if (amount <= 0) continue;
        if (day < clampDueDay(bill.dueDay, year, month)) continue;
        if (monthExpenses.some(e => e.billId && e.billId === bill.id) || billLooksPaid(bill, monthExpenses)) continue;
        out.push({
            date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
            amount,
            category: bill.category || bill.name,
            paidBy: bill.paidBy || first(config.familyMembers, 'Household'),
            paidTo: bill.name,
            vendor: bill.name,
            paymentMethod: bill.paymentMethod || first(config.paymentMethods, 'UPI / GPay / PhonePe'),
            splitBetween: first(config.splitRules, 'Household Expense'),
            notes: `Auto-posted: ${bill.name} (due day ${bill.dueDay})`,
            billId: bill.id
        });
    }
    return out;
}

async function autoPostDueBills({ today = new Date() } = {}) {
    let posted = 0;
    let households = [];
    try { households = storage.getAllHouseholds() || []; } catch (e) { households = []; }
    for (const household of households) {
        const householdId = household && household.householdId;
        if (!householdId) continue;
        let config, expenses;
        try {
            config = await storage.getHouseholdConfig(householdId);
            expenses = await storage.getHouseholdExpenses(householdId);
        } catch (e) { continue; }
        for (const payload of dueBillsToPost({ config, expenses, today })) {
            try {
                const saved = await storage.saveHouseholdExpense(householdId, payload, 'AutoPost');
                posted++;
                await sendPushToHouseholdMembers({
                    householdId,
                    title: `\u{1F501} ${payload.paidTo} recorded automatically`,
                    body: `\u20B9${payload.amount.toLocaleString('en-IN')} \u2022 ${payload.category}. Edit it in the ledger if the amount differs.`,
                    url: '/#tab-expenses',
                    tag: `autopost-${saved.id || Date.now()}`,
                    type: 'EXPENSE_CREATE',
                    amount: payload.amount
                });
            } catch (e) {
                console.warn('[AutoPost] skipped', householdId, payload.paidTo, e.message);
            }
        }
    }
    return posted;
}

// Walk every household and dispatch its own reminders to its own members.
//
// This used to read one global config.json and all expenses regardless of
// household, then fan out through sendPushToAll - which pushes to EVERY
// subscriber on the system. One household's bill names and amounts would have
// landed on every other household's phones. It only stayed invisible because
// the setInterval that called it never runs on a serverless host, so the scan
// effectively never happened in production.
async function checkAndSendScheduledReminders({ today = new Date() } = {}) {
    // Runs before the subscription check: a bill is posted whether or not
    // anyone has push turned on.
    const autoPosted = await autoPostDueBills({ today });
    const subs = await readSubscriptions();
    // Same shape on every path, so a caller never has to handle two.
    if (!subs.length) {
        return {
            status: 'no_subscriptions', autoPosted,
            households: 0, evaluated: 0, sentCount: 0,
            pushAccepted: 0, pushFailed: 0, pushExpiredRemoved: 0,
            perHousehold: {}, subscribersCount: 0,
            leadDays: REMINDER_LEAD_DAYS
        };
    }

    let households = [];
    try {
        households = storage.getAllHouseholds() || [];
    } catch (e) {
        households = [];
    }

    let sentCount = 0;
    let evaluated = 0;
    let accepted = 0;
    let failed = 0;
    let expired = 0;
    const perHousehold = {};

    for (const household of households) {
        const householdId = household && household.householdId;
        if (!householdId) continue;

        let config = null;
        let expenses = [];
        try {
            config = await storage.getHouseholdConfig(householdId);
            expenses = await storage.getHouseholdExpenses(householdId);
        } catch (e) {
            continue;
        }

        const reminders = buildHouseholdReminders({ config, expenses, today });
        evaluated += reminders.length;
        let sentHere = 0;

        for (const reminder of reminders) {
            const dedupeKey = `${householdId}:${reminder.tag}`;
            if (reminderAlreadySent(dedupeKey)) continue;

            // Household-scoped dispatch: this is the only function that filters
            // subscriptions by household.
            const outcome = await sendPushToHouseholdMembers({
                householdId,
                title: reminder.title,
                body: reminder.body,
                url: reminder.url,
                tag: reminder.tag,
                type: reminder.type
            });
            markReminderSent(dedupeKey);
            sentHere++;
            sentCount++;
            // Count what the push service actually accepted. This used to
            // report the number of loop iterations, so a reminder that reached
            // nobody still looked like a success.
            accepted += Number(outcome && outcome.accepted) || 0;
            failed += Number(outcome && outcome.failed) || 0;
            expired += Number(outcome && outcome.expired) || 0;
        }

        if (sentHere) perHousehold[householdId] = sentHere;
    }

    return {
        status: 'ok',
        autoPosted,
        households: households.length,
        evaluated,
        // Reminders dispatched (one per bill per day).
        sentCount,
        // What the push services did with them. `accepted` is the honest
        // ceiling on delivery: a handset that has silenced notifications still
        // counts as accepted, so this is not proof anything was seen.
        pushAccepted: accepted,
        pushFailed: failed,
        pushExpiredRemoved: expired,
        perHousehold,
        subscribersCount: subs.length,
        leadDays: REMINDER_LEAD_DAYS
    };
}

module.exports = async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Token');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const action = req.query?.action || (req.body && req.body.action) || 'status';

    try {
        // ---------------- GET ACTIONS ----------------
        if (req.method === 'GET') {
            if (action === 'vapid_key') {
                return res.status(200).json({
                    success: true,
                    publicKey: vapidKeys.publicKey
                });
            }

            if (action === 'list_in_app') {
                const session = authenticateRequest(req);
                if (!session) {
                    return res.status(401).json({ success: false, error: "Unauthorized: Sign in required to view notifications." });
                }
                let householdId = session.householdId;
                const requestedHId = req.query?.householdId;
                if (requestedHId && requestedHId !== session.householdId) {
                    if (session.role === 'ADMIN' || session.role === 'SYSTEM_ADMIN') {
                        householdId = requestedHId;
                    } else {
                        return res.status(403).json({ success: false, error: "Forbidden: Cannot view notifications of another household." });
                    }
                }
                const list = getHouseholdInAppNotifications(householdId, 40);
                return res.status(200).json({
                    success: true,
                    householdId,
                    data: list,
                    notifications: list
                });
            }

            if (action === 'check_and_send') {
                // This fans push notifications out to every household, so it is
                // not something an anonymous caller may trigger. It used to sit
                // here with no check at all, while list_in_app directly above
                // required a session.
                //
                // Two callers are legitimate: the scheduler, which presents
                // CRON_SECRET, and an administrator testing from the console.
                const cronSecret = (process.env.CRON_SECRET || '').trim();
                const presented = String(
                    req.headers['x-cron-secret'] ||
                    (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
                    ''
                ).trim();

                let authorised = false;
                if (cronSecret && presented && presented.length === cronSecret.length) {
                    try {
                        authorised = crypto.timingSafeEqual(
                            Buffer.from(presented), Buffer.from(cronSecret));
                    } catch (e) {
                        authorised = false;
                    }
                }

                if (!authorised) {
                    const session = authenticateRequest(req);
                    if (!session) {
                        return res.status(401).json({
                            success: false,
                            error: "Unauthorized: scheduler credential or an administrator session is required."
                        });
                    }
                    if (!sessionCan(session, P.USERS_MANAGE)) {
                        return res.status(403).json({
                            success: false,
                            error: "Forbidden: only an administrator may trigger the reminder scan."
                        });
                    }
                }

                const result = await checkAndSendScheduledReminders();
                return res.status(200).json({
                    success: true,
                    result
                });
            }

            if (action === 'daily_digest') {
                const cronDigestHandler = require('./cron_digest');
                return await cronDigestHandler(req, res);
            }

            const subs = await readSubscriptions();
            return res.status(200).json({
                success: true,
                publicKey: vapidKeys.publicKey,
                activeSubscriptionsCount: subs.length
            });
        }

        // ---------------- POST ACTIONS ----------------
        if (req.method === 'POST') {
            let body = req.body;
            if (typeof body === 'string') {
                try { body = JSON.parse(body); } catch (e) {
                    return res.status(400).json({ success: false, error: "Invalid JSON body payload." });
                }
            }

            const postAction = body?.action || action;

            // 1. Subscribe Device (Associate device endpoint with householdId, userId, and username)
            if (postAction === 'subscribe') {
                const subscription = body.subscription;
                if (!subscription || !subscription.endpoint || !subscription.keys) {
                    return res.status(400).json({ success: false, error: "Invalid PushSubscription payload." });
                }

                // Identity comes from the session and nowhere else. Reading it from
                // the request body, defaulting to H001, let an anonymous caller
                // register a device for any household's expense notifications.
                const session = authenticateRequest(req);
                if (!session) {
                    return res.status(401).json({ success: false, error: "Sign in to enable notifications on this device." });
                }
                const householdId = session.householdId;
                const userId = session.userId;
                const username = session.username || session.name || 'user';
                const name = session.name || session.username || username;

                const subs = await readSubscriptions();
                const existingIdx = subs.findIndex(s => s.endpoint === subscription.endpoint);
                const subRecord = {
                    ...subscription,
                    householdId: householdId,
                    userId: userId,
                    username: username.toLowerCase().trim(),
                    name: name,
                    userAgent: req.headers['user-agent'] || 'Unknown Mobile/Browser',
                    updatedAt: new Date().toISOString()
                };

                if (existingIdx !== -1) {
                    subs[existingIdx] = subRecord;
                } else {
                    subs.push(subRecord);
                }

                await writeSubscriptions(subs);

                // Send immediate confirmation push notification so user verifies mobile connectivity!
                try {
                    await webpush.sendNotification(
                        subscription,
                        JSON.stringify({
                            title: '🎉 Closed-App Push Active',
                            body: `Alerts enabled for ${name}! You will receive live household updates from linked members even when the app is closed.`,
                            url: '/',
                            tag: `welcome-push-${Date.now()}`,
                            icon: '/icon-192.png',
                            badge: '/icon-192.png',
                            silent: false,
                            requireInteraction: true,
                            vibrate: [300, 100, 300, 100, 300]
                        }),
                        HIGH_PRIORITY_PUSH_OPTIONS
                    );
                } catch (pushErr) {
                    console.warn('Initial push confirmation notice:', pushErr.message);
                }

                return res.status(200).json({
                    success: true,
                    message: "Device successfully subscribed for closed-app mobile notifications!",
                    activeSubscriptionsCount: subs.length,
                    subscribedUser: username,
                    householdId: householdId
                });
            }

            // 2. Unsubscribe Device
            if (postAction === 'unsubscribe') {
                const endpoint = body.endpoint;
                if (!endpoint) return res.status(400).json({ success: false, error: "Endpoint required." });
                const unsubSession = authenticateRequest(req);
                if (!unsubSession) {
                    return res.status(401).json({ success: false, error: "Sign in required." });
                }
                const isAdminCaller = unsubSession.role === 'ADMIN' || unsubSession.role === 'SYSTEM_ADMIN';

                let subs = await readSubscriptions();
                // Only the caller's own device, so one user cannot silence
                // another's notifications by naming their endpoint.
                subs = subs.filter(s => !(s.endpoint === endpoint &&
                    (isAdminCaller || s.userId === unsubSession.userId)));
                await writeSubscriptions(subs);

                return res.status(200).json({
                    success: true,
                    message: "Device unsubscribed from background notifications.",
                    activeSubscriptionsCount: subs.length
                });
            }

            // 4. Dismiss in-app notifications
            if (postAction === 'dismiss' || postAction === 'dismiss_all') {
                const session = authenticateRequest(req);
                if (!session) {
                    return res.status(401).json({ success: false, error: "Sign in required." });
                }
                const householdId = session.householdId;
                const userKey = session.userId || session.username;
                const notifId = body.id;

                const file = getHouseholdNotifsFile(householdId);
                let list = [];
                if (fs.existsSync(file)) {
                    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
                }
                if (Array.isArray(list)) {
                    list.forEach(item => {
                        if (!notifId || item.id === notifId) {
                            if (!Array.isArray(item.readBy)) item.readBy = [];
                            if (!item.readBy.includes(userKey)) item.readBy.push(userKey);
                        }
                    });
                    fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
                }
                return res.status(200).json({ success: true, message: 'Notifications marked as read.' });
            }

            return res.status(400).json({ success: false, error: "Unknown POST action." });
        }

        return res.status(405).json({ success: false, error: "Method not allowed." });
    } catch (err) {
        console.error("API /api/notifications error:", err);
        return res.status(500).json({ success: false, error: err.message || "Push notifications server error." });
    }
};

module.exports.sendPushToAll = sendPushToAll;
module.exports.sendPushToHouseholdMembers = sendPushToHouseholdMembers;
module.exports.recordHouseholdInAppNotification = recordHouseholdInAppNotification;
module.exports.getHouseholdInAppNotifications = getHouseholdInAppNotifications;
module.exports.checkAndSendScheduledReminders = checkAndSendScheduledReminders;
module.exports.buildHouseholdReminders = buildHouseholdReminders;
module.exports.dueBillsToPost = dueBillsToPost;
module.exports.autoPostDueBills = autoPostDueBills;
module.exports.REMINDER_LEAD_DAYS = REMINDER_LEAD_DAYS;
module.exports.readSubscriptions = readSubscriptions;
module.exports.writeSubscriptions = writeSubscriptions;
