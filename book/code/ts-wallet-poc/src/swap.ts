import { randomBytes } from "node:crypto";
import {
  type BlindSignatureDleq,
  blindMessage,
  hashToCurve,
  pointFromCompressedHex,
  pointToCompressedHex,
  unblindSignature,
  verifyDleq,
  verifyProofDleq,
} from "./dhke.js";
import { encodeTokenV4, decodeTokenV4, type TokenV4Proof } from "./cbor.js";
import type { KeyChain } from "./keyset.js";
import type { MintClient } from "./mint.js";
import { splitAmount } from "./model.js";

const utf8 = new TextEncoder();

function randomScalarHex(): { scalar: bigint; hex: string } {
  const bytes = randomBytes(32);
  let scalar = 0n;
  for (const b of bytes) scalar = (scalar << 8n) | BigInt(b);
  // Keep in [1, n-1] by reducing mod (n-1) + 1 if needed.
  const SECP_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  scalar = (scalar % (SECP_N - 1n)) + 1n;
  return { scalar, hex: scalar.toString(16).padStart(64, "0") };
}

function randomSecretHex(): string {
  const bytes = randomBytes(32);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Fee-aware coin selection: filters to eligible (unexpired, matching-unit) proofs,
 * checks for a zero-fee exact single-proof match, then drains inactive keysets first
 * and smallest-first, recomputing `fee(selected)` until `sum(selected) >= target + fee`.
 */
export function selectProofsForAmount(
  proofs: readonly TokenV4Proof[],
  targetAmount: number,
  keyChain: KeyChain,
  unit = "sat",
  nowUnix = Math.floor(Date.now() / 1000)
): { selected: TokenV4Proof[]; remaining: TokenV4Proof[]; fee: number } {
  if (!Number.isSafeInteger(targetAmount) || targetAmount <= 0) {
    throw new Error(`Target amount must be a positive integer: ${targetAmount}`);
  }
  const lowerUnit = unit.toLowerCase();
  const eligible = proofs
    .map((proof, idx) => ({
      proof,
      idx,
      ks: keyChain.resolveKeyset(proof.id),
    }))
    .filter(
      ({ ks }) =>
        ks.unit.toLowerCase() === lowerUnit &&
        (ks.final_expiry === undefined || ks.final_expiry === null || ks.final_expiry > nowUnix)
    );

  // Fast path: if a single eligible proof matches `targetAmount` with zero input fee, send offline.
  const exactFree = eligible.find(
    ({ proof, ks }) => proof.amount === targetAmount && (ks.input_fee_ppk ?? 0) === 0
  );
  if (exactFree) {
    return {
      selected: [exactFree.proof],
      remaining: proofs.filter((_, i) => i !== exactFree.idx),
      fee: 0,
    };
  }

  // Sort: inactive keysets first (to drain them), then ascending amount.
  eligible.sort((a, b) => {
    if (a.ks.active !== b.ks.active) return a.ks.active ? 1 : -1;
    return a.proof.amount - b.proof.amount;
  });

  const selected: TokenV4Proof[] = [];
  const chosenIdx = new Set<number>();
  let total = 0;
  let fee = 0;

  for (const item of eligible) {
    selected.push(item.proof);
    chosenIdx.add(item.idx);
    total += item.proof.amount;
    fee = keyChain.feeForProofIds(selected.map((p) => p.id));
    if (total >= targetAmount + fee) {
      const remaining = proofs.filter((_, i) => !chosenIdx.has(i));
      return { selected, remaining, fee };
    }
  }

  throw new Error(
    `Insufficient funds: have ${total}, need ${targetAmount} + ${fee} fee`
  );
}

/**
 * Execute NUT-03 `POST /v1/swap`: sort outputs ascending (privacy), strip input DLEQs,
 * verify Mint DLEQs, and unblind fresh proofs.
 */
export async function swapProofs(
  client: MintClient,
  keyChain: KeyChain,
  inputs: readonly TokenV4Proof[],
  outputAmounts: readonly number[],
  unit = "sat"
): Promise<TokenV4Proof[]> {
  const activeKs = keyChain.getActiveKeyset(unit);
  const sortedAmounts = [...outputAmounts].sort((a, b) => a - b);

  const pendingOutputs = sortedAmounts.map((amount) => {
    const secret = randomSecretHex();
    const { scalar: r, hex: rHex } = randomScalarHex();
    const B_ = blindMessage(utf8.encode(secret), r);
    return {
      amount,
      id: activeKs.id,
      secret,
      r,
      rHex,
      B_,
      B_hex: pointToCompressedHex(B_),
    };
  });

  // Strip DLEQ from inputs before sending to the Mint (NUT-12 privacy rule).
  const wireInputs = inputs.map((p) => ({
    amount: p.amount,
    id: keyChain.resolveKeyset(p.id).id,
    secret: p.secret,
    C: p.C,
  }));
  const wireOutputs = pendingOutputs.map((o) => ({
    amount: o.amount,
    id: o.id,
    B_: o.B_hex,
  }));

  const { signatures } = await client.postSwap({
    inputs: wireInputs,
    outputs: wireOutputs,
  });
  if (signatures.length !== pendingOutputs.length) {
    throw new Error("Mint returned mismatched signature count");
  }

  const fresh: TokenV4Proof[] = [];
  for (let i = 0; i < signatures.length; i++) {
    const sig = signatures[i]!;
    const out = pendingOutputs[i]!;
    if (sig.amount !== out.amount) {
      throw new Error(
        `Mint returned mismatched amount on output ${i}: got ${sig.amount}, expected ${out.amount}`
      );
    }
    if (sig.id.toLowerCase() !== out.id.toLowerCase()) {
      throw new Error(
        `Mint returned mismatched keyset ID on output ${i}: got ${sig.id}, expected ${out.id}`
      );
    }
    const keyHex = activeKs.keys[String(out.amount)];
    if (!keyHex) {
      throw new Error(`Missing pubkey for amount ${sig.amount} in keyset ${activeKs.id}`);
    }
    const K = pointFromCompressedHex(keyHex);
    const C_ = pointFromCompressedHex(sig.C_);
    if (sig.dleq) {
      const dleq: BlindSignatureDleq = {
        e: sig.dleq.e,
        s: sig.dleq.s,
      };
      if (!verifyDleq(out.B_, C_, dleq, K)) {
        throw new Error(`Invalid Mint DLEQ on swap output ${i}`);
      }
    }
    const C = unblindSignature(C_, out.r, K);
    const proof: TokenV4Proof = {
      amount: out.amount,
      id: activeKs.id,
      secret: out.secret,
      C: pointToCompressedHex(C),
    };
    if (sig.dleq) {
      proof.dleq = { e: sig.dleq.e, s: sig.dleq.s, r: out.rHex };
    }
    fresh.push(proof);
  }
  return fresh;
}

/**
 * Receive a `cashuB` token: decode, verify any attached offline DLEQ proofs,
 * and settle via `POST /v1/swap` into fresh proofs owned exclusively by the receiver.
 */
export async function receiveToken(
  client: MintClient,
  keyChain: KeyChain,
  encodedToken: string
): Promise<TokenV4Proof[]> {
  const token = decodeTokenV4(encodedToken, keyChain);
  if (token.mint !== client.mintUrl) {
    throw new Error(
      `Token mint ${token.mint} does not match MintClient URL ${client.mintUrl}`
    );
  }
  let inputSum = 0;
  for (const p of token.proofs) {
    inputSum += p.amount;
    if (p.dleq) {
      const ks = keyChain.resolveKeyset(p.id);
      const keyHex = ks.keys[String(p.amount)];
      if (!keyHex) throw new Error(`Missing key for amount ${p.amount}`);
      const ok = verifyProofDleq(
        utf8.encode(p.secret),
        pointFromCompressedHex(p.C),
        {
          e: p.dleq.e,
          s: p.dleq.s,
          r: p.dleq.r,
        },
        pointFromCompressedHex(keyHex)
      );
      if (!ok) throw new Error("Received proof failed offline DLEQ verification");
    }
  }
  const fee = keyChain.feeForProofIds(token.proofs.map((p) => p.id));
  const netAmount = inputSum - fee;
  if (netAmount <= 0) {
    throw new Error(`Token amount ${inputSum} does not cover receive fee ${fee}`);
  }
  return swapProofs(client, keyChain, token.proofs, splitAmount(netAmount), token.unit);
}

/**
 * Send `amount` as a `cashuB` token, swapping at the Mint if change is needed.
 */
export async function sendTokens(
  client: MintClient,
  keyChain: KeyChain,
  walletProofs: readonly TokenV4Proof[],
  amount: number,
  unit = "sat",
  memo?: string
): Promise<{ token: string; keep: TokenV4Proof[] }> {
  const { selected, remaining, fee } = selectProofsForAmount(walletProofs, amount, keyChain, unit);
  const selectedSum = selected.reduce((s, p) => s + p.amount, 0);

  // Offline exact match: no Mint round-trip needed when selected proofs sum exactly to amount.
  if (selectedSum === amount && fee === 0) {
    const tokenObj = { mint: client.mintUrl, unit, proofs: selected, ...(memo ? { memo } : {}) };
    return { token: encodeTokenV4(tokenObj), keep: remaining };
  }

  const changeAmount = selectedSum - amount - fee;
  const sendSplit = splitAmount(amount);
  const keepSplit = changeAmount > 0 ? splitAmount(changeAmount) : [];
  const allFresh = await swapProofs(
    client,
    keyChain,
    selected,
    [...sendSplit, ...keepSplit],
    unit
  );

  // Partition returned proofs back into send (exact `sendSplit` multiset) and keep change.
  const sendProofs: TokenV4Proof[] = [];
  const keepChange: TokenV4Proof[] = [];
  const needed = new Map<number, number>();
  for (const a of sendSplit) needed.set(a, (needed.get(a) ?? 0) + 1);
  for (const p of allFresh) {
    const count = needed.get(p.amount) ?? 0;
    if (count > 0) {
      sendProofs.push(p);
      needed.set(p.amount, count - 1);
    } else {
      keepChange.push(p);
    }
  }

  const tokenObj = { mint: client.mintUrl, unit, proofs: sendProofs, ...(memo ? { memo } : {}) };
  return {
    token: encodeTokenV4(tokenObj),
    keep: [...remaining, ...keepChange],
  };
}

/** Compute each proof's Y-point and query NUT-07 `POST /v1/checkstate`. */
export async function checkProofsStates(
  client: MintClient,
  proofs: readonly TokenV4Proof[]
): Promise<Array<{ Y: string; state: "UNSPENT" | "PENDING" | "SPENT"; witness: string | null }>> {
  const ys = proofs.map((p) => pointToCompressedHex(hashToCurve(utf8.encode(p.secret))));
  const res = await client.checkState(ys);
  return res.states;
}
