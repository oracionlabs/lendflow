# Plan: Borrower active-loan dashboard

Source: lendflow-plan.md section 3, first bullet: "Active loan dashboard: remaining balance, next payment date/amount, progress ring".
Status: implemented in `4d09a77`. Shared tests, typecheck, stubbed API handler check, and fixture browser QA passed. Database-backed payment QA remains open.
Date: 2026-12-01

## 1. What exists today

The feature is partly built. The plan is to consolidate and finish it, not to start over.

Schema (supabase/migrations)
- `loans`: `approved_amount`, `interest_rate`, `monthly_payment`, `total_repayment`, `maturity_date`, `status`, plus `currency` (012), `payment_channel` (instapay or wallet), `repayment_type` (dated), `loan_kind`, `product_name` (013-015).
- `loan_schedule`: per installment `due_date`, `principal_due/paid`, `interest_due/paid`, `total_due/paid`, `late_fee`, `days_late`, `status` (upcoming, due, paid, partial, late, missed, waived), `paid_at`, `payment_note` (013).
- `borrower_requests` (016-018): kinds `extension`, `interest_only`, `pay_in_full`, with `note`, `receipt_url`, `status`, `requested_due_date`, `amount`. This is where the Pay interest / Pay now notes and receipts live for InstaPay loans. Lenders see them under From borrowers (`client/src/features/lender/BorrowerRequests.tsx`).

API (server/src/routes)
- `GET /api/loans` (borrower branch) returns the borrower's loans with a thin `loan_schedule` embed (`installment_number, due_date, total_due, total_paid, status`) and lender names. No principal/interest/late_fee columns in the embed.
- `GET /api/loans/:id`, `/:id/schedule` (full rows), `/:id/payoff-quote` (uses `quoteAdvance`), `/:id/requests`, `POST /:id/requests`.
- `POST /api/loans/:id/payments` in `payments.ts`: `pay_in_full`, `interest_only` (plus `due_date` roll via `lib/roll-due.ts`), `advance`, and plain installment. Wallet channel settles immediately; InstaPay channel only creates a `borrower_requests` row and the lender records it.
- `server/src/jobs/latePayments.ts` flips `upcoming` to `due`, then `due` to `late` after the grace period (default 5 days, flat late fee 2500 cents).

Client (client/src)
- `features/borrower/BorrowerDashboard.tsx`: greeting, `BorrowerTotals`, a "next payment" gradient card (soonest unpaid due date across loans, goes red at 3 days or less), applications, active-loan list rows, past loans.
- `features/borrower/BorrowerTotals.tsx`: still owed, paid, overdue, due within 7 days. Uses `borrowerSnapshot()` in `lib/loan-label.ts`.
- `features/borrower/ActiveLoanDetail.tsx` (734 lines): the per-loan screen. Has the Pay interest / Pay now / Request extension card with today-quote text, modals with Note and Receipt fields (`lib/receipt.ts` shrinks the image), InstaPay QR, a flat progress bar ("Repayment Progress"), schedule table, completed banner.
- `shared/src/advance.ts`: `quoteAdvance`, `quoteAsOfToday`, `applyTodayInterest`, `manilaToday`, `daysBetween`.
- Shared UI: `StatusBadge`, `EmptyState`, `LoadingSkeleton`, `Modal`, utilities `formatCents`, `formatDate`, `daysUntil`.

Gaps against the plan bullet
1. No progress ring anywhere. `ActiveLoanDetail` has only a flat bar.
2. Remaining balance and next payment are computed in three places that disagree:
   - `loanBalance()` (dashboard, totals): remaining = sum of `total_due - total_paid` over non-paid rows, using scheduled interest, not today's interest.
   - `ActiveLoanDetail` `nextDue = first non-paid row` and `totalPaid` counts only rows with status `paid`, so partial payments (including Pay interest, which sets `partial`) are invisible in the bar.
   - `quoteAsOfToday` (Pay now button) uses today's interest. Late loans show different numbers in the card, the button, and the dashboard.
3. The dashboard next-payment card is cross-loan; there is no per-loan hero summary at the top of `ActiveLoanDetail`.
4. Interest-only rolls and extensions rewrite `total_due` and `total_repayment`, so a percent-of-total progress number moves backwards. Needs a stable definition (see 2).
5. No automated tests exist in the repo (no vitest/jest in client, server, or shared; no CI workflow in .github).
6. Overdue is shown in colour only (red card, accent number). No grace-period countdown, which the plan bullet list also asks for.

