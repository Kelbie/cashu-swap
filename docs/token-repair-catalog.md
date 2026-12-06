# Cashu token cleaner & repairer: bug catalog from primary sources

I read the current checkouts and did not edit anything in the five repos. The only file I wrote was a temp copy of one old cashu-ts source file, which I deleted. Versions read: cashu-ts `main@fba62bd0` (the v5 line) plus the `v4.14.1` tag, coco `58abfae8`, nuts `8f83a97`, cdk `cb968cd74`, and mastering-cashu `6876a6e`. I also checked two repos you didn't list, because they hold the only evidence for some items: **nutshell** and **cashu.me**. cashu.me is the only place the peanut/emoji encoding exists.

**The cleaner pins `@cashu/cashu-ts@4.14.1`** (`Kelbie/kelbie.dev:experiments/debug-cashu/package.json`). That version already has most of the decode hardening listed below. It also has `normalizeMintUrl`, `getDecodedTokenBinary`, `verifyProofs`, `checkProofsStates` and `getTokenMetadata().proofAmounts`. It does **not** export `findCashuPayload` (v5 only). The base64 and CBOR helpers aren't exported in either version, so the raw repairs need your own tolerant CBOR decoder. In both versions, `getDecodedToken(token, keysetIds)` **requires** the keyset ID list.

**Repairability labels**
- **OFFLINE**: a deterministic fix that needs nothing from the mint.
- **KEYSETS**: needs a read-only `GET /v1/keysets` or `/v1/keys` call (NUT-01/02). This is not a NUT-07 check.
- **NUT-07**: can be filtered with `POST /v1/checkstate`.
- **DEAD**: can't be fixed. Warn the user and explain why.

**Rules for every repair**
1. Never change the bytes of `secret`. That includes Unicode NFC normalisation, trimming and BOM stripping. `Y = hash_to_curve(utf8(secret))`, so any change makes the proof unspendable (mastering-cashu `Kelbie/mastering-cashu:ch06_tokens_and_swaps.adoc:97`).
2. Only change the representation of `C`, `id` and `amount`, never their value.
3. Accept a repair only if the result decodes cleanly through cashu-ts **and** re-encodes the same way.
4. **NUT-07 `UNSPENT` does not mean the proof is real.** The mint reports UNSPENT for any `Y` it has "no record of" (`cashubtc/nuts:07.md:17`), including a forged `C` or a made-up secret. Only a DLEQ check (NUT-12) or an actual swap proves a proof is genuine.
5. Never drop a proof silently. Report every removal with its amount. cashu-ts refuses to dedupe silently for exactly this reason (commit `dd34ef98`).

---

## 1. Encoding & wrapper bugs

**E1 · URI scheme prefixes (`cashu:`, `cashu://`, `web+cashu://`) — OFFLINE**
- **Evidence:**
  - cashu-ts `removePrefix` strips one scheme, then `cashu` (`cashubtc/cashu-ts:src/utils/core.ts:1139`).
  - coco strips recursively, so it also handles `cashu:cashu:` (`cashubtc/coco:packages/core/tokens/TokenDecoding.ts`).
  - **CDK `Token::from_str` strips nothing** (`cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:222`). Its `token_from_text` returns the text from the first `cashu`, so `cashu:cashuB…` keeps the scheme and fails to parse (`cashubtc/cdk:crates/cdk/src/wallet/util.rs:297`).
  - nutshell's `deserialize_token_from_string` requires the string to start with `cashuA`/`cashuB` (`cashubtc/nutshell:cashu/wallet/helpers.py:105`).
  - The URI form is defined in NUT-00 `cashubtc/nuts:00.md:151`.
- **Repair:** `while (/^(web\+cashu:\/\/|cashu:\/\/|cashu:)/i.test(s)) s = s.replace(re,'')`. Always emit the token **without** a scheme, because CDK and nutshell can't read one.

**E2 · Token inside a URL, query string, `#token=` or chat prose — OFFLINE**
- **Evidence:**
  - cashu-ts v5 `findCashuPayload` (commit `d0944995`, `cashubtc/cashu-ts:src/utils/core.ts:563`).
  - cashu.me uses `#token=cashu…` links (`src/stores/receiveTokensStore.ts:167`).
  - The `findCashuPayload` regex is `cashu[AB][A-Za-z0-9=_-]` and deliberately stops at `+` and `/`.
- **Pitfall:** that regex **cuts a standard-base64 token short at its first `+` or `/`**, so you can't feed it raw input before E5. It also doesn't exist in 4.14.1.
- **Repair:**
  1. Run `decodeURIComponent` in a try/catch, repeating while `%[0-9A-F]{2}` remains, so `%3D` becomes `=`.
  2. Extract candidates with your own regex `/cashu[AB][A-Za-z0-9+/=_-]+/gi`.
  3. Validate each candidate by fully decoding it.
  4. **Loop over every match**, because a paste can hold several tokens. cashu-ts only returns the first.
  5. Classify `creqA` / `creqb1` matches as payment requests, not tokens.

