import assert from "node:assert/strict";
import test from "node:test";
import {
  KeyChain,
  MintClient,
  calculateInputFee,
  deriveKeysetIdV1,
  deriveKeysetIdV2,
  parseCompressedPubkeyHex,
  verifyKeysetId,
} from "../dist/index.js";

const FOUR_KEYS = {
  "1": "03a40f20667ed53513075dc51e715ff2046cad64eb68960632269ba7f0210e38bc",
  "2": "03fd4ce5a16b65576145949e6f99f445f8249fee17c606b688b504a849cdc452de",
  "4": "02648eccfa4c026960966276fa5a4cae46ce0fd432211a4f449bf84f13aa5f8303",
  "8": "02fdfd6796bfeac490cbee12f778f867f0a2c68f6508d17c649759ea0dc3547528",
};

test("NUT-02 official V1 and V2 keyset ID vectors", () => {
  assert.equal(deriveKeysetIdV1(FOUR_KEYS), "00456a94ab4e1c46");

  const expectedV2 = "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a";
  assert.equal(deriveKeysetIdV2(FOUR_KEYS, "sat", 100, 2059210353), expectedV2);
  assert.equal(deriveKeysetIdV2(FOUR_KEYS, "SAT", 100, 2059210353), expectedV2);
  assert.equal(
    deriveKeysetIdV2(FOUR_KEYS, "sat", 0, 0),
    deriveKeysetIdV2(FOUR_KEYS, "sat", 0, null)
  );
  assert.equal(
    verifyKeysetId({
      id: expectedV2,
      unit: "sat",
      active: true,
      input_fee_ppk: 100,
      final_expiry: 2059210353,
      keys: FOUR_KEYS,
    }),
    true
  );
});

test("NUT-01 rejects truncated, uncompressed, and off-curve pubkeys and handles 2^63", () => {
  // Truncated key (63 hex chars)
  assert.throws(() =>
    parseCompressedPubkeyHex("03a40f20667ed53513075dc51e715ff2046cad64eb68960632269ba7f0210e3")
  );
  // Uncompressed 65-byte key
  assert.throws(() => parseCompressedPubkeyHex("04" + "11".repeat(64)));
  // Out-of-range x >= p
  assert.throws(() => parseCompressedPubkeyHex("02" + "ff".repeat(32)));
  // In-range x = 5 (< p) with no y on secp256k1 (5^3 + 7 = 132 is a non-residue mod p)
  assert.throws(() =>
    parseCompressedPubkeyHex("020000000000000000000000000000000000000000000000000000000000000005")
  );

  // Numeric BigInt sorting puts "2" before "16" before "9223372036854775808" (2^63),
  // unlike lexicographical sorting where "16" < "2" < "9223372036854775808".
  const largeUnordered = {
    "9223372036854775808": FOUR_KEYS["8"],
    "2": FOUR_KEYS["2"],
    "16": FOUR_KEYS["4"],
  };
  const largeOrdered = {
    "2": FOUR_KEYS["2"],
    "16": FOUR_KEYS["4"],
    "9223372036854775808": FOUR_KEYS["8"],
  };
  const derivedLarge = deriveKeysetIdV2(largeUnordered, "sat", 0, null);
  assert.equal(derivedLarge, deriveKeysetIdV2(largeOrdered, "sat", 0, null));
  assert.equal(
    derivedLarge,
    "01fe91e4b92c83c5d1931d1cdb4e16b99f8ad5ebeec0af9dae13be3bc251645b1f"
  );
});

test("NUT-02 exact integer input fee rounding and safe-integer guard", () => {
  const fees = new Map([
    ["free", 0],
    ["k100", 100],
    ["k200", 200],
    ["k250", 250],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
  ]);
  assert.equal(calculateInputFee([], fees), 0);
  assert.equal(calculateInputFee(["free", "free"], fees), 0);
  assert.equal(calculateInputFee(["k100", "k100", "k100"], fees), 1);
  assert.equal(calculateInputFee(["k200", "k200", "k200", "k200", "k200"], fees), 1);
  assert.equal(calculateInputFee(["k200", "k200", "k200", "k200", "k200", "k200"], fees), 2);
  assert.equal(calculateInputFee(["k100", "k100", "k250"], fees), 1);
  assert.throws(() => calculateInputFee(["missing"], fees));
  assert.throws(() => calculateInputFee(["unsafe"], fees));
});

