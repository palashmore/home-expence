# GharKhata · Household Finance & Staff Payroll

A mobile-first PWA for running a household's money: shared and personal expenses,
domestic staff payroll with attendance and paid-leave quotas, recurring-bill
reminders, reimbursement settlement, and Excel import/export.

Vanilla JavaScript, Tailwind via CDN, Chart.js, SheetJS. **No build step** — the
browser loads the source as written. The server is plain Node `http` routing to
Vercel-style handlers in `api/`.

---

## Features

**Multi-household, multi-user.** Households are isolated: a member of one never
sees another's expenses, notifications or configuration. Roles are
`SYSTEM_ADMIN`, `ADMIN`, `OWNER`, `MEMBER` and `VIEWER`, enforced server-side —
a `VIEWER` is refused writes by the API, not just by a hidden button.

**Per-user permissions.** A role sets the defaults; an administrator can pin an
explicit list of the 25 capabilities on one person, and that list wins
everywhere — the endpoints ask the same registry the checkboxes are drawn from.
Four presets (Member, Finance Manager, Staff Manager, Administrator) are a
starting point, not a cage. Nobody can grant a permission they do not hold
themselves, and clearing every box returns the account to its role. A user
record with no `permissions` field behaves exactly as before, so nothing stored
had to be migrated.

**Everything is configured, nothing is hardcoded.** Staff, recurring bills,
categories, payment methods, split rules, family members and budgets all come
from each household's own Master Configuration. A new household starts empty and
its dashboard hides the sections it has nothing for — no staff means no payroll
card anywhere.

**Dashboard mode.** `household`, `personal` or `combined`, chosen once in Master
Settings so every member sees the same thing. The monthly budget counts *every*
expense in the period, household and personal together.

**Quick add.** The expense form opens on one line: `zomato 480 upi dinner` fills
the amount, payment method, category and vendor, and leaves `dinner` as the note.
Category and vendor come first from the household's own ledger (the most frequent
category for that vendor word), then from category names, so it learns the
household's habits with no setup.

**Bills that post themselves.** A recurring bill ticked *Auto-post* is recorded
as an expense on its due day by the daily scan, once per month, with the
household's first family member, payment method and split rule, and the
household is told. A bill paid by hand before the due day is left alone.

**Category budget alerts.** The expense that takes a capped category past 80%
or 100% of its monthly cap pushes one alert to every member of the household.

**Income and savings.** Any category typed *income* in Master Settings counts as
income, not only the legacy "Accepted Payments (Income)" name. The phone hero
shows Spent, Income, Saved and Budget; the desktop inflow card shows the
savings rate.

**Staff advances and loans.** Each staff member has an advance ledger on the
Payroll tab: amount, date, optional monthly instalment and note. The payroll
calculation recovers the instalment (or the whole balance) from that month's
pay, shows what is still outstanding, carries it on the WhatsApp voucher, and
records the recovered amount against the month so history stays honest.

**What changed.** With a month selected, the dashboard names the three
categories that grew most since the previous month and the vendors behind each
rise, plus the three that fell. The sums live in `spend_intel.js`, a pure
module shared by the classic and new dashboard designs.

**Vendor profiles.** Tap any vendor name on the dashboard, or the vendor on a
transaction, to see total spend, number of payments, average ticket, how often
you pay them, the last payment, the usual category, a month-by-month bar and
the latest payments.

**Subscription detection.** The same rounded amount to the same vendor in three
or more of the last six months, not already a configured bill and not staff
pay, is listed as a likely subscription with its yearly cost and usual day.
"Add as bill" (needs `bill.manage`) puts it in the bills list so reminders and
auto-post apply; "Not a subscription" hides it on that device.

**Savings goals.** Named targets with an optional date, stored in the household
config (`savingsGoals`, validated server-side). The dashboard card shows
progress, what is still needed per month to make the date, and this month's
surplus so far; "Add money" defaults to that surplus. Managing goals needs
`settings.manage`.

**Search everything.** The magnifier in the header (or Ctrl+K) searches
expenses, vendors, tags, staff and bills from one box. Every word typed must
appear somewhere in the item. Results open the transaction, the vendor
profile, the tag filter or the relevant tab.

**Tags.** Free-form labels on an expense ("trip", "diwali", "medical") that cut
across categories. Stored lowercase without "#", at most ten per expense. Tags
show as chips on the ledger and the transaction detail, `#tag` works in the
ledger search, and the dashboard totals the period by tag.

**Voice entry.** The mic beside the quick-add box listens through the
browser's own speech recognition (Chrome, Safari; hidden where the browser
has none), turns number words into digits ("four eighty" becomes 480), drops
filler words and feeds the result to the same quick-add parser as typed text.
The form is filled, never saved, until you press Save. The server allows the
microphone for its own origin only (Permissions-Policy).

