import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { ADMIN_ALLOWLIST_EMAILS, getServerConfig } from './config';

export interface AuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
}

function ensureAdminApp() {
  const cfg = getServerConfig();
  if (!cfg.firebaseProjectId) {
    return null;
  }
  // Using projectId only allows verifyIdToken(token) on Starter Tier without IAM permissions.
  return getApps().length
    ? getApp()
    : initializeApp({ projectId: cfg.firebaseProjectId });
}

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentification Firebase requise.' });
    return;
  }
  const idToken = header.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Jeton d’authentification manquant.' });
    return;
  }
  try {
    const app = ensureAdminApp();
    if (!app) {
      res.status(503).json({ error: 'Configuration Firebase serveur manquante.' });
      return;
    }
    const decoded = await getAuth(app).verifyIdToken(idToken);
    req.authUser = {
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified: Boolean(decoded.email_verified),
      name: (decoded.name as string | undefined) || decoded.email || 'Client',
    };
    next();
  } catch {
    res.status(401).json({ error: 'Session expirée ou invalide.' });
  }
}

export async function requireAdminAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  await requireFirebaseAuth(req, res, () => {
    const user = req.authUser;
    if (
      !user ||
      !user.emailVerified ||
      !ADMIN_ALLOWLIST_EMAILS.includes(user.email.toLowerCase())
    ) {
      res.status(403).json({ error: 'Accès réservé à l’administration autorisée.' });
      return;
    }
    next();
  });
}

export function requireMacrodroidSecret(req: Request, res: Response, next: NextFunction) {
  const cfg = getServerConfig();
  if (!cfg.macrodroidWebhookSecret) {
    res.status(503).json({
      error:
        'MACRODROID_WEBHOOK_SECRET non configuré côté serveur. Définissez ce secret avant d’activer la réception automatique.',
    });
    return;
  }
  const received = String(req.headers['x-macrodroid-secret'] || '');
  if (!received) {
    res.status(401).json({ error: 'En-tête x-macrodroid-secret manquant.' });
    return;
  }
  const expectedBuf = Buffer.from(cfg.macrodroidWebhookSecret, 'utf8');
  const receivedBuf = Buffer.from(received, 'utf8');
  if (
    expectedBuf.length !== receivedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, receivedBuf)
  ) {
    res.status(403).json({ error: 'Secret MacroDroid invalide.' });
    return;
  }
  next();
}
