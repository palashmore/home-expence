// Expenses API Route (/api/expenses)
// Multi-Tenant Household-Scoped Financial Transaction Engine
const { authenticateRequest, sessionCan } = require('./auth');
const { PERMISSIONS: P } = require('./_permissions');
const storage = require('./_storage');
const crypto = require('crypto');
const notifications = require('./notifications');

module.exports = async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');

    // 1. Mandatory Identity & Household Resolution
    const session = authenticateRequest(req);
    if (!session || !session.householdId) {
        return res.status(401).json({
            success: false,
            error: "Unauthorized: Access denied. Please sign in to access household financial data."
        });
    }

    let householdId = session.householdId;
    const requestedHId = req.query?.householdId || (req.body && req.body.householdId);
    if (requestedHId) {
        if (session.role === 'ADMIN' || session.role === 'SYSTEM_ADMIN') {
            householdId = requestedHId;
        } else if (requestedHId !== session.householdId) {
            return res.status(403).json({
                success: false,
                error: "Forbidden: You cannot access financial records of another household."
            });
        }
    }

    // SYSTEM administration context does not have personal expenses mixed with tenant data
    if (householdId === 'SYSTEM') {
        if (req.method === 'GET') {
            return res.status(200).json({
                success: true,
                householdId: 'SYSTEM',
                count: 0,
                data: []
            });
        } else {
            return res.status(400).json({
                success: false,
                error: "Administrative account cannot record expenses in SYSTEM context. Please select a specific household or manage via tenant console."
            });
        }
    }

    const actorUser = session.name || session.username || 'Authenticated User';

    try {
        // GET: Fetch all expenses or single expense for the authenticated household (strictly force fresh from disk)
        if (req.method === 'GET') {
            const queryId = req.query ? req.query.id : null;
            if (queryId) {
                const expense = await storage.getHouseholdExpenseById(householdId, queryId, true);
                if (!expense) {
                    return res.status(404).json({ success: false, error: "Transaction record not found." });
                }
                return res.status(200).json({ success: true, data: expense });
            }

            const expenses = await storage.getHouseholdExpenses(householdId, false, true);
            const payload = JSON.stringify({ success: true, householdId, count: expenses.length, data: expenses });
            // The client polls every 7 seconds; an unchanged ledger is an empty 304
            // instead of the whole list.
            const etag = 'W/"' + crypto.createHash('sha1').update(payload).digest('base64url') + '"';
            res.setHeader('ETag', etag);
            if (req.headers['if-none-match'] === etag) {
                res.statusCode = 304;
                return res.end();
            }
            res.statusCode = 200;
            return res.end(payload);
        }

        // POST / PUT: Create or Edit Expense in the authenticated household
        if (req.method === 'POST' || req.method === 'PUT') {
            if (!sessionCan(session, req.method === 'POST' ? P.EXPENSE_CREATE : P.EXPENSE_EDIT)) {
                return res.status(403).json({
                    success: false,
                    error: "Forbidden: Viewer role has read-only access and cannot create or modify transactions."
                });
            }

            let body = req.body;
            if (typeof body === 'string') {
                try { body = JSON.parse(body); } catch (e) {}
            }

            if (!body) {
                return res.status(400).json({ success: false, error: "Missing expense data payload." });
            }

            // Input Validation
            if (!body.date || isNaN(new Date(body.date).getTime())) {
                return res.status(422).json({ success: false, error: "Validation Error: Valid transaction date is required." });
            }
            if (isNaN(body.amount) || Number(body.amount) <= 0) {
                return res.status(422).json({ success: false, error: "Validation Error: Amount must be a positive number greater than zero." });
            }

            // Cross-household edit prevention: If an existing ID is passed, verify it belongs to this household
            if (body.id) {
                const existing = await storage.getHouseholdExpenseById(householdId, body.id);
                if (!existing && req.method === 'PUT') {
                    return res.status(404).json({
                        success: false,
                        error: "Transaction record not found in your household."
                    });
                }
            }

            const isEdit = req.method === 'PUT';

            // Idempotency. A client operation id marks one logical "add this
            // expense". If the same id arrives again - double click, retry after
            // a timeout, offline-queue replay - hand back the record that
            // already exists rather than writing a second one. Matched inside
            // this household only, and skipped for edits, which are already
            // idempotent by record id and version.
            // Only a true create is deduplicated. A POST that names an existing
            // record id is an upsert - an edit - and the stored record keeps its
            // original clientOpId, so treating that as a retry swallowed real
            // edits (the two-device audit caught a stale write being "accepted").
            const isCreate = !isEdit && !body.id;
            const opId = (isCreate && body.clientOpId)
                ? String(body.clientOpId).trim().slice(0, 80)
                : '';
            if (opId) {
                const existingList = await storage.getHouseholdExpenses(householdId, true);
                const prior = (existingList || []).find(e => e && e.clientOpId === opId);
                if (prior) {
                    return res.status(200).json({
                        success: true,
                        duplicate: true,
                        message: "Expense record was already saved.",
                        data: prior
                    });
                }
                body.clientOpId = opId;
            } else {
                delete body.clientOpId;
            }

            const saved = await storage.saveHouseholdExpense(householdId, body, actorUser);

            // Automatically ensure newly recorded category is synced into household Master Settings
            const savedCategory = String(saved.category || body.category || '').trim();
            if (savedCategory) {
                try {
                    const currentCfg = await storage.getHouseholdConfig(householdId, true);
                    if (currentCfg && Array.isArray(currentCfg.categories)) {
                        const exists = currentCfg.categories.some(c => c.name.toLowerCase() === savedCategory.toLowerCase());
                        if (!exists) {
                            currentCfg.categories.push({
                                name: savedCategory,
                                icon: '🏷️',
                                type: 'expense',
                                defaultPaidTo: saved.paidTo || body.paidTo || ''
                            });
                            currentCfg.updatedAt = new Date().toISOString();
                            await storage.saveHouseholdConfig(householdId, currentCfg, actorUser);
                        }
                    }
                } catch (catErr) {
                    console.warn('[Category Sync Notice]:', catErr.message);
                }
            }

            // Closed-app Push Notification & In-App Activity Alert to linked household members
            // E.g., when Palash adds/updates, Pallavi receives a push notification, and vice versa!
            try {
                const actorName = session.name || session.username || actorUser;
                const formattedAmount = Number(saved.amount || body.amount || 0).toLocaleString('en-IN');
                const category = saved.category || body.category || 'General';
                const notes = saved.note || body.note || saved.description || body.description || '';
                const paidBy = saved.paidBy || body.paidBy || actorName;

                let notifTitle, notifBody, actionType;
                if (isEdit) {
                    actionType = 'EXPENSE_UPDATE';
                    notifTitle = `✏️ ${actorName} updated an expense`;
                    notifBody = `${category} • ₹${formattedAmount}${notes ? ` • "${notes}"` : ''}`;
                } else {
                    actionType = 'EXPENSE_CREATE';
                    notifTitle = `💰 ${actorName} added expense: ₹${formattedAmount}`;
                    notifBody = `${category} • Paid by ${paidBy}${notes ? ` • "${notes}"` : ''}`;
                }

                await notifications.sendPushToHouseholdMembers({
                    householdId: householdId,
                    title: notifTitle,
                    body: notifBody,
                    url: '/#tab-expenses',
                    tag: `expense-${isEdit ? 'update' : 'new'}-${saved.id || Date.now()}-${Date.now()}`,
                    excludeUserId: session.userId,
                    excludeUsername: session.username,
                    actor: {
                        userId: session.userId,
                        username: session.username,
                        name: actorName
                    },
                    type: actionType,
                    amount: saved.amount
                });
            } catch (pushErr) {
                console.warn('[Push] Notification trigger notice:', pushErr.message);
            }

            // Category budget alert: the expense that takes this month's spend in
            // a capped category past 80% or 100% tells the whole household, once.
            // shortcut: calendar month rather than the household cycle; make it cycle-aware when category caps follow the cycle
            if (!isEdit && savedCategory) {
                try {
                    const cfg = await storage.getHouseholdConfig(householdId, true);
                    const cat = (cfg && Array.isArray(cfg.categories) ? cfg.categories : [])
                        .find(c => c && String(c.name).toLowerCase() === savedCategory.toLowerCase());
                    const cap = Number(cat && (cat.monthlyBudgetCap !== undefined ? cat.monthlyBudgetCap : cat.monthlyBudget)) || 0;
                    if (cap > 0) {
                        const ym = String(saved.date).slice(0, 7);
                        const all = await storage.getHouseholdExpenses(householdId);
                        const spent = all
                            .filter(e => !e.isDeleted && String(e.date).slice(0, 7) === ym && String(e.category).toLowerCase() === savedCategory.toLowerCase())
                            .reduce((s, e) => s + Number(e.amount || 0), 0);
                        const before = spent - Number(saved.amount || 0);
                        for (const pct of [100, 80]) {
                            const line = cap * pct / 100;
                            if (before < line && spent >= line) {
                                await notifications.sendPushToHouseholdMembers({
                                    householdId,
                                    title: pct >= 100
                                        ? `\u{1F6A8} ${savedCategory} is over its monthly budget`
                                        : `\u26A0\uFE0F ${savedCategory} at ${Math.round(spent / cap * 100)}% of its budget`,
                                    body: `\u20B9${Math.round(spent).toLocaleString('en-IN')} of \u20B9${cap.toLocaleString('en-IN')} spent this month.`,
                                    url: '/#tab-dashboard',
                                    tag: `budget-${savedCategory.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${ym}-${pct}`,
                                    type: 'BUDGET_ALERT',
                                    amount: spent
                                });
                                break;
                            }
                        }
                    }
                } catch (budgetErr) {
                    console.warn('[Budget alert] notice:', budgetErr.message);
                }
            }

            return res.status(200).json({
                success: true,
                message: isEdit ? "Expense record updated successfully!" : "New expense record saved successfully!",
                data: saved
            });
        }

        // DELETE: Delete Expense Record from the authenticated household
        if (req.method === 'DELETE') {
            if (!sessionCan(session, P.EXPENSE_DELETE)) {
                return res.status(403).json({
                    success: false,
                    error: "Forbidden: Viewer role has read-only access and cannot delete transactions."
                });
            }

            let body = req.body;
            if (typeof body === 'string') {
                try { body = JSON.parse(body); } catch (e) {}
            }

            const id = (req.query && req.query.id) ? req.query.id : (body ? body.id : null);
            if (!id) {
                return res.status(400).json({ success: false, error: "Missing expense ID parameter." });
            }

            // Cross-household delete prevention
            const existing = await storage.getHouseholdExpenseById(householdId, id);
            if (!existing) {
                return res.status(404).json({ success: false, error: "Record not found or already deleted." });
            }

            const deleted = await storage.deleteHouseholdExpense(householdId, id, actorUser);
            if (deleted) {
                // Closed-app Push Notification to linked household members
                try {
                    const actorName = session.name || session.username || actorUser;
                    const formattedAmount = Number(existing.amount || 0).toLocaleString('en-IN');
                    const category = existing.category || 'General';

                    await notifications.sendPushToHouseholdMembers({
                        householdId: householdId,
                        title: `🗑️ ${actorName} deleted an expense`,
                        body: `${category} • ₹${formattedAmount} removed from ledger`,
                        url: '/#tab-expenses',
                        tag: `expense-delete-${id}-${Date.now()}`,
                        excludeUserId: session.userId,
                        excludeUsername: session.username,
                        actor: {
                            userId: session.userId,
                            username: session.username,
                            name: actorName
                        },
                        type: 'EXPENSE_DELETE',
                        amount: existing.amount
                    });
                } catch (pushErr) {
                    console.warn('[Push] Notification delete trigger notice:', pushErr.message);
                }

                return res.status(200).json({ success: true, message: "Expense record deleted successfully." });
            } else {
                return res.status(404).json({ success: false, error: "Record not found or already deleted." });
            }
        }

        return res.status(405).json({ success: false, error: "Method not allowed." });
    } catch (err) {
        console.error("API /api/expenses error:", err);
        const statusCode = err.status || (err.code === 'ERR_CONFLICT' ? 409 : 500);
        return res.status(statusCode).json({
            success: false,
            conflict: err.code === 'ERR_CONFLICT',
            error: err.message || "Internal server error.",
            current: err.currentRecord || null
        });
    }
};
