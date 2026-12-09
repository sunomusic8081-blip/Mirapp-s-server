import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool, query } from './server-db.js';
import { clearSessionCookie, createSessionCookie, requireAuth } from './server-auth.js';
import { isValidImageUrl, normalizeUsername, safeExternalUrl, slugify } from './server-validators.js';

const router = Router();
const categories = ['Aplicativos', 'Jogos', 'Notícias', 'Comunidades', 'Wikis', 'Ferramentas', 'Sites de fãs', 'Histórias', 'Outros'];
const companyRoles = ['founder', 'director', 'manager', 'developer', 'designer', 'moderator', 'member'];
const canManageCompany = ['founder', 'director', 'manager'];

function fail(res, status, message) {
  return res.status(status).json({ error: message });
}

function validateBody(schema, req, res) {
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message || 'Verifique os dados enviados.';
    fail(res, 400, message);
    return null;
  }
  return parsed.data;
}

async function companyMembership(companyId, userId) {
  const result = await query(
    'SELECT member_role FROM company_members WHERE company_id = $1 AND user_id = $2',
    [companyId, userId]
  );
  return result.rows[0] || null;
}

async function canManage(companyId, userId) {
  const membership = await companyMembership(companyId, userId);
  return membership && canManageCompany.includes(membership.member_role);
}

const registerSchema = z.object({
  username: z.string().trim().min(3, 'O usuário precisa ter pelo menos 3 caracteres.').max(24).regex(/^[a-zA-Z0-9_]+$/, 'Use apenas letras, números e _ no nome de usuário.'),
  nickname: z.string().trim().min(2, 'Informe um apelido com pelo menos 2 caracteres.').max(40),
  password: z.string().min(8, 'A senha precisa ter pelo menos 8 caracteres.').max(72)
});

const loginSchema = z.object({
  username: z.string().trim().min(3).max(24),
  password: z.string().min(1).max(72)
});

const companySchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(700).default(''),
  category: z.enum(['Aplicativos', 'Jogos', 'Notícias', 'Comunidades', 'Wikis', 'Ferramentas', 'Sites de fãs', 'Histórias', 'Outros']),
  logoData: z.string().max(2_200_000).optional().nullable(),
  bannerData: z.string().max(2_200_000).optional().nullable(),
  logoUrl: z.string().trim().max(500).optional().or(z.literal('')),
  bannerUrl: z.string().trim().max(500).optional().or(z.literal(''))
});

const profileSchema = z.object({
  avatarData: z.string().max(2_200_000).nullable().optional(),
  bannerData: z.string().max(2_200_000).nullable().optional(),
  themePreference: z.enum(['light', 'dark', 'system']).optional()
});

const imageDataPattern = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
function decodeImageData(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl) return null;
  const match = imageDataPattern.exec(dataUrl);
  if (!match) throw new Error('Use uma imagem PNG, JPG ou WebP.');
  const mimeType = `image/${match[1]}`;
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > 1_500_000) throw new Error('Cada imagem deve ter no máximo 1,5 MB após a compressão.');
  const isPng = mimeType === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = mimeType === 'image/jpeg' && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isWebp = mimeType === 'image/webp' && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (!isPng && !isJpeg && !isWebp) throw new Error('O arquivo de imagem não passou na validação.');
  return { mimeType, buffer };
}

async function saveMedia(client, userId, dataUrl) {
  if (!dataUrl) return null;
  const image = decodeImageData(dataUrl);
  const result = await client.query(
    'INSERT INTO media_assets (owner_user_id, mime_type, data) VALUES ($1, $2, $3) RETURNING id',
    [userId, image.mimeType, image.buffer]
  );
  return `/media/${result.rows[0].id}`;
}

async function deleteOwnedMedia(client, userId, mediaUrl) {
  const match = typeof mediaUrl === 'string' && /^\/media\/([0-9a-f-]{36})$/i.exec(mediaUrl);
  if (match) await client.query('DELETE FROM media_assets WHERE id = $1 AND owner_user_id = $2', [match[1], userId]);
}


