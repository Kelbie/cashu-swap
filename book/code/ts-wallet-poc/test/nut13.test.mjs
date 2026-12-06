import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  KeyChain,
  MintClient,
  CounterStore,
  mnemonicToSeed,
  keysetIdToInt,
  deriveNut13V1,
  deriveNut13V2,
  deriveSecretAndR,
  deriveP2pkKey,
  restoreKeyset,
  blindMessage,
  signBlindedMessage,
  hashToCurve,
  pointMul,
  pointToCompressedHex,
  SECP_G,
  createDleq,
  deriveKeysetIdV2,
} from "../dist/index.js";

const OFFICIAL_MNEMONIC =
  "half depart obvious quality work element tank gorilla view sugar picture humble";

describe("NUT-13 official test vectors (tests/13-tests.md)", () => {
  const seed = mnemonicToSeed(OFFICIAL_MNEMONIC);

  it("matches V1 keyset_id_int and counter 0..4 secrets and blinding factors", () => {
    const keysetId = "009a1f293253e41e";
    assert.equal(keysetIdToInt(keysetId), 864559728);

    const expectedSecrets = [
      "485875df74771877439ac06339e284c3acfcd9be7abf3bc20b516faeadfe77ae",
      "8f2b39e8e594a4056eb1e6dbb4b0c38ef13b1b2c751f64f810ec04ee35b77270",
      "bc628c79accd2364fd31511216a0fab62afd4a18ff77a20deded7b858c9860c8",
      "59284fd1650ea9fa17db2b3acf59ecd0f2d52ec3261dd4152785813ff27a33bf",
      "576c23393a8b31cc8da6688d9c9a96394ec74b40fdaf1f693a6bb84284334ea0",
    ];
    const expectedRs = [
      "ad00d431add9c673e843d4c2bf9a778a5f402b985b8da2d5550bf39cda41d679",
      "967d5232515e10b81ff226ecf5a9e2e2aff92d66ebc3edf0987eb56357fd6248",
      "b20f47bb6ae083659f3aa986bfa0435c55c6d93f687d51a01f26862d9b9a4899",
      "fb5fca398eb0b1deb955a2988b5ac77d32956155f1c002a373535211a2dfdc29",
      "5f09bfbfe27c439a597719321e061e2e40aad4a36768bb2bcc3de547c9644bf9",
    ];

    for (let c = 0; c < 5; c++) {
      const out = deriveNut13V1(seed, keysetId, c);
      assert.equal(out.secret, expectedSecrets[c], `V1 secret_${c}`);
      assert.equal(out.rHex, expectedRs[c], `V1 r_${c}`);
      const viaDispatch = deriveSecretAndR(seed, keysetId, c);
      assert.equal(viaDispatch.secret, expectedSecrets[c]);
      assert.equal(viaDispatch.rHex, expectedRs[c]);
    }
  });

  it("matches V2 HMAC-SHA256 counter 0..4 secrets and blinding factors", () => {
    const keysetId =
      "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a";

    const expectedSecrets = [
      "db5561a07a6e6490f8dadeef5be4e92f7cebaecf2f245356b5b2a4ec40687298",
      "b70e7b10683da3bf1cdf0411206f8180c463faa16014663f39f2529b2fda922e",
      "78a7ac32ccecc6b83311c6081b89d84bb4128f5a0d0c5e1af081f301c7a513f5",
      "094a2b6c63bfa7970bc09cda0e1cfc9cd3d7c619b8e98fabcfc60aea9e4963e5",
      "5e89fc5d30d0bf307ddf0a3ac34aa7a8ee3702169dafa3d3fe1d0cae70ecd5ef",
    ];
    const expectedRs = [
      "6d26181a3695e32e9f88b80f039ba1ae2ab5a200ad4ce9dbc72c6d3769f2b035",
      "bde4354cee75545bea1a2eee035a34f2d524cee2bb01613823636e998386952e",
      "f40cc1218f085b395c8e1e5aaa25dccc851be3c6c7526a0f4e57108f12d6dac4",
      "099ed70fc2f7ac769bc20b2a75cb662e80779827b7cc358981318643030577d0",
      "5550337312d223ba62e3f75cfe2ab70477b046d98e3e71804eade3956c7b98cf",
    ];

    for (let c = 0; c < 5; c++) {
      const out = deriveNut13V2(seed, keysetId, c);
      assert.equal(out.secret, expectedSecrets[c], `V2 secret_${c}`);
      assert.equal(out.rHex, expectedRs[c], `V2 r_${c}`);
      const viaDispatch = deriveSecretAndR(seed, keysetId, c);
      assert.equal(viaDispatch.secret, expectedSecrets[c]);
      assert.equal(viaDispatch.rHex, expectedRs[c]);
    }
  });

  it("matches NUT-13 P2PK public key derivation vectors for counter 0..4", () => {
    const expectedPubs = [
      "021693d45f4fdf610ae641fedb0944fb460fbb8264f21c19d2626c3da755fcbbcb",
      "0395461ab678058c0ed6aa39f38dda490eaa163e9ad27070b23ec3d06b41e07535",
      "02a05e4e593a633e9b4405f01c9632c8afde24cb613017a1aee56fd76291ad26d1",
      "033addea25c3873b93d67d536c61c9d9c993f6efd8b9dfa657951b66b5001e51dd",
      "03c964bdf42fc82b6c574615746eeca37527a24f1fdfc1b34a732c53843b5744a5",
    ];
    for (let c = 0; c < 5; c++) {
      assert.equal(deriveP2pkKey(seed, c).pubkeyHex, expectedPubs[c]);
    }
  });
});

