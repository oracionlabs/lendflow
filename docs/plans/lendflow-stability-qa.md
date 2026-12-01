# Lendflow stability QA

Run `pnpm exec playwright install chromium` once, then `pnpm test:e2e` from the repository root. Run `pnpm test` and `pnpm typecheck` for the shared calculations and workspace types.

## Isolation

The suite starts only the Vite client on loopback. Each scenario gets a fresh in-memory API fixture and separate browser contexts for each identity. The browser uses a fixed Manila date and blocks non-loopback requests and service workers. The suite does not need Supabase credentials, payment accounts, or a production session.

The registration flow creates synthetic borrower and lender accounts in memory using `@lendflow.test` addresses. The other flows sign in with seeded synthetic identities. They include a separate borrower and lender to exercise how the UI handles ownership boundaries. The state is discarded after each scenario.

## Playwright flows

Run each flow at 390 × 900 and 1440 × 900.

| Flow | Pass criteria |
| --- | --- |
| Registration and account separation | Each role reaches its dashboard after registration. A different borrower cannot view the owner fixture's loan. |
| Borrower payoff | The dashboard, loan summary, Pay now button, and confirmation dialog show the same amount. Keyboard users can open and close the dialog. |
| Installment states | Upcoming, due today, grace-period overdue, and paid-off states show the appropriate date or label. |
| Wallet partial payment | Selecting a later date sends the interest-only payload. The UI reflects the new principal due date and advances the ring after the fixture records the payment. |
| InstaPay note and receipt | The borrower sees the submitted receipt and pending state after reload. Recorded payment progress stays unchanged while pending. A different lender sees no pending receipt. The assigned lender can confirm and the borrower sees the resulting paid-off state. |
| Extension settings | Days, weeks, a borrower-selected date, and disabled each control the available borrower action and due-date input. The amount of new interest is shown before confirmation. |
| Lender desk and loan detail | The compact strip keeps the loan list visible. The desk and Pay now agree on prorated payoff. A future installment uses its new date and upcoming status even with a stale due flag. Expected yield includes remaining scheduled interest. |
| Collections worklist | Due-date filters and search agree on the earliest unpaid installment, including a partially paid one. Currency totals stay separate. The Manila seven-day window includes day seven. List and grid share search and filters. Grid stays selected after reload and supports opening the loan and recording a payment. A recorded extension moves the loan to the new bucket and updates totals. |
| Lender payment actions | Record payment detects a partial, full scheduled, and full prorated payment from the entered amount. Only a partial offers an extension date. Payment, share, terms, and cancellation dialogs open and close independently. |

## Payment integration checks

Run `pnpm test:integration`. Each test creates its own in-memory PostgreSQL database, applies the payment migrations, and invokes the real lender and borrower route handlers through a local SQL adapter. The partial-payment check verifies that an invalid extension date leaves the ledger and schedule untouched, and that a valid extension saves the allocation, new interest, and due date seen by both roles. The payoff check verifies an out-of-date amount is rejected, the exact prorated amount settles every installment, and principal and interest reconcile to the centavo.

These checks cover direct lender payment recording. They use synthetic authenticated identities and bypass the HTTP and Supabase Auth layers. InstaPay receipt confirmation is deferred. Loan activity tests verify that event and payment writes roll back together, unrelated users cannot read the timeline, retries do not create duplicate events, and the paid-off borrower can download a statement that matches the ledger. The timeline starts with new activity and the CSV uses recorded installment totals for older loans.

## Remaining integration plan

Use a disposable local Supabase instance with the API and migrations applied. Create two independent borrower accounts and two lender accounts using synthetic addresses. Seed a wallet loan and an InstaPay loan with known integer-centavo balances. The Playwright fixtures do not run this backend.

1. Register and sign in with real local Auth. Verify session and loan ownership through the API for both borrower and lender pairs.
2. Run the payment integration flows over HTTP with real local Auth and PostgREST.
3. Run the late-payment job across Manila midnight and a grace-period boundary. Verify extended installments retain the new date and are not classified using the old schedule.

Keep the integration run on a disposable database and use fixture receipts throughout.