const productSchema = z.object({
  companyId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  summary: z.string().trim().min(5).max(180),
  description: z.string().trim().min(10).max(1800),
  category: z.enum(['Aplicativos', 'Jogos', 'Notícias', 'Comunidades', 'Wikis', 'Ferramentas', 'Sites de fãs', 'Histórias', 'Outros']),
  productType: z.enum(['website', 'app', 'both']),
  websiteUrl: z.string().trim().max(1000).optional().or(z.literal('')),
  downloadUrl: z.string().trim().max(1000).optional().or(z.literal('')),
  iconUrl: z.string().trim().max(500).optional().or(z.literal('')),
  screenshots: z.array(z.string().trim().max(500)).max(5).default([]),
  version: z.string().trim().max(24).default('1.0.0'),
  ageRating: z.enum(['L', '10', '12', '14', '16', '18']).default('L'),
  miraculousRelated: z.literal(true, { errorMap: () => ({ message: 'O Mirapp’s é exclusivo para projetos relacionados a Miraculous.' }) })
});

router.get('/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true, service: "Mirapp's API", database: 'connected', version: '0.1.4' });
  } catch {
    res.status(503).json({ ok: false, service: "Mirapp's API", database: 'unavailable' });
  }
});

router.get('/meta', (_req, res) => {
  res.json({ categories, productTypes: ['website', 'app', 'both'], theme: 'Miraculous community' });
});

router.post('/auth/register', async (req, res) => {
  const data = validateBody(registerSchema, req, res);
  if (!data) return;
  const username = normalizeUsername(data.username);
  try {
    const passwordHash = await bcrypt.hash(data.password, 12);
    const result = await query(
      `INSERT INTO users (username, nickname, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, nickname, role, avatar_url, banner_url, theme_preference, created_at`,
      [username, data.nickname, passwordHash]
    );
    const user = result.rows[0];
    createSessionCookie(res, user.id);
    res.status(201).json({ user });
  } catch (error) {
    if (error.code === '23505') return fail(res, 409, 'Esse nome de usuário já está em uso.');
    console.error('[register]', error.message);
    fail(res, 500, 'Não foi possível criar sua conta agora.');
  }
});

router.post('/auth/login', async (req, res) => {
  const data = validateBody(loginSchema, req, res);
  if (!data) return;
  try {
    const result = await query(
      'SELECT id, username, nickname, role, avatar_url, banner_url, theme_preference, password_hash, created_at FROM users WHERE username = $1',
      [normalizeUsername(data.username)]
    );
    const record = result.rows[0];
    if (!record || !(await bcrypt.compare(data.password, record.password_hash))) {
      return fail(res, 401, 'Usuário ou senha incorretos.');
    }
    const { password_hash: _passwordHash, ...user } = record;
    createSessionCookie(res, user.id);
    res.json({ user });
  } catch (error) {
    console.error('[login]', error.message);
    fail(res, 500, 'Não foi possível entrar agora.');
  }
});

router.post('/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  res.json({ user: req.user || null });
});

router.get('/media/:id', async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) return fail(res, 404, 'Imagem não encontrada.');
  try {
    const result = await query('SELECT mime_type, data FROM media_assets WHERE id = $1', [req.params.id]);
    if (!result.rowCount) return fail(res, 404, 'Imagem não encontrada.');
    res.set({ 'Content-Type': result.rows[0].mime_type, 'Cache-Control': 'public, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff' });
    res.send(result.rows[0].data);
  } catch (error) {
    console.error('[media]', error.message);
    fail(res, 500, 'Não foi possível carregar a imagem.');
  }
});

router.post('/profile', requireAuth, async (req, res) => {
  const data = validateBody(profileSchema, req, res);
  if (!data) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query('SELECT avatar_url, banner_url FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
    if (!currentResult.rowCount) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'Conta não encontrada.');
    }
    const current = currentResult.rows[0];
    let avatarUrl = current.avatar_url;
    let bannerUrl = current.banner_url;
    if (Object.prototype.hasOwnProperty.call(data, 'avatarData')) {
      if (data.avatarData) avatarUrl = await saveMedia(client, req.user.id, data.avatarData);
      else avatarUrl = null;
      if (current.avatar_url !== avatarUrl) await deleteOwnedMedia(client, req.user.id, current.avatar_url);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'bannerData')) {
      if (data.bannerData) bannerUrl = await saveMedia(client, req.user.id, data.bannerData);
      else bannerUrl = null;
      if (current.banner_url !== bannerUrl) await deleteOwnedMedia(client, req.user.id, current.banner_url);
    }
    const result = await client.query(
      `UPDATE users SET avatar_url = $2, banner_url = $3,
       theme_preference = COALESCE($4, theme_preference)
       WHERE id = $1
       RETURNING id, username, nickname, role, avatar_url, banner_url, theme_preference, created_at`,
      [req.user.id, avatarUrl, bannerUrl, data.themePreference || null]
    );
    await client.query('COMMIT');
    res.json({ user: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[profile update]', error.message);
    fail(res, error.message.includes('imagem') || error.message.includes('Imagem') || error.message.includes('PNG') || error.message.includes('JPG') ? 400 : 500, error.message || 'Não foi possível atualizar seu perfil.');
  } finally {
    client.release();
  }
});

