import pg from 'pg';

const { Pool } = pg;

if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL não foi configurada. Adicione a URL do Neon nas variáveis do Render.');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 12_000
});

pool.on('error', (error) => {
  console.error('[database] Erro inesperado em conexão ociosa:', error.message);
});

export async function query(text, values = []) {
  return pool.query(text, values);
}

export async function initDatabase() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      username VARCHAR(24) NOT NULL UNIQUE,
      nickname VARCHAR(40) NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(20) NOT NULL DEFAULT 'user',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS companies (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(60) NOT NULL,
      slug VARCHAR(48) NOT NULL UNIQUE,
      description VARCHAR(700) NOT NULL DEFAULT '',
      category VARCHAR(40) NOT NULL,
      logo_url TEXT,
      banner_url TEXT,
      owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS company_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      member_role VARCHAR(24) NOT NULL DEFAULT 'member',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(company_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS team_invitations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      invited_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invited_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(company_id, invited_user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      name VARCHAR(80) NOT NULL,
      slug VARCHAR(100) NOT NULL,
      summary VARCHAR(180) NOT NULL,
      description VARCHAR(1800) NOT NULL,
      category VARCHAR(40) NOT NULL,
      product_type VARCHAR(16) NOT NULL CHECK (product_type IN ('website', 'app', 'both')),
      website_url TEXT,
      download_url TEXT,
      icon_url TEXT,
      screenshots JSONB NOT NULL DEFAULT '[]'::jsonb,
      version VARCHAR(24) NOT NULL DEFAULT '1.0.0',
      age_rating VARCHAR(12) NOT NULL DEFAULT 'L',
      miraculous_related BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(16) NOT NULL DEFAULT 'published',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS product_ratings (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
      review VARCHAR(500) NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(product_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS product_favorites (
      product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(product_id, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS product_comments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body VARCHAR(700) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS collaborations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      main_company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      name VARCHAR(80) NOT NULL,
      description VARCHAR(900) NOT NULL DEFAULT '',
      status VARCHAR(16) NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS collaboration_invites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      collaboration_id UUID NOT NULL REFERENCES collaborations(id) ON DELETE CASCADE,
      invited_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      invited_company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
      invited_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      accepted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((invited_user_id IS NOT NULL)::int + (invited_company_id IS NOT NULL)::int = 1)
    )`,
    `CREATE TABLE IF NOT EXISTS collaboration_participants (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      collaboration_id UUID NOT NULL REFERENCES collaborations(id) ON DELETE CASCADE,
      user_id UUID REFERENCES users(id) ON DELETE CASCADE,
      company_id UUID REFERENCES companies(id) ON DELETE CASCADE,
      accepted_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((user_id IS NOT NULL)::int + (company_id IS NOT NULL)::int = 1)
    )`,
    `CREATE TABLE IF NOT EXISTS reports (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_type VARCHAR(20) NOT NULL,
      target_id UUID NOT NULL,
      reason VARCHAR(500) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_url TEXT`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_preference VARCHAR(12) NOT NULL DEFAULT 'system'`,
    `CREATE TABLE IF NOT EXISTS media_assets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mime_type VARCHAR(30) NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_media_assets_owner ON media_assets(owner_user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_products_created_at ON products(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_products_company ON products(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_company_members_user ON company_members(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_team_invites_user ON team_invitations(invited_user_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_collab_invites_user ON collaboration_invites(invited_user_id, status)`
  ];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const statement of statements) await client.query(statement);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
