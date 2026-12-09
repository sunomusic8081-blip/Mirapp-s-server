import jwt from 'jsonwebtoken';
import { query } from './server-db.js';

const COOKIE_NAME = 'mirapps_session';
const JWT_SECRET = process.env.JWT_SECRET || 'local-development-secret-change-this-please-000000';

export function createSessionCookie(res, userId) {
  const token = jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.APP_ORIGIN ? 'none' : 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.APP_ORIGIN ? 'none' : 'lax',
    path: '/'
  });
}

export async function optionalAuth(req, _res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return next();
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const result = await query(
      'SELECT id, username, nickname, role, avatar_url, banner_url, theme_preference, created_at FROM users WHERE id = $1',
      [decoded.sub]
    );
    req.user = result.rows[0] || null;
  } catch {
    req.user = null;
  }
  next();
}

export function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Entre na sua conta para continuar.' });
  next();
}