**Custom dates.** The phone period switch has a fifth state, "Dates", and the
phone filter sheet a "Pick your own dates" button; desktop keeps the inline
Custom Range drawer. All three feed one rule: a blank From means that single
day, a blank To means up to today, reversed dates are swapped. The dashboard,
the ledger, the header badge and the filter summary all follow the range
until it is cleared.

**Cheap polling.** The expense list carries an ETag; the seven-second refresh
answers `304` with no body while nothing has changed.

**Phone home screen.** One figure first — remaining budget — with spend, net flow
and the cap beneath it, a `Today / Weekly / Monthly / Yearly` switch, and a
swipeable KPI strip. The ledger groups by day with each day's total. Desktop
keeps its own denser layout.

**Staff payroll.** Attendance calendar per configured staff member, paid-leave
quotas before deductions apply, pro-rata salary, WhatsApp payment vouchers.

**Notifications.** Adding an expense notifies the rest of that household.
Recurring bills and staff paydays produce reminders daily from five days before
the due date, on the day, and while overdue — stopping as soon as a payment is
recorded.

**Theming.** Eight themes including a full dark mode, carried by a semantic
token layer rather than per-component overrides.

**Settings in named sections.** Master Settings is grouped into Account,
Household, Finance, Bills, Staff and Security rather than one long scroll; the
Data screen holds backups, health and Excel. A validation error opens the group
that holds it, so a blocked save can never be invisible.

**Accessibility.** Every form control has a programmatic label, every icon-only
button has a name, every modal is a named `dialog`, the active section carries
`aria-current`, and the icons are hidden from screen readers because they are
decorative.

**Icons.** Lucide, as an inline SVG sprite — no icon library at runtime, which
matters in an app that renders with `innerHTML` in a hundred places and polls
every seven seconds. Font Awesome Brands remains for the three platform logos
Lucide has no equivalent for.

**No inline handlers.** The markup carries `data-click` / `data-change` /
`data-submit` attributes and `ui_actions.js` holds the behaviour, so the page
works under a strict Content-Security-Policy.

**Dashboard design.** Two kinds of dashboard share the dashboard tab. *Default dashboard*
is the original and is what everyone gets until told otherwise; *New UI dashboard*
(Overview, Minimal, Analytics or Timeline) is built by `dashboard_ui.js` into
`#dashNew`. It is assigned **per user by an administrator**: Admin → Users → edit
user → Dashboard design. The choice is stored on that user's record
(`user.dashboardUi`, validated server-side by `dashboardUiErrors`) and arrives with
their session. The new designs only present figures the existing render pass already
computed, make no requests of their own and store nothing in the browser.

---

## Running locally

```bash
npm install
node server.js          # http://localhost:8000
```

Without `JWT_SECRET` the server generates a random one per process, so sessions
will not survive a restart. Fine for a quick look; set it for real use.

---

## Environment variables

| Variable | Required | What it does |
|---|---|---|
| `JWT_SECRET` | **yes** | Signs session tokens. Without it, every restart invalidates all sessions. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | for push | Web Push identity. If unset, keys are generated per cold start and **every existing subscription silently breaks**. |
| `VAPID_SUBJECT` | optional | `mailto:` contact sent to push services. |
| `CRON_SECRET` | for reminders | Authorises the scheduled reminder scan. Without it the daily cron is refused and **reminders never send**. |
| `GITHUB_TOKEN` / `GIST_ID` | for cloud sync | Durable storage. See below. |
| `PORT` | optional | Defaults to `8000`. |
| `HOMEEXPENSES_DATA_DIR` / `HOMEEXPENSES_TMP_DIR` | testing | Point storage at a scratch directory. |
| `CLOUD_SYNC_DISABLED` | testing | Set to `1` to keep a run entirely off the network. |

Generate the push keys with `npm run keys`. Generate a `CRON_SECRET` with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Storage

Three layers: an in-process memory store, a `/tmp` overlay for serverless, and
the repository's `data/` directory. `/tmp` is wiped on cold start, so the
durable copy lives in a **GitHub Gist**.

Everything is one document, `gharkhata.json`:

```
gharkhata.json
├── users[]                 directory across all households
├── households[]
├── pushSubscriptions[]
└── data
    ├── H001
    │   ├── config          masterConfig, categories, budgets, settings
    │   ├── users[]         membership, derived from the directory
    │   ├── expenses[]
    │   ├── attendance      { staff[], records[] }
    │   └── auditLog[]
    └── H002 …
```

