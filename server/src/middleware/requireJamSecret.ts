import type { RequestHandler } from 'express';
import { config } from '../config';
import { safeEqual } from '../lib/secret';

/**
 * Guards every jam endpoint with the shared secret.
 * Reads the `x-jam-secret` header first, and falls back to `?key=` for
 * browser navigation (OAuth login link) and for WebSocket clients that cannot
 * set headers.
 */
export const requireJamSecret: RequestHandler = (req, res, next) => {
  if (!config.jamSecret) {
    res.status(500).json({
      error: 'Server is not configured: set JAM_SECRET in server/.env and restart.',
    });
    return;
  }

  const header = req.get('x-jam-secret');
  const queryKey = typeof req.query.key === 'string' ? req.query.key : undefined;
  const provided = header ?? queryKey ?? '';

  if (!provided || !safeEqual(provided, config.jamSecret)) {
    res.status(401).json({ error: 'Missing or invalid jam secret (send x-jam-secret).' });
    return;
  }

  next();
};
