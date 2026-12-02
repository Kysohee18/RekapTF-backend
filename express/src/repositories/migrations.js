const recordColumns = `
  account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id text NOT NULL,
  data jsonb NOT NULL,
  created timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account, id)`;
const incomeLinks = `
  FOREIGN KEY(account, category_id) REFERENCES categories(account, id),
  FOREIGN KEY(account, payer_id) REFERENCES payers(account, id)`;

const legacy = [
  `CREATE TABLE IF NOT EXISTS accounts (id text PRIMARY KEY, business text NOT NULL, email text UNIQUE NOT NULL, password text NOT NULL, refresh_hash text)`,
  `CREATE TABLE IF NOT EXISTS categories (${recordColumns})`,
  `CREATE TABLE IF NOT EXISTS payers (${recordColumns})`,
  `CREATE TABLE IF NOT EXISTS saved_recaps (${recordColumns})`,
  `CREATE TABLE IF NOT EXISTS wallets (${recordColumns})`,
  `CREATE TABLE IF NOT EXISTS drafts (${recordColumns}, confirmation jsonb,
    category_id text GENERATED ALWAYS AS (CASE WHEN data->>'status' = 'draft' THEN nullif(data->>'categoryId','') END) STORED,
    payer_id text GENERATED ALWAYS AS (CASE WHEN data->>'status' = 'draft' THEN nullif(data->>'payerId','') END) STORED,${incomeLinks})`,
  `CREATE TABLE IF NOT EXISTS transactions (${recordColumns}, draft_id text,
    category_id text GENERATED ALWAYS AS (nullif(data->>'categoryId','')) STORED,
    payer_id text GENERATED ALWAYS AS (nullif(data->>'payerId','')) STORED,
    paid_on text GENERATED ALWAYS AS (data->>'paidOn') STORED,
    FOREIGN KEY(account, draft_id) REFERENCES drafts(account, id), UNIQUE(account, draft_id),${incomeLinks})`,
  `CREATE INDEX IF NOT EXISTS transactions_workspace_date ON transactions (account, paid_on)`,
];

const fields = {
  category: [['name', 'name', 'text NOT NULL'], ['note', 'note', 'text NOT NULL'], ['type', 'type', "text NOT NULL DEFAULT 'income'"]],
  payer: [['name', 'name', 'text NOT NULL'], ['note', 'note', 'text NOT NULL']],
  wallet: [['name', 'name', 'text NOT NULL'], ['note', 'note', 'text NOT NULL'], ['archived', 'archived', 'boolean NOT NULL DEFAULT false'], ['is_default', 'isDefault', 'boolean NOT NULL DEFAULT false']],
  savedRecap: [['name', 'name', 'text NOT NULL'], ['period', 'period', 'text NOT NULL'], ['from_date', 'from', 'date NOT NULL'], ['to_date', 'to', 'date NOT NULL']],
  draft: [['amount', 'amount', 'bigint NOT NULL'], ['paid_date', 'paidOn', 'date'], ['receipt_payer_name', 'payerName', 'text NOT NULL'], ['receipt_reference', 'reference', 'text NOT NULL'], ['note', 'note', 'text NOT NULL'], ['source', 'source', 'text NOT NULL'], ['category_ref', 'categoryId', 'text'], ['payer_ref', 'payerId', 'text'], ['type', 'type', "text NOT NULL DEFAULT 'income'"], ['wallet_ref', 'walletId', 'text'], ['status', 'status', 'text NOT NULL']],
  transaction: [['amount', 'amount', 'bigint NOT NULL'], ['paid_date', 'paidOn', 'date'], ['receipt_payer_name', 'payerName', 'text NOT NULL'], ['receipt_reference', 'reference', 'text NOT NULL'], ['note', 'note', 'text NOT NULL'], ['source', 'source', 'text NOT NULL'], ['category_ref', 'categoryId', 'text'], ['payer_ref', 'payerId', 'text'], ['type', 'type', "text NOT NULL DEFAULT 'income'"], ['wallet_ref', 'walletId', 'text']],
};
export const tableFor = { category: 'categories', payer: 'payers', wallet: 'wallets', savedRecap: 'saved_recaps', draft: 'drafts', transaction: 'transactions' };

