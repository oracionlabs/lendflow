const { readFile } = require('node:fs/promises');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { before, after, test } = require('node:test');
const path = require('node:path');
const { chromium } = require('playwright');
const { quoteAsOfToday } = require('../../shared/dist/advance.js');
const {
  createFixture,
  origin,
  day,
  money,
  png,
  asOf,
} = require('./fixtures.cjs');

let server;
let browser;

before(async () => {
  const clientDir = path.join(__dirname, '../../client');
  server = spawn(
    process.execPath,
    [
      path.join(clientDir, 'node_modules/vite/bin/vite.js'),
      '--host',
      '127.0.0.1',
      '--port',
      new URL(origin).port,
      '--strictPort',
    ],
    {
      cwd: clientDir,
      env: {
        ...process.env,
        VITE_SUPABASE_URL: origin,
        VITE_SUPABASE_ANON_KEY: 'fixture',
        VITE_API_URL: origin,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Local Vite did not start')),
      15000,
    );
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Local Vite exited: ' + code));
    });
    server.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.stdout.on('data', (chunk) => {
      if (String(chunk).includes(origin)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
});

const scenarios = [
  'isolated registration and role routing',
  'dashboard and Pay now parity, keyboard, no horizontal overflow',
  'due today, overdue text and grace, completed',
  'wallet Pay interest payload and partial progress UI',
  'InstaPay attachment stays pending and lender confirms fixture',
  'lender days, weeks, disabled and custom reach borrower UI',
  'desk shows prorated payoff and keeps scheduled recording',
  'collections worklist filters and refreshes after extension',
];

for (const width of [390, 1440]) {
  for (const scenario of scenarios) {
    test(width + 'px: ' + scenario, { timeout: 45000 }, async (context) => {
      await runScenario(width, scenario, context);
    });
  }
}

async function runScenario(width, scenario, test) {
  const { fixtures, pageFor, accounts } = createFixture(browser, width, test);
  const page = await pageFor('borrower');
  const ring = (page, value) =>
    page.getByRole('img', { name: value + ' percent repaid', exact: true });
  const navigate = (page, path) =>
    page.goto(origin + path, { waitUntil: 'domcontentloaded' });
  const summary = page.getByRole('region', { name: 'Loan summary' });
  const visible = (locator) => locator.first().waitFor({ state: 'visible' });
  const check = async (title, fn) => {
    if (title === scenario) await fn();
  };
  const payoff = (id) =>
    money(
      quoteAsOfToday(
        fixtures[id].loan_schedule,
        fixtures[id].interest_rate,
        asOf,
      ).payment_today,
    );
  const noOverflow = async () =>
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  await check('isolated registration and role routing', async () => {
    for (const role of ['borrower', 'lender']) {
      const id = 'new-' + role;
      const accountPage = await pageFor(role, { id, signedIn: false });
      await navigate(accountPage, '/register');
      await accountPage
        .getByRole('button', {
          name: role === 'borrower' ? /^Borrower/ : /^Capital Partner/,
        })
        .click();
      await accountPage
        .locator('input[autocomplete="name"]')
        .fill('Synthetic ' + role);
      await accountPage
        .locator('input[type="email"]')
        .fill(id + '@lendflow.test');
      await accountPage
        .locator('input[type="password"]')
        .fill('Fixture-only-2026!');
      await accountPage.getByRole('button', { name: 'Create account' }).click();
      await accountPage.waitForURL(origin + '/' + role);
      assert.equal(accounts.get(id + '@lendflow.test').role, role);
      if (role === 'borrower')
        await visible(accountPage.getByText('No loans yet'));
    }
    const owner = await pageFor('borrower');
    const nonOwner = await pageFor('borrower', { id: 'other-borrower' });
    await navigate(owner, '/borrower/loans/wallet');
    await visible(owner.getByRole('region', { name: 'Loan summary' }));
    await navigate(nonOwner, '/borrower/loans/wallet');
    await visible(nonOwner.getByText(/Could not load/));
    assert.equal(
      await nonOwner.getByRole('region', { name: 'Loan summary' }).count(),
      0,
    );
  });
  await check(
    'dashboard and Pay now parity, keyboard, no horizontal overflow',
    async () => {
      await navigate(page, '/borrower');
      await visible(
        page
          .getByText(payoff('wallet'), { exact: false })
          .filter({ hasText: 'to pay off today' }),
      );
      await noOverflow();
      await navigate(page, '/borrower/loans/wallet');
      await visible(summary.getByText(payoff('wallet'), { exact: true }));
      await visible(summary.getByText('Due in 10 days'));
      const pay = page.getByRole('button', { name: /^Pay now/ });
      assert.match(
        await pay.innerText(),
        new RegExp(payoff('wallet').replace('.', '\\.')),
      );
      await page
        .getByRole('button', { name: 'Loan extension options' })
        .focus();
      await page.keyboard.press('Tab');
      assert.equal(
        await pay.evaluate((node) => node === document.activeElement),
        true,
      );
      await page.keyboard.press('Enter');
      await visible(
        page.getByRole('dialog').getByText(payoff('wallet'), { exact: true }),
      );
      await noOverflow();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    },
  );
  await check('due today, overdue text and grace, completed', async () => {
    for (const [id, label] of [
      ['today', 'Due today'],
      ['instapay', '2 days overdue'],
      ['closed', 'Paid off'],
    ]) {
      await navigate(page, '/borrower/loans/' + id);
      await visible(summary.getByText(label, { exact: true }));
      await noOverflow();
      if (id === 'instapay')
        await visible(summary.getByText('3 days left before a late fee'));
      if (id === 'closed') {
        await visible(ring(page, 100));
        assert.equal(
          await page.getByRole('button', { name: /^Pay now/ }).count(),
          0,
        );
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download statement' }).click();
        const file = await download;
        assert.equal(file.suggestedFilename(), 'loan-closed-statement.csv');
        assert.match(
          await readFile(await file.path(), 'utf8'),
          /closed,PHP,1100.00/,
        );
      }
    }
  });
  await check(
    'wallet Pay interest payload and partial progress UI',
    async () => {
      await navigate(page, '/borrower/loans/wallet');
      await visible(ring(page, 0));
      await navigate(page, '/borrower/loans/instapay');
      const trigger = page.getByRole('button', {
        name: 'Loan extension options',
      });
      await trigger.focus();
      await page.keyboard.press('Enter');
      const options = page.getByRole('dialog', {
        name: 'Loan extension options',
      });
      await options.getByRole('button', { name: 'Request extension' }).click();
      await visible(
        page
          .getByRole('dialog', { name: 'Request an extension' })
          .getByLabel('New due date'),
      );
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.keyboard.press('Escape');
      await options.waitFor({ state: 'hidden' });
      assert.equal(
        await trigger.evaluate((el) => el === document.activeElement),
        true,
      );
      await navigate(page, '/borrower/loans/wallet');
      await trigger.click();
      assert.equal(
        await options
          .getByRole('button', { name: 'Request extension' })
          .count(),
        0,
      );
      await options
        .getByRole('button', { name: /Pay interest and extend/ })
        .click();
      await page.getByLabel('New due date').fill(day(20));
      const newInterest = money(Math.round((100000 * 0.36 * 20) / 365));
      await visible(
        page
          .getByRole('dialog')
          .getByText('New interest added to your loan: ' + newInterest + '.', {
            exact: true,
          }),
      );
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^Pay interest/ })
        .click();
      await visible(ring(page, 8));
      await visible(summary.getByText(/of .* paid/));
      await noOverflow();
    },
  );
  await check(
    'InstaPay attachment stays pending and lender confirms fixture',
    async () => {
      await navigate(page, '/borrower/loans/instapay');
      const initialPayoff = payoff('instapay');
      await page.getByRole('button', { name: /^Pay now/ }).click();
      await page
        .getByLabel('Note', { exact: true })
        .fill('Fixture reference 42');
      await page.getByLabel('Receipt', { exact: true }).setInputFiles({
        name: 'fixture.png',
        mimeType: 'image/png',
        buffer: png,
      });
      await visible(page.getByRole('img', { name: 'Receipt', exact: true }));
      await page.getByRole('button', { name: /Ask to confirm/ }).click();
      await visible(summary.getByText(/Waiting for your lender to confirm/));
      await visible(summary.getByRole('img', { name: 'Receipt you attached' }));
      await visible(ring(page, 0));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await visible(summary.getByText(/Waiting for your lender to confirm/));
      await visible(ring(page, 0));
      await visible(summary.getByText(initialPayoff, { exact: true }));
      const otherLender = await pageFor('lender', { id: 'other-lender' });
      await navigate(otherLender, '/lender');
      await visible(otherLender.getByText('No loans yet'));
      assert.equal(
        await otherLender.getByText('Note: Fixture reference 42').count(),
        0,
      );
      await noOverflow();
      const lender = await pageFor('lender');
      await navigate(lender, '/lender');
      await visible(lender.getByText('From borrowers'));
      await visible(lender.getByText('Note: Fixture reference 42'));
      await visible(lender.getByRole('img', { name: 'Payment receipt' }));
      await lender.getByRole('button', { name: 'Confirm paid' }).click();
      await lender
        .getByText('Note: Fixture reference 42')
        .waitFor({ state: 'hidden' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await visible(ring(page, 100));
      await visible(summary.getByText('Paid off', { exact: true }));
    },
  );
  await check(
    'lender days, weeks, disabled and custom reach borrower UI',
    async () => {
      Object.assign(fixtures.wallet.loan_schedule[0], {
        status: 'upcoming',
        due_date: day(10),
        total_paid: 0,
        interest_paid: 0,
      });
      const lender = await pageFor('lender');
      await navigate(lender, '/lender/commitments/fixture');
      const settings = lender.getByRole('button', {
        name: 'Interest extension settings',
      });
      const settingsDialog = lender.getByRole('dialog', {
        name: 'Pay interest and extend',
      });
      await settings.focus();
      await lender.keyboard.press('Enter');
      const mode = settingsDialog.getByLabel('Extension option');
      await mode.selectOption('weeks');
      await lender.keyboard.press('Escape');
      await settingsDialog.waitFor({ state: 'hidden' });
      assert.equal(
        await settings.evaluate((el) => el === document.activeElement),
        true,
      );
      await settings.click();
      assert.equal(await mode.inputValue(), 'custom');
      await settingsDialog.getByRole('button', { name: 'Cancel' }).click();
      for (const [option, duration] of [
        ['days', 3],
        ['weeks', 2],
        ['disabled', null],
        ['custom', null],
      ]) {
        await settings.click();
        await mode.selectOption(option);
        if (duration)
          await lender.getByLabel('Number of ' + option).fill(String(duration));
        const saved = lender.waitForResponse(
          (res) =>
            res.url().endsWith('/interest-extension') &&
            res.request().method() === 'PUT',
        );
        await lender
          .getByRole('button', { name: 'Save extension option' })
          .click();
        const response = await saved;
        assert.deepEqual(
          (await response.json()).interest_extension,
          duration ? { mode: option, duration } : { mode: option },
        );
        await settingsDialog.waitFor({ state: 'hidden' });
        await navigate(page, '/borrower/loans/wallet');
        await visible(summary);
        const trigger = page.getByRole('button', {
          name: 'Loan extension options',
        });
        if (option === 'disabled') {
          assert.equal(await trigger.count(), 0);
          continue;
        }
        await trigger.click();
        const interest = page
          .getByRole('dialog')
          .getByRole('button', { name: /^Pay interest and extend/ });
        await interest.click();
        const dialog = page.getByRole('dialog');
        if (duration) {
          await visible(dialog.getByText(/New due date:/));
          const days = 10 + (option === 'weeks' ? duration * 7 : duration);
          await visible(
            dialog.getByText(
              'New interest added to your loan: ' +
                money(Math.round((100000 * 0.36 * days) / 365)) +
                '.',
              { exact: true },
            ),
          );
          assert.equal(await dialog.getByLabel('New due date').count(), 0);
        } else {
          await visible(dialog.getByLabel('New due date'));
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
    },
  );
  await check(
    'desk shows prorated payoff and keeps scheduled recording',
    async () => {
      const desk = {
        ...fixtures.wallet,
        id: '00000000-0000-0000-0000-00000000f480',
        interest_rate: 0.365,
        payment_channel: 'instapay',
        users: { name: 'Synthetic Desk Borrower' },
      };
      desk.loan_schedule = [
        {
          ...desk.loan_schedule[0],
          due_date: day(10),
          status: 'due',
          principal_due: 2900000,
          principal_paid: 0,
          interest_due: 100000,
          interest_paid: 0,
          total_due: 3000000,
          total_paid: 0,
        },
      ];
      fixtures.desk = desk;
      fixtures[desk.id] = desk;
      const lender = await pageFor('lender');
      await navigate(lender, '/lender');
      const row = lender.getByRole('row').filter({ hasText: 'L-F480' });
      const totals = lender.getByRole('region', { name: 'Loan totals' });
      await visible(totals.getByText('Capital deployed'));
      assert.equal(await totals.locator(':scope > div > *').count(), 6);
      const grid = await totals.locator(':scope > div').boundingBox();
      assert.ok(grid.height < (width === 390 ? 115 : 75), JSON.stringify(grid));
      await visible(row);
      assert.ok((await row.boundingBox()).y < 340);
      assert.equal(
        await lender.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      console.log(
        width +
          ' compact strip height ' +
          grid.height +
          'px, first loan starts at ' +
          (await row.boundingBox()).y +
          'px',
      );
      const prorated = money(2971000);
      await visible(lender.getByRole('columnheader', { name: 'Payoff today' }));
      await visible(row.getByText(prorated, { exact: true }));
      await visible(row.getByText(money(3000000), { exact: true }));
      await visible(
        lender
          .getByRole('row')
          .filter({ hasText: 'Total' })
          .getByText(prorated, { exact: true }),
      );
      await row.getByRole('button', { name: 'Record payment' }).click();
      const record = lender.getByRole('dialog', { name: 'Record payment' });
      const amount = record.getByLabel('Amount received');
      const extend = record.getByLabel('Extend due date (optional)');
      assert.equal(await extend.count(), 0);
      await amount.fill('12000');
      await visible(extend);
      await extend.fill(day(20));
      await amount.fill('29710');
      assert.equal(await extend.count(), 0);
      const fullResponse = lender.waitForResponse((r) =>
        r.url().endsWith('/record-payment'),
      );
      await record.getByRole('button', { name: 'Record ' + prorated }).click();
      let sent = (await fullResponse).request().postDataJSON();
      assert.equal(sent.mode, 'advance');
      assert.equal(sent.full_payoff, true);
      assert.equal(sent.extend_due_date, undefined);
      await record.waitFor({ state: 'hidden' });
      assert.equal(new URL(lender.url()).pathname, '/lender');
      await row.getByText(prorated, { exact: true }).click();
      await lender.waitForURL('**/lender/commitments/desk-commitment');
      await visible(lender.getByText('upcoming', { exact: true }));
      const dueDate = new Date(day(10) + 'T00:00:00').toLocaleDateString(
        'en-US',
        { month: 'short', day: 'numeric', year: 'numeric' },
      );
      await visible(
        lender.getByText('Next payment due ' + dueDate, { exact: true }),
      );

      await visible(lender.getByText('50% of expected', { exact: true }));
      await visible(
        lender
          .getByText('Expected Yield', { exact: true })
          .locator('..')
          .getByText(money(200000), { exact: true }),
      );

      assert.equal(await lender.getByText('due', { exact: true }).count(), 0);
      const more = lender.getByLabel('More actions');
      const cancelLoan = lender.getByRole('button', {
        name: 'Cancel loan',
        exact: true,
      });
      await visible(more);
      assert.equal(await cancelLoan.count(), 0);
      await more.focus();
      await lender.keyboard.press('Enter');
      await visible(cancelLoan);
      await lender.keyboard.press('Escape');
      await cancelLoan.waitFor({ state: 'hidden' });
      await more.click();
      await cancelLoan.click();
      const cancelDialog = lender.getByRole('dialog', {
        name: 'Cancel this loan',
      });
      const reason = cancelDialog.getByLabel('Cancellation reason');
      await reason.selectOption('Other');
      assert.equal(
        await cancelDialog
          .getByRole('button', { name: 'Confirm' })
          .isDisabled(),
        true,
      );
      await cancelDialog.getByRole('button', { name: 'Keep Loan' }).click();
      await cancelDialog.waitFor({ state: 'hidden' });
      assert.equal(
        await more.evaluate((el) => el === document.activeElement),
        true,
      );
      await more.click();
      await cancelLoan.click();
      await reason.selectOption('Other');
      await cancelDialog
        .getByLabel('Describe your reason')
        .fill('Synthetic cancellation test');
      const cancelled = lender.waitForResponse((r) =>
        r.url().endsWith('/cancel'),
      );
      await cancelDialog.getByRole('button', { name: 'Confirm' }).click();
      assert.deepEqual((await cancelled).request().postDataJSON(), {
        reason: 'Synthetic cancellation test',
      });
      await cancelDialog.waitFor({ state: 'hidden' });
      const share = lender.getByRole('button', { name: 'Share loan' });
      const terms = lender.getByRole('button', { name: 'Loan terms' });
      await visible(share);
      assert.equal(
        await lender.getByRole('img', { name: 'Borrower access QR' }).count(),
        0,
      );
      await share.click();
      const shareDialog = lender.getByRole('dialog', {
        name: 'Share with the borrower',
      });
      await visible(
        shareDialog.getByRole('img', { name: 'Borrower access QR' }),
      );
      await shareDialog.getByRole('button', { name: 'Copy link' }).click();
      assert.equal(
        await lender.evaluate(() => window.fixtureClipboard),
        origin + '/track/synthetic-share-token',
      );
      await lender.keyboard.press('Escape');
      await shareDialog.waitFor({ state: 'hidden' });
      assert.equal(
        await share.evaluate((el) => el === document.activeElement),
        true,
      );
      await terms.click();
      const termsDialog = lender.getByRole('dialog', { name: 'Loan terms' });
      await visible(termsDialog.getByText('Total Repayment', { exact: true }));
      await termsDialog.getByRole('button', { name: 'Close' }).click();
      await termsDialog.waitFor({ state: 'hidden' });
      assert.equal(
        await terms.evaluate((el) => el === document.activeElement),
        true,
      );
      for (const name of [
        'Paid in full',
        'Advance payment',
        'Extend due date',
        'Record installment',
      ]) {
        await lender.getByRole('button', { name, exact: true }).first().click();
        await visible(lender.getByRole('dialog', { name }));
        await lender.keyboard.press('Escape');
        await lender.getByRole('dialog', { name }).waitFor({ state: 'hidden' });
      }
      await lender
        .getByRole('button', { name: 'Record payment', exact: true })
        .click();
      await amount.fill('30000');
      assert.equal(await extend.count(), 0);
      await amount.fill('12000');
      await visible(extend);
      await extend.fill(day(20));
      const partialResponse = lender.waitForResponse((r) =>
        r.url().endsWith('/record-payment'),
      );
      await record
        .getByRole('button', { name: 'Record ' + money(1200000) })
        .click();
      sent = (await partialResponse).request().postDataJSON();
      assert.equal(sent.mode, 'partial');
      assert.equal(sent.amount, 1200000);
      assert.equal(sent.extend_due_date, day(20));
      await record.waitFor({ state: 'hidden' });
      const extendedDate = new Date(day(20) + 'T00:00:00').toLocaleDateString(
        'en-US',
        {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        },
      );
      await visible(
        lender.getByText('Next payment due ' + extendedDate, { exact: true }),
      );
      await visible(
        lender.getByText('Scheduled balance ' + money(1818000), {
          exact: true,
        }),
      );
      const lenderActivity = lender.getByRole('region', {
        name: 'Loan activity',
      });
      await visible(
        lenderActivity.getByText('Partial payment and extension', {
          exact: true,
        }),
      );
      await visible(lenderActivity.getByText(/Due date moved from/));
      await navigate(page, '/borrower/loans/' + desk.id);
      const borrowerActivity = page.getByRole('region', {
        name: 'Loan activity',
      });
      await visible(
        borrowerActivity.getByText('Partial payment and extension', {
          exact: true,
        }),
      );
      await visible(borrowerActivity.getByText(/Interest added/));
      await visible(summary.getByText(extendedDate, { exact: true }));
      await visible(
        page
          .getByRole('button', { name: /^Pay now/ })
          .getByText(money(1800000), { exact: true }),
      );
    },
  );
  await check(
    'collections worklist filters and refreshes after extension',
    async () => {
      const base = fixtures.wallet;
      const row = base.loan_schedule[0];
      fixtures.desk = {
        ...base,
        id: 'collection-desk',
        payment_channel: 'instapay',
        interest_rate: 0.365,
        users: { name: 'Overdue fixture' },
        loan_schedule: [
          {
            ...row,
            due_date: day(-1),
            status: 'due',
            principal_due: 2900000,
            interest_due: 100000,
            total_due: 3000000,
          },
        ],
      };
      for (const [name, offset, currency, paid] of [
        ['Today PHP', 0, 'PHP', 0],
        ['Today USD', 0, 'USD', 10000],
        ['Day seven', 7, 'PHP', 0],
        ['Day eight', 8, 'PHP', 0],
      ]) {
        const id = name.toLowerCase().replaceAll(' ', '-');
        const installment = {
          ...row,
          due_date: day(offset),
          total_paid: paid,
          status: paid ? 'partial' : 'upcoming',
        };
        fixtures[id] = {
          ...base,
          id,
          currency,
          collectionFixture: true,
          users: { name },
          loan_schedule:
            name === 'Today PHP'
              ? [
                  {
                    ...row,
                    installment_number: 0,
                    due_date: day(-5),
                    total_due: 0,
                    total_paid: 0,
                  },
                  installment,
                ]
              : [installment],
        };
      }
      const lender = await pageFor('lender');
      await lender.clock.setFixedTime(new Date('2026-11-30T17:00:00Z'));
      await navigate(lender, '/lender/loans');
      const totals = lender.getByRole('region', { name: 'Loan totals' });
      const due = totals.getByRole('button', { name: /Due today/ });
      const overdue = totals.getByRole('button', { name: /Overdue/ });
      const upcoming = totals.getByRole('button', { name: /Next 7 days/ });
      const search = lender.getByRole('searchbox', { name: 'Search loans' });
      const openSearch = lender.getByRole('button', { name: 'Search loans' });
      const loanRow = (name) =>
        lender.getByRole('row').filter({ hasText: name });
      await visible(loanRow('Day eight'));
      await due.focus();
      await lender.keyboard.press('Space');
      assert.equal(await due.getAttribute('aria-pressed'), 'true');
      await visible(due.getByText(money(110000), { exact: true }));
      await visible(due.getByText('$1,000.00', { exact: true }));
      await visible(loanRow('Today PHP'));
      await visible(loanRow('Today USD'));
      assert.equal(await loanRow('Overdue fixture').count(), 0);
      assert.equal(await search.count(), 0);
      await openSearch.focus();
      await lender.keyboard.press('Enter');
      await visible(search);
      assert.equal(
        await search.evaluate((input) => document.activeElement === input),
        true,
      );
      await search.fill('usd');
      assert.equal(await loanRow('Today PHP').count(), 0);
      await visible(loanRow('Today USD'));
      const layout = lender.getByRole('group', { name: 'Loan layout' });
      const grid = layout.getByRole('button', { name: 'Grid' });
      const list = layout.getByRole('button', { name: 'List' });
      const closeSearch = lender.getByRole('button', { name: 'Close search' });
      const [fieldBounds, iconBounds, layoutBounds] = await Promise.all([
        search.boundingBox(),
        closeSearch.boundingBox(),
        layout.boundingBox(),
      ]);
      assert.ok(fieldBounds.x + fieldBounds.width <= iconBounds.x);
      assert.ok(iconBounds.x + iconBounds.width <= layoutBounds.x);
      assert.ok(fieldBounds.y < iconBounds.y + iconBounds.height);
      assert.ok(iconBounds.y < fieldBounds.y + fieldBounds.height);

      for (const control of [
        layout,
        grid,
        list,
        due,
        search,
        lender.getByRole('button', { name: 'Close search' }),
      ]) {
        assert.equal(
          await control.evaluate(
            (element) => getComputedStyle(element).borderRadius,
          ),
          '0px',
        );
      }
      await grid.focus();
      await lender.keyboard.press('Enter');
      assert.equal(await grid.getAttribute('aria-pressed'), 'true');
      assert.equal(await due.getAttribute('aria-pressed'), 'true');
      await visible(lender.getByRole('article', { name: 'Today USD' }));
      assert.equal(
        await lender.getByRole('article', { name: 'Today PHP' }).count(),
        0,
      );
      await list.click();
      assert.equal(await list.getAttribute('aria-pressed'), 'true');
      await visible(loanRow('Today USD'));
      assert.equal(await search.inputValue(), 'usd');
      await search.press('Escape');
      assert.equal(await search.count(), 0);
      assert.equal(
        await openSearch.evaluate(
          (button) => document.activeElement === button,
        ),
        true,
      );
      await visible(loanRow('Today PHP'));
      assert.equal(await due.getAttribute('aria-pressed'), 'true');
      await upcoming.click();
      await visible(loanRow('Day seven'));
      assert.equal(await loanRow('Day eight').count(), 0);
      await lender
        .getByRole('button', { name: 'All loans', exact: true })
        .click();
      await visible(loanRow('Day eight'));

      await overdue.click();
      await grid.click();
      const moved = lender.getByRole('article', { name: 'Overdue fixture' });
      assert.equal(
        await moved.evaluate(
          (element) => getComputedStyle(element).borderRadius,
        ),
        '0px',
      );
      await moved.getByRole('button', { name: 'Record payment' }).click();
      const dialog = lender.getByRole('dialog', { name: 'Record payment' });
      await dialog.getByLabel('Amount received').fill('12000');
      await dialog.getByLabel('Extend due date (optional)').fill(day(7));
      await dialog
        .getByRole('button', { name: 'Record ' + money(1200000) })
        .click();
      await moved.waitFor({ state: 'hidden' });
      await lender.waitForFunction(
        () =>
          document.activeElement?.getAttribute('aria-label') === 'Search loans',
      );
      await visible(lender.getByText('No loans match the current filters.'));
      assert.equal(await overdue.getAttribute('aria-pressed'), 'true');
      await upcoming.click();
      await visible(moved);
      await visible(moved.getByText(money(1814400), { exact: true }));
      await visible(upcoming.getByText(money(1924400), { exact: true }));
      await visible(moved.getByRole('button', { name: 'Record payment' }));
      assert.equal(
        await lender.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await lender.reload({ waitUntil: 'domcontentloaded' });
      await visible(moved);
      assert.equal(await grid.getAttribute('aria-pressed'), 'true');
      await moved.getByRole('link').click();
      await lender.waitForURL('**/lender/commitments/desk-commitment');
    },
  );
}