## 2. How each figure is calculated

All amounts are integer cents in the loan's own currency. "Today" is always `manilaToday()`. One shared pure function computes everything so the dashboard, the loan page, and tests cannot drift.

New: `shared/src/loan-summary.ts` exporting `summarizeLoan(loan, schedule, asOf = manilaToday())`.

Inputs: loan (`interest_rate`, `status`, `approved_amount`, `currency`), schedule rows with principal/interest/total columns and `late_fee`.

Definitions
- Open rows: status not in (`paid`, `waived`) and `total_due - total_paid > 0`.
- Principal remaining = sum over open rows of `max(0, principal_due - principal_paid)`. This is the headline "Remaining balance" for the ring subtitle and what the loan still owes in principal.
- Payoff today = `quoteAsOfToday(open, rate).payment_today` (principal + interest through today; early payoff gets the interest saving, late payoff gets accrued interest). This is the "Remaining balance" headline figure, labelled "Pay off today". It is the same number the Pay now button shows, so they always match.
- Scheduled remaining = sum over open rows of `total_due - total_paid` (what `loanBalance` returns now). Shown as secondary text "Scheduled: X" only when it differs from payoff today.
- Next payment date = earliest `due_date` among open rows. Amount = `total_due - total_paid + late_fee` for that row. (The loan is mostly a single principal bullet plus interest, but dated and monthly schedules both work.)
- Days to due = `daysBetween(asOf, nextDue)`. Negative means overdue.
- Overdue amount = sum of open-row remaining where `due_date < asOf`, plus late fees. Overdue days = `-daysToDue` for the earliest overdue row.
- Grace countdown = `grace_period_days - days_overdue` when the row is `due` and not yet `late` (grace length comes from platform_settings; see API).
- Progress (ring): `paidShare = paid / (paid + payoffScheduledRemaining)`, where
  - paid = sum of `total_paid` over all rows (partial rows included),
  - payoffScheduledRemaining = scheduled remaining.
  Rationale: denominator is "paid so far + still scheduled", so an extension that adds interest shows a small honest dip instead of a rewritten total, and a Pay interest payment (partial) moves the ring forward. Clamp to 0-100, round for display, and show 100 only when status is `completed` or no open rows remain.
  Alternative considered: principal-based ring (principal paid / approved_amount). Cleaner for interest-only loans but the ring stays at 0% through repeated interest rolls, which feels broken to the borrower. Left as an open question (Q1).
- Payments made count = rows with `paid_at` set or `total_paid > 0`.
- Returned object: `{ status, principalRemaining, payoffToday, scheduledRemaining, paid, progressPct, nextDue: {date, amount, daysTo, installmentNumber} | null, overdue: {amount, days, graceLeft} | null, state: 'upcoming'|'due_today'|'overdue'|'paid_off'|'pending' }`.

Cross-loan dashboard totals (`borrowerSnapshot`) keep their single-currency rule and are rewritten to call `summarizeLoan` per open loan, so "Still owed" uses the same definition (payoff today vs scheduled; see Q2).

## 3. API changes

Prefer no new endpoint; keep the contract additive.

1. `GET /api/loans` (borrower branch, `server/src/routes/loans.ts` lines ~48-62): extend the `loan_schedule` embed to include `principal_due, principal_paid, interest_due, interest_paid, late_fee, days_late, paid_at`. Additive, so the existing client keeps working. Order the embed by `installment_number`.
2. `GET /api/loans/:id/schedule`: no change (already `select *`).
3. Pending-request state for the dashboard: add `pending_requests` (count and kinds) to the borrower `GET /api/loans` select via a `borrower_requests(kind,status)` embed, so the dashboard can show "Waiting for lender to confirm" without a second query per loan.
4. Grace period: add `grace_period_days` to a lightweight borrower-readable endpoint, either on `GET /api/loans/:id` response (`grace_days`) or reuse an existing public settings route if one exists. Minimal choice: `GET /api/loans/:id` adds `grace_period_days` read server-side from `platform_settings`.
5. No schema migration is required. Optional later: a `loan_summary` SQL view if payload size becomes a problem. Not needed for a private-lending volume.
6. Date correctness: `latePayments.ts` uses UTC `today`; all client math uses Manila. Note the mismatch around midnight Manila. Fix in the job (use `manilaToday()` from shared) only if the owner agrees (Q6), since it changes when installments flip to `due`.
7. Contract hygiene: bump nothing; update `shared/src/types/loan.types.ts` so `LoanScheduleItem` and the list-embed type agree.

