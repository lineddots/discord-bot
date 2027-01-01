import { FixedWindowRateLimiter } from '@linkbot/shared';

/** `/link`: at most 5 codes per minute per Discord user. */
export const linkCodeLimiter = new FixedWindowRateLimiter({ windowMs: 60_000, max: 5 });

/** `/verify`: at most 10 attempts per minute per Discord user. */
export const verifyAttemptLimiter = new FixedWindowRateLimiter({ windowMs: 60_000, max: 10 });

/** `/report`: at most 5 support reports per 10 minutes per Discord user. */
export const supportReportLimiter = new FixedWindowRateLimiter({ windowMs: 10 * 60_000, max: 5 });

/** `/appeal`: at most 3 ban appeals per 10 minutes per Discord user. */
export const appealLimiter = new FixedWindowRateLimiter({ windowMs: 10 * 60_000, max: 3 });
