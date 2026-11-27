import crypto from 'node:crypto';

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

export class SessionManager {
  constructor(secret, ttlMs = 12 * 60 * 60 * 1000) {
    this.secret = secret || crypto.randomBytes(32).toString('hex');
    this.ttlMs = ttlMs;
    this.sessions = new Map();
  }

  sign(value) {
    return crypto.createHmac('sha256', this.secret).update(value).digest('base64url');
  }

  create() {
    const id = crypto.randomBytes(24).toString('base64url');
    const session = {
      id,
      csrf: crypto.randomBytes(24).toString('base64url'),
      expiresAt: Date.now() + this.ttlMs,
    };
    this.sessions.set(id, session);
    return { session, cookieValue: `${id}.${this.sign(id)}` };
  }

  get(cookieValue) {
    if (!cookieValue) return null;
    const [id, signature] = cookieValue.split('.');
    if (!id || !signature || !safeEqual(signature, this.sign(id))) return null;
    const session = this.sessions.get(id);
    if (!session || session.expiresAt < Date.now()) {
      this.sessions.delete(id);
      return null;
    }
    return session;
  }

  destroy(cookieValue) {
    const [id] = String(cookieValue || '').split('.');
    if (id) this.sessions.delete(id);
  }
}

export function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const [key, ...rest] = part.trim().split('=');
    return [key, decodeURIComponent(rest.join('='))];
  }).filter(([key]) => key));
}

export function sessionCookie(value, secure = false) {
  return `md_session=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(secure = false) {
  return `md_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function verifyPassword(given, expected) {
  return safeEqual(given, expected);
}