## 4. UI components and layout

New components in `client/src/features/borrower/` (or `components/shared/` for the ring):

- `components/shared/ProgressRing.tsx`: SVG ring, `value 0-100`, `size`, `stroke`, `label` slot. Uses `stroke-dasharray`; `role="img"` and `aria-label="62 percent repaid"`; colour from tokens (primary normally, accent/red when overdue, green when paid off). Respect `prefers-reduced-motion` (no sweep animation). Percent text inside the ring is also readable as text, not only colour.
- `features/borrower/LoanSummaryCard.tsx`: the hero for one loan. Props: summary from `summarizeLoan`, loan, pending requests. Layout:
  - Left: ring (96px mobile, 128px desktop) with percent and "repaid".
  - Right: "Remaining balance" (payoff today, large, `num` class), small line "Principal left X · Paid Y".
  - Below: next-payment row: date (and "in N days" / "today" / "N days overdue" text), amount, and the existing Pay interest / Pay now buttons.
- `features/borrower/NextPaymentRow.tsx` (small, reused by dashboard card and summary).
- Update `BorrowerDashboard.tsx`: for each active loan render a compact `LoanSummaryCard` variant (ring 56px) in the Active Loans list instead of the single text line; keep `BorrowerTotals` and the cross-loan "next payment" card. If there is exactly one active loan, show the full card at the top and drop the duplicate next-payment gradient card.
- Update `ActiveLoanDetail.tsx`: insert `LoanSummaryCard` directly under the title block; remove the flat "Repayment Progress" bar (replaced by the ring); keep the existing Pay interest / Pay now / Request extension card, modals, notes and receipts unchanged in behaviour. Move the in-card quote sentence ("If paid today...") under the buttons as is. Extract the 734-line file's pay card into `PayActions.tsx` only if needed to keep the diff reviewable (optional, see file list).
- Pay interest / Pay now keep their Note and Receipt fields. After an InstaPay ask is submitted, the summary shows a pill "Waiting for your lender to confirm" with the amount and a link/thumbnail to the receipt the borrower attached (uses `receipt_url` and `note` from `GET /:id/requests`, already returned).

Mobile layout (390px; follow mobile-ui-spec: stacked cards, 44px tap targets, safe-area, no overflow)
- Single column. Hero card: ring and balance in a row (ring 88px), next payment row below as two lines (date left, amount right), then two full-width stacked buttons: Pay now (primary) over Pay interest (secondary), each min-h-11. Request extension drops to a text link under them.
- Long loan titles use `break-words`; amounts use `tabular-nums` and `break-words` so large currency strings do not clip.
- Dashboard list: each active loan is a card (not a table), with a 56px ring on the left, title and "N days" line in the middle, chevron on the right. Whole card is the tap target (44px+).
- Sticky bottom action is not added; bottom nav already exists in BorrowerShell. Keep the buttons in flow so they never sit behind the nav or the keyboard.
- Desktop (md and up): hero is a two-column grid (ring and balance left, next payment and actions right), max-w-4xl as today.
- Dark mode: reuse theme tokens only; no hard-coded hex in the ring.

## 5. States

