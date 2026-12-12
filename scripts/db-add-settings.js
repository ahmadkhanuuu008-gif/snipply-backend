// Add settings jsonb column to videos (Clip Settings feature)
const { Client } = require('pg');

const ref = 'ujibkwqemqeyodxvmcjs';

async function main() {
  const client = new Client({
    host: 'aws-0-ap-southeast-2.pooler.supabase.com',
    port: 5432,
    user: `postgres.${ref}`,
    password: 'Xq7#mK2$vL9pR4@nW8yT3bJ!zQ6cF5',
    database: 'postgres',
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();
  console.log('Connected');

  await client.query(`
    alter table public.videos add column if not exists settings jsonb not null default '{}';
  `);
  console.log('ALTER applied: videos.settings jsonb');

  const cols = await client.query(`
    SELECT column_name, data_type, column_default
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name='videos'
    ORDER BY ordinal_position;`);
  console.log('videos columns =>', cols.rows.map((r) => `${r.column_name}:${r.data_type}`).join(', '));

  await client.end();
}

main().catch((e) => { console.error('DB ERROR:', e.message); process.exit(1); });
