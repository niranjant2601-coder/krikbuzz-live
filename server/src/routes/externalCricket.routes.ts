import { Router } from 'express';
import { getExternalMatches, getExternalScorecard } from '../services/externalCricket.service.js';
import { ProviderError } from '../services/cricketProvider.types.js';
import { AppError, asyncHandler } from '../utils/errors.js';

export const externalCricketRouter = Router();

// Additive endpoint: GET /api/cricket/matches?category=live|upcoming|completed
// Does NOT modify any existing /api/matches/* contract.
externalCricketRouter.get(
  '/matches',
  asyncHandler(async (req, res) => {
    const rawCat = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';
    let category: 'live' | 'upcoming' | 'completed' | undefined;
    if (rawCat) {
      if (rawCat !== 'live' && rawCat !== 'upcoming' && rawCat !== 'completed') {
        throw new AppError(400, 'Query parameter "category" must be live, upcoming, or completed.');
      }
      category = rawCat;
    }

    const response = await getExternalMatches(category);
    res.status(200).json(response);
  })
);

// Additive endpoint: GET /api/cricket/matches/:externalId/scorecard
externalCricketRouter.get(
  '/matches/:externalId/scorecard',
  asyncHandler(async (req, res) => {
    const externalId = req.params.externalId.trim();
    if (!/^[a-zA-Z0-9_-]{2,80}$/.test(externalId)) {
      throw new AppError(400, 'Invalid external match identifier.');
    }

    try {
      const scorecard = await getExternalScorecard(externalId);
      res.status(200).json({ scorecard });
    } catch (err) {
      if (err instanceof ProviderError) {
        const statusCode =
          err.code === 'quota_exhausted' || err.code === 'rate_limited'
            ? 429
            : err.code === 'timeout'
              ? 504
              : 503;
        throw new AppError(statusCode, err.message, err.code.toUpperCase());
      }
      throw err;
    }
  })
);
