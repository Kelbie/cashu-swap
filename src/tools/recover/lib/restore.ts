import { Wallet, Mint, type MintKeyset, type Proof } from '@cashu/cashu-ts';
import { canEncodeV4, encodeTokenV3, encodeTokenV4, type TokenProof } from '@/lib/token-codec';
import { mintLabel } from './format';
import type { RestoreParams } from './wallets/types';

export interface MintResult {
  mintUrl: string;
  keysetId: string;
  proofs: Proof[];
  totalSats: number;
  lastCounter: number | undefined;
  token: string;
  profileIndex: number;
  /** True when the mint confirmed these proofs are unspent (NUT-07). False when that check
   *  failed, so the proofs are everything the mint signed and may include spent ones. */
  verified: boolean;
}

/** Everything found on one mint, across keysets and profiles, as one exportable token. */
export interface MintGroup {
  mintUrl: string;
  proofs: Proof[];
  totalSats: number;
  verifiedSats: number;
  unverifiedSats: number;
  /** True only when every result merged here was verified. */
  verified: boolean;
  keysetIds: string[];
  profileIndexes: number[];
  token: string;
}

export interface ProgressEvent {
  type: 'discovery' | 'probing' | 'restoring' | 'done' | 'error' | 'mint-skip' | 'mint-done' | 'found';
  mintUrl?: string;
  keysetId?: string;
  /** Safe to show and log: mint addresses, keyset ids and counts only. */
  message: string;
  /** Why a mint was skipped: it didn't answer, or it has nothing in sats to restore. */
  reason?: 'unreachable' | 'no-keysets';
  found?: number;
  result?: MintResult;
}

/** A restored proof as the token codec writes it. Restored proofs carry no witness. */
const toTokenProof = (p: Proof): TokenProof => ({
  id: p.id,
  amount: p.amount.toBigInt(),
  secret: p.secret,
  C: p.C,
  ...(p.dleq?.r ? { dleq: { e: p.dleq.e, s: p.dleq.s, r: p.dleq.r } } : {}),
  ...(p.p2pk_e ? { p2pk_e: p.p2pk_e } : {}),
});

/** A V4 token (cashuB). Proofs from a mint's legacy base64 keysets can't be written as V4, so
 *  those go out as V3 (cashuA) rather than not at all. */
export function encodeToken(mintUrl: string, proofs: Proof[]): string {
  const token = { mint: mintUrl, unit: 'sat', proofs: proofs.map(toTokenProof) };
  return canEncodeV4(token.proofs) ? encodeTokenV4(token) : encodeTokenV3(token);
}

/** Merge results for the same mint into one group per mint, in the order mints were found. */
export function groupResultsByMint(results: MintResult[]): MintGroup[] {
  const byMint = new Map<string, MintResult[]>();
  for (const r of results) {
    const list = byMint.get(r.mintUrl);
    if (list) list.push(r);
    else byMint.set(r.mintUrl, [r]);
  }
  return Array.from(byMint, ([mintUrl, list]) => {
    const proofs = list.flatMap((r) => r.proofs);
    const sum = (rs: MintResult[]) => rs.reduce((total, r) => total + r.totalSats, 0);
    return {
      mintUrl,
      proofs,
      totalSats: sum(list),
      verifiedSats: sum(list.filter((r) => r.verified)),
      unverifiedSats: sum(list.filter((r) => !r.verified)),
      verified: list.every((r) => r.verified),
      keysetIds: [...new Set(list.map((r) => r.keysetId))],
      profileIndexes: [...new Set(list.map((r) => r.profileIndex))].sort((a, b) => a - b),
      token: list.length === 1 ? list[0].token : encodeToken(mintUrl, proofs),
    };
  });
}

/**
 * Quick N=10 probe to check if any keyset on this mint was ever used with this seed.
 */
