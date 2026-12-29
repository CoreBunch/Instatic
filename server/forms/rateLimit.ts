import { RateLimiter } from '../auth/rateLimit'

export const publicFormPerIpRateLimit = new RateLimiter({
  limit: 60,
  windowMs: 10 * 60 * 1000,
})

export const publicFormPerFormRateLimit = new RateLimiter({
  limit: 30,
  windowMs: 10 * 60 * 1000,
})

/**
 * Submissions that carry files. Counted before the body is read, so one
 * address can make the server buffer and store only a few uploads per window.
 */
export const publicFormUploadPerIpRateLimit = new RateLimiter({
  limit: 5,
  windowMs: 10 * 60 * 1000,
})

export const publicFormChallengePerIpRateLimit = new RateLimiter({
  limit: 60,
  windowMs: 10 * 60 * 1000,
})

export const publicFormChallengePerFormRateLimit = new RateLimiter({
  limit: 60,
  windowMs: 10 * 60 * 1000,
})