router.get('/companies', async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 60);
  try {
    const result = await query(
      `SELECT c.id, c.name, c.slug, c.description, c.category, c.logo_url, c.banner_url, c.created_at,
        u.username AS founder_username, u.nickname AS founder_nickname,
        (SELECT COUNT(*)::int FROM company_members cm WHERE cm.company_id = c.id) AS member_count,
        (SELECT COUNT(*)::int FROM products p WHERE p.company_id = c.id AND p.status = 'published') AS product_count
       FROM companies c JOIN users u ON u.id = c.owner_user_id
       WHERE ($1 = '' OR c.name ILIKE '%' || $1 || '%' OR c.description ILIKE '%' || $1 || '%' OR c.slug ILIKE '%' || $1 || '%')
       ORDER BY c.created_at DESC LIMIT 60`,
      [search]
    );
    res.json({ companies: result.rows });
  } catch (error) {
    console.error('[companies]', error.message);
    fail(res, 500, 'Não foi possível carregar as empresas.');
  }
});

router.post('/companies', requireAuth, async (req, res) => {
  const data = validateBody(companySchema, req, res);
  if (!data) return;
  if (data.logoUrl && !isValidImageUrl(data.logoUrl)) return fail(res, 400, 'O link antigo do logo precisa usar HTTPS.');
  if (data.bannerUrl && !isValidImageUrl(data.bannerUrl)) return fail(res, 400, 'O link antigo do banner precisa usar HTTPS.');
  const baseSlug = slugify(data.name) || `empresa-${req.user.username}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let slug = baseSlug;
    let suffix = 1;
    while ((await client.query('SELECT 1 FROM companies WHERE slug = $1', [slug])).rowCount) {
      suffix += 1;
      slug = `${baseSlug.slice(0, 42)}-${suffix}`;
    }
    const logoUrl = data.logoData ? await saveMedia(client, req.user.id, data.logoData) : (data.logoUrl || null);
    const bannerUrl = data.bannerData ? await saveMedia(client, req.user.id, data.bannerData) : (data.bannerUrl || null);
    const created = await client.query(
      `INSERT INTO companies (name, slug, description, category, logo_url, banner_url, owner_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [data.name, slug, data.description, data.category, logoUrl, bannerUrl, req.user.id]
    );
    await client.query(
      "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'founder')",
      [created.rows[0].id, req.user.id]
    );
    await client.query('COMMIT');
    res.status(201).json({ company: created.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[create company]', error.message);
    const invalidImage = /imagem|Imagem|PNG|JPG|WebP/i.test(error.message || '');
    fail(res, invalidImage ? 400 : 500, invalidImage ? error.message : 'Não foi possível criar a empresa.');
  } finally {
    client.release();
  }
});

router.get('/companies/:slug', async (req, res) => {
  try {
    const companyResult = await query(
      `SELECT c.*, u.username AS founder_username, u.nickname AS founder_nickname,
        (SELECT COUNT(*)::int FROM company_members cm WHERE cm.company_id = c.id) AS member_count,
        (SELECT COUNT(*)::int FROM products p WHERE p.company_id = c.id AND p.status = 'published') AS product_count
       FROM companies c JOIN users u ON u.id = c.owner_user_id WHERE c.slug = $1`,
      [req.params.slug]
    );
    if (!companyResult.rowCount) return fail(res, 404, 'Empresa não encontrada.');
    const products = await query(
      `SELECT p.*, (SELECT ROUND(AVG(r.rating)::numeric, 1) FROM product_ratings r WHERE r.product_id = p.id) AS average_rating,
        (SELECT COUNT(*)::int FROM product_ratings r WHERE r.product_id = p.id) AS rating_count
       FROM products p WHERE p.company_id = $1 AND p.status = 'published' ORDER BY p.created_at DESC`,
      [companyResult.rows[0].id]
    );
    res.json({ company: companyResult.rows[0], products: products.rows });
  } catch (error) {
    console.error('[company detail]', error.message);
    fail(res, 500, 'Não foi possível carregar essa empresa.');
  }
});

router.get('/companies/mine/list', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT c.id, c.name, c.slug, cm.member_role FROM companies c
     JOIN company_members cm ON cm.company_id = c.id WHERE cm.user_id = $1 ORDER BY c.created_at DESC`,
    [req.user.id]
  );
  res.json({ companies: result.rows });
});

router.post('/companies/:id/invitations', requireAuth, async (req, res) => {
  const username = normalizeUsername(req.body?.username);
  if (!/^[a-z0-9_]{3,24}$/.test(username)) return fail(res, 400, 'Informe um nome de usuário válido.');
  if (!(await canManage(req.params.id, req.user.id))) return fail(res, 403, 'Somente fundadores, diretores e gerentes podem convidar membros.');
  const target = await query('SELECT id FROM users WHERE username = $1', [username]);
  if (!target.rowCount) return fail(res, 404, 'Não encontramos esse usuário.');
  if (target.rows[0].id === req.user.id) return fail(res, 400, 'Você já faz parte dessa empresa.');
  try {
    const result = await query(
      `INSERT INTO team_invitations (company_id, invited_user_id, invited_by_user_id)
       VALUES ($1, $2, $3) ON CONFLICT (company_id, invited_user_id)
       DO UPDATE SET status = 'pending', invited_by_user_id = EXCLUDED.invited_by_user_id, created_at = NOW()
       RETURNING id`,
      [req.params.id, target.rows[0].id, req.user.id]
    );
    res.status(201).json({ invitationId: result.rows[0].id });
  } catch (error) {
    console.error('[team invite]', error.message);
    fail(res, 500, 'Não foi possível enviar o convite.');
  }
});

router.get('/invitations/mine', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT ti.id, ti.status, ti.created_at, c.id AS company_id, c.name AS company_name, c.slug AS company_slug,
      u.username AS invited_by_username
     FROM team_invitations ti JOIN companies c ON c.id = ti.company_id
     JOIN users u ON u.id = ti.invited_by_user_id
     WHERE ti.invited_user_id = $1 AND ti.status = 'pending' ORDER BY ti.created_at DESC`,
    [req.user.id]
  );
  res.json({ invitations: result.rows });
});

