-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS vector;

-- Create users table
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'USER')) DEFAULT 'USER',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Create documents table
CREATE TABLE IF NOT EXISTS documents (
  id SERIAL PRIMARY KEY,
  filename TEXT UNIQUE NOT NULL,
  file_path TEXT NOT NULL,
  file_hash TEXT UNIQUE,
  status TEXT DEFAULT 'ACTIVE',
  embedding_status TEXT DEFAULT 'PENDING' CHECK (embedding_status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED')),
  uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Create user_documents assignment mapping table
CREATE TABLE IF NOT EXISTS user_documents (
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  assigned_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (user_id, document_id)
);

-- Create embeddings table (1024-dim vectors for bge-m3)
CREATE TABLE IF NOT EXISTS embeddings (
  id SERIAL PRIMARY KEY,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index INTEGER,
  chunk_text TEXT,
  embedding VECTOR(1024),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Create chatbot_settings table
CREATE TABLE IF NOT EXISTS chatbot_settings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT DEFAULT 'AI Assistant',
  description TEXT,
  system_prompt TEXT DEFAULT 'You are an enterprise AI assistant. Answer only using the provided context. If information is unavailable, clearly state that the answer is not available.',
  selected_model TEXT DEFAULT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Create audit_logs table
CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  metadata JSONB,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Create indexes for vector similarity and chunk lookups
CREATE INDEX IF NOT EXISTS embeddings_vector_cosine_idx ON embeddings USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS embeddings_document_idx ON embeddings(document_id);
CREATE INDEX IF NOT EXISTS user_documents_user_idx ON user_documents(user_id);

-- Phase 2 Tables --

-- Organizations table
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT NOT NULL,
  api_key TEXT UNIQUE NOT NULL,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Chatbot Integrations table
CREATE TABLE IF NOT EXISTS chatbot_integrations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  allowed_origins TEXT[] DEFAULT '{}',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Alter users table to support organizations and external integrations
ALTER TABLE users ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_id TEXT;

-- Create composite unique index for organization_id and external_id
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_org_external_id
  ON users (organization_id, external_id)
  WHERE external_id IS NOT NULL;

-- Create external_users table
CREATE TABLE IF NOT EXISTS external_users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  external_user_id TEXT NOT NULL,
  username TEXT,
  email TEXT,
  status TEXT DEFAULT 'ACTIVE',
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (tenant_id, external_user_id)
);

-- Create external_user_documents mapping table
CREATE TABLE IF NOT EXISTS external_user_documents (
  external_user_id UUID REFERENCES external_users(id) ON DELETE CASCADE,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  assigned_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (external_user_id, document_id)
);

-- Alter documents table to support tenant_id and owner_external_user_id
ALTER TABLE documents ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS owner_external_user_id TEXT DEFAULT NULL;

-- Alter embeddings table to support tenant_id and owner_external_user_id
ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE embeddings ADD COLUMN IF NOT EXISTS owner_external_user_id TEXT DEFAULT NULL;

-- Automatically assign general documents to all users when a new document is inserted/updated
CREATE OR REPLACE FUNCTION assign_general_document_to_all_users()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.filename = 'general.txt' OR NEW.filename LIKE 'general.%' THEN
    INSERT INTO user_documents (user_id, document_id)
    SELECT id, NEW.id FROM users
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_assign_general_document ON documents;
CREATE TRIGGER trg_assign_general_document
AFTER INSERT OR UPDATE OF filename ON documents
FOR EACH ROW
EXECUTE FUNCTION assign_general_document_to_all_users();

-- Automatically assign existing general documents to a new user when they are created
CREATE OR REPLACE FUNCTION assign_existing_general_documents_to_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO user_documents (user_id, document_id)
  SELECT NEW.id, id FROM documents
  WHERE filename = 'general.txt' OR filename LIKE 'general.%'
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_assign_existing_general_documents ON users;
CREATE TRIGGER trg_assign_existing_general_documents
AFTER INSERT ON users
FOR EACH ROW
EXECUTE FUNCTION assign_existing_general_documents_to_new_user();




