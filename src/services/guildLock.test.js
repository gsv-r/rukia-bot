// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { withKeyLock, _resetGuildLocksForTests } from './guildLock.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('withKeyLock: mesma chave serializa execuções', async () => {
  _resetGuildLocksForTests();
  const events = [];
  await Promise.all([
    withKeyLock('g1', async () => { events.push('a1'); await delay(30); events.push('a2'); }),
    withKeyLock('g1', async () => { events.push('b1'); await delay(1); events.push('b2'); }),
  ]);
  assert.deepEqual(events, ['a1', 'a2', 'b1', 'b2']);
});

test('withKeyLock: chaves diferentes não bloqueiam', async () => {
  _resetGuildLocksForTests();
  let g2StartedBeforeG1Finished = false;
  let releaseG1;
  const g1Gate = new Promise((resolve) => { releaseG1 = resolve; });
  const p1 = withKeyLock('g1', async () => { await g1Gate; });
  const p2 = withKeyLock('g2', async () => { g2StartedBeforeG1Finished = true; });
  await p2;
  releaseG1();
  await p1;
  assert.equal(g2StartedBeforeG1Finished, true);
});