test("KeyChain syncs, verifies IDs, rejects V2 metadata tampering on re-poll, and resolves short IDs", async () => {
  const v2Id = "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a";
  let advertisedFee = 100;

  const mockFetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/v1/keysets") {
      return new Response(
        JSON.stringify({
          keysets: [
            {
              id: v2Id,
              unit: "sat",
              active: true,
              input_fee_ppk: advertisedFee,
              final_expiry: 2059210353,
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (path === `/v1/keys/${v2Id}`) {
      return new Response(
        JSON.stringify({
          keysets: [
            {
              id: v2Id,
              unit: "sat",
              active: true,
              input_fee_ppk: advertisedFee,
              final_expiry: 2059210353,
              keys: FOUR_KEYS,
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };

  const client = new MintClient("https://mint.example", mockFetch);
  const chain = new KeyChain();
  await chain.sync(client);

  const resolved = chain.resolveKeyset(v2Id.slice(0, 16));
  assert.equal(resolved.id, v2Id);
  assert.equal(chain.getActiveKeyset("sat", 1700000000).id, v2Id);
  assert.equal(chain.feeForProofIds([v2Id.slice(0, 16), v2Id, v2Id]), 1);

  // If the Mint silently alters input_fee_ppk on a cached V2 keyset, sync() must reject it.
  advertisedFee = 500;
  await assert.rejects(() => chain.sync(client), /metadata mismatch/i);
});

test("KeyChain rejects duplicate/mixed-case IDs, rolls back failed syncs, and rejects ambiguous short IDs", async () => {
  const v2Id = "015ba18a8adcd02e715a58358eb618da4a4b3791151a4bee5e968bb88406ccf76a";
  const dupFetch = async () =>
    new Response(
      JSON.stringify({
        keysets: [
          { id: v2Id, unit: "sat", active: true, input_fee_ppk: 100, final_expiry: 2059210353 },
          {
            id: v2Id.toUpperCase(),
            unit: "sat",
            active: true,
            input_fee_ppk: 200,
            final_expiry: 2059210353,
          },
        ],
      }),
      { status: 200 }
    );
  const dupChain = new KeyChain();
  await assert.rejects(
    () => dupChain.sync(new MintClient("https://mint.example", dupFetch)),
    /Duplicate keyset ID/i
  );

  // Atomic rollback: if row 1 updates active=false and row 2 fails verification, row 1 stays active=true.
  let stage = 0;
  const badId = "01" + "00".repeat(32);
  const atomicFetch = async (url) => {
    const path = new URL(url).pathname;
    if (path === "/v1/keysets") {
      if (stage === 0) {
        return new Response(
          JSON.stringify({
            keysets: [
              { id: v2Id, unit: "sat", active: true, input_fee_ppk: 100, final_expiry: 2059210353 },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          keysets: [
            { id: v2Id, unit: "sat", active: false, input_fee_ppk: 100, final_expiry: 2059210353 },
            { id: badId, unit: "sat", active: true, input_fee_ppk: 0 },
          ],
        }),
        { status: 200 }
      );
    }
    if (path === `/v1/keys/${v2Id}`) {
      return new Response(
        JSON.stringify({
          keysets: [
            {
              id: v2Id,
              unit: "sat",
              active: true,
              input_fee_ppk: 100,
              final_expiry: 2059210353,
              keys: FOUR_KEYS,
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (path === `/v1/keys/${badId}`) {
      return new Response(
        JSON.stringify({
          keysets: [{ id: badId, unit: "sat", active: true, input_fee_ppk: 0, keys: FOUR_KEYS }],
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
  const atomicChain = new KeyChain();
  const atomicClient = new MintClient("https://mint.example", atomicFetch);
  await atomicChain.sync(atomicClient);
  stage = 1;
  await assert.rejects(() => atomicChain.sync(atomicClient), /verification failed/i);
  assert.equal(atomicChain.resolveKeyset(v2Id).active, true);

  // Ambiguous 16-char short ID resolution must fail.
  const ambigChain = new KeyChain();
  const internalMap = ambigChain["keysets"];
  internalMap.set("01aaaaaaaaaaaaaaaa" + "11".repeat(24), {
    id: "01aaaaaaaaaaaaaaaa" + "11".repeat(24),
    unit: "sat",
    active: true,
    keys: FOUR_KEYS,
  });
  internalMap.set("01aaaaaaaaaaaaaaaa" + "22".repeat(24), {
    id: "01aaaaaaaaaaaaaaaa" + "22".repeat(24),
    unit: "sat",
    active: true,
    keys: FOUR_KEYS,
  });
  assert.throws(() => ambigChain.resolveKeyset("01aaaaaaaaaaaaaa"), /Ambiguous short keyset ID/i);
});
