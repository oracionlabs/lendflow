const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const {
  addCalendarDays,
  manilaToday,
  summarizeLoan,
} = require('../../shared/dist/index.js');
const { postgresAdapter } = require('./postgres-adapter.cjs');

const serverPath = path.join(__dirname, '../../server');
createRequire(path.join(serverPath, 'package.json'))('tsx/cjs');
const supabasePath = require.resolve(
  path.join(serverPath, 'src/lib/supabase.ts'),
);
let databaseAdapter;
require.cache[supabasePath] = {
  exports: { supabaseAdmin: () => databaseAdapter },
};
const lenderRouter = require(
  path.join(serverPath, 'src/routes/lender.ts'),
).default;
const loansRouter = require(
  path.join(serverPath, 'src/routes/loans.ts'),
).default;

function handler(router, method, route) {
  const layer = router.stack.find(
    ({ route: entry }) =>
      entry?.methods[method] && [entry.path].flat().includes(route),
  );
  assert.ok(layer, `Missing route ${method} ${route}`);
  return layer.route.stack.at(-1).handle;
}

const recordPayment = handler(
  lenderRouter,
  'post',
  '/loans/:loanId/record-payment',
);
const getSchedule = handler(loansRouter, 'get', '/:id/schedule');
const getActivity = handler(loansRouter, 'get', '/:id/activity');
const getStatement = handler(loansRouter, 'get', '/:id/statement');
const getPayoff = handler(loansRouter, 'get', '/:id/payoff-quote');

async function invoke(handle, role, id, loanId, body = {}) {
  let code = 200;
  let data;
  const headers = {};
  await handle(
    { params: { id: loanId, loanId }, body },
    {
      locals: { user: { id, role } },
      status(value) {
        code = value;
        return this;
      },
      setHeader(key, value) {
        headers[key] = value;
      },
      send(value) {
        data = value;
        return this;
      },
      json(value) {
        data = value;
        return this;
      },
    },
  );
  assert.ok(data, 'Route did not send a JSON response');
  return { code, data, ...(Object.keys(headers).length ? { headers } : {}) };
}

async function seed(testContext) {
  // PostgREST serializes PostgreSQL DATE columns as calendar-date strings.
  const db = new PGlite({
    parsers: { 1082: (date) => date, 1184: (timestamp) => timestamp },
  });
  testContext.after(() => db.close());
  await db.exec(
    `CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
     CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';`,
  );
  for (const file of [
    '001_users_and_profiles.sql',
    '002_loans_and_schedule.sql',
    '003_funding_and_yield.sql',
    '009_lender_listings.sql',
    '012_loan_currency.sql',
    '013_manual_tracking.sql',
    '020_record_payment_extension.sql',
    '021_rescheduled_installment_status.sql',
    '022_loan_activity.sql',
  ]) {
    const sql = await readFile(
      path.join(__dirname, '../../supabase/migrations', file),
      'utf8',
    );
    await db.exec(sql);
  }
  databaseAdapter = postgresAdapter(db);
  const {
    rows: [ids],
  } = await db.query(
    'SELECT gen_random_uuid() lender, gen_random_uuid() borrower, gen_random_uuid() loan',
  );
  const today = manilaToday();
  const firstDue = addCalendarDays(today, 10);
  const finalDue = addCalendarDays(today, 20);
  await db.query(
    `INSERT INTO users (id,email,name,role) VALUES
    ($1,'lender@lendflow.test','Test lender','lender'), ($2,'borrower@lendflow.test','Test borrower','borrower')`,
    [ids.lender, ids.borrower],
  );
  await db.query(
    `INSERT INTO loans (id,borrower_id,purpose,amount_requested,approved_amount,term_months,interest_rate,status,payment_channel,total_repayment,maturity_date)
    VALUES ($1,$2,'personal',100000,100000,1,.365,'active','instapay',110000,$3)`,
    [ids.loan, ids.borrower, finalDue],
  );
  await db.query(
    `INSERT INTO funding_commitments (lender_id,loan_id,amount,share_percent,expected_yield)
    VALUES ($1,$2,100000,100,10000)`,
    [ids.lender, ids.loan],
  );
  await db.query(
    `INSERT INTO loan_schedule (loan_id,installment_number,due_date,principal_due,interest_due,total_due)
    VALUES ($1,1,$2,50000,5000,55000), ($1,2,$3,50000,5000,55000)`,
    [ids.loan, firstDue, finalDue],
  );

  async function snapshot() {
    return {
      events: (await db.query('SELECT kind FROM loan_activity ORDER BY id'))
        .rows,
      schedule: (
        await db.query(`SELECT due_date::text, status, principal_paid, interest_paid, interest_due, total_due, total_paid
        FROM loan_schedule ORDER BY installment_number`)
      ).rows,
      loan: (
        await db.query(
          'SELECT maturity_date::text, status, total_repayment FROM loans',
        )
      ).rows[0],
      commitment: (
        await db.query(
          'SELECT status, actual_yield, expected_yield FROM funding_commitments',
        )
      ).rows[0],
      ledger: (
        await db.query(`SELECT schedule.installment_number, principal_return, interest_return, total_return
        FROM yield_distributions JOIN loan_schedule schedule ON schedule.id = schedule_id ORDER BY schedule.installment_number`)
      ).rows,
    };
  }

  return { ...ids, today, firstDue, finalDue, snapshot, db };
}

