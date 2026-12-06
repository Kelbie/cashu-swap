import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BatPool,
  deserializeBat,
  matchesProtectedEndpoint,
  serializeBat,
} from '../dist/auth.js';

test('NUT-21/22 matcher handles exact and trailing-* prefix without regex', () => {
  assert.equal(
    matchesProtectedEndpoint({ method: 'POST', path: '/v1/swap' }, 'post', '/v1/swap'),
    true,
  );
  assert.equal(
    matchesProtectedEndpoint({ method: 'POST', path: '/v1/swap' }, 'POST', '/v1/swap/2'),
    false,
  );
  assert.equal(
    matchesProtectedEndpoint({ method: 'POST', path: '/v1/mint/bolt*' }, 'POST', '/v1/mint/bolt11'),
    true,
  );
  assert.equal(
    matchesProtectedEndpoint({ method: 'POST', path: '/v1/*/mint' }, 'POST', '/v1/a/mint'),
    false,
  );
  // Regex metacharacters are matched literally, never compiled as RegExp.
  assert.equal(
    matchesProtectedEndpoint({ method: 'POST', path: '/v1/(a+)+$' }, 'POST', '/v1/aaaa'),
    false,
  );
});

test('NUT-22 serializeBat strips dleq and deserializeBat accepts padded/unpadded', () => {
  const proof = {
    id: '000e479673849bf6',
    secret: 'bat-secret-420',
    C: '024ec000e31e230e4c59760def29601557c0b1650617dc8f38d3b2cfd21ad0351b',
    dleq: { e: 'aa', s: 'bb', r: 'cc' },
  };

  const unpadded = serializeBat(proof, false);
  const padded = serializeBat(proof, true);
  assert.ok(unpadded.startsWith('authA'));
  assert.ok(!unpadded.endsWith('='));
  assert.ok(padded.endsWith('='));
  assert.notEqual(padded, unpadded);

  const decodedUnpadded = deserializeBat(unpadded);
  const decodedPadded = deserializeBat(padded);
  assert.deepEqual(decodedUnpadded, {
    id: proof.id,
    secret: proof.secret,
    C: proof.C,
  });
  assert.deepEqual(decodedPadded, decodedUnpadded);
  assert.equal('dleq' in decodedUnpadded, false);

  // Reject invalid UTF-8 bytes and non-object JSON payloads.
  assert.throws(() => deserializeBat('authA__8='));
  assert.throws(() => deserializeBat('authAW10')); // "[]"
});

test('BatPool deduplicates by secret, snapshots fields, and returns null when empty', () => {
  const pool = new BatPool();
  const mutable = { id: '000e479673849bf6', secret: 's1', C: '02aa' };
  pool.add([
    mutable,
    { id: '000e479673849bf6', secret: 's1', C: '02aa' },
    { id: '000e479673849bf6', secret: 's2', C: '02bb' },
  ]);
  // Mutating the caller's object after add() must not alter the queued BAT.
  mutable.secret = 's2';
  assert.equal(pool.size, 2);

  const h1 = pool.takeHeader();
  assert.ok(h1);
  assert.equal(deserializeBat(h1).secret, 's1');
  assert.equal(pool.size, 1);

  const h2 = pool.takeHeader();
  assert.ok(h2);
  assert.equal(deserializeBat(h2).secret, 's2');
  assert.equal(pool.size, 0);

  assert.equal(pool.takeHeader(), null);
});
