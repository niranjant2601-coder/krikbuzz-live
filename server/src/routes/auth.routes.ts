import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { loginSchema, signupSchema } from '@krikbuzz/shared';
import { UserModel } from '../models/User.js';
import {
  requireAuth,
  signAuthToken,
  toPublicUser,
  type AuthenticatedRequest
} from '../middleware/auth.middleware.js';
import { AppError, asyncHandler } from '../utils/errors.js';

export const authRouter = Router();

// Exact contract: POST /api/auth/signup -> Body: {email,password,name}, Response: {"token":"...","user":{...}}
// SECURITY: Public signup ALWAYS creates 'fan' accounts only, ignoring any supplied role field.
authRouter.post(
  '/signup',
  asyncHandler(async (req, res) => {
    const parsed = signupSchema.parse(req.body);

    const existing = await UserModel.findOne({ email: parsed.email }).select('_id').lean();
    if (existing) {
      throw new AppError(409, 'An account with this email already exists.', 'EMAIL_EXISTS');
    }

    const passwordHash = await bcrypt.hash(parsed.password, 10);
    const created = await UserModel.create({
      name: parsed.name,
      email: parsed.email,
      passwordHash,
      role: 'fan' // Hardcoded: never trust client role input!
    });

    const user = toPublicUser(created);
    const token = signAuthToken({
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name
    });

    res.status(201).json({ token, user });
  })
);

// Exact contract: POST /api/auth/login -> Body: {email,password}, Response: {"token":"...","user":{...}}
authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const parsed = loginSchema.parse(req.body);

    const userDoc = await UserModel.findOne({ email: parsed.email });
    if (!userDoc) {
      throw new AppError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const valid = await bcrypt.compare(parsed.password, userDoc.passwordHash);
    if (!valid) {
      throw new AppError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const user = toPublicUser(userDoc);
    const token = signAuthToken({
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name
    });

    res.status(200).json({ token, user });
  })
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.status(200).json({ user: req.user });
  })
);
