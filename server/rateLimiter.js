/**
 * Fixed-window rate limiter keyed by an arbitrary string (usually IP + event).
 * Enough to stop accidental spam and naive bots without extra infrastructure.
 */
export class RateLimiter {
  constructor(options = {}) {
    this.windows = new Map();
    this.maxEntries = options.maxEntries ?? 10_000;
  }

  allow(key, windowMs, max) {
    const now = Date.now();
    let bucket = this.windows.get(key);

    if (!bucket || now - bucket.startedAt >= windowMs) {
      if (this.windows.size >= this.maxEntries) {
        this.prune();
        if (this.windows.size >= this.maxEntries) {
          const oldest = this.windows.keys().next().value;
          this.windows.delete(oldest);
        }
      }
      bucket = { startedAt: now, count: 0 };
      this.windows.set(key, bucket);
    }

    if (bucket.count >= max) {
      return false;
    }

    bucket.count += 1;
    return true;
  }

  prune(maxAgeMs = 5 * 60_000) {
    const cutoff = Date.now() - maxAgeMs;
    for (const [key, bucket] of this.windows) {
      if (bucket.startedAt < cutoff) {
        this.windows.delete(key);
      }
    }
  }
}