router.post('/invitations/:id/respond', requireAuth, async (req, res) => {
  const status = req.body?.status;
  if (!['accepted', 'declined'].includes(status)) return fail(res, 400, 'Resposta inválida.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const invitation = await client.query(
      `SELECT * FROM team_invitations WHERE id = $1 AND invited_user_id = $2 AND status = 'pending' FOR UPDATE`,
      [req.params.id, req.user.id]
    );
    if (!invitation.rowCount) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'Convite não encontrado ou já respondido.');
    }
    if (status === 'accepted') {
      await client.query(
        "INSERT INTO company_members (company_id, user_id, member_role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING",
        [invitation.rows[0].company_id, req.user.id]
      );
    }
    await client.query('UPDATE team_invitations SET status = $1 WHERE id = $2', [status, req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true, status });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[respond team invite]', error.message);
    fail(res, 500, 'Não foi possível responder ao convite.');
  } finally {
    client.release();
  }
});

router.get('/products', async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 60);
  const category = String(req.query.category || '').trim().slice(0, 40);
  try {
    const result = await query(
      `SELECT p.id, p.name, p.summary, p.category, p.product_type, p.website_url, p.download_url,
        p.icon_url, p.version, p.age_rating, p.created_at, c.name AS company_name, c.slug AS company_slug,
        (SELECT ROUND(AVG(r.rating)::numeric, 1) FROM product_ratings r WHERE r.product_id = p.id) AS average_rating,
        (SELECT COUNT(*)::int FROM product_ratings r WHERE r.product_id = p.id) AS rating_count
       FROM products p JOIN companies c ON c.id = p.company_id
       WHERE p.status = 'published' AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.summary ILIKE '%' || $1 || '%')
         AND ($2 = '' OR p.category = $2)
       ORDER BY p.created_at DESC LIMIT 100`,
      [search, category]
    );
    res.json({ products: result.rows });
  } catch (error) {
    console.error('[products]', error.message);
    fail(res, 500, 'Não foi possível carregar os projetos.');
  }
});

