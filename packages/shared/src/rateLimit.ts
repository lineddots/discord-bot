export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Seconds until the current window resets. At least 1 when blocked. */
  retryAfterSeconds: number;
}

export interface FixedWindowOptions {
  windowMs: number;
  max: number;
}

/**
 * Small in-memory fixed-window rate limiter used by the API and the bot.
 *
 * State is per process. If you run several API or bot instances, replace this
 * with a shared store (for example Redis) or enforce limits at the proxy.
 */
export class FixedWindowRateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private readonly windowMs: number;
  private readonly max: number;

  constructor(options: FixedWindowOptions) {
    this.windowMs = options.windowMs;
    this.max = options.max;
  }

  consume(key: string, now: number = Date.now()): RateLimitResult {
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, entry);
    }

    if (entry.count >= this.max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
      };
    }

    entry.count += 1;
    if (this.hits.size > 10_000) this.prune(now);
    return { allowed: true, remaining: this.max - entry.count, retryAfterSeconds: 0 };
  }

  prune(now: number = Date.now()): void {
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
  }

  reset(): void {
    this.hits.clear();
  }
}