describe("CounterStore & NUT-09/NUT-13 restoreKeyset", () => {
  it("CounterStore reserves atomically and never rolls back on advanceTo", () => {
    const store = new CounterStore();
    assert.equal(store.peek("01abc"), 0);
    assert.deepEqual(store.reserve("01abc", 3), { start: 0, count: 3, next: 3 });
    assert.deepEqual(store.reserve("01ABC", 2), { start: 3, count: 2, next: 5 });
    // Lower value must not roll back the counter.
    assert.equal(store.advanceTo("01abc", 2), 5);
    assert.equal(store.advanceTo("01abc", 14), 14);
    assert.equal(store.peek("01abc"), 14);
  });

  it("recovers unspent proofs across counter gaps and excludes spent outputs while advancing counter", async () => {
    const seed = mnemonicToSeed(OFFICIAL_MNEMONIC);
    const privKeys = new Map([
      [1, 11n],
      [2, 22n],
      [4, 44n],
      [8, 88n],
    ]);
    const pubKeyHexMap = new Map();
    const keysObj = {};
    for (const [amt, sk] of privKeys) {
      const pubHex = pointToCompressedHex(pointMul(sk, SECP_G));
      pubKeyHexMap.set(amt, pubHex);
      keysObj[String(amt)] = pubHex;
    }
    const ksId = deriveKeysetIdV2(keysObj, "sat", 0);

    // Simulate a Mint DB with signatures at counters 0 (spent 4 sat), 5 (unspent 8 sat),
    // and 18 (spent 2 sat — beyond a gap of 12 counters, with batchSize=10).
    const mintDb = new Map();
    const spentYs = new Set();
    const issued = [
      { counter: 0, amount: 4, spent: true },
      { counter: 5, amount: 8, spent: false },
      { counter: 18, amount: 2, spent: true },
    ];
    for (const item of issued) {
      const derived = deriveSecretAndR(seed, ksId, item.counter);
      const bPt = blindMessage(new TextEncoder().encode(derived.secret), derived.r);
      const bHex = pointToCompressedHex(bPt);
      const sk = privKeys.get(item.amount);
      const { C_: cPt, dleq } = createDleq(bPt, sk);
      mintDb.set(bHex, {
        amount: item.amount,
        id: ksId,
        C_: pointToCompressedHex(cPt),
        dleq,
      });
      if (item.spent) {
        const yHex = pointToCompressedHex(hashToCurve(new TextEncoder().encode(derived.secret)));
        spentYs.add(yHex);
      }
    }

    const mockFetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === "/v1/keys" || path === `/v1/keys/${ksId}`) {
        return new Response(
          JSON.stringify({ keysets: [{ id: ksId, unit: "sat", active: true, keys: keysObj }] }),
          { status: 200 }
        );
      }
      if (path === "/v1/keysets") {
        return new Response(
          JSON.stringify({ keysets: [{ id: ksId, unit: "sat", active: true, input_fee_ppk: 0 }] }),
          { status: 200 }
        );
      }
      if (path === "/v1/restore") {
        const body = JSON.parse(init.body);
        const outputs = [];
        const signatures = [];
        for (const out of body.outputs) {
          const sig = mintDb.get(out.B_.toLowerCase());
          if (sig) {
            outputs.push(out);
            signatures.push(sig);
          }
        }
        return new Response(JSON.stringify({ outputs, signatures }), { status: 200 });
      }
      if (path === "/v1/checkstate") {
        const body = JSON.parse(init.body);
        const states = body.Ys.map((Y) => ({
          Y,
          state: spentYs.has(Y) ? "SPENT" : "UNSPENT",
          witness: null,
        }));
        return new Response(JSON.stringify({ states }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MintClient("https://mint.example", mockFetch);
    const keyChain = new KeyChain();
    await keyChain.sync(client);

    // Wipe wallet and restore from seed with batchSize=10, maxEmptyBatches=3.
    const result = await restoreKeyset(client, keyChain, seed, ksId, {
      batchSize: 10,
      maxEmptyBatches: 3,
    });

    assert.equal(result.unspent.length, 1);
    assert.equal(result.unspent[0].amount, 8);
    assert.equal(result.pending.length, 0);
    assert.equal(result.spentCount, 2);
    // Crucial: highestFound must be 18 (the spent counter), so nextCounter = 19!
    assert.equal(result.highestFound, 18);
    assert.equal(result.nextCounter, 19);
  });
});
