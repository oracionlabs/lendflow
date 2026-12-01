const assert = require('node:assert/strict');
const { manilaToday, quoteAsOfToday } = require('../../shared/dist/advance.js');
const origin = 'http://127.0.0.1:15189';
const fixturePassword = 'Fixture-only-2026!';
const fixedTime = new Date('2026-12-01T04:00:00Z');
const asOf = manilaToday(fixedTime);
const day = (n) =>
  new Date(Date.parse(asOf) + n * 86400000).toISOString().slice(0, 10);
const money = (n) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'PHP' }).format(
    n / 100,
  );
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xkAAAAASUVORK5CYII=',
  'base64',
);
function createFixture(browser, width, test) {
  const fixtures = {};
  const requests = [];
  const failures = [];
  const accounts = new Map();
  const activity = new Map();
  for (const [id, offset, status] of [
    ['wallet', 10, 'upcoming'],
    ['instapay', -2, 'due'],
    ['today', 0, 'due'],
    ['closed', -10, 'paid'],
  ]) {
    const row = {
      id: id + '-row',
      installment_number: 1,
      due_date: day(offset),
      principal_due: 100000,
      principal_paid: status === 'paid' ? 100000 : 0,
      interest_due: 10000,
      interest_paid: status === 'paid' ? 10000 : 0,
      total_due: 110000,
      total_paid: status === 'paid' ? 110000 : 0,
      late_fee: 0,
      status,
      paid_at: status === 'paid' ? day(-10) : null,
    };
    fixtures[id] = {
      id,
      title: id + ' fixture',
      product_name: id + ' fixture',
      status: status === 'paid' ? 'completed' : 'active',
      currency: 'PHP',
      payment_channel: id === 'instapay' ? 'instapay' : 'wallet',
      repayment_type: 'dated',
      approved_amount: 100000,
      requested_amount: 100000,
      interest_rate: 0.36,
      term_months: 1,
      maturity_date: day(offset),
      total_repayment: 110000,
      purpose: 'personal',
      created_at: day(-30),
      loan_schedule: [row],
      pending_requests: [],
    };
  }
  const pageFor = async (role, { id = role, signedIn = true } = {}) => {
    const user = {
      id,
      role,
      name: 'Test ' + id,
      email: id.toLowerCase() + '@lendflow.test',
    };
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      serviceWorkers: 'block',
      locale: 'en-US',
      timezoneId: 'Asia/Manila',
    });
    test.after(async () => {
      await context.close();
      assert.deepEqual(
        failures,
        [],
        'Unexpected fixture requests or browser errors',
      );
    });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.fixtureClipboard = text;
          },
        },
      });
    });
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const p = url.pathname;
      const reply = (json, status = 200) => route.fulfill({ json, status });
      const post = route.request().method() === 'POST';
      if (p === '/api/auth/register' && post) {
        const input = route.request().postDataJSON();
        assert.equal(input.email, user.email);
        assert.equal(input.role, role);
        accounts.set(input.email, { ...user, name: input.name });
        return reply({ success: true }, 201);
      }
      if (p === '/auth/v1/token' && post) {
        const { email, password } = route.request().postDataJSON();
        const account = accounts.get(email);
        if (!account || account.id !== user.id || password !== fixturePassword)
          return reply({ message: 'Invalid fixture credentials' }, 400);
        return reply({
          access_token: 'fixture-' + user.id,
          refresh_token: 'fixture-refresh',
          expires_in: 3600,
          token_type: 'bearer',
          user: account,
        });
      }
      if (!p.startsWith('/api/')) return route.continue();
      if (p === '/api/platform-currency') return reply({ currency: 'PHP' });
      if (
        (await route.request().allHeaders()).authorization !==
        'Bearer fixture-' + user.id
      ) {
        failures.push('No matching fixture session for ' + p);
        return reply({ error: 'Sign in' }, 401);
      }
      if (p === '/api/users/me')
        return reply({ user: accounts.get(user.email) ?? user });
      if (p.startsWith('/api/lender/') && role !== 'lender')
        return reply({ error: 'Forbidden' }, 403);
      if (p === '/api/loans')
        return reply({
          loans: id === 'borrower' ? Object.values(fixtures) : [],
        });
      if (p === '/api/wallet')
        return reply({ wallet: { available_balance: 999999 } });
      if (p === '/api/notifications')
        return reply({ notifications: [], total: 0 });
      if (p === '/api/lender/portfolio/summary')
        return reply({
          total_committed: 35600000,
          total_yield_earned: 0,
          active_loans: 8,
        });
      if (p === '/api/lender/commitments' && id !== 'lender')
        return reply({ commitments: [] });
      if (p === '/api/lender/commitments')
        return reply({
          commitments: [
            ...(fixtures.desk
              ? [
                  {
                    id: 'desk-commitment',
                    amount: 2900000,
                    share_percent: 100,
                    status: 'active',
                    loans: fixtures.desk,
                  },
                ]
              : []),
            ...Object.values(fixtures)
              .filter((loan) => loan.collectionFixture)
              .map((loan) => ({
                id: loan.id + '-commitment',
                amount: loan.approved_amount,
                share_percent: 100,
                status: 'active',
                loans: loan,
              })),
          ],
        });
      if (p.endsWith('/access') && p.startsWith('/api/lender/loans/'))
        return reply({ access_token: 'synthetic-share-token' });
      if (/^\/api\/lender\/commitments\/[^/]+/.test(p) && id !== 'lender') {
        return reply({ error: 'Commitment not found' }, 404);
      }
      if (p === '/api/lender/commitments/desk-commitment')
        return reply({
          commitment: {
            id: 'desk-commitment',
            loan_id: fixtures.desk.id,
            amount: 2900000,
            share_percent: 100,
            expected_yield: 100000,
            actual_yield: 100000,
            status: 'active',
            funded_at: day(-20),
            loans: fixtures.desk,
          },
        });
      if (p === '/api/lender/commitments/desk-commitment/cancel' && post)
        return reply({ success: true });
      if (
        fixtures.desk &&
        p === '/api/lender/loans/' + fixtures.desk.id + '/record-payment' &&
        post
      ) {
        const payment = route.request().postDataJSON();
        if (payment.mode === 'partial') {
          assert.equal(payment.amount, 1200000);
          const row = fixtures.desk.loan_schedule[0];
          const requestedDate = payment.extend_due_date;
          assert.ok([day(20), day(7)].includes(requestedDate));
          const days =
            (Date.parse(requestedDate) - Date.parse(row.due_date)) / 86400000;
          const extra = Math.round(
            (1800000 * fixtures.desk.interest_rate * days) / 365,
          );
          activity.set(fixtures.desk.id, [
            {
              id: 1,
              kind: 'payment_extension',
              actor_role: 'lender',
              actor: { name: 'Test lender' },
              recorded_at: day(0) + 'T04:00:00Z',
              principal_paid: 1100000,
              interest_paid: 100000,
              old_due_date: row.due_date,
              new_due_date: requestedDate,
              interest_added: extra,
              interest_saved: 0,
              remaining_balance: 1800000 + extra,
            },
          ]);
          Object.assign(row, {
            due_date: requestedDate,
            status: 'partial',
            total_paid: 1200000,
            principal_paid: 1100000,
            interest_paid: 100000,
            interest_due: 100000 + extra,
            total_due: 3000000 + extra,
          });
        }
        // The early-payoff case in this scenario validates the request, then reuses this loan for the partial flow.
        return reply({ success: true });
      }
      if (p === '/api/lender/commitments/fixture')
        return reply({
          commitment: {
            id: 'fixture',
            loan_id: 'wallet',
            amount: 100000,
            share_percent: 100,
            expected_yield: 10000,
            actual_yield: 0,
            status: 'active',
            funded_at: day(-20),
            loans: fixtures.wallet,
          },
        });
      if (/^\/api\/lender\/commitments\/[^/]+\/yields$/.test(p))
        return reply({ yields: [] });
      if (p === '/api/listings/me/listing') return reply({ listing: null });
      if (p === '/api/listings/me/requests') return reply({ requests: [] });
      if (
        p === '/api/lender/commitments/fixture/interest-extension' &&
        route.request().method() === 'PUT'
      ) {
        fixtures.wallet.interest_extension = route.request().postDataJSON();
        return reply({
          interest_extension: fixtures.wallet.interest_extension,
        });
      }
      if (p === '/api/lender/borrower-requests')
        return reply({
          requests: requests.filter(
            (r) => id === 'lender' && r.status === 'pending',
          ),
        });
      if (p === '/api/lender/borrower-requests/ask/decide' && post) {
        if (id !== 'lender' || requests[0]?.status !== 'pending') {
          return reply({ error: 'Request not found' }, 404);
        }
        assert.deepEqual(route.request().postDataJSON(), {
          decision: 'accept',
        });
        requests[0].status = 'accepted';
        fixtures.instapay.pending_requests = [];
        fixtures.instapay.status = 'completed';
        Object.assign(fixtures.instapay.loan_schedule[0], {
          status: 'paid',
          total_paid: requests[0].amount,
          principal_paid: 100000,
          paid_at: day(0),
        });
        return reply({});
      }
      const [, loanId, action] =
        p.match(/^\/api\/loans\/([^/]+)(?:\/(.+))?$/) ?? [];
      const loan = fixtures[loanId];
      if (
        loan &&
        action === 'activity' &&
        ['borrower', 'lender'].includes(id)
      ) {
        return reply({ events: activity.get(loanId) ?? [] });
      }
      if (loanId === 'closed' && action === 'statement' && id === 'borrower') {
        return route.fulfill({
          contentType: 'text/csv',
          body: 'Loan ID,Currency,Total paid\r\nclosed,PHP,1100.00\r\n',
        });
      }
      if (loan && action === 'schedule' && id === 'lender') {
        return reply({ schedule: loan.loan_schedule });
      }
      if (loan && id === 'borrower') {
        const row = loan.loan_schedule[0];
        if (!action) return reply({ loan, grace_period_days: 5 });
        if (action === 'schedule') return reply({ schedule: [row] });
        if (action === 'payoff-quote')
          return reply({ payoff_amount: 100000, interest_saved: 10000 });
        if (action === 'payments' && post) {
          assert.deepEqual(route.request().postDataJSON(), {
            interest_only: true,
            due_date: day(20),
          });
          Object.assign(row, {
            status: 'partial',
            due_date: day(20),
            total_paid: 9000,
            interest_paid: 9000,
          });
          return reply({});
        }
        if (action === 'requests') {
          if (!post)
            return reply({
              requests: requests.filter((r) => r.loan_id === loanId),
            });
          const data = route.request().postDataJSON();
          assert.equal(data.kind, 'pay_in_full');
          assert.equal(data.note, 'Fixture reference 42');
          assert.match(data.receipt_url, /^data:image\/jpeg;base64,/);
          const ask = {
            ...data,
            id: 'ask',
            loan_id: loanId,
            status: 'pending',
            borrower_name: 'Fixture borrower',
            currency: 'PHP',
            amount: quoteAsOfToday([row], loan.interest_rate, asOf)
              .payment_today,
          };
          requests.push(ask);
          loan.pending_requests = [ask];
          return reply({ request: ask });
        }
      }
      if (loan) return reply({ error: 'Loan not found' }, 404);
      failures.push(route.request().method() + ' ' + p);
      return route.fulfill({ status: 404, json: {} });
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(fixedTime);
    page.on('pageerror', (error) => failures.push(error.message));
    page.setDefaultTimeout(8500);
    if (signedIn) {
      accounts.set(user.email, user);
      await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' });
      await page.locator('input[type="email"]').fill(user.email);
      await page.locator('input[type="password"]').fill(fixturePassword);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.waitForURL(origin + '/' + role);
    }
    return page;
  };
  return { fixtures, pageFor, accounts };
}
module.exports = { createFixture, origin, day, money, png, asOf };
