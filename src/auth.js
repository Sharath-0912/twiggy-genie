// Copyright 2026 Kanthi Sharath Kumar. Licensed under the MIT License.
import crypto from 'node:crypto';
import { config } from './config.js';
import { CITY_CENTERS, normalizeAllergens, normalizeCity, normalizeDiet } from './domain.js';
import { badRequest, conflict, unauthorized } from './errors.js';

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expected] = stored.split(':');
  const actual = crypto.scryptSync(password, salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
}

export function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    address: user.address,
    city: user.city,
    lat: user.lat,
    lng: user.lng,
    diet: user.diet,
    allergens: user.allergens,
    budget: user.budget,
    created_at: user.created_at
  };
}

export class AuthService {
  constructor(store) {
    this.store = store;
  }

  createSession(userId) {
    const token = `twg_${crypto.randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + config.tokenTtlDays * 24 * 60 * 60 * 1000);
    this.store.state.sessions.push({
      token_hash: hashToken(token),
      user_id: userId,
      created_at: new Date().toISOString(),
      expires_at: expiresAt.toISOString(),
      revoked_at: null
    });
    this.store.save();
    return token;
  }

  buildProfile(input = {}, defaults = {}) {
    const city = normalizeCity(input.city || defaults.city || 'Bengaluru');
    const center = CITY_CENTERS[city];
    const lat = input.lat == null ? (defaults.lat ?? center.lat) : Number(input.lat);
    const lng = input.lng == null ? (defaults.lng ?? center.lng) : Number(input.lng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw badRequest('INVALID_LOCATION', 'lat/lng are outside the valid range.');
    }
    const budget = input.budget == null ? (defaults.budget ?? 500) : Number(input.budget);
    if (!Number.isFinite(budget) || budget < 0) throw badRequest('INVALID_BUDGET', 'Budget must be a non-negative number.');
    return {
      name: String(input.name || defaults.name || 'Twiggy User').trim().slice(0, 100),
      address: String(input.address || defaults.address || `${city} city centre`).trim().slice(0, 300),
      city,
      lat,
      lng,
      diet: normalizeDiet(input.diet || defaults.diet || 'nonveg'),
      allergens: normalizeAllergens(input.allergens ?? defaults.allergens ?? []),
      budget
    };
  }

  signup(input = {}) {
    const email = String(input.email || '').trim().toLowerCase();
    const password = String(input.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('INVALID_EMAIL', 'Enter a valid email address.');
    if (password.length < 8) throw badRequest('WEAK_PASSWORD', 'Password must be at least 8 characters.');
    if (this.store.state.users.some((u) => u.email === email)) {
      throw conflict('EMAIL_EXISTS', 'An account with this email already exists. Log in instead.');
    }
    const user = {
      id: `usr_${crypto.randomBytes(10).toString('base64url')}`,
      email,
      password_hash: hashPassword(password),
      ...this.buildProfile(input),
      created_at: new Date().toISOString()
    };
    this.store.state.users.push(user);
    this.store.save();
    return { token: this.createSession(user.id), user: publicUser(user) };
  }

  login(input = {}) {
    const email = String(input.email || '').trim().toLowerCase();
    const user = this.store.state.users.find((u) => u.email === email);
    if (!user || !verifyPassword(String(input.password || ''), user.password_hash)) {
      throw unauthorized('Email or password is incorrect.');
    }
    return { token: this.createSession(user.id), user: publicUser(user) };
  }

  createEvalUser(profile = {}) {
    const user = {
      id: `usr_${crypto.randomBytes(10).toString('base64url')}`,
      email: `eval-${crypto.randomBytes(6).toString('hex')}@twiggy.local`,
      password_hash: null,
      ...this.buildProfile(profile, { name: 'Eval User' }),
      created_at: new Date().toISOString(),
      eval_user: true
    };
    this.store.state.users.push(user);
    this.store.save();
    return { token: this.createSession(user.id), user: publicUser(user) };
  }

  authenticate(authorizationHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(String(authorizationHeader || ''));
    if (!match) throw unauthorized();
    const tokenHash = hashToken(match[1].trim());
    const session = this.store.state.sessions.find((s) => s.token_hash === tokenHash && !s.revoked_at);
    if (!session || Date.parse(session.expires_at) <= Date.now()) throw unauthorized('Bearer token is invalid or expired.');
    const user = this.store.state.users.find((u) => u.id === session.user_id);
    if (!user) throw unauthorized('Bearer token user no longer exists.');
    return user;
  }

  logout(authorizationHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(String(authorizationHeader || ''));
    if (!match) throw unauthorized();
    const session = this.store.state.sessions.find((s) => s.token_hash === hashToken(match[1].trim()));
    if (session) {
      session.revoked_at = new Date().toISOString();
      this.store.save();
    }
    return { logged_out: true };
  }

  updateProfile(user, input = {}) {
    const updated = this.buildProfile({ ...user, ...input }, user);
    Object.assign(user, updated);
    this.store.save();
    return publicUser(user);
  }
}