- Loading: reuse `TableSkeleton` / `LoadingSkeleton`; add a ring-shaped skeleton circle so layout does not jump. On the dashboard the existing `isLoading` flags apply.
- Error: query error shows an inline "Could not load your loan. Try again" with a retry button (react-query `refetch`); today the loan page casts `loanData!` and would crash on error, so guard it.
- Empty (no loans): keep the existing EmptyState "No loans yet / Browse Lenders". Pending application only (submitted, under_review): no ring; show the application card with the status and "We will show your balance once a lender funds this." Approved/funding/fully_funded: ring hidden, show "Waiting for funding" with funded percent if available.
- Upcoming: normal state, date and "in N days". 3 days or fewer: amber (not red) and bold text "Due in N days".
- Due today: "Due today" label, primary emphasis.
- Overdue: red styling plus text. "N days overdue", overdue amount, late fee line if `late_fee > 0` ("includes 25.00 late fee"), grace countdown while status is `due` ("N days left before a late fee"). Ring turns accent colour, percent unchanged. Pay now stays the primary action and its amount is the payoff including accrued late interest (matches `quoteAsOfToday`). Status `missed` or loan `defaulted`: neutral explanatory copy, "Contact your lender", Pay actions hidden when the API will reject them (status not active/repaying).
- Pending lender confirmation (InstaPay): after an ask, buttons are replaced by the waiting message (behaviour exists today); the ring does not move until the lender records it.
- Partially paid: ring includes partial payments; next payment amount is the remainder, with "X of Y paid" subtext.
- Paid off (`completed` or no open rows): ring 100% green with a check; headline "Paid off"; show total paid, interest paid, and the date from last `paid_at`; hide Pay buttons; keep schedule. Retain the existing completed banner but merge into the summary card to avoid two celebratory boxes. Dashboard moves the loan to Past.
- Cancelled/rejected/defaulted: no ring; existing StatusBadge and reason text.
- Multi-currency: never add amounts across currencies in cross-loan totals (existing rule); per-loan cards always use their own currency.

## 6. Tests

Vitest runs in `shared`. The planned client component suite is still open.

Unit (shared/src/loan-summary.test.ts), table driven:
- Single bullet loan, not yet due: remaining, next due, 0% progress.
- Monthly amortized loan with 3 of 12 paid: progress, next due is first open row.
- Partial row after Pay interest: paid includes partial, progress moves, next due amount equals remainder.
- Early payoff: payoff today less than scheduled by `interest_saved`.
- Overdue by 2 days with `due` status: overdue amount, grace countdown; overdue with `late` status and late fee: amount includes fee.
- Due today vs due in 1 day vs due in 40 days state classification, using fixed `asOf` (never call real `Date`).
- Manila date boundary: `asOf` at 23:30 UTC vs next Manila day.
- Interest-only roll then extension: progress never exceeds 100 or goes negative; paid unchanged.
- Paid off and all rows waived: state `paid_off`, progress 100, next due null.
- Zero-rate loan, empty schedule, and NaN rate do not throw.
- Parity test: `summarizeLoan(...).payoffToday` equals `quoteAsOfToday(...).payment_today` for the same fixtures, and `borrowerSnapshot` totals equal the sum of per-loan summaries.

Component (client, Vitest + Testing Library): `ProgressRing` renders aria-label and clamps values; `LoanSummaryCard` renders each state's copy (upcoming, overdue with grace, pending confirmation, paid off) and hides Pay buttons for paid off.

API (server, supertest or a thin handler test with a stubbed supabase): borrower `GET /api/loans` response includes the new schedule columns and `borrower_requests`; another borrower's loan id is still not returned (RLS-equivalent check via `borrower_id`).

Manual QA (browser at 390px and desktop): one loan each of upcoming, due today, overdue, partial, paid off; InstaPay Pay now with a note and receipt shows the waiting state and the lender sees it under From borrowers; wallet-channel Pay interest moves the ring; no horizontal scroll at 390px; keyboard can reach and operate the modals; the ring is not the only signal for overdue.

CI: add `pnpm -r test` to package.json scripts. There is no GitHub workflow; adding one is out of scope unless the owner wants it (Q7).

## 7. Files to touch

New
- `shared/src/loan-summary.ts` and `shared/src/loan-summary.test.ts`
- `client/src/components/shared/ProgressRing.tsx` (+ test)
- `client/src/features/borrower/LoanSummaryCard.tsx` (+ test)
- `client/src/features/borrower/NextPaymentRow.tsx` (optional, can be inside the card)
- `docs/plans/borrower-dashboard.md` (this file)

Edit
- `shared/src/index.ts` (export summary), `shared/src/types/loan.types.ts` (schedule embed type)
- `shared/package.json`, `client/package.json`, root `package.json` (Vitest and `test` scripts)
- `server/src/routes/loans.ts` (borrower list embed, `grace_period_days`, pending requests embed)
- `client/src/lib/loan-label.ts` (`loanBalance` and `borrowerSnapshot` delegate to `summarizeLoan`)
- `client/src/features/borrower/BorrowerDashboard.tsx`
- `client/src/features/borrower/BorrowerTotals.tsx` (only if "Still owed" definition changes)
- `client/src/features/borrower/ActiveLoanDetail.tsx` (summary card, remove flat bar, error guard, progress from shared fn)
- `client/src/components/shared/LoadingSkeleton.tsx` (ring skeleton)
- `server/src/jobs/latePayments.ts` (Manila date, only if Q6 approved)

