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
| Lender payment actions | Record payment detects a partial, full scheduled, and full prorated payment from the entered amount. Only a partial offers an extension date. Payment, share, terms, and cancellation dialogs open and close independently. |

## API and database integration plan

Use a disposable local Supabase instance with the API and migrations applied. Create two independent borrower accounts and two lender accounts using synthetic addresses. Seed a wallet loan and an InstaPay loan with known integer-centavo balances. The Playwright fixtures do not run this backend.

1. Register and sign in with real local Auth. Verify session and loan ownership through the API for both borrower and lender pairs.
2. Record a partial payment with an extension. Verify the exact principal and interest allocation, wallet or ledger entries, new schedule, yield, and date in both views. Try a rejected date and verify that no payment was recorded.
3. Submit an InstaPay note and fixture receipt. Verify financial state stays unchanged until confirmation. Check rejection and duplicate confirmation behavior, including two lender tabs confirming the same request.
4. Record the full prorated payoff and verify the loan closes. Reconcile the payoff to the recorded principal and interest to the centavo.
5. Run the late-payment job across Manila midnight and a grace-period boundary. Verify extended installments retain the new date and are not classified using the old schedule.

Keep the integration run on a disposable database and use fixture receipts throughout.