const fromJSON = (field, payload) => {
  const raw = `(${payload}->>'${field[1]}')`;
  if (field[2].startsWith('bigint')) return `${raw}::bigint`;
  if (field[2].startsWith('date')) return `nullif(${raw},'')::date`;
  if (field[2].startsWith('boolean')) return `coalesce(${raw},'false')::boolean`;
  if (field[2].includes('DEFAULT')) return `coalesce(${raw},${field[2].split('DEFAULT')[1]})`;
  if (field[2] === 'text') return `nullif(${raw},'')`;
  return `coalesce(${raw},'')`;
};
function recordJSON(kind, prefix) {
  const args = ["'id'", `${prefix}id`];
  for (const field of fields[kind]) {
    let value = prefix + field[0];
    if (field[2].startsWith('date')) value = `coalesce(to_char(${value},'YYYY-MM-DD'),'')`;
    else if (field[2] === 'text') value = `coalesce(${value},'')`;
    args.push(`'${field[1]}'`, value);
  }
  return `coalesce(${prefix}data,'{}'::jsonb) || jsonb_build_object(${args.join(',')})`;
}

async function applied(client, version) {
  const { rows } = await client.query('SELECT 1 FROM rekaptf_schema_migrations WHERE version=$1', [version]);
  return rows.length > 0;
}
async function mark(client, version) {
  await client.query('INSERT INTO rekaptf_schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [version]);
}

async function migrateGoogleIdentities(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS google_identities (
    issuer text NOT NULL,
    subject text NOT NULL,
    account_id text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    email text NOT NULL,
    created timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (issuer, subject),
    UNIQUE (account_id)
  )`);
  const { rows } = await client.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='google_identities'`);
  const columns = new Set(rows.map((row) => row.column_name));
  if (columns.has('account') && !columns.has('account_id')) {
    await client.query('ALTER TABLE google_identities RENAME COLUMN account TO account_id');
    columns.delete('account');
    columns.add('account_id');
  } else if (columns.has('account') && columns.has('account_id')) {
    await client.query('UPDATE google_identities SET account_id=coalesce(account_id, account)');
  }
  if (!columns.has('account_id')) throw new Error('Skema google_identities tidak memiliki kolom akun yang dikenal.');
  if (!columns.has('created')) await client.query('ALTER TABLE google_identities ADD COLUMN created timestamptz NOT NULL DEFAULT now()');
  await client.query('ALTER TABLE google_identities ALTER COLUMN account_id SET NOT NULL');

  const { rows: duplicateSubjects } = await client.query(`SELECT count(*)::int AS total
    FROM google_identities legacy JOIN google_identities current
      ON current.subject=legacy.subject AND current.issuer=$1
    WHERE legacy.issuer=$2`, ['https://accounts.google.com', 'accounts.google.com']);
  if (duplicateSubjects[0].total > 0) {
    throw new Error(`Migrasi issuer Google dihentikan karena ${duplicateSubjects[0].total} subjek memiliki dua bentuk issuer.`);
  }
  await client.query('UPDATE google_identities SET issuer=$1 WHERE issuer=$2', ['https://accounts.google.com', 'accounts.google.com']);
  await client.query('ALTER TABLE google_identities DROP CONSTRAINT IF EXISTS google_identities_account_issuer_key');
  await client.query('CREATE UNIQUE INDEX IF NOT EXISTS google_identities_account_id_uidx ON google_identities (account_id)');
}

