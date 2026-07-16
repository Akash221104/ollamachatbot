const pg = require('pg');
const fs = require('fs');
const path = require('path');

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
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

const migrationQueries = [
  // 1. Create external_users table
  `CREATE TABLE IF NOT EXISTS external_users (
     id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
     tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
     external_user_id TEXT NOT NULL,
     username TEXT,
     email TEXT,
     status TEXT DEFAULT 'ACTIVE',
     created_at TIMESTAMP DEFAULT NOW(),
     updated_at TIMESTAMP DEFAULT NOW(),
     UNIQUE (tenant_id, external_user_id)
   );`,

  // 2. Create external_user_documents table
  `CREATE TABLE IF NOT EXISTS external_user_documents (
     external_user_id UUID REFERENCES external_users(id) ON DELETE CASCADE,
     document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
     assigned_at TIMESTAMP DEFAULT NOW(),
     PRIMARY KEY (external_user_id, document_id)
   );`,

  // 3. Alter documents table
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_external_user_id TEXT DEFAULT NULL;`,

  // 4. Alter embeddings table
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE;`,
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS owner_external_user_id TEXT DEFAULT NULL;`,

  // 5. Alter external_users table for backward compatibility
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE;`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE;`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS username TEXT;`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS name TEXT;`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS email TEXT;`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'ACTIVE';`,
  `ALTER TABLE external_users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW();`,
  `ALTER TABLE external_users DROP CONSTRAINT IF EXISTS external_users_tenant_id_external_user_id_key;`,
  `ALTER TABLE external_users DROP CONSTRAINT IF EXISTS external_users_organization_id_external_user_id_key;`,
  `ALTER TABLE external_users ADD CONSTRAINT external_users_organization_id_external_user_id_key UNIQUE (organization_id, external_user_id);`,
  `ALTER TABLE external_users ADD CONSTRAINT external_users_tenant_id_external_user_id_key UNIQUE (tenant_id, external_user_id);`,

  // 6. Trigger to automatically assign general documents to all users when a new document is inserted/updated
  `CREATE OR REPLACE FUNCTION assign_general_document_to_all_users()
   RETURNS TRIGGER AS $$
   BEGIN
     IF NEW.filename = 'general.txt' OR NEW.filename LIKE 'general.%' THEN
       INSERT INTO user_documents (user_id, document_id)
       SELECT id, NEW.id FROM users
       ON CONFLICT DO NOTHING;
     END IF;
     RETURN NEW;
   END;
   $$ LANGUAGE plpgsql;`,

  `DROP TRIGGER IF EXISTS trg_assign_general_document ON documents;`,

  `CREATE TRIGGER trg_assign_general_document
   AFTER INSERT OR UPDATE OF filename ON documents
   FOR EACH ROW
   EXECUTE FUNCTION assign_general_document_to_all_users();`,

  // 7. Trigger to automatically assign existing general documents to a new user when they are created
  `CREATE OR REPLACE FUNCTION assign_existing_general_documents_to_new_user()
   RETURNS TRIGGER AS $$
   BEGIN
     INSERT INTO user_documents (user_id, document_id)
     SELECT NEW.id, id FROM documents
     WHERE filename = 'general.txt' OR filename LIKE 'general.%'
     ON CONFLICT DO NOTHING;
     RETURN NEW;
   END;
   $$ LANGUAGE plpgsql;`,

  `DROP TRIGGER IF EXISTS trg_assign_existing_general_documents ON users;`,

  `CREATE TRIGGER trg_assign_existing_general_documents
   AFTER INSERT ON users
   FOR EACH ROW
   EXECUTE FUNCTION assign_existing_general_documents_to_new_user();`,

  // 8. One-time catch-up for existing general documents and users
  `INSERT INTO user_documents (user_id, document_id)
   SELECT u.id, d.id
   FROM users u, documents d
   WHERE d.filename = 'general.txt' OR d.filename LIKE 'general.%'
   ON CONFLICT DO NOTHING;`,

  // 9. Alter documents table for Docling integration
  `ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_filename_key;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_size INTEGER DEFAULT NULL;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS mime_type TEXT DEFAULT NULL;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS retry_count INTEGER DEFAULT 0;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS last_error TEXT DEFAULT NULL;`,
  `ALTER TABLE documents ADD COLUMN IF NOT EXISTS processed_at TIMESTAMP DEFAULT NULL;`,

  // 10. Update embedding_status check constraint on documents table
  `ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_embedding_status_check;`,
  `ALTER TABLE documents ADD CONSTRAINT documents_embedding_status_check CHECK (embedding_status IN ('PENDING', 'UPLOADING', 'PARSING', 'CHUNKING', 'EMBEDDING', 'SAVING', 'COMPLETED', 'FAILED'));`,

  // 11. Alter embeddings table for structured metadata
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS page_number INTEGER DEFAULT NULL;`,
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS heading TEXT DEFAULT NULL;`,
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS chunk_type TEXT DEFAULT NULL;`,
  `ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT NULL;`,

  // 12. Create processing_jobs table
  `CREATE TABLE IF NOT EXISTS processing_jobs (
     id SERIAL PRIMARY KEY,
     document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
     status TEXT CHECK (status IN ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED')) DEFAULT 'QUEUED',
     attempts INTEGER DEFAULT 0,
     last_error TEXT DEFAULT NULL,
     started_at TIMESTAMP DEFAULT NULL,
     finished_at TIMESTAMP DEFAULT NULL,
     created_at TIMESTAMP DEFAULT NOW()
  );`,

  // 13. Create document_metrics table
  `CREATE TABLE IF NOT EXISTS document_metrics (
     document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
     page_count INTEGER,
     chunk_count INTEGER,
     processing_time_ms INTEGER,
     embedding_model TEXT,
     parser TEXT,
     created_at TIMESTAMP DEFAULT NOW()
  );`
];

async function main() {
  console.log('Running database alterations for multi-tenant integration...');
  
  for (const sql of migrationQueries) {
    try {
      await pool.query(sql);
    } catch (err) {
      console.error(`Migration query failed for: ${sql.slice(0, 100)}...`);
      console.error(err);
    }
  }
  
  console.log('Database alterations successfully completed!');
  await pool.end();
}

main().catch(err => {
  console.error('Error during database alterations:', err.message);
  process.exit(1);
});