test('a partial payment extends the remaining installment and records the new interest', async (context) => {
  const fixture = await seed(context);
  const before = await fixture.snapshot();
  const pay = (body) =>
    invoke(recordPayment, 'lender', fixture.lender, fixture.loan, body);
  const partial = {
    mode: 'partial',
    amount: 60000,
    received_date: fixture.today,
  };
  const rejected = await pay({ ...partial, extend_due_date: fixture.finalDue });
  assert.equal(rejected.code, 400);
  assert.match(rejected.data.error, /after the current final due date/);
  assert.deepEqual(await fixture.snapshot(), before);

  const extendedDue = addCalendarDays(fixture.finalDue, 10);
  const interim = await invoke(
    getStatement,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.equal(interim.code, 409);
  await fixture.db.exec(
    "ALTER TABLE loan_activity ADD CONSTRAINT fixture_event_failure CHECK (kind <> 'payment_extension')",
  );
  const failed = await pay({ ...partial, extend_due_date: extendedDue });
  assert.equal(failed.code, 500);
  assert.deepEqual(await fixture.snapshot(), before);
  await fixture.db.exec(
    'ALTER TABLE loan_activity DROP CONSTRAINT fixture_event_failure',
  );
  const recorded = await pay({ ...partial, extend_due_date: extendedDue });
  assert.deepEqual(recorded, {
    code: 200,
    data: {
      success: true,
      applied: 60000,
      extra_interest: 500,
      new_due_date: extendedDue,
      loan_status: 'repaying',
    },
  });
  const saved = await fixture.snapshot();
  assert.deepEqual(saved.schedule, [
    {
      due_date: fixture.firstDue,
      status: 'paid',
      principal_paid: 50000,
      interest_paid: 5000,
      interest_due: 5000,
      total_due: 55000,
      total_paid: 55000,
    },
    {
      due_date: extendedDue,
      status: 'partial',
      principal_paid: 0,
      interest_paid: 5000,
      interest_due: 5500,
      total_due: 55500,
      total_paid: 5000,
    },
  ]);
  assert.deepEqual(saved.loan, {
    maturity_date: extendedDue,
    status: 'repaying',
    total_repayment: 110500,
  });
  assert.deepEqual(saved.commitment, {
    status: 'repaying',
    actual_yield: 10000,
    expected_yield: 10500,
  });
  assert.deepEqual(saved.ledger, [
    {
      installment_number: 1,
      principal_return: 50000,
      interest_return: 5000,
      total_return: 55000,
    },
    {
      installment_number: 2,
      principal_return: 0,
      interest_return: 5000,
      total_return: 5000,
    },
  ]);

  assert.equal(
    (await pay({ ...partial, extend_due_date: extendedDue })).code,
    400,
  );
  assert.deepEqual(await fixture.snapshot(), saved);
  const unrelatedUser = '00000000-0000-0000-0000-000000000001';
  for (const role of ['lender', 'borrower']) {
    assert.equal(
      (await invoke(getActivity, role, unrelatedUser, fixture.loan)).code,
      404,
    );
  }
  assert.equal(
    (await invoke(getSchedule, 'lender', unrelatedUser, fixture.loan)).code,
    403,
  );
  for (const role of ['lender', 'borrower']) {
    const result = await invoke(getSchedule, role, fixture[role], fixture.loan);
    assert.equal(result.code, 200);
    const summary = summarizeLoan(
      { status: 'repaying', interest_rate: 0.365 },
      result.data.schedule,
      fixture.today,
    );
    assert.equal(summary.nextDue.date, extendedDue);
    assert.equal(summary.scheduledRemaining, 50500);
    const activity = await invoke(
      getActivity,
      role,
      fixture[role],
      fixture.loan,
    );
    assert.equal(activity.code, 200);
    assert.equal(activity.data.events.length, 1);
    const [event] = activity.data.events;
    assert.equal(event.actor.name, 'Test lender');
    assert.equal(event.kind, 'payment_extension');
    assert.equal(event.principal_paid, 50000);
    assert.equal(event.interest_paid, 10000);
    assert.equal(event.old_due_date, fixture.finalDue);
    assert.equal(event.new_due_date, extendedDue);
    assert.equal(event.interest_added, 500);
    assert.equal(event.remaining_balance, 50500);
  }
  const payoff = await pay({
    mode: 'advance',
    full_payoff: true,
    amount: 50000,
  });
  assert.equal(payoff.data.loan_status, 'completed');
  const activity = await invoke(
    getActivity,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.deepEqual(
    activity.data.events.map((event) => event.kind),
    ['early_payoff', 'payment_extension'],
  );
  assert.equal(activity.data.events[0].old_due_date, extendedDue);
  assert.equal(activity.data.events[0].interest_saved, 500);
  const statement = await invoke(
    getStatement,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.match(
    statement.data,
    /"Total","","","1000.00","100.00","1100.00"\r\n$/,
  );
});

test('the exact prorated payoff closes every installment and reconciles the ledger', async (context) => {
  const fixture = await seed(context);
  const quote = await invoke(
    getPayoff,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.equal(quote.code, 200);
  assert.equal(quote.data.payoff_amount, 108000);
  assert.equal(quote.data.interest_saved, 2000);

  const advance = {
    mode: 'advance',
    full_payoff: true,
    received_date: fixture.today,
  };
  const pay = (amount) =>
    invoke(recordPayment, 'lender', fixture.lender, fixture.loan, {
      ...advance,
      amount,
    });
  const before = await fixture.snapshot();
  assert.equal((await pay(107999)).code, 409);
  assert.deepEqual(await fixture.snapshot(), before);

  await fixture.db.exec(
    "ALTER TABLE loan_activity ADD CONSTRAINT fixture_payoff_failure CHECK (kind <> 'early_payoff')",
  );
  assert.equal((await pay(108000)).code, 500);
  assert.deepEqual(await fixture.snapshot(), before);
  await fixture.db.exec(
    'ALTER TABLE loan_activity DROP CONSTRAINT fixture_payoff_failure',
  );
  assert.deepEqual(await pay(108000), {
    code: 200,
    data: {
      success: true,
      applied: 108000,
      interest_saved: 2000,
      loan_status: 'completed',
    },
  });
  const {
    rows: [permissions],
  } = await fixture.db.query(`SELECT
    has_table_privilege('service_role', 'loan_activity', 'INSERT') AS direct_insert,
    has_function_privilege('authenticated', 'record_early_payoff_activity(uuid,uuid,integer,date,timestamptz,text)', 'EXECUTE') AS authenticated_write,
    has_function_privilege('service_role', 'record_early_payoff_activity(uuid,uuid,integer,date,timestamptz,text)', 'EXECUTE') AS api_write`);
  assert.deepEqual(permissions, {
    direct_insert: false,
    authenticated_write: false,
    api_write: true,
  });
  const saved = await fixture.snapshot();
  assert.deepEqual(saved.loan, {
    maturity_date: fixture.finalDue,
    status: 'completed',
    total_repayment: 108000,
  });
  assert.deepEqual(saved.commitment, {
    status: 'completed',
    actual_yield: 8000,
    expected_yield: 8000,
  });
  assert.ok(
    saved.schedule.every(
      (row) => row.status === 'paid' && row.total_due === row.total_paid,
    ),
  );
  assert.deepEqual(saved.ledger, [
    {
      installment_number: 1,
      principal_return: 50000,
      interest_return: 5000,
      total_return: 55000,
    },
    {
      installment_number: 2,
      principal_return: 50000,
      interest_return: 3000,
      total_return: 53000,
    },
  ]);
  assert.deepEqual(
    (await invoke(getPayoff, 'borrower', fixture.borrower, fixture.loan)).data,
    {
      payoff_amount: 0,
      interest_saved: 0,
    },
  );
  assert.equal((await pay(108000)).code, 400);
  assert.deepEqual(await fixture.snapshot(), saved);
  const activity = await invoke(
    getActivity,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.equal(activity.data.events.length, 1);
  const [event] = activity.data.events;
  assert.equal(event.kind, 'early_payoff');
  assert.equal(event.interest_saved, 2000);
  assert.equal(event.principal_paid + event.interest_paid, 108000);
  assert.equal(event.remaining_balance, 0);
  const statement = await invoke(
    getStatement,
    'borrower',
    fixture.borrower,
    fixture.loan,
  );
  assert.equal(statement.code, 200);
  assert.equal(statement.headers['Content-Type'], 'text/csv; charset=utf-8');
  assert.match(
    statement.data,
    /"Total","","","1000.00","80.00","1080.00"\r\n$/,
  );
  assert.equal(
    (
      await invoke(
        getStatement,
        'borrower',
        '00000000-0000-0000-0000-000000000001',
        fixture.loan,
      )
    ).code,
    404,
  );
});
