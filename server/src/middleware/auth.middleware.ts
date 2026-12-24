import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { PublicUser, UserRole } from '@krikbuzz/shared';
import { getEnv } from '../config/env.js';
import { UserModel } from '../models/User.js';
import { AppError } from '../utils/errors.js';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  name: string;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
}

export function signAuthToken(user: { id: string; email: string; role: UserRole; name: string }): string {
  const env = getEnv();
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      name: user.name
    } satisfies AuthTokenPayload,
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function toPublicUser(doc: {
  _id: unknown;
  name: string;
  email: string;
  role: UserRole;
  createdAt?: Date;
}): PublicUser {
  return {
    id: String(doc._id),
    name: doc.name,
    email: doc.email,
    role: doc.role,
    createdAt: doc.createdAt ? doc.createdAt.toISOString() : new Date().toISOString()
  };
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 0 ? token : null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new AppError(401, 'Authentication required. Please provide a Bearer token.', 'AUTH_REQUIRED');
    }

    const env = getEnv();
    let payload: AuthTokenPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret) as AuthTokenPayload;
    } catch {
      throw new AppError(401, 'Invalid or expired authentication token.', 'INVALID_TOKEN');
    }

    // Fetch current user from DB so role revocations/changes take effect immediately
    const userDoc = await UserModel.findById(payload.sub).select('_id name email role createdAt').lean();
    if (!userDoc) {
      throw new AppError(401, 'Account no longer exists.', 'USER_NOT_FOUND');
    }

    req.user = toPublicUser(userDoc);
    next();
  } catch (err) {
    next(err);
  }
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      next();
      return;
    }
    const env = getEnv();
    const payload = jwt.verify(token, env.jwtSecret) as AuthTokenPayload;
    const userDoc = await UserModel.findById(payload.sub).select('_id name email role createdAt').lean();
    if (userDoc) {
      req.user = toPublicUser(userDoc);
    }
  } catch {
    // Ignore invalid optional tokens
  }
  next();
}

export function requireAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    return;
  }
  if (req.user.role !== 'admin') {
    next(new AppError(403, 'Admin role required to perform this action.', 'FORBIDDEN'));
    return;
  }
  next();
}
