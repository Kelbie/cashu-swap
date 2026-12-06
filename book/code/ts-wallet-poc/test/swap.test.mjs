import assert from "node:assert/strict";
import test from "node:test";
import {
  KeyChain,
  MintClient,
  SECP_G,
  blindMessage,
  checkProofsStates,
  createDleq,
  decodeCbor,
  decodeTokenBinary,
  decodeTokenV4,
  deriveKeysetIdV2,
  encodeTokenBinary,
  encodeTokenV4,
  hashToCurve,
  pointFromCompressedHex,
  pointToCompressedHex,
  receiveToken,
  selectProofsForAmount,
  sendTokens,
  signBlindedMessage,
  unblindSignature,
} from "../dist/index.js";

const SINGLE_V4_VECTOR =
  "cashuBpGF0gaJhaUgArSaMTR9YJmFwgaNhYQFhc3hAOWE2ZGJiODQ3YmQyMzJiYTc2ZGIwZGYxOTcyMTZiMjlkM2I4Y2MxNDU1M2NkMjc4MjdmYzFjYzk0MmZlZGI0ZWFjWCEDhhhUP_trhpXfStS6vN6So0qWvc2X3O4NfM-Y1HISZ5JhZGlUaGFuayB5b3VhbXVodHRwOi8vbG9jYWxob3N0OjMzMzhhdWNzYXQ=";

const MULTI_V4_VECTOR =
  "cashuBo2F0gqJhaUgA_9SLj17PgGFwgaNhYQFhc3hAYWNjMTI0MzVlN2I4NDg0YzNjZjE4NTAxNDkyMThhZjkwZjcxNmE1MmJmNGE1ZWQzNDdlNDhlY2MxM2Y3NzM4OGFjWCECRFODGd5IXVW-07KaZCvuWHk3WrnnpiDhHki6SCQh88-iYWlIAK0mjE0fWCZhcIKjYWECYXN4QDEzMjNkM2Q0NzA3YTU4YWQyZTIzYWRhNGU5ZjFmNDlmNWE1YjRhYzdiNzA4ZWIwZDYxZjczOGY0ODMwN2U4ZWVhY1ghAjRWqhENhLSsdHrr2Cw7AFrKUL9Ffr1XN6RBT6w659lNo2FhAWFzeEA1NmJjYmNiYjdjYzY0MDZiM2ZhNWQ1N2QyMTc0ZjRlZmY4YjQ0MDJiMTc2OTI2ZDNhNTdkM2MzZGNiYjU5ZDU3YWNYIQJzEpxXGeWZN5qXSmJjY8MzxWyvwObQGr5G1YCCgHicY2FtdWh0dHA6Ly9sb2NhbGhvc3Q6MzMzOGF1Y3NhdA";

const CRAWB_HEX_VECTOR =
  "6372617742a4617481a261694800ad268c4d1f5826617081a3616101617378403961366462623834376264323332626137366462306466313937323136623239643362386363313435353363643237383237666331636339343266656462346561635821038618543ffb6b8695df4ad4babcde92a34a96bdcd97dcee0d7ccf98d4721267926164695468616e6b20796f75616d75687474703a2f2f6c6f63616c686f73743a33333338617563736174";

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

test("NUT-00 official TokenV4 cashuB and crawB test vectors", () => {
  const single = decodeTokenV4(SINGLE_V4_VECTOR);
  assert.equal(single.mint, "http://localhost:3338");
  assert.equal(single.unit, "sat");
  assert.equal(single.memo, "Thank you");
  assert.equal(single.proofs.length, 1);
  assert.equal(single.proofs[0].id, "00ad268c4d1f5826");
  assert.equal(single.proofs[0].amount, 1);
  assert.equal(
    single.proofs[0].secret,
    "9a6dbb847bd232ba76db0df197216b29d3b8cc14553cd27827fc1cc942fedb4e"
  );

  // URI-prefixed form works identically.
  const fromUri = decodeTokenV4("cashu:" + SINGLE_V4_VECTOR);
  assert.deepEqual(fromUri, single);

  // Round-trip encode/decode preserves every field.
  const reencoded = encodeTokenV4(single);
  assert.deepEqual(decodeTokenV4(reencoded), single);

  // Multi-keyset unpadded cashuB vector.
  const multi = decodeTokenV4(MULTI_V4_VECTOR);
  assert.equal(multi.proofs.length, 3);
  assert.equal(multi.proofs[0].id, "00ffd48b8f5ecf80");
  assert.equal(multi.proofs[1].id, "00ad268c4d1f5826");
  assert.equal(multi.proofs[1].amount, 2);

  // Raw binary crawB vector decodes identically to single-keyset cashuB.
  const raw = decodeTokenBinary(hexToBytes(CRAWB_HEX_VECTOR));
  assert.deepEqual(raw, single);
  assert.deepEqual(decodeTokenBinary(encodeTokenBinary(single)), single);
});

test("CBOR decoder accepts indefinite-length maps/arrays and preserves U+FEFF BOM", () => {
  // 0xbf (indefinite map) "a": 0x9f (indefinite array) 1, 2 0xff (break) 0xff (break)
  const indef = new Uint8Array([0xbf, 0x61, 0x61, 0x9f, 0x01, 0x02, 0xff, 0xff]);
  assert.deepEqual(decodeCbor(indef), { a: [1, 2] });

  // Leading U+FEFF (0xef 0xbb 0xbf) in a CBOR text string must not be stripped.
  const bomText = new Uint8Array([0x64, 0xef, 0xbb, 0xbf, 0x78]);
  assert.equal(decodeCbor(bomText), "\ufeffx");
});

