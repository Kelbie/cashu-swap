import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSwapTranscript,
  bytesToHex,
  computeInputDigest,
  deriveKeysetIdV3,
} from '../dist/v3.js';

const K1 = '8d0273f6bf31ed37c3b8d68083ec3d8e20b5f2cc170fa24b9b5be35b34ed013f9a921f1cad1644d4bdb14674247234c8049cd1dbb2d2c3581e54c088135fef36505a6823d61b859437bfc79b617030dc8b40e32bad1fa85b9c0f368af6d38d3c';
const K2 = '8bf78a97086750eb166986ed8e428ca1d23ae3bbf8b2ee67451d7dd84445311e8bc8ab558b0bc008199f577195fc39b7152110e866f1a6e8c5348f6e005dbd93de671b7d0fbfa04d6614bcdd27a3cb2a70f0deacb3608ba95226268481a0be7c';
const K4 = '8c60dae92451206390e30b5daa7151d63624dee496753c87dd54eadc92dc9602081fae02a1a53bac97e984a571923a5d0a29e38da2d42fd4712052800c7c8dd6e94fd9f506e946068aaac799d60b94c2d7515769ffdd32ea95d3910330ec47de';
const K8 = 'a55dafcdf339360f74e3fd32296d062d5e36db3c2570e13a889b38502c0ff71864b19e324bc9c661c29b07c9cc378b5919c1656979648d7c3ef4bd6501fcc96490a34e47fe25afc8b14d60f1c3772138acaf8a0a5e4f940f57206eba74fdc973';

test('draft NUT-02 v3 keyset ID matches official sat and auth vectors', () => {
  assert.equal(
    deriveKeysetIdV3({ '8': K8, '1': K1, '4': K4, '2': K2 }, 'sat', 0n),
    '022546ab0a2dee9f79510f4e20a4e3d9e894a97361047c594902573a7e64f9d701',
  );
  assert.equal(
    deriveKeysetIdV3({ '1': K1 }, 'auth', 0n),
    '0245806e75095be59688cdbedb9493988f011dd767ed52f4add9bc845bdebb6574',
  );
  // Rejects uppercase hex, non-canonical amount aliases, and invalid units.
  assert.throws(() => deriveKeysetIdV3({ '1': K1.toUpperCase() }, 'sat', 0n));
  assert.throws(() => deriveKeysetIdV3({ '01': K1 }, 'sat', 0n));
  assert.throws(() => deriveKeysetIdV3({ '0x1': K1 }, 'sat', 0n));
  assert.throws(() => deriveKeysetIdV3({ '1': K1 }, 'SAT', 0n));
});

test('draft NUT-00 canonical TLV swap transcript matches official nutroot-v3 vector', () => {
  const ks = '022546ab0a2dee9f79510f4e20a4e3d9e894a97361047c594902573a7e64f9d701';
  const { transcript, digest, inputContainers } = buildSwapTranscript(
    [
      {
        amount: 8n,
        keysetId: ks,
        yHex: '90f53b3088936b80ecfcc065a0746c5c1843ffd4527dbe3b9aba5a6109aed338ddc0f109511e9dfd37342aa99dd816d8',
        cHex: 'a33dd4de26ea950060ae5c45bdc408d72aaf51ba9f4ccdeee4a040df067ca87c799a406fec88c2a328b75b290e27f7b6',
      },
    ],
    [
      {
        amount: 4n,
        keysetId: ks,
        bBlindedHex: 'b42a0bcc39598db1dca617aeea6bc367f2566636826dc961a54faae15b3b8d10afc1cb0206e70ab3b0e12c2b9478cd55',
      },
      {
        amount: 4n,
        keysetId: ks,
        bBlindedHex: 'a14669f181e074cc466e2a165c47ab7db5b3939e42b349f1201874033943ef279f36476e627ab1c937e8ea6a76448fc2',
      },
    ],
  );

  assert.equal(transcript.length, 301);
  assert.equal(
    bytesToHex(digest),
    'e88d16feadb0abc0cf4a08a7f5929a3a7c5e595f8d4e659d9ba66086aead402e',
  );
  const { inputId, inputDigest } = computeInputDigest(digest, inputContainers[0]);
  assert.equal(
    bytesToHex(inputId),
    '194bd20817e5806bbe198206e63938c8f0ad38a0d89af2179bb517e24caf1db2',
  );
  assert.equal(
    bytesToHex(inputDigest),
    '88a664e4f25fbd76baf5846221aa8f9d95beb0341f67d5458332e4f6809abcde',
  );
  // Rejects non-32-byte txDigest and wrong-width v3 Y.
  assert.throws(() => computeInputDigest(new Uint8Array(16), inputContainers[0]));
  assert.throws(() =>
    buildSwapTranscript(
      [{ amount: 8n, keysetId: ks, yHex: '02'.repeat(33), cHex: '02'.repeat(48) }],
      [{ amount: 8n, keysetId: ks, bBlindedHex: '02'.repeat(48) }],
    ),
  );
});