**E3 · Peanut / emoji variation-selector encoding — OFFLINE (DEAD if the variation selectors were stripped)**
- **Evidence:** cashu.me commit `b2d45426`.
  - Encode (`cashubtc/cashu.me:src/components/DisplayTokenComponent.vue:517`): `"🥜"`, then each char code `b` in 0–15 becomes `U+FE00+b`, and 16–255 becomes `U+E0100+(b-16)`. Other characters are dropped.
  - Decode (`cashubtc/cashu.me:src/components/ReceiveTokenDialog.vue:591`): skips characters until the first variation selector, then stops at the next non-selector character.
  - None of cashu-ts, coco, cdk or nutshell support this format.
- **Detect:** `/[\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}]/u`.
- **Repair:**
  1. Iterate with `Array.from` so you walk code points, not UTF-16 halves.
  2. Map each selector back to its byte and collect them.
  3. **Collect every run of selectors, not just the first.** cashu.me's decoder truncates at the first gap, so a message split by an app loses the tail.
  4. **Inferred risk (not observed in any repo):** a keyboard may add `U+FE0F` after the emoji, which decodes as byte `0x0F`. Strip leading and trailing C0 control characters.
  5. The result must match `^cashu[AB]`. If there's no selector data after the 🥜, the app stripped it and the token is DEAD.

**E4 · Whitespace, newlines and invisible characters — OFFLINE**
- **Evidence:**
  - cashu-ts `normalizeEncodedInput` only removes interior `[\t\n\f\r ]`. `trim()` handles Unicode whitespace at the ends only (`cashubtc/cashu-ts:src/utils/base64.ts:16`; test `base64.test.ts:178` covers NBSP, BOM and U+3000 at the ends).
  - **Interior** zero-width characters (U+200B–200D, U+2060, U+FEFF), NBSP, soft hyphen U+00AD and bidi controls (U+202A–202E, U+2066–2069) are not removed, so the base64 decode fails.
  - CDK `from_str` doesn't trim at all.
  - nutshell's `urlsafe_b64decode` raises an error on any non-ASCII string, while silently dropping ASCII junk.
  - NUT-00 `cashubtc/nuts:00.md:175` says the token is "cleared of any whitespace".
- **Repair:** after E3 (so the selectors are decoded first), split off the prefix and strip every payload character outside `[A-Za-z0-9+/=_-]`.

**E5 · Standard base64 (`+`, `/`) instead of base64url (`-`, `_`), or a mix — OFFLINE**
- **Evidence:**
  - NUT-00 mandates base64url (`cashubtc/nuts:00.md:169`, `cashubtc/nuts:00.md:243`).
  - cashu-ts token decoding has been strict base64url since `ee7966d2` (2026-09-02: "token decoding stays strict"), and the same is true in 4.14.1.
  - CDK decodes with the strict `URL_SAFE` alphabet (`cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:231`).
  - nutshell is lenient, because Python's `urlsafe_b64decode` also accepts `+` and `/` (`cashubtc/nutshell:cashu/core/base.py:1314`). So a nutshell user can "successfully" receive a token that CDK and cashu-ts reject.
  - cashu-ts and CDK both reject mixed-alphabet strings (`base64.test.ts:226`).
- **Repair:** `payload.replace(/\+/g,'-').replace(/\//g,'_')`. This is lossless because the two alphabets map one-to-one (62 and 63), even when they're mixed.

**E6 · Padding — OFFLINE**
- **Evidence:**
  - NUT-00 says padding is optional and decoders must accept both forms (`00.md:169,243`; `cashubtc/nuts:tests/00-tests.md:108`).
  - cashu-ts strips one or two trailing `=` but **rejects `===` and any `=` in the middle** (`base64.test.ts:163-185`).
  - CDK **emits padded** tokens (`URL_SAFE.encode`, `cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:399` and `:512`). nutshell and cashu-ts emit unpadded tokens.
- **Repair:** `replace(/=+$/,'')`. An `=` in the middle usually means two tokens were glued together, so split at the `=` and retry each half. Never just delete it.

**E7 · Prefix case and prefix typos — OFFLINE for the prefix only; DEAD if the payload's case changed**
- **Evidence:**
  - cashu-ts only accepts version `A` or `B` (`handleTokens`, `cashubtc/cashu-ts:src/utils/core.ts:639`), and its scanner deliberately ignores an uppercased prefix (test `core.test.ts:540`).
  - cashu-ts notes that QR alphanumeric mode uppercases text (comment at `core.ts:557`). That's harmless for bech32 `creqb1` but destroys base64.
  - NUT test vectors treat `casshuA` and a missing prefix as invalid (`tests/00-tests.md:92-99`).