test("Fee-aware coin selection crosses 1000-ppk boundary accurately", () => {
  const keys = {
    "1": "03a40f20667ed53513075dc51e715ff2046cad64eb68960632269ba7f0210e38bc",
    "2": "03fd4ce5a16b65576145949e6f99f445f8249fee17c606b688b504a849cdc452de",
    "4": "02648eccfa4c026960966276fa5a4cae46ce0fd432211a4f449bf84f13aa5f8303",
    "8": "02fdfd6796bfeac490cbee12f778f867f0a2c68f6508d17c649759ea0dc3547528",
  };
  const ksId = deriveKeysetIdV2(keys, "sat", 250, null);
  const chain = new KeyChain();
  chain["keysets"].set(ksId, {
    id: ksId,
    unit: "sat",
    active: true,
    input_fee_ppk: 250,
    final_expiry: null,
    keys,
  });

  // 4 proofs of [1, 1, 2, 4] = 8 sats, fee = ceil(1000/1000) = 1 -> nets 7 sats.
  // Adding 5th proof (8 sats) pushes fee to ceil(1250/1000) = 2 -> total 16 >= 8 + 2.
  const proofs = [1, 1, 2, 4, 8].map((amount, i) => ({
    amount,
    id: ksId,
    secret: `sec-${i}`,
    C: keys["1"],
  }));

  const sel7 = selectProofsForAmount(proofs, 7, chain);
  assert.equal(sel7.selected.length, 4);
  assert.equal(sel7.fee, 1);

  const sel8 = selectProofsForAmount(proofs, 8, chain);
  assert.equal(sel8.selected.length, 5);
  assert.equal(sel8.fee, 2);
});

test("End-to-end sendTokens -> cashuB -> receiveToken -> checkProofsStates (with DLEQ strip)", async () => {
  const privKeys = { "1": 101n, "2": 102n, "4": 104n, "8": 108n };
  const pubKeys = Object.fromEntries(
    Object.entries(privKeys).map(([amt, k]) => [
      amt,
      pointToCompressedHex(signBlindedMessage(SECP_G, k)),
    ])
  );
  const ksId = deriveKeysetIdV2(pubKeys, "sat", 100, null);
  const spentYs = new Set();
  const utf8 = new TextEncoder();

  const mockFetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/keysets") {
      return new Response(
        JSON.stringify({
          keysets: [{ id: ksId, unit: "sat", active: true, input_fee_ppk: 100 }],
        }),
        { status: 200 }
      );
    }
    if (path === `/v1/keys/${ksId}`) {
      return new Response(
        JSON.stringify({
          keysets: [{ id: ksId, unit: "sat", active: true, input_fee_ppk: 100, keys: pubKeys }],
        }),
        { status: 200 }
      );
    }
    if (path === "/v1/swap") {
      const body = JSON.parse(init.body);
      // Verify inputs stripped dleq before reaching the Mint.
      for (const inp of body.inputs) {
        assert.equal("dleq" in inp, false);
        const y = pointToCompressedHex(hashToCurve(utf8.encode(inp.secret)));
        if (spentYs.has(y)) {
          return new Response(JSON.stringify({ detail: "proofs already spent", code: 11001 }), {
            status: 400,
          });
        }
      }
      // Verify outputs are sorted ascending for privacy.
      for (let i = 1; i < body.outputs.length; i++) {
        assert.ok(body.outputs[i - 1].amount <= body.outputs[i].amount);
      }
      for (const inp of body.inputs) {
        spentYs.add(pointToCompressedHex(hashToCurve(utf8.encode(inp.secret))));
      }
      const signatures = body.outputs.map((out) => {
        const k = privKeys[String(out.amount)];
        const B_ = pointFromCompressedHex(out.B_);
        const { C_, dleq } = createDleq(B_, k);
        return {
          amount: out.amount,
          id: ksId,
          C_: pointToCompressedHex(C_),
          dleq,
        };
      });
      return new Response(JSON.stringify({ signatures }), { status: 200 });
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
  const chain = new KeyChain();
  await chain.sync(client);

  // Alice starts with one 8-sat proof.
  const r0 = 777n;
  const B0 = blindMessage(utf8.encode("alice-initial-8"), r0);
  const C0_ = signBlindedMessage(B0, privKeys["8"]);
  const C0 = unblindSignature(C0_, r0, pointFromCompressedHex(pubKeys["8"]));
  const aliceProofs = [
    { amount: 8, id: ksId, secret: "alice-initial-8", C: pointToCompressedHex(C0) },
  ];

  // Alice sends 5 sats (8 input - 1 fee = 7 net -> 5 send + 2 keep change).
  const { token, keep } = await sendTokens(client, chain, aliceProofs, 5, "sat", "coffee");
  assert.ok(token.startsWith("cashuB"));
  assert.equal(keep.reduce((s, p) => s + p.amount, 0), 2);

  // Receiving with a MintClient for a different Mint URL must fail before disclosing proofs.
  const wrongClient = new MintClient("https://other-mint.example", mockFetch);
  await assert.rejects(() => receiveToken(wrongClient, chain, token), /does not match MintClient/i);

  // Carol receives the cashuB token (5 sats in 2 proofs [1, 4] -> 1 sat fee -> 4 sats settled).
  const carolProofs = await receiveToken(client, chain, token);
  assert.equal(carolProofs.reduce((s, p) => s + p.amount, 0), 4);

  // Replaying the same token must fail with 11001.
  await assert.rejects(() => receiveToken(client, chain, token), /11001/);

  // NUT-07 checkstate confirms Alice's original proof is SPENT and Carol's fresh proof is UNSPENT.
  const states = await checkProofsStates(client, [aliceProofs[0], carolProofs[0]]);
  assert.equal(states[0].state, "SPENT");
  assert.equal(states[1].state, "UNSPENT");
});