Not touched: payments.ts money logic, roll-due.ts, Pay interest / Pay now modals, wallet, auth, migrations.

## 8. Build order and size

1. `summarizeLoan` plus tests (shared). Small, de-risks all numbers.
2. API embed changes. Small.
3. `ProgressRing` and `LoanSummaryCard`, wire into `ActiveLoanDetail`. Medium.
4. Dashboard list cards and totals refactor. Medium.
5. States polish, 390px pass, QA. Small.
Estimate: one focused PR, roughly 600-900 changed lines including tests. Keep it separate from other work so a Vercel preview plus Render API deploy can be checked together (the API change is additive, so client-first or API-first deploy order both work).

## 9. Open questions for the owner

1. Ring meaning: percent of total repaid including interest (recommended, moves on Pay interest), or principal repaid only (stays at 0 during interest-only rolls)?
2. "Remaining balance" headline: payoff today (principal plus interest through today; recommended, matches Pay now) or scheduled remaining (the current dashboard figure)? Should the dashboard "Still owed" total switch to the same definition?
3. Overdue and grace: is the grace-period countdown wanted on the borrower screen, and should the late fee (default 25.00, set in platform_settings) be displayed to borrowers before it applies?
4. Multiple active loans: one summary card per loan (recommended) or a combined ring across loans? Combined is only possible within one currency.
5. Paid-off summary: is a simple in-card summary enough, or do you want the separate "Loan completion summary screen" from the plan with a downloadable receipt/statement?
6. Should the late-payment job be moved to Manila dates (small behaviour change at midnight), or left as UTC?
7. OK to add Vitest (and optionally a GitHub Actions workflow) as the first automated tests in the repo?
8. For InstaPay loans, should the ring update only when the lender records the payment (current behaviour) or show a provisional "pending" arc once the borrower has submitted a note and receipt?
9. Pending-confirmation state: show the borrower's attached receipt thumbnail back to them, or only the text "Waiting for your lender"?
10. Wording: "Remaining balance" matches the plan; the language guide discourages bank-like terms. Keep it, or use "Still owed" as the dashboard already does?

## Owner decisions (2026-12-01)
- Headline "remaining" figure = payoff today (principal plus interest through today), matching Pay now.
- Progress ring = percent of total repaid, including interest.

## QA results (2026-12-01)

- `pnpm test` passed all 13 shared Vitest tests. `pnpm typecheck` passed for shared, client, and server. The `.claude/settings.json` commands `pnpm --filter web lint` and `pnpm --filter api lint` matched no packages. The client and server packages have no lint script.
- The actual borrower `GET /api/loans` handler passed a one-off check with a stubbed Supabase client. It scoped the query to the signed-in borrower, selected and ordered the schedule fields, and returned only pending requests in `pending_requests`. The stub check covered the handler and its query arguments. Database authorization remains unverified.
- Headless Chromium passed at 390 × 900 and 1440 × 900 using local Vite and intercepted API responses. The dashboard, loan detail, Pay now button, and confirmation dialog showed the same payoff. Tab reached Pay now from Pay interest, Enter opened the dialog, and Escape closed it. Upcoming, due-today, overdue with grace countdown, and paid-off states rendered as expected. The dashboard and checked detail pages had no horizontal overflow.
- Wallet Pay interest sent the selected new due date. After the fixture returned a partial payment, the ring advanced from 0% to 8% and the summary showed the amount paid toward the installment.
- InstaPay Pay now submitted a note and receipt. The borrower saw the waiting message and receipt, and the ring stayed at 0% after reload. The lender saw both attachments under From borrowers and sent the confirmation. After the fixture returned a completed loan, the borrower saw Paid off and a 100% ring.
- The README's `supabase/docker-compose.yml` is absent and Docker and the Supabase CLI were unavailable. Wallet settlement, persistence of the pending request, and lender recording against a real local database remain open. The checks used synthetic data only.
