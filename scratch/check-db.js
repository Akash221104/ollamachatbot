const pg = require('pg');
const fs = require('fs');
const path = require('path');

function loadEnvLocal() {
  const envPath = path.join(__dirname, '..', '.env.local');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    const lines = content.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const index = trimmed.indexOf('=');
      if (index > 0) {
        const key = trimmed.slice(0, index).trim();
        const value = trimmed.slice(index + 1).trim();
        process.env[key] = value;
      }
    }
  }
}

loadEnvLocal();

const { Pool } = pg;
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  database: process.env.DB_NAME || 'postgres',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || '',
});

async function main() {
  const docsRes = await pool.query("SELECT id, filename FROM documents");
  console.log('--- Documents ---');
  console.log(docsRes.rows);

  const mappingsRes = await pool.query(`
    SELECT ud.user_id, u.name, ud.document_id, d.filename 
    FROM user_documents ud
    JOIN users u ON u.id = ud.user_id
    JOIN documents d ON d.id = ud.document_id
  `);
  console.log('--- User-Document Mappings ---');
  console.log(mappingsRes.rows);

  await pool.end();
}

main().catch(console.error);
