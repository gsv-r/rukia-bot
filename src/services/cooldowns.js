export const REQUEST_COOLDOWN_MS = 30_000;

/** @type {Map<string, number>} */
const lastRequestAt = new Map();

/**
 * @param {string} userId
 * @param {number} [now]
 * @param {number} [cooldownMs]
 */
export function checkRequestCooldown(userId, now = Date.now(), cooldownMs = REQUEST_COOLDOWN_MS) {
  const last = lastRequestAt.get(userId);
  if (typeof last !== 'number') return { ok: true, remainingMs: 0 };
  const elapsed = now - last;
  if (elapsed >= cooldownMs) return { ok: true, remainingMs: 0 };
  return { ok: false, remainingMs: cooldownMs - elapsed };
}

/**
 * @param {string} userId
 * @param {number} [now]
 */
export function markRequestCooldown(userId, now = Date.now()) {
  lastRequestAt.set(userId, now);
}

export function _resetCooldownsForTests() {
  lastRequestAt.clear();
}