- **Repair:**
  1. `s.replace(/^cashu\s*([ab])/i, (_, v) => 'cashu' + v.toUpperCase())`.
  2. If there's no prefix, sniff the body:
     - `eyJ0b2tlbiI6` is `{"token":`, so prepend `cashuA`.
     - A body whose base64 decode is a CBOR map with `m` and `t` keys (`0xa3`/`0xa4`, usually starting `o…` or `p…`) gets `cashuB`.
  3. If the payload has **no lowercase letters**, it was uppercased and is DEAD.

**E8 · Trailing garbage, quotes, markdown and truncation — OFFLINE, but DEAD if truncated**
- **Evidence:**
  - cashu-ts: "CBOR data has trailing bytes" (`cashubtc/cashu-ts:src/utils/cbor.ts:315`, commit `59d36b1d`) and "Unexpected end of data".
  - cashu-ts tests cover a token "in prose, excluding trailing punctuation" (`core.test.ts:456`).
- **Repair:** strip `` ` " ' < > ( ) [ ] . , ; ! ? … `` around the token (E4 already handles this).
  - If the CBOR decodes as one complete valid item followed by extra bytes, keep the first item and warn.
  - "Unexpected end of data", or a JSON parse failure at the end, means the token was **truncated**, for example by a "cashuBo2F…" chat preview. That's DEAD; ask the user for the full token.

**E9 · CBOR shape: indefinite length, tags, duplicate keys, `__proto__` — OFFLINE, except duplicate keys are DEAD**
- **Evidence:**
  - cashu-ts rejects indefinite-length containers and major-type-6 tags (`cashubtc/cashu-ts:src/utils/cbor.ts:23`).
  - CDK (ciborium) and nutshell (cbor2) accept them (mastering-cashu `Kelbie/mastering-cashu:ch06_tokens_and_swaps.adoc:104`; `Kelbie/mastering-cashu:appc_upstream_findings.adoc:295`).
  - cashu-ts rejects duplicate map keys (`cbor.ts:506`).
  - Prototype-key hardening is commit `3798e448`.
  - cashu-ts caps nesting depth at 64 (`cbor.ts:325`).
- **Repair:** decode with a tolerant decoder (for example `cbor-x`, or a hand-rolled one; cashu-ts's own decoder isn't exported).
  - Unwrap tags and convert integral floats to integers.
  - Re-emit definite-length, untagged CBOR by building a `Token` and calling `getEncodedToken`.
  - **Duplicate keys are DEAD (warn).** The token is ambiguous, and it could be a phishing attempt such as two `mint` keys (cashu-ts test `base64.test.ts:209`).
  - Always build objects with `Object.create(null)`.

**E10 · Raw binary `crawB` (NFC) — OFFLINE**
- **Evidence:**
  - NUT-00 `cashubtc/nuts:00.md:350`.
  - cashu-ts `getDecodedTokenBinary(bytes, keysetIds?)` (commit `168a22ca` fixed short-ID resolution here).
  - nutshell can't read `crawB` (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:457`).
- **Repair:** detect the bytes `63 72 61 77 42` ("crawB"), decode, and re-emit as `cashuB`.

**E11 · UTF-8 problems — DEAD, except a leading BOM is OK**
- **Evidence:**
  - cashu-ts rejects malformed UTF-8 (`base64.test.ts:189`).
  - A leading BOM on the v3 JSON is accepted (`:200`).
  - A secret with a lone surrogate can't be encoded (commit `64883e2a`).
- **Repair:** none. Report it.

---

## 2. V3 (`cashuA`) vs V4 (`cashuB`) structure and URL bugs

**T1 · Trailing slash on the mint URL — OFFLINE**
- **Evidence:**
  - NUT-00 requires stripping it for V3 (lowercase "must", `cashubtc/nuts:00.md:195`) and V4 (**MUST**, `cashubtc/nuts:00.md:281`).
  - **cashu-ts `getEncodedToken` writes `m: token.mint` as given** (`cashubtc/cashu-ts:src/utils/core.ts:330`; `Kelbie/mastering-cashu:appc_upstream_findings.adoc:285`), so any wallet that passes an unnormalised URL emits non-canonical tokens.
- **Repair:** `token.mint = normalizeMintUrl(token.mint)` before encoding.