export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(904235510)');
    await client.query('CREATE TABLE IF NOT EXISTS rekaptf_schema_migrations (version text PRIMARY KEY)');
    for (const statement of legacy) await client.query(statement);
    await migrateGoogleIdentities(client);

    if (!(await applied(client, 'typed_business_records_v4'))) {
      for (const kind of Object.keys(fields)) {
        const table = tableFor[kind];
        const add = [], backfill = [], required = [], trigger = [];
        for (const field of fields[kind]) {
          add.push(`ADD COLUMN IF NOT EXISTS ${field[0]} ${field[2].replace(' NOT NULL', '')}`);
          backfill.push(`${field[0]}=${fromJSON(field, 'data')}`);
          if (field[2].endsWith('NOT NULL')) required.push(`ALTER COLUMN ${field[0]} SET NOT NULL`);
          trigger.push(`NEW.${field[0]} := ${fromJSON(field, 'NEW.data')};`);
        }
        if (kind === 'draft') required.push("DROP CONSTRAINT IF EXISTS drafts_typed_check, ADD CONSTRAINT drafts_typed_check CHECK (amount >= 0 AND status IN ('draft','converted'))");
        if (kind === 'transaction') required.push("DROP CONSTRAINT IF EXISTS transactions_typed_check, ADD CONSTRAINT transactions_typed_check CHECK (amount > 0 AND paid_date IS NOT NULL AND type IN ('income','expense'))");
        if (kind === 'savedRecap') required.push("DROP CONSTRAINT IF EXISTS saved_recaps_typed_check, ADD CONSTRAINT saved_recaps_typed_check CHECK (period IN ('day','week','month','custom') AND from_date <= to_date)");
        const fn = `rekaptf_sync_${table}`;
        await client.query(`ALTER TABLE ${table} ${add.join(',')}`);
        await client.query(`UPDATE ${table} SET ${backfill.join(',')}`);
        await client.query(`ALTER TABLE ${table} ${required.join(',')}`);
        await client.query(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.data IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.data IS DISTINCT FROM OLD.data) THEN ${trigger.join(' ')} END IF; NEW.data := ${recordJSON(kind, 'NEW.')}; RETURN NEW; END; $$`);
        await client.query(`DROP TRIGGER IF EXISTS rekaptf_record_projection ON ${table}`);
        await client.query(`CREATE TRIGGER rekaptf_record_projection BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      }
      await client.query('CREATE INDEX IF NOT EXISTS transactions_workspace_paid_date ON transactions (account, paid_date)');
      await mark(client, 'typed_business_records_v4');
    }

    for (const [version, steps] of [
      ['wallet_default_v1', [
        'CREATE UNIQUE INDEX IF NOT EXISTS wallets_account_default ON wallets (account) WHERE is_default',
        `INSERT INTO wallets (account, id, data) SELECT a.id, md5(a.id || ':wallet-default'), jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true) FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id) ON CONFLICT DO NOTHING`,
      ]],
      ['wallet_backfill_v1', [
        `UPDATE transactions t SET data = jsonb_set(t.data, '{walletId}', to_jsonb(w.id), true) FROM wallets w WHERE w.account = t.account AND w.is_default AND w.archived = false AND coalesce(t.data->>'walletId','') = ''`,
      ]],
      ['wallet_default_v2', [
        `UPDATE wallets w SET is_default = true, data = jsonb_set(w.data, '{isDefault}', 'true', true) WHERE w.archived = false AND w.is_default = false AND NOT EXISTS (SELECT 1 FROM wallets d WHERE d.account = w.account AND d.is_default) AND w.id = (SELECT min(x.id) FROM wallets x WHERE x.account = w.account AND x.archived = false)`,
        `INSERT INTO wallets (account, id, data) SELECT a.id, md5(a.id || ':wallet-default-v2'), jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true) FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id AND w.is_default) ON CONFLICT DO NOTHING`,
      ]],
      ['wallet_default_v3', [
        `UPDATE wallets SET is_default = false, data = jsonb_set(data, '{isDefault}', 'false', true) WHERE archived = true AND is_default = true`,
        `UPDATE wallets w SET is_default = true, data = jsonb_set(w.data, '{isDefault}', 'true', true) WHERE w.archived = false AND w.is_default = false AND NOT EXISTS (SELECT 1 FROM wallets d WHERE d.account = w.account AND d.is_default) AND w.id = (SELECT min(x.id) FROM wallets x WHERE x.account = w.account AND x.archived = false)`,
        `INSERT INTO wallets (account, id, data) SELECT a.id, md5(a.id || ':wallet-default-v3'), jsonb_build_object('name','Dompet utama','note','','archived',false,'isDefault',true) FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM wallets w WHERE w.account = a.id AND w.is_default) ON CONFLICT DO NOTHING`,
        `UPDATE transactions t SET data = jsonb_set(t.data, '{walletId}', to_jsonb(w.id), true) FROM wallets w WHERE w.account = t.account AND w.is_default AND w.archived = false AND coalesce(t.data->>'walletId','') = ''`,
      ]],
    ]) {
      if (await applied(client, version)) continue;
      for (const step of steps) await client.query(step);
      await mark(client, version);
    }

    if (!(await applied(client, 'wallet_reference_fk_v1'))) {
      for (const table of ['drafts', 'transactions']) {
        await client.query(`ALTER TABLE ${table} ADD CONSTRAINT ${table}_account_wallet_ref_fkey FOREIGN KEY (account, wallet_ref) REFERENCES wallets (account, id)`);
      }
      await mark(client, 'wallet_reference_fk_v1');
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
