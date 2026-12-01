const assert = require('node:assert/strict');

// Map the narrow PostgREST interface used by these routes to real local SQL.
// Unexpected operations fail so changes to the API cannot silently bypass coverage.
function postgresAdapter(database) {
  return {
    from(table) {
      assert.ok(
        [
          'loans',
          'loan_schedule',
          'funding_commitments',
          'yield_distributions',
          'loan_activity',
        ].includes(table),
      );
      let columns = '*';
      let write;
      let sort;
      const filters = [];
      const query = {
        select(selection) {
          columns = selection;
          return this;
        },
        eq(column, value) {
          filters.push([column, value]);
          return this;
        },
        order(column, { ascending }) {
          assert.ok(
            (column === 'installment_number' && ascending === true) ||
              (column === 'id' && ascending === false),
          );
          sort = { column, ascending };
          return this;
        },
        limit(count) {
          assert.equal(count, 1);
          return this;
        },
        update(values) {
          write = { type: 'update', values };
          return this;
        },
        insert(values) {
          write = { type: 'insert', values };
          return this;
        },
        async single() {
          const { data, error } = await execute();
          assert.ok(error || data.length <= 1);
          return { data: data?.[0] ?? null, error };
        },
        maybeSingle() {
          return this.single();
        },
        then(resolve, reject) {
          return execute().then(resolve, reject);
        },
      };
      async function execute() {
        const identifier = (name) => {
          assert.match(name, /^[a-z_]+$/);
          return '"' + name + '"';
        };
        const args = [];
        const bind = (value) => {
          args.push(value);
          return '$' + args.length;
        };
        let sql;
        const join = columns.match(/^(.+?), loans!inner\(([^()]+)\)$/);
        if (write?.type === 'insert') {
          const fields = Object.keys(write.values);
          sql = `INSERT INTO ${identifier(table)} (${fields.map(identifier)}) VALUES (${Object.values(write.values).map(bind)})`;
        } else if (write?.type === 'update') {
          const fields = Object.entries(write.values).map(
            ([key, value]) => `${identifier(key)} = ${bind(value)}`,
          );
          sql = `UPDATE ${identifier(table)} SET ${fields}`;
        } else if (join) {
          assert.equal(table, 'funding_commitments');
          const base = join[1]
            .split(',')
            .map((key) => 'record.' + identifier(key.trim()));
          const loan = join[2].split(',').map((key) => identifier(key.trim()));
          sql = `SELECT ${base}, (SELECT row_to_json(selected) FROM
            (SELECT ${loan} FROM loans WHERE loans.id = record.loan_id) selected) loans
            FROM funding_commitments record`;
        } else if (columns.endsWith(', actor:users!actor_id(name)')) {
          assert.equal(table, 'loan_activity');
          const fields = columns
            .split(',')
            .slice(0, -1)
            .map((key) => 'event.' + identifier(key.trim()));
          sql = `SELECT ${fields}, (SELECT json_build_object('name', name) FROM users WHERE users.id = event.actor_id) actor
            FROM loan_activity event`;
        } else {
          const fields =
            columns === '*'
              ? '*'
              : columns
                  .split(',')
                  .map((key) => identifier(key.trim()))
                  .join(', ');
          sql = `SELECT ${fields} FROM ${identifier(table)}`;
        }
        if (filters.length)
          sql +=
            ' WHERE ' +
            filters
              .map(([key, value]) => `${identifier(key)} = ${bind(value)}`)
              .join(' AND ');
        if (sort)
          sql += ` ORDER BY ${identifier(sort.column)} ${sort.ascending ? 'ASC' : 'DESC'}`;
        try {
          return { data: (await database.query(sql, args)).rows, error: null };
        } catch (error) {
          return { data: null, error };
        }
      }
      return query;
    },
    async rpc(name, params) {
      assert.ok(
        [
          'record_partial_payment_with_extension',
          'record_early_payoff_activity',
        ].includes(name),
      );
      try {
        const { rows } = await database.query(
          `SELECT ${name}($1, $2, $3, $4, $5, $6) AS result`,
          [
            params.p_lender_id,
            params.p_loan_id,
            params.p_amount,
            params.p_new_due ?? params.p_as_of,
            params.p_received_at,
            params.p_note,
          ],
        );
        return { data: rows[0].result, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

module.exports = { postgresAdapter };