async function probeMint(
  mintUrl: string,
  seed: Uint8Array,
  probeCount: number,
  onProgress: (e: ProgressEvent) => void,
  signal?: AbortSignal,
): Promise<{ wallet: Wallet; usedKeysets: string[] } | null> {
  const name = mintLabel(mintUrl);
  let mint: Mint;
  let wallet: Wallet;
  try {
    mint = new Mint(mintUrl);
    wallet = new Wallet(mint, { unit: 'sat', bip39seed: seed });
    await wallet.loadMint();
  } catch {
    onProgress({ type: 'mint-skip', mintUrl, reason: 'unreachable', message: `Skipped ${name}: unreachable` });
    return null;
  }

  let keysets: MintKeyset[];
  try {
    const res = await mint.getKeySets();
    keysets = res.keysets.filter((k) => k.unit === 'sat');
  } catch {
    onProgress({ type: 'mint-skip', mintUrl, reason: 'unreachable', message: `Skipped ${name}: couldn't load keysets` });
    return null;
  }
  if (keysets.length === 0) {
    onProgress({ type: 'mint-skip', mintUrl, reason: 'no-keysets', message: `Skipped ${name}: no sat keysets` });
    return null;
  }

  const usedKeysets: string[] = [];

  for (const ks of keysets) {
    if (signal?.aborted) return null;
    onProgress({ type: 'probing', mintUrl, keysetId: ks.id, message: `Probing ${name} keyset ${ks.id.slice(0, 12)}` });
    try {
      const { proofs } = await wallet.restore(0, probeCount, { keysetId: ks.id });
      if (proofs.length > 0) {
        usedKeysets.push(ks.id);
      }
    } catch {
      // keyset might not support restore
    }
  }

  if (usedKeysets.length === 0) return null;
  return { wallet, usedKeysets };
}

/**
 * Full restore for a single keyset using wallet.batchRestore() — same parameters as coco.
 * Runs until all proofs are found (stops after 300 consecutive empty indexes).
 */
async function restoreKeyset(
  wallet: Wallet,
  mintUrl: string,
  keysetId: string,
  gapLimit: number,
  batchSize: number,
  onProgress: (e: ProgressEvent) => void,
): Promise<MintResult | null> {
  const name = mintLabel(mintUrl);
  onProgress({ type: 'restoring', mintUrl, keysetId, message: `Restoring ${name} keyset ${keysetId.slice(0, 12)}` });

  // The spent check is done here, below, so a mint that can't answer it still yields its proofs.
  const { proofs: allProofs, lastCounterWithSignature: lastCounter } = await wallet.batchRestore({
    gapLimit,
    batchSize,
    counter: 0,
    keysetId,
    filterSpent: false,
  });

  // Check proof states — keep only unspent (NUT-07)
  let unspent = allProofs;
  let verified = true;
  if (allProofs.length > 0) {
    try {
      const states = await wallet.checkProofsStates(allProofs);
      unspent = allProofs.filter((_: Proof, i: number) => states[i]?.state === 'UNSPENT');
    } catch {
      // The spent check failed: hand back everything the mint signed, marked as unverified.
      verified = false;
    }
  }

  if (unspent.length === 0) return null;

  const totalSats = unspent.reduce((sum: number, p: Proof) => sum + p.amount.toNumber(), 0);
  const token = encodeToken(mintUrl, unspent);

  const result: MintResult = { mintUrl, keysetId, proofs: unspent, totalSats, lastCounter, token, profileIndex: 0, verified };

  onProgress({
    type: 'found',
    mintUrl,
    keysetId,
    message: verified
      ? `Found ${totalSats.toLocaleString('en')} sat in ${unspent.length} unspent proofs on ${name}`
      : `Found ${totalSats.toLocaleString('en')} sat in ${unspent.length} proofs on ${name}, spent check failed`,
    found: totalSats,
    result,
  });

  return result;
}

/**
 * Main recovery: probe mints with N=10, full batchRestore on matches. A request already on its
 * way can't be cancelled, so an aborted scan ends at the next mint or keyset.
 */
export async function recoverFromSeed(
  seed: Uint8Array,
  mintUrls: string[],
  params: RestoreParams,
  onProgress: (e: ProgressEvent) => void,
  signal?: AbortSignal,
): Promise<MintResult[]> {
  const results: MintResult[] = [];

  onProgress({ type: 'discovery', message: `Scanning ${mintUrls.length} ${mintUrls.length === 1 ? 'mint' : 'mints'}` });

  for (const mintUrl of mintUrls) {
    if (signal?.aborted) return results;
    onProgress({ type: 'probing', mintUrl, message: `Probing ${mintLabel(mintUrl)}` });

    const probeResult = await probeMint(mintUrl, seed, params.probeCount, onProgress, signal);

    for (const keysetId of probeResult?.usedKeysets ?? []) {
      if (signal?.aborted) return results;
      try {
        const result = await restoreKeyset(probeResult!.wallet, mintUrl, keysetId, params.gapLimit, params.batchSize, onProgress);
        if (result) {
          results.push(result);
        }
      } catch (err) {
        onProgress({
          type: 'error',
          mintUrl,
          keysetId,
          message: `Couldn't restore from ${mintLabel(mintUrl)}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    if (signal?.aborted) return results;
    onProgress({ type: 'mint-done', mintUrl, message: `Finished ${mintLabel(mintUrl)}` });
  }

  onProgress({ type: 'done', message: 'Scan complete' });
  return results;
}