router.post('/products', requireAuth, async (req, res) => {
  const data = validateBody(productSchema, req, res);
  if (!data) return;
  if (!(await canManage(data.companyId, req.user.id))) return fail(res, 403, 'Você precisa ser fundador, diretor ou gerente da empresa para publicar.');
  const websiteUrl = safeExternalUrl(data.websiteUrl);
  const downloadUrl = safeExternalUrl(data.downloadUrl);
  if (websiteUrl === false || downloadUrl === false) return fail(res, 400, 'Os links precisam ser endereços HTTP ou HTTPS válidos.');
  if (data.productType === 'website' && !websiteUrl) return fail(res, 400, 'Adicione o link do site.');
  if (data.productType === 'app' && !downloadUrl) return fail(res, 400, 'Adicione o link para baixar ou acessar o app.');
  if (data.productType === 'both' && (!websiteUrl || !downloadUrl)) return fail(res, 400, 'Adicione o link do site e o link do aplicativo.');
  if (!isValidImageUrl(data.iconUrl) || data.screenshots.some((url) => !isValidImageUrl(url))) {
    return fail(res, 400, 'Ícones e capturas de tela precisam usar links HTTPS.');
  }
  const company = await query('SELECT id FROM companies WHERE id = $1', [data.companyId]);
  if (!company.rowCount) return fail(res, 404, 'Empresa não encontrada.');
  try {
    const result = await query(
      `INSERT INTO products (company_id, creator_user_id, name, slug, summary, description, category, product_type,
       website_url, download_url, icon_url, screenshots, version, age_rating, miraculous_related)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,TRUE) RETURNING *`,
      [data.companyId, req.user.id, data.name, `${slugify(data.name)}-${Date.now().toString(36)}`, data.summary,
        data.description, data.category, data.productType, websiteUrl, downloadUrl, data.iconUrl || null,
        JSON.stringify(data.screenshots), data.version || '1.0.0', data.ageRating]
    );
    res.status(201).json({ product: result.rows[0] });
  } catch (error) {
    console.error('[create product]', error.message);
    fail(res, 500, 'Não foi possível publicar esse projeto.');
  }
});

router.get('/products/:id', async (req, res) => {
  try {
    const result = await query(
      `SELECT p.*, c.name AS company_name, c.slug AS company_slug,
        u.username AS creator_username, u.nickname AS creator_nickname,
        (SELECT ROUND(AVG(r.rating)::numeric, 1) FROM product_ratings r WHERE r.product_id = p.id) AS average_rating,
        (SELECT COUNT(*)::int FROM product_ratings r WHERE r.product_id = p.id) AS rating_count,
        (SELECT COUNT(*)::int FROM product_favorites f WHERE f.product_id = p.id) AS favorite_count
       FROM products p JOIN companies c ON c.id = p.company_id JOIN users u ON u.id = p.creator_user_id
       WHERE p.id = $1 AND p.status = 'published'`,
      [req.params.id]
    );
    if (!result.rowCount) return fail(res, 404, 'Projeto não encontrado.');
    const comments = await query(
      `SELECT pc.id, pc.body, pc.created_at, u.username, u.nickname FROM product_comments pc
       JOIN users u ON u.id = pc.user_id WHERE pc.product_id = $1 ORDER BY pc.created_at DESC LIMIT 40`,
      [req.params.id]
    );
    let userState = { favorite: false, rating: null };
    if (req.user) {
      const state = await query(
        `SELECT EXISTS(SELECT 1 FROM product_favorites WHERE product_id = $1 AND user_id = $2) AS favorite,
         (SELECT rating FROM product_ratings WHERE product_id = $1 AND user_id = $2) AS rating`,
        [req.params.id, req.user.id]
      );
      userState = state.rows[0];
    }
    res.json({ product: result.rows[0], comments: comments.rows, userState });
  } catch (error) {
    console.error('[product detail]', error.message);
    fail(res, 500, 'Não foi possível carregar esse projeto.');
  }
});

