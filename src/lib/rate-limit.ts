import type { NextRequest } from "next/server";

export interface RateLimitResult {
  success: boolean;
  remaining: number;
  resetTime: number;
}

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10000;

/**
 * 从请求中安全提取客户端 IP（仅在 TRUST_PROXY=true 时读取代理头，防止伪造 X-Forwarded-For 绕过限流）
 */
export function getClientIp(request: NextRequest): string {
  const reqWithIp = request as NextRequest & { ip?: string };
  if (reqWithIp.ip) {
    return reqWithIp.ip;
  }

  if (process.env.TRUST_PROXY === "true") {
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp;
    }

    const forwardedFor = request.headers.get("x-forwarded-for");
    if (forwardedFor) {
      const ips = forwardedFor
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      if (ips.length > 0) {
        return ips[ips.length - 1];
      }
    }
  }

  return "direct";
}

export function createRateLimiter(config: RateLimitConfig) {
  const cache = new Map<string, { count: number; resetTime: number }>();
  const maxEntries = config.maxEntries ?? DEFAULT_MAX_ENTRIES;

  const cleanupExpired = (now: number) => {
    cache.forEach((value, key) => {
      if (now > value.resetTime) {
        cache.delete(key);
      }
    });
  };

  const cleanupIntervalMs = Math.min(Math.max(config.windowMs, 30 * 1000), 5 * 60 * 1000);
  const timer = setInterval(() => {
    cleanupExpired(Date.now());
  }, cleanupIntervalMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return (identifier: string): RateLimitResult => {
    const now = Date.now();
    const record = cache.get(identifier);

    if (!record || now > record.resetTime) {
      if (record) {
        cache.delete(identifier);
      }

      if (cache.size >= maxEntries) {
        cleanupExpired(now);
        while (cache.size >= maxEntries) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey === undefined) break;
          cache.delete(oldestKey);
        }
      }

      const resetTime = now + config.windowMs;
      cache.set(identifier, {
        count: 1,
        resetTime,
      });

      return {
        success: true,
        remaining: Math.max(0, config.maxRequests - 1),
        resetTime,
      };
    }

    if (record.count >= config.maxRequests) {
      return {
        success: false,
        remaining: 0,
        resetTime: record.resetTime,
      };
    }

    record.count++;
    cache.delete(identifier);
    cache.set(identifier, record);

    return {
      success: true,
      remaining: Math.max(0, config.maxRequests - record.count),
      resetTime: record.resetTime,
    };
  };
}

// Public access rate limiter: 60 requests per minute
export const publicLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
});

// Creation rate limiter: 10 requests per minute
export const createLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
});

// Captcha endpoint rate limiter: 30 requests per minute
export const captchaLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
});

// Setup DB validation rate limiter: 15 requests per minute
export const validateDbLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 15,
});
