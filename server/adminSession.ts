import crypto from 'crypto';
import type { Request, Response } from 'express';

export const ADMIN_SESSION_COOKIE_NAME = 'koeur_admin_session';
export const DEFAULT_ADMIN_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS_PER_IP = 5;
const MAX_FAILED_ATTEMPTS_GLOBAL = 20;
const FAILED_ATTEMPT_DELAY_MS = 150;

export interface AdminSessionRecord {
  createdAtMs: number;
  expiresAtMs: number;
  lastSeenAtMs: number;
  ip: string;
}

export interface AdminSessionManagerOptions {
  ttlMs?: number;
  failedAttemptDelayMs?: number;
}

function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function isSecureRequest(req: Request): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function setAdminSessionCookie(
  req: Request,
  res: Response,
  token: string,
  ttlMs: number,
): void {
  const maxAgeSeconds = Math.max(1, Math.floor(ttlMs / 1000));
  const attrs = [
    `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest(req)) {
    // AI Studio preview runs inside a cross-site HTTPS iframe; SameSite=None; Partitioned preserves cookies safely.
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

export function clearAdminSessionCookie(req: Request, res: Response): void {
  const attrs = [
    `${ADMIN_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isSecureRequest(req)) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/**
 * Verifies that if a browser sends an Origin header on a state-changing request,
 * it matches the request's host (X-Forwarded-Host or Host). Blocks cross-site CSRF.
 */
export function isSameOriginRequest(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!expectedHost) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

export class AdminSessionManager {
  private readonly ttlMs: number;
  private readonly failedAttemptDelayMs: number;
  private readonly sessions = new Map<string, AdminSessionRecord>();
  private readonly failedByIp = new Map<string, number[]>();
  private globalFailures: number[] = [];

  constructor(options: AdminSessionManagerOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_ADMIN_SESSION_TTL_MS;
    this.failedAttemptDelayMs = options.failedAttemptDelayMs ?? FAILED_ATTEMPT_DELAY_MS;
  }

  getTtlMs(): number {
    return this.ttlMs;
  }

  getFailedAttemptDelayMs(): number {
    return this.failedAttemptDelayMs;
  }

  private pruneExpiredSessions(nowMs = Date.now()): void {
    for (const [hash, session] of this.sessions.entries()) {
      if (nowMs >= session.expiresAtMs) {
        this.sessions.delete(hash);
      }
    }
  }

  private pruneFailures(list: number[], nowMs = Date.now()): number[] {
    const cutoff = nowMs - LOGIN_RATE_WINDOW_MS;
    return list.filter((ts) => ts >= cutoff);
  }

  createSession(ip: string, nowMs = Date.now()): { token: string; session: AdminSessionRecord } {
    this.pruneExpiredSessions(nowMs);
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashOpaqueToken(token);
    const session: AdminSessionRecord = {
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      lastSeenAtMs: nowMs,
      ip: ip.slice(0, 64),
    };
    this.sessions.set(tokenHash, session);
    return { token, session };
  }

  getSessionFromRequest(req: Request, nowMs = Date.now()): AdminSessionRecord | null {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[ADMIN_SESSION_COOKIE_NAME];
    if (!token || token.length < 16 || token.length > 256) return null;
    const tokenHash = hashOpaqueToken(token);
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (nowMs >= session.expiresAtMs) {
      this.sessions.delete(tokenHash);
      return null;
    }
    session.lastSeenAtMs = nowMs;
    return session;
  }

  revokeSessionFromRequest(req: Request): boolean {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[ADMIN_SESSION_COOKIE_NAME];
    if (!token) return false;
    return this.sessions.delete(hashOpaqueToken(token));
  }

  clearAllSessions(): void {
    this.sessions.clear();
  }

  checkRateLimit(ip: string, nowMs = Date.now()): { limited: boolean; retryAfterSeconds: number } {
    const ipList = this.pruneFailures(this.failedByIp.get(ip) || [], nowMs);
    this.failedByIp.set(ip, ipList);
    this.globalFailures = this.pruneFailures(this.globalFailures, nowMs);

    if (ipList.length >= MAX_FAILED_ATTEMPTS_PER_IP) {
      const oldest = ipList[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + LOGIN_RATE_WINDOW_MS - nowMs) / 1000));
      return { limited: true, retryAfterSeconds };
    }
    if (this.globalFailures.length >= MAX_FAILED_ATTEMPTS_GLOBAL) {
      const oldest = this.globalFailures[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + LOGIN_RATE_WINDOW_MS - nowMs) / 1000));
      return { limited: true, retryAfterSeconds };
    }
    return { limited: false, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string, nowMs = Date.now()): void {
    const ipList = this.pruneFailures(this.failedByIp.get(ip) || [], nowMs);
    ipList.push(nowMs);
    this.failedByIp.set(ip, ipList);

    this.globalFailures = this.pruneFailures(this.globalFailures, nowMs);
    this.globalFailures.push(nowMs);
  }

  clearIpFailures(ip: string): void {
    this.failedByIp.delete(ip);
  }
}