**T2 · Unnormalised mint URL: host case, default port, dot segments, scheme — OFFLINE for normalisation; KEYSETS for identity**
- **Evidence:**
  - cashu-ts `normalizeMintUrl` lowercases the host, drops the default port, strips trailing slashes, and **throws** on a query, fragment, credentials or percent-encoding (`cashubtc/cashu-ts:src/utils/core.ts:904`).
  - coco does the same but **keeps the path's case** (`https://mint.minibits.cash/Bitcoin`; `cashubtc/coco:packages/core/test/unit/normalizeMintUrl.test.ts`).
  - **CDK keeps explicit default ports and path spellings, because they're used as wallet DB keys** (commit `eb7b761f8`). So `https://m.com:443` and `https://m.com` can be *different mints* in a CDK wallet.
  - nutshell's WebSocket code drops path prefixes (UPSTREAM_AUDIT §2.4).
- **Repair:** canonicalise with `normalizeMintUrl`.
  - **Never lowercase the path.**
  - Never switch `http` and `https` blindly. If there's no scheme, or the URL fails, probe `GET {candidate}/v1/info` and `/v1/keysets` and pick the candidate whose keysets contain the token's keyset IDs (KEYSETS).
  - If the URL has a query, fragment or credentials and probing doesn't settle it, it's DEAD; warn the user.

**T3 · Multi-mint V3 token — OFFLINE (split)**
- **Evidence:**
  - cashu-ts throws `Multi entry token are not supported` (`core.ts:652`, same in 4.14.1).
  - CDK's `TryFrom<TokenV3> for TokenV4` requires exactly one mint (`cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:550`).
  - nutshell keeps multi-mint tokens as V3 (`helpers.py:109`).
- **Repair:** parse the V3 JSON yourself with `JSONInt.parse` in strict mode, then emit one `cashuB` per mint entry.

**T4 · Duplicate mint entries in V3 (the same mint after normalisation) — OFFLINE**
- **Repair:** group `token[]` entries by `normalizeMintUrl(mint)`, concatenate their proofs, then run P1 (duplicate proofs) and emit a single V4 token.

**T5 · Missing or defaulted `unit` — KEYSETS (OFFLINE fallback is `sat`)**
- **Evidence:**
  - `unit` is optional in V3 (`00.md:190`).
  - cashu-ts defaults to `'sat'` (`cashubtc/cashu-ts:src/utils/core.ts:660`).
  - **coco ignores the default and resolves the unit from the proofs' keysets**, throwing if a token mixes units (`resolveTokenUnit`, `isLegacyTokenWithoutUnit` in `cashubtc/coco:packages/core/tokens/TokenDecoding.ts`).
  - **CDK fails V3→V4 conversion with `UnsupportedUnit`** when the unit is missing (`cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:576`).
- **Repair:** `unit = keysetsById[proof.id].unit` (they must all agree). If the keysets can't be fetched, use `'sat'` and flag the result as unverified.

**T6 · Unit case and alphabet — OFFLINE**
- **Evidence:** cashu-ts commit `f02c4bf5`: the unit alphabet is `[a-z0-9_-]`, and the V2 keyset-ID preimage lowercases the unit, so `SAT` still derives.
- **Repair:** lowercase the unit. A unit outside that alphabet is DEAD.

