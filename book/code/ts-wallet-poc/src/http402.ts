/**
 * NUT-24 HTTP 402 Payment Required (`X-Cashu`) helpers.
 *
 * Depends on NUT-18 (`creqA`) and NUT-26 (`creqB`) for challenges,
 * and NUT-00 (`cashuB`) for in-band payment tokens.
 */

import { decodeTokenV4, type TokenV4 } from "./cbor.js";
import {
  decodePaymentRequest,
  encodePaymentRequestCreqA,
  encodePaymentRequestCreqB,
  type Nut10RequestOption,
  type PaymentRequest,
} from "./paymentRequest.js";

export type XCashuChallengeFormat = "creqA" | "creqB";

export type XCashuVerifyResult =
  | { ok: true; token: TokenV4; total: number }
  | { ok: false; status: 400; reason: string };

function normalizeMintUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function assertValidNut10(opt: Nut10RequestOption): void {
  if (typeof opt !== "object" || opt === null || Array.isArray(opt)) {
    throw new Error("NUT-24 `nut10` must be an object");
  }
  if (typeof opt.k !== "string" || !opt.k || typeof opt.d !== "string" || !opt.d) {
    throw new Error("NUT-24 `nut10` requires non-empty `k` and `d`");
  }
  if (opt.t !== undefined) {
    if (
      !Array.isArray(opt.t) ||
      !opt.t.every(
        (row) =>
          Array.isArray(row) &&
          row.length > 0 &&
          row.every((cell) => typeof cell === "string")
      )
    ) {
      throw new Error("NUT-24 `nut10.t` must be an array of string tuples");
    }
  }
}

function assertValidChallenge(req: PaymentRequest): void {
  if (req.a === undefined || !Number.isSafeInteger(req.a) || req.a <= 0) {
    throw new RangeError(
      "NUT-24 challenge requires a positive safe integer `a`"
    );
  }
  if (!req.u) {
    throw new Error("NUT-24 challenge requires unit `u`");
  }
  if (!req.m || req.m.length === 0) {
    throw new Error(
      "NUT-24 challenge requires at least one accepted mint in `m`"
    );
  }
  if (req.t !== undefined) {
    throw new Error(
      "NUT-24 challenge MUST omit transport `t` (payment is in-band)"
    );
  }
  if (req.nut10 !== undefined) {
    assertValidNut10(req.nut10);
  }
}

function proofMatchesNut10(
  secret: string,
  reqLock: Nut10RequestOption,
  nowSecs: number
): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(secret);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) return false;
  const [kind, payload] = parsed;
  if (kind !== reqLock.k || typeof payload !== "object" || payload === null) {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  if (typeof obj.nonce !== "string" || obj.nonce.length === 0) return false;
  if (obj.data !== reqLock.d) return false;
  if (obj.tags !== undefined && !Array.isArray(obj.tags)) return false;
  const tags = Array.isArray(obj.tags) ? obj.tags : [];
  const requiredTags = reqLock.t ?? [];
  // Strict PoC policy: reject extra tags that could weaken the lock.
  if (tags.length !== requiredTags.length) return false;
  for (const tag of tags) {
    if (
      !Array.isArray(tag) ||
      tag.length === 0 ||
      !tag.every((v) => typeof v === "string")
    ) {
      return false;
    }
    if (tag[0] === "locktime") {
      if (tag.length !== 2 || !/^\d+$/.test(tag[1]!)) return false;
      const ts = Number(tag[1]);
      // NUT-11 lock is active while now <= locktime; reject once expired.
      if (!Number.isSafeInteger(ts) || ts < nowSecs) return false;
    }
  }
  for (const needed of requiredTags) {
    const found = tags.some(
      (tag) =>
        Array.isArray(tag) &&
        tag.length === needed.length &&
        tag.every((v: unknown, idx: number) => v === needed[idx])
    );
    if (!found) return false;
  }
  return true;
}

/**
 * Encode a NUT-24 `X-Cashu` challenge header for an HTTP 402 response.
 * NUT-24 requires `a`, `u`, and at least one mint in `m`, omitting `t`.
 */
export function encodeXCashuHeader(
  req: PaymentRequest,
  format: XCashuChallengeFormat = "creqA"
): string {
  assertValidChallenge(req);
  return format === "creqB"
    ? encodePaymentRequestCreqB(req)
    : encodePaymentRequestCreqA(req);
}

/**
 * Parse a NUT-24 `X-Cashu` challenge header (MUST accept `creqA` and `creqB`).
 */
export function parseXCashuHeader(headerValue: string): PaymentRequest {
  const req = decodePaymentRequest(headerValue.trim());
  assertValidChallenge(req);
  return req;
}

/**
 * Stateless preflight of a client's `X-Cashu: cashuB...` payment header
 * against a NUT-24 challenge. Returns HTTP 400 on mint, unit, amount,
 * duplicate proof, NUT-10 lock, or token format mismatch.
 *
 * Double-spend protection still requires swapping the token at the Mint.
 */
export function verifyXCashuPayment(
  paymentHeader: string,
  challenge: PaymentRequest,
  nowSecs = Math.floor(Date.now() / 1000)
): XCashuVerifyResult {
  assertValidChallenge(challenge);

  let token: TokenV4;
  try {
    token = decodeTokenV4(paymentHeader.trim());
  } catch (err) {
    return {
      ok: false,
      status: 400,
      reason: `invalid cashuB token: ${(err as Error).message}`,
    };
  }

  const accepted = (challenge.m ?? []).map(normalizeMintUrl);
  if (!accepted.includes(normalizeMintUrl(token.mint))) {
    return {
      ok: false,
      status: 400,
      reason: `mint ${token.mint} is not in accepted list`,
    };
  }

  if (token.unit !== challenge.u) {
    return {
      ok: false,
      status: 400,
      reason: `unit mismatch: expected ${challenge.u}, got ${token.unit}`,
    };
  }

  let total = 0;
  const seenSecrets = new Set<string>();
  for (const p of token.proofs) {
    if (!Number.isSafeInteger(p.amount) || p.amount <= 0) {
      return { ok: false, status: 400, reason: "invalid proof amount" };
    }
    if (seenSecrets.has(p.secret)) {
      return { ok: false, status: 400, reason: "duplicate proof secret" };
    }
    seenSecrets.add(p.secret);
    if (
      challenge.nut10 &&
      !proofMatchesNut10(p.secret, challenge.nut10, nowSecs)
    ) {
      return {
        ok: false,
        status: 400,
        reason: "proof does not satisfy required NUT-10 lock",
      };
    }
    total += p.amount;
    if (!Number.isSafeInteger(total)) {
      return { ok: false, status: 400, reason: "proof total overflow" };
    }
  }

  if (total < challenge.a!) {
    return {
      ok: false,
      status: 400,
      reason: `insufficient amount: required ${challenge.a}, got ${total}`,
    };
  }

  return { ok: true, token, total };
}