router.post('/products/:id/rating', requireAuth, async (req, res) => {
  const rating = Number(req.body?.rating);
  const review = String(req.body?.review || '').trim().slice(0, 500);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return fail(res, 400, 'A nota precisa ser de 1 a 5 estrelas.');
  try {
    const product = await query("SELECT id FROM products WHERE id = $1 AND status = 'published'", [req.params.id]);
    if (!product.rowCount) return fail(res, 404, 'Projeto não encontrado.');
    await query(
      `INSERT INTO product_ratings (product_id, user_id, rating, review) VALUES ($1,$2,$3,$4)
       ON CONFLICT (product_id, user_id) DO UPDATE SET rating = EXCLUDED.rating, review = EXCLUDED.review, updated_at = NOW()`,
      [req.params.id, req.user.id, rating, review]
    );
    res.json({ ok: true });
  } catch (error) {
    console.error('[rating]', error.message);
    fail(res, 500, 'Não foi possível salvar sua avaliação.');
  }
});

router.post('/products/:id/favorite', requireAuth, async (req, res) => {
  try {
    const product = await query("SELECT id FROM products WHERE id = $1 AND status = 'published'", [req.params.id]);
    if (!product.rowCount) return fail(res, 404, 'Projeto não encontrado.');
    const current = await query('SELECT 1 FROM product_favorites WHERE product_id = $1 AND user_id = $2', [req.params.id, req.user.id]);
    if (current.rowCount) {
      await query('DELETE FROM product_favorites WHERE product_id = $1 AND user_id = $2', [req.params.id, req.user.id]);
      res.json({ favorite: false });
    } else {
      await query('INSERT INTO product_favorites (product_id, user_id) VALUES ($1,$2)', [req.params.id, req.user.id]);
      res.json({ favorite: true });
    }
  } catch (error) {
    console.error('[favorite]', error.message);
    fail(res, 500, 'Não foi possível atualizar seus favoritos.');
  }
});

router.post('/products/:id/comments', requireAuth, async (req, res) => {
  const body = String(req.body?.body || '').trim();
  if (body.length < 2 || body.length > 700) return fail(res, 400, 'O comentário precisa ter entre 2 e 700 caracteres.');
  try {
    const product = await query("SELECT id FROM products WHERE id = $1 AND status = 'published'", [req.params.id]);
    if (!product.rowCount) return fail(res, 404, 'Projeto não encontrado.');
    const result = await query(
      `INSERT INTO product_comments (product_id, user_id, body) VALUES ($1,$2,$3)
       RETURNING id, body, created_at`,
      [req.params.id, req.user.id, body]
    );
    res.status(201).json({ comment: { ...result.rows[0], username: req.user.username, nickname: req.user.nickname } });
  } catch (error) {
    console.error('[comment]', error.message);
    fail(res, 500, 'Não foi possível publicar seu comentário.');
  }
});

router.post('/reports', requireAuth, async (req, res) => {
  const targetType = String(req.body?.targetType || '');
  const targetId = String(req.body?.targetId || '');
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!['product', 'company', 'comment'].includes(targetType) || !/^[0-9a-f-]{36}$/i.test(targetId) || reason.length < 8) {
    return fail(res, 400, 'Informe o conteúdo e explique o motivo da denúncia.');
  }
  await query('INSERT INTO reports (reporter_user_id, target_type, target_id, reason) VALUES ($1,$2,$3,$4)', [req.user.id, targetType, targetId, reason]);
  res.status(201).json({ ok: true });
});

router.get('/collabs', async (_req, res) => {
  const result = await query(
    `SELECT co.id, co.name, co.description, co.created_at, c.name AS main_company_name, c.slug AS main_company_slug,
      (SELECT COUNT(*)::int FROM collaboration_participants cp WHERE cp.collaboration_id = co.id) AS partner_count
     FROM collaborations co JOIN companies c ON c.id = co.main_company_id
     WHERE co.status = 'open' ORDER BY co.created_at DESC LIMIT 60`
  );
  res.json({ collaborations: result.rows });
});