**T7 · Memo that is `null`, empty, non-string or contains control characters — OFFLINE**
- **Evidence:**
  - cashu-ts treats a falsy `d` or `memo` as absent, and throws on a non-string memo (`templateText`, commit `9a6bd03d`).
  - CDK and nutshell write `d: null` (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:233`; UPSTREAM_AUDIT §2.4).
  - CDK escapes bidi and terminal controls before display (commit `c4aed1e59`).
- **Repair:** omit the memo if it's null or empty, `String()` a scalar, and drop an object. Strip C0/C1, ANSI and bidi characters *for display*, and keep the original text in the report.

**T8 · Keyset ID forms — mostly KEYSETS, some OFFLINE, legacy is DEAD for V4**

| Form | Evidence | Action |
|---|---|---|
| Uppercase hex | `isValidHex` is case-insensitive; short IDs are lowercased for comparison (`core.ts:1038`) | OFFLINE: lowercase it |
| `00` + 14 hex (8-byte full NUT-02 "V1" ID; cashu-ts calls it "v0") | `cashubtc/nuts:02.md:99`; `core.ts:1050` | Pass it through |
| `01`/`02` + 16 hex (short `s_id`) | `cashubtc/nuts:00.md:291` | KEYSETS: prefix-match within **this mint's** keysets only (UPSTREAM_AUDIT §2.1). No match means DEAD or a wrong mint URL (go back to T2). More than one match means DEAD (CDK `53fc9e923`, cashu-ts `Short keyset ID … is ambiguous`) |
| 66-hex full ID | `core.ts:1056` | Pass it through. You may shorten it to 8 bytes on encode (cashu-ts does this automatically) |
| Odd-length or other-length hex | cashu-ts `5f14fd41`: treated as legacy; `Malformed keyset ID (unexpected length)` | DEAD |
| Legacy base64 IDs (`+//wAAAAAAAA`, MiniBits style) | `getEncodedToken` throws "Swap them at the mint first" (`core.ts:251`) | **Cannot be written into V4.** Keep it as V3 output, or the token is DEAD if the mint no longer honours that keyset |
| `02…` (BLS "v3 keyset", unrelated to V3 *tokens*) | cashu-ts v5 supports it (`isBlsKeyset`); **coco rejects it** ("BLS v3 keysets are not supported") | Flag it as not interoperable |

**T9 · `proofs` missing or wrapped in another shape — OFFLINE, or KEYSETS when the mint must be inferred**
- **Evidence:**
  - cashu-ts throws on an empty `token[]`, a missing `proofs`, or the wrong root shape (`core.test.ts:2148,2230-2244`).
  - `receive()` also accepts a bare `ProofLike[]`.
  - NutZap tags carry one proof JSON per tag (`deserializeProofs`, which since `cc577d41` throws `CTSError`).
  - A NUT-18 payload `{id,memo,mint,unit,proofs}` may have a `null` id or memo (`20d7e89d`) or quoted amounts (`8d6011f9`).
- **Repair:** recognise these shapes:
  - `{token:[…]}`
  - `{mint, proofs, unit?, memo?}` (a NUT-18 payload, or a v4-in-JSON object)
  - `{proofs:[…]}`
  - `[…proofs]`

  Rebuild a `Token` from whichever one matches. If the mint is missing, ask the user or probe their known mints for the keyset IDs (KEYSETS). It can't be inferred offline.

**T10 · V4 map-key interop drift — OFFLINE (needs raw CBOR access)**

| Quirk | Evidence | Repair |
|---|---|---|
| CDK wrote the witness under `"witness"` instead of `"w"` before 2026-11-19 | CDK commit `7629b2bab`. Other wallets *ignored* the key, so the witness was silently lost | In the raw proof map, if there's `witness` and no `w`, set `w = witness` |
| CDK wrote `pe` as 66-char **hex text** instead of a 33-byte bstr before 2026-10-15 | CDK `17e0553d3`, `5bb4af0e6`, `96535ad65`. **cashu-ts `templateHex` throws on text, so the whole token is rejected** | If `typeof pe === 'string' && /^[0-9a-f]{66}$/i`, set `pe = hexToBytes(pe)` |
| `d` means the memo at the top level but a DLEQ map inside proofs | `Kelbie/mastering-cashu:ch06_tokens_and_swaps.adoc:102` | Keep separate code paths (relevant to the tolerant decoder) |
| Proof `d: null` (CDK) | `Kelbie/mastering-cashu:appc_upstream_findings.adoc:233` | Delete it |
| Unknown keys and any key order | `cashubtc/nuts:00.md:287`: receivers MUST ignore unknown keys and accept any order | Ignore them. **Never compare tokens byte-for-byte**; compare by the set of proof secrets |
| One keyset split across several `t[]` groups | Decoders iterate the groups; the encoder regroups (`toV4CborTemplate`) | Re-encoding fixes it |

**T11 · Duplicate JSON keys in V3 — DEAD (warn)**
- **Evidence:** cashu-ts parses strictly with `JSONInt.parse(...,{strict:true})` (`cashubtc/cashu-ts:src/utils/base64.ts:88`).
- Don't pick a winner. Show the user both values.

---

## 3. Proof-level and cryptographic bugs

**P1 · Duplicate secrets — OFFLINE for exact copies; KEYSETS or DEAD when copies conflict**
- **Evidence:**
  - cashu-ts `assertNoDuplicateProofs` **throws rather than dedupes** (`dd34ef98`, `308d441b`).
  - CDK `TokenV3::value` returns `DuplicateProofs` (`cashubtc/cdk:crates/cashu/src/nuts/nut00/token.rs:326`), and its receive rejects "repeated identifiers with different amounts" (`ebb494617`).
  - The mint returns error `11007`.
- **Repair:** group proofs by `secret`.
  - If `id`, `amount` and `C` are all identical, keep one copy and report the reduced total.
  - If they conflict, keep the one whose DLEQ verifies, or whose signature verifies against the mint keys. If none or more than one verifies, it's DEAD.

**P2 · Bad amounts — OFFLINE for representation; KEYSETS for validity**
- **Evidence:**
  - Quoted amounts like `"8"` are accepted, but `"02"` and `"1e3"` are rejected (`8d6011f9`).
  - Amounts above 2^53 need `JSONInt`; plain `JSON.parse` loses precision (`88bffc01`).
  - Zero is rejected (coco `isValidToken`; cashu-ts receive throws "Token contains no proofs" when the total is 0).
  - `Amount.from` rejects negative values.
  - **The rule is "the amount is a key in this keyset", not "a power of two"**: `verifyProofs` reports `Undefined key for amount N in keyset X` even when there's no DLEQ (`core.test.ts:1273`).
- **Repair:**
  - Integral floats become integers.
  - Canonical decimal strings become numbers.
  - Zero, negative, fractional or non-canonical amounts make that proof DEAD (drop it and report).
  - An amount that isn't in `keys[amount]` is DEAD (KEYSETS).

**P3 · Incomplete DLEQ (`{e,s}` without `r`) — OFFLINE (strip and report)**
- **Evidence:**
  - NUT-12 says the sender MUST include `r` (`cashubtc/nuts:12.md:87`).
  - cashu-ts drops an incomplete DLEQ on decode (`01948ce8`, `isCompleteDleq` `cashubtc/cashu-ts:src/utils/core.ts:401`) and **refuses to encode one** ("Missing blinding factor", `core.ts:311`).
  - DLEQ fields that aren't strings are dropped (`core.test.ts:990`).
  - The silent drop can hide tampering (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:265`).
- **Repair:** strip the DLEQ and **say so in the report**, because offline verification is lost for that proof.

**P4 · Complete but invalid DLEQ — KEYSETS to detect; DEAD or swap-only**
- **Evidence:**
  - NUT-12: if a DLEQ is present, wallets MUST verify it (`cashubtc/nuts:12.md:150`).
  - cashu-ts runs `verifyReceivedProofs` during `prepareSwapToReceive` (`Wallet.ts:1559`).
  - nutshell stops checking DLEQs after the first proof that lacks one (UPSTREAM_AUDIT §2.4), so a nutshell-produced "valid" token isn't evidence of anything.
- **Repair:** **don't strip it automatically**; stripping would bypass the check NUT-12 requires. Mark the proof as suspicious. Offer "strip the DLEQ and try a swap" only as an explicit user action.

**P5 · Invalid `C` — OFFLINE for representation; DEAD otherwise**
- **Repair:**
  - Lowercase the hex.
  - A 65-byte `04…` point may be compressed losslessly (`02`/`03` from the parity of y). This is **inferred**: no repo shows it happening in the wild.
  - Wrong length, bad prefix, or a point not on the curve (`secp256k1.Point.fromHex` throws) makes the proof DEAD.
  - BLS `02…` keysets use G1 points, so dispatch on `isBlsKeyset(id)`.

**P6 · Witness bugs — OFFLINE**

| Bug | Evidence | Repair |
|---|---|---|
| An object instead of a JSON string | NUT-00 says it's a string; cashu-ts accepts a parsed object in V3 (`readCashuAWitness`) | `JSON.stringify` it |
| **Double-stringified** (`"{\"signatures\"…"` nested) | cashu-ts `356efa0b`: decoding then re-encoding nested it (before 2026-09-17), and the mint then refused the spend | While `JSON.parse(w)` returns a string, set `w` to that string |
| Empty string | Treated as absent (`core.test.ts:977`) | Delete it |
| A v3 (BLS) *transaction* witness | Dropped in both directions (`isV3TransactionWitness`) | Delete it |
| An HTLC preimage that overwrote the signatures | nutshell `add_htlc_preimage_to_proofs` (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:472`) | Can't be recovered from the token alone. Warn: keyed HTLCs need the signatures again |

**P7 · Malformed NUT-10 secret or NUT-11/14 tags — DEAD (the secret can't be edited)**
- **Evidence:**
  - Tags must be arrays of at least one non-empty string (`cashubtc/nuts:10.md:54`).
  - A duplicate tag or a **key-only tag** MUST be rejected as unspendable (`cashubtc/nuts:11.md:85`; CDK `54e4ee295`).
  - `n_sigs` or `n_sigs_refund` that isn't a positive integer, or exceeds the number of keys, is malformed (`11.md:89`).
  - Any `sigflag` other than `SIG_INPUTS` or `SIG_ALL` is malformed (`11.md:106`).
  - Pubkeys must be compressed and appear at most once per pathway (`11.md:266-268`; cashu-ts `98a41492`).
  - An HTLC `data` that isn't 64-char hex is invalid (`14.md:48`; the NUT-26 vector itself had a corrupted hash, per UPSTREAM_AUDIT §2.1).
- **Detect:** if `secret.startsWith('`cashubtc/nuts:11.md:167` and `cashubtc/nuts:14.md:71`.
- **States:**
  - **Permanent lock**: no `locktime`, or a non-numeric one. Only the key holder can spend.
  - **Active lock**: `now <= locktime`.
  - **Expired with no `refund` tag**: **anyone can spend it**. coco accepts these (`43f94b5b`). CDK's `verify_token_p2pk` wrongly treats these tokens as still locked (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:113`).
  - **Expired with refund keys**: the sender can claw the funds back. Warn and swap immediately.
  - **HTLC**: the preimage must be 32 bytes as **lowercase** 64-char hex (`14.md:85-88`; cashu-ts `normalizeHashlock`, `43318b7c`), so lowercase the witness preimage. An expired HTLC can use the refund path (CDK `e5cabc022`).
- **Action:** when the lock is active and the key isn't the user's, the token is DEAD *for this user* but still valuable to the key owner. Explain that rather than calling it worthless.

**P9 · `p2pk_e` (NUT-28 P2BK) — OFFLINE for representation; DEAD if lost**
- **Evidence:**
  - In V4 the field is `pe` as a 33-byte bstr (`cashubtc/nuts:28.md:117`).
  - **CDK `ProofV3` has no `p2pk_e` field, so a V3 round trip through CDK silently drops it**, making P2BK proofs permanently unspendable (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:118`).
  - An empty `p2pk_e` is treated as absent (`core.test.ts:977`).
  - Wallets MUST strip `p2pk_e` before sending proofs to the mint (`28.md:172`). CDK never does, which leaks it (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:103`).
- **Repair:**
  - Fix the hex-text `pe` form (see T10).
  - Keep `p2pk_e` **in the token**, but strip it, along with `dleq`, from the inputs you send to the mint.
  - If a P2PK secret's `data` key doesn't match any of the user's keys, there's no `p2pk_e`, and the token came through V3, the field was probably lost: DEAD, warn the user.
  - **Never emit V3** for proofs that carry `p2pk_e`.

**P10 · Prototype-chain keys (`__proto__`, `constructor`) — OFFLINE**
- **Evidence:** cashu-ts `3798e448`.
- **Repair:** use null-prototype maps everywhere you index by an ID that came from the token.

---

## 4. Mint-state bugs (NUT-07, plus keysets from NUT-01/02/06)

**S1 · Computing `Y` correctly — prerequisite for every other check**
- **Evidence:**
  - NUT-07 sends `Y = hash_to_curve(secret)` (`cashubtc/nuts:07.md:49`).
  - **In cashu-ts, `Y` depends on the keyset**: `hashToCurveHex(secret, keysetId)` (`cashubtc/cashu-ts:src/crypto/curves.ts:107`) uses BLS G1 for `02…` keysets.
  - coco's `computeYHexForSecrets` is secp-only.
  - Hashing the hex-*decoded* secret is a known test-vector trap (UPSTREAM_AUDIT §2.1).
- **Why it matters:** a wrong `Y` gets "UNSPENT" back for a point the mint has never seen, which looks like a false clean result.
- **Repair:** always call `wallet.checkProofsStates(proofs)` or `groupProofsByState`, never a hand-rolled check.

**S2 · Mixed SPENT, PENDING and UNSPENT proofs — NUT-07**
- **Evidence:** `cashubtc/nuts:07.md:15`.
- **Repair:**
  - Drop SPENT proofs.
  - **Quarantine** PENDING proofs: don't put them in the cleaned token, and re-check later, because a failed melt turns them back to UNSPENT.
  - Re-encode only the UNSPENT proofs.
  - The SPENT `witness` field can reveal an HTLC preimage for sibling proofs (`cashubtc/nuts:14.md:13`), and a P2PK signature from someone else is evidence of a sender clawback.
  - A partly spent send is common; coco's reclaim used to get stuck on it (`Kelbie/mastering-cashu:UPSTREAM_AUDIT.md:840`).

**S3 · Bad mint responses — NUT-07**
- **Evidence:**
  - States MUST be returned in request order (`cashubtc/nuts:07.md:68`).
  - cashu-ts shuffles the request and maps results by `Y`, throwing on any missing `Y` (`Wallet.ts:4965`). Its low-level `Mint.check` accepted short arrays (UPSTREAM_AUDIT §2.3).
- **Repair:** map by `Y`. Treat a missing or unknown state as UNVERIFIED, never as UNSPENT.

**S4 · Unknown keyset — KEYSETS, then DEAD**
- **Repair:** if `id` isn't in `/v1/keysets`, first retry the T2 URL variants. Then decide whether it's the wrong mint or a retired keyset. Either way it's DEAD; warn the user.
- **Mint-side gotcha:** CDK drops keysets whose `input_fee_ppk` is `null` (`Kelbie/mastering-cashu:appc_upstream_findings.adoc:98`), which makes valid proofs look unknown on a CDK-based *checker*.

**S5 · Inactive keyset — keep, and swap urgently**
- **Evidence:** inactive keysets are still accepted as inputs; wallets SHOULD swap away from them (`cashubtc/nuts:02.md:23`, `:33`).

**S6 · Keyset past `final_expiry` — warn (likely DEAD)**
- **Evidence:**
  - The mint isn't obliged to honour it (`cashubtc/nuts:02.md:124`).
  - The spec doesn't say the mint must reject such proofs, so "spent" history may be pruned (UPSTREAM_AUDIT §2.1).

**S7 · Unit mismatch or mixed units — KEYSETS**
- **Evidence:**
  - cashu-ts: "Token is not in wallet unit" and `assertProofsInWalletUnit` (`Wallet.ts:1529`).
  - coco: "Token contains proofs from multiple units".
- **Repair:** the keyset's unit is authoritative. Rewrite the header `u`, or split into one token per unit.

**S8 · Mint unreachable or unverified — keep the token unchanged**
- **Repair:** only DLEQ checks against *cached* keys are possible (`verifyMintSignatures`). Label the result "unverified" and **never** discard any proofs in this mode.

**S9 · Fees eat the value, or there are too many proofs — warn and batch**
- **Evidence:**
  - `fee = ceil(Σinput_fee_ppk / 1000)` (`cashubtc/nuts:02.md:56`).
  - cashu-ts allows a swap with no outputs when fees take everything (UPSTREAM_AUDIT §2.3).
  - `ABSOLUTE_MAX_ARRAY_LENGTH = 10_000`, and mints return `11014`/`11015` for oversized arrays.
- **Repair:**
  - Show the net amount after fees.
  - A token worth no more than its fees is economically DEAD.
  - Run checkstate and swaps in batches sized to the mint's limits.

---

## Suggested pipeline (TypeScript, cashu-ts 4.14.1)

```ts
// 1. text → candidates (E1–E8; no cashu-ts yet)
peanutDecode(all VS runs) → decodeURIComponent* → regex /cashu[AB][A-Za-z0-9+/=_-]+/gi (+ creq* classify, + headerless sniff, + crawB bytes)
  → per candidate: fixPrefixCase, strip non-alphabet, '+'→'-', '/'→'_', /=+$/→''
// 2. tolerant structural decode (T3,T4,T9–T11,E9): own JSONInt-strict / tolerant-CBOR pass on null-proto objects
  → rename V4 'witness'→'w', hex 'pe'→bytes, drop d:null, unwrap tags, split multi-mint, merge dup-mint entries
  → normalizeMintUrl(mint); lowercase hex/unit; fix witness (P6); strip incomplete DLEQ (P3); amounts (P2)
// 3. re-encode each Token with getEncodedToken (legacy ids ⇒ keep V3/report), then
//    getDecodedToken(enc, []) must succeed for full ids  ← the "repair is valid" gate
// 4. KEYSETS (read-only): GET /v1/keysets + /v1/keys → resolve short ids (T8), unit (T5/S7),
//    unknown/inactive/expired (S4–S6), verifyProofs → amount-in-keyset (P2) + DLEQ (P4)
// 5. Offline semantics: parseSecret/parseP2PKSecret/parseHTLCSecret → P7 dead locks, P8 lock state, P9 p2pk_e
// 6. NUT-07: wallet.groupProofsByState(proofs) → S2 partition (never hand-roll Y; S1)
// 7. Emit: cleaned cashuB per (mint, unit) without URI scheme + a per-proof report
//    {kept|dropped|quarantined|locked|unverified, reason, evidence}
```

**Ready-made test inputs:**
- NUT-00 vectors: no prefix, `casshuA`, padded and unpadded (`cashubtc/nuts:tests/00-tests.md`).
- NUT-28 V4 vector with `pe` (`tests/28-tests.md`).
- The cashu-ts fixtures in `cashubtc/cashu-ts:test/utils/core.test.ts` (line 913 onward: DLEQ, witness, short IDs, wrong-typed fields).
- The cashu-ts base64 accept/reject list in `cashubtc/cashu-ts:test/utils/base64.test.ts` (line 160).

## Gaps and caveats
- **Checked in source code by me:**
  - every cashu-ts, coco, nuts, CDK token-codec, nutshell codec and cashu.me peanut claim above;
  - the CDK `witness`/`w` key, `pe`-as-hex-text, unpadded-output and missing-`cashu:` behaviours.
- **Taken from UPSTREAM_AUDIT or appendix C without re-checking the code:**
  - CDK dropping `p2pk_e` in V3 and leaking it to the mint;
  - CDK `verify_token_p2pk` and its handling of `null` fees;
  - nutshell's DLEQ loop bug and WebSocket path bug;
  - cashu-ts `Mint.check` accepting short arrays and allowing swaps with no outputs.
- **Inferred, with no primary source:** compressing an uncompressed `C`; a stray `U+FE0F` after the peanut emoji; chat apps stripping variation selectors; `+` turning into a space in query strings. Treat these as heuristics, and run each one through the decode gate in step 3.
- **Naming clash to keep in the UI:** "V3 token" (`cashuA`) and "v3 keyset" (BLS, `02…` prefix) are unrelated. NUT-02 calls the `00` ID version "V1", while cashu-ts calls it "v0".