Expenses are soft-deleted (`isDeleted`) and carry a `version` for optimistic
concurrency — a stale write is refused with `409` rather than silently
overwriting. Writes to the single document are serialised, because concurrent
read-modify-write cycles clobbered each other.

Keep the Gist **secret**. It holds every household's financial records.

### Migrating from the older per-file layout

```bash
node scripts/build_gharkhata.js <folder-of-exported-gist-files> gharkhata.json
node scripts/upload_gharkhata.js gharkhata.json
```

`build_gharkhata.js` refuses to write unless every record count matches and the
records are byte-identical. `upload_gharkhata.js` refuses to upload if any count
would shrink, and reads the result back to confirm. Neither touches the original
files.

---

## Security notes

- **Only declared assets are served.** `server.js` serves the files it lists and
  nothing else; every other path gets the app shell. Before this, `/data/users.json`
  (every password hash) and `/data/gharkhata.json` (every household's ledger) were
  one unauthenticated GET away, on the production URL too, because `vercel.json`
  bundles `data/` into the function.
- **Security headers on every response:** a Content-Security-Policy that pins the
  script, style and font origins and forbids framing, plus `nosniff`,
  `X-Frame-Options`, `Referrer-Policy` and, in production, HSTS. The policy keeps
  `'unsafe-inline'` for scripts because the JS-rendered templates still use
  `onclick`; moving those to `data-click` would let it go.
- **Sign-in is throttled:** ten failures for one username from one address in
  fifteen minutes answer `429` with `Retry-After`. The counter is in memory, so
  on serverless it is per instance.
- The session cookie carries `Secure` in production.
- Passwords are hashed with **scrypt** and a per-user salt; verification is
  constant-time.
- Any signed-in user can change their own password from Master Settings. The
  current password is required, and a `userId` in the request body is ignored —
  the session decides whose password changes.
- **Changing a password ends sessions opened before it.** Tokens carry the
  credential generation they were issued against. The same check refuses tokens
  belonging to deleted or deactivated accounts.
- An administrator can reset any user's password, which also signs that user out
  everywhere.
- The reminder scan is not open to the world: it requires `CRON_SECRET` or an
  administrator session.

If you are bringing up a deployment from this repository's seed data, treat the
seeded passwords as public and rotate them before use.

---

## Testing

```bash
npm test          # or: bash ./run_tests.sh   — 9 Node suites
npm run audit     # or: bash ./run_audit.sh   — 450+ check browser audit
```

Both copy `data/` to a scratch directory and disable cloud sync, so they never
touch real records or the Gist, and each run asserts `data/` is unchanged
afterwards.

| Suite | Covers |
|---|---|
| `test_boot_suite.js` | serverless boot, declared assets, read-only filesystem |
| `test_cloud_recovery_suite.js` | cold-start recovery, concurrent writes |
| `test_verification_suite.js` | RBAC and tenant isolation |
| `test_master_settings_and_expenses.js` | zero-cache sync, role enforcement |
| `test_config_rules_suite.js` | config validation, rename cascades |
| `test_dashboard_config_suite.js` | dashboard mode, per-household config |
| `test_password_suite.js` | authentication, password change, session invalidation |
| `test_notifications_suite.js` | household notifications, reminder windows |
| `test_permissions_suite.js` | the permission registry, per-user overrides, closed authorization gaps |
| `test_hardening_suite.js` | static allowlist, security headers, sign-in throttle, expense-list ETag |
| `test_v3_features_suite.js` | bill auto-post, category budget alerts, staff advance ledger |
| `test_spend_intel_suite.js` | month-over-month changes, vendor profiles, subscription detection, tags, search, goal maths (pure, no server) |
| `test_v4_features_suite.js` | tags round-trip through the API, savings-goal validation and storage |

`run_audit.sh` drives a real browser at 390×844 with touch emulation, checking
tap targets, overflow at six phone widths, theme coverage across every tab, and
complete user journeys. It also measures every screen at 768, 1024, 1440 and
1920, verifies every form control and icon-only button has an accessible name,
and verifies every icon reference resolves to a symbol that actually draws.

The audit needs Python with Playwright:

```bash
pip install playwright && playwright install chromium
```

---

## Deploying to Vercel

1. Import the repository on [vercel.com](https://vercel.com). Framework preset
   **Other**, output directory `./`.
2. Add the environment variables above. **They only apply to new deployments** —
   redeploy after adding them.
3. `vercel.json` registers a daily cron that runs the reminder scan. Confirm it
   under **Settings → Cron Jobs** after the first deploy.

A `setInterval` in `server.js` runs the same scan locally. It does **not** fire
on Vercel — serverless functions are frozen between requests — which is why the
cron exists.
