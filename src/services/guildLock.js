/**
 * Locks assíncronos em memória por chave (Stage 4C).
 * Sem persistência. Não bloqueia chaves diferentes entre si.
 */

/** @type {Map<string, Promise<void>>} */
const tails = new Map();

/**
 * Executa `fn` com exclusão mútua por chave.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withKeyLock(key, fn) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error('Chave de lock inválida.');
  }

  const previous = tails.get(key) ?? Promise.resolve();
  /** @type {() => void} */
  let release = () => {};
  const current = new Promise((resolve) => {
    release = () => { resolve(undefined); };
  });
  const tail = previous.catch(() => {}).then(() => current);
  tails.set(key, tail);

  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === tail) {
      tails.delete(key);
    }
  }
}

export const withGuildLock = withKeyLock;

/** Somente para testes. */
export function _resetGuildLocksForTests() {
  tails.clear();
}

/** @param {string} key */
export function _hasGuildLockForTests(key) {
  return tails.has(key);
}
