import { FixedWindowRateLimiter } from '@linkbot/shared';

/** `/link`: at most 5 codes per minute per Discord user. */
export const linkCodeLimiter = new FixedWindowRateLimiter({ windowMs: 60_000, max: 5 });

/** `/verify`: at most 10 attempts per minute per Discord user. */
export const verifyAttemptLimiter = new FixedWindowRateLimiter({ windowMs: 60_000, max: 10 });
