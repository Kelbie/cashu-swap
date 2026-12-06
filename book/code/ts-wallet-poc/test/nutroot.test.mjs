import test from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeNutspA,
  encodeAfterLeaf,
  encodeCommitLeaf,
  encodeNutspA,
  merkleRoot,
  nutrootTweak,
  p2bkSlotBlinding,
  scriptDigest,
} from '../dist/nutroot.js';
import { bytesToHex, decodeLowercaseHex } from '../dist/v3.js';

test('draft NUT-10/NUT-28 receiver_keyed_refund matches official nutroot-v3.json vector', () => {
  const carolPub =
    '02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  const aliceRefundPub =
    '02e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';

  const { r, blindedPkHex: internalK } = p2bkSlotBlinding(5n, carolPub, 0);
  assert.equal(
    bytesToHex(r),
    '7dfb649b0edda814f7cf0feb889e5657eb2083a528aa60a3a943fe0cea066181',
  );
  assert.equal(
    internalK,
    '03a3e12cc077e5605f36441046f50c114fcc883b079a34028bed66732e3a419e51',
  );

  const leaf = encodeAfterLeaf(1, [aliceRefundPub], 1755561600n);
  const root = merkleRoot([leaf]);
  assert.equal(
    bytesToHex(root),
    '9ed9c0b8907f7af4fce51cbeac218907bbf80ba40f3342df2406bce30616589a',
  );

  const { tweak, secretHex } = nutrootTweak(internalK, root);
  assert.equal(
    bytesToHex(tweak),
    'b3b7846b14be0650bb03272d179931221637744d1997df80bf27d2df5effe8a4',
  );
  assert.equal(
    secretHex,
    '02d310a4d661e3158e7d360617e739d6bacbf015431b24a43168db0ab99ef8f828',
  );
});

test('draft NUT-10 five_leaf_fold, scriptDigest, and nutspA round-trip', () => {
  const leaves = [];
  for (let i = 0; i < 5; i += 1) {
    const h = new Uint8Array(32);
    h[31] = i;
    leaves.push(encodeCommitLeaf(h));
  }
  assert.equal(
    bytesToHex(merkleRoot(leaves)),
    '08ded689dfa100f1ef1ad68c4e5696e99670bb5a7d0225f34f2f85f3053cde53',
  );

  // Official #464 signing_package script_digest vector.
  const inputDigest = decodeLowercaseHex(
    '7c0b3967b3b7ba4e5daa7e8ea11607cff36062d6ff24863c8bdf31ee8346f8e4',
  );
  const leafHex =
    '00010200010104002102f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
  assert.equal(
    bytesToHex(scriptDigest(inputDigest, decodeLowercaseHex(leafHex))),
    'd522db4366f326e882d0a83986b918e3c618ced7b0a503201a5254ace168141f',
  );

  const pkg = {
    version: 'nutspA',
    transcript:
      '12003d0100010802000f71756f74652d6d696e742d30303031030021034b15129a9c665f37fbe9f6c80a7fe6ec0c809f34edde98d298aff94a1e8af27604000021004b01000108020021022546ab0a2dee9f79510f4e20a4e3d9e894a97361047c594902573a7e64f9d701030020567b4ba980dd0c51c80919633b384c0764b30e5250c4a8b8e3957c9f4208cdee',
    spends: [
      {
        input: 0,
        secret:
          '034b15129a9c665f37fbe9f6c80a7fe6ec0c809f34edde98d298aff94a1e8af276',
        leaf: leafHex,
        control: {
          K: '028edfebd6fdea3e1d89359af20868a2e76315b36cdb1a79de497a1757ca7bd407',
          path: [],
        },
        signatures: [],
      },
    ],
  };
  const encoded = encodeNutspA(pkg);
  assert.ok(encoded.startsWith('nutspA'));
  assert.deepEqual(decodeNutspA(encoded), pkg);
  assert.throws(() => decodeNutspA(`${encoded}=`)); // reject padded base64url

  // Reject duplicate x-coords and out-of-range locktimes in after leaves.
  const kEven =
    '02e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
  const kOdd =
    '03e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
  assert.throws(() => encodeAfterLeaf(2, [kEven, kOdd], 100n));
  assert.throws(() => encodeAfterLeaf(1, [kEven], 1n << 53n));
});