router.post('/collabs', requireAuth, async (req, res) => {
  const companyId = String(req.body?.companyId || '');
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim().slice(0, 900);
  const targetType = String(req.body?.targetType || 'user');
  const target = String(req.body?.target || '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(companyId) || name.length < 3 || name.length > 80) return fail(res, 400, 'Escolha uma empresa e informe um nome de projeto válido.');
  if (!['user', 'company'].includes(targetType) || target.length < 3 || target.length > 48) return fail(res, 400, 'Informe um usuário ou uma empresa para convidar.');
  if (!(await canManage(companyId, req.user.id))) return fail(res, 403, 'Você precisa ser fundador, diretor ou gerente da empresa principal.');
  let targetUserId = null;
  let targetCompanyId = null;
  if (targetType === 'user') {
    const found = await query('SELECT id FROM users WHERE username = $1', [normalizeUsername(target)]);
    if (!found.rowCount) return fail(res, 404, 'Não encontramos esse usuário.');
    targetUserId = found.rows[0].id;
    if (targetUserId === req.user.id) return fail(res, 400, 'Convide outra pessoa para colaborar.');
  } else {
    const found = await query('SELECT id FROM companies WHERE slug = $1', [slugify(target)]);
    if (!found.rowCount) return fail(res, 404, 'Não encontramos essa empresa.');
    targetCompanyId = found.rows[0].id;
    if (targetCompanyId === companyId) return fail(res, 400, 'Essa já é a empresa principal do projeto.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const collab = await client.query(
      `INSERT INTO collaborations (main_company_id, creator_user_id, name, description)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [companyId, req.user.id, name, description]
    );
    const invite = await client.query(
      `INSERT INTO collaboration_invites (collaboration_id, invited_user_id, invited_company_id, invited_by_user_id)
       VALUES ($1,$2,$3,$4) RETURNING id`,
      [collab.rows[0].id, targetUserId, targetCompanyId, req.user.id]
    );
    await client.query('COMMIT');
    res.status(201).json({ collaboration: collab.rows[0], invitationId: invite.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[create collab]', error.message);
    fail(res, 500, 'Não foi possível criar a colaboração.');
  } finally {
    client.release();
  }
});

router.get('/collabs/mine', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT ci.id AS invitation_id, ci.status AS invitation_status, ci.created_at AS invitation_created_at,
      co.id AS collaboration_id, co.name AS collaboration_name, co.description, co.created_at,
      c.name AS main_company_name, c.slug AS main_company_slug,
      CASE WHEN ci.invited_user_id IS NOT NULL THEN 'user' ELSE 'company' END AS invite_type
     FROM collaboration_invites ci JOIN collaborations co ON co.id = ci.collaboration_id
     JOIN companies c ON c.id = co.main_company_id
     WHERE ci.invited_user_id = $1 OR ci.invited_company_id IN
       (SELECT company_id FROM company_members WHERE user_id = $1)
     ORDER BY ci.created_at DESC LIMIT 60`,
    [req.user.id]
  );
  res.json({ invitations: result.rows });
});

router.post('/collabs/invitations/:id/respond', requireAuth, async (req, res) => {
  const status = req.body?.status;
  if (!['accepted', 'declined'].includes(status)) return fail(res, 400, 'Resposta inválida.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `SELECT ci.* FROM collaboration_invites ci WHERE ci.id = $1 AND ci.status = 'pending'
       AND (ci.invited_user_id = $2 OR ci.invited_company_id IN (SELECT company_id FROM company_members WHERE user_id = $2))
       FOR UPDATE`,
      [req.params.id, req.user.id]
    );
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'Convite não encontrado ou já respondido.');
    }
    const invite = result.rows[0];
    if (status === 'accepted') {
      await client.query(
        `INSERT INTO collaboration_participants (collaboration_id, user_id, company_id, accepted_by_user_id)
         VALUES ($1,$2,$3,$4)`,
        [invite.collaboration_id, invite.invited_user_id, invite.invited_company_id, req.user.id]
      );
    }
    await client.query('UPDATE collaboration_invites SET status = $1, accepted_by_user_id = $2 WHERE id = $3', [status, req.user.id, req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true, status, ownershipChanged: false });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[respond collab]', error.message);
    fail(res, 500, 'Não foi possível responder ao convite.');
  } finally {
    client.release();
  }
});

export default router;
