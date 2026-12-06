export interface ProtectedEndpoint {
  method: string;
  path: string;
}

export interface AuthProofDleq {
  e: string;
  s: string;
  r: string;
}

export interface AuthProof {
  id: string;
  secret: string;
  C: string;
  dleq?: AuthProofDleq;
}

/**
 * NUT-21 / NUT-22 exact or trailing-`*` prefix matcher.
 * Never constructs a RegExp from mint-provided endpoint strings.
 */
export function matchesProtectedEndpoint(
  rule: ProtectedEndpoint,
  method: string,
  path: string,
): boolean {
  if (rule.method.toUpperCase() !== method.toUpperCase()) {
    return false;
  }
  if (rule.path.endsWith('*')) {
    const prefix = rule.path.slice(0, -1);
    if (prefix.includes('*')) {
      return false;
    }
    return path.startsWith(prefix);
  }
  if (rule.path.includes('*')) {
    return false;
  }
  return path === rule.path;
}

function toBase64Url(bytes: Uint8Array, pad = false): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
  return pad ? url : url.replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(encoded)) {
    throw new Error('invalid base64url characters');
  }
  const trimmed = encoded.replace(/=+$/g, '');
  const padLen = encoded.length - trimmed.length;
  if (padLen > 0 && encoded.length % 4 !== 0) {
    throw new Error('invalid base64url padding');
  }
  if (trimmed.length % 4 === 1) {
    throw new Error('invalid base64url length');
  }
  const std = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const padded = std + '='.repeat((4 - (std.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Serialize an AuthProof into a NUT-22 `Blind-auth` header value.
 * Always strips `dleq` so the Mint cannot link issuance to redemption.
 */
export function serializeBat(proof: AuthProof, pad = false): string {
  const wire = {
    id: proof.id,
    secret: proof.secret,
    C: proof.C,
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(wire));
  return `authA${toBase64Url(jsonBytes, pad)}`;
}

/**
 * Parse a NUT-22 `authA...` BAT string, accepting padded or unpadded base64url.
 */
export function deserializeBat(token: string): AuthProof {
  if (!token.startsWith('authA')) {
    throw new Error('BAT must start with authA');
  }
  const bytes = fromBase64Url(token.slice(5));
  const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(json);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid AuthProof payload');
  }
  const obj = parsed as Partial<AuthProof>;
  if (
    typeof obj.id !== 'string' ||
    typeof obj.secret !== 'string' ||
    typeof obj.C !== 'string'
  ) {
    throw new Error('invalid AuthProof payload');
  }
  return {
    id: obj.id,
    secret: obj.secret,
    C: obj.C,
  };
}

/**
 * Single-use in-memory BAT pool for pre-verified AuthProofs: deduplicates by
 * secret and pops each token before sending so a failed request never
 * silently replays a burned BAT.
 */
export class BatPool {
  private readonly tokens: AuthProof[] = [];
  private readonly seenSecrets = new Set<string>();

  add(proofs: AuthProof[]): void {
    for (const proof of proofs) {
      if (!this.seenSecrets.has(proof.secret)) {
        this.seenSecrets.add(proof.secret);
        // Snapshot immutable wire fields so later caller mutations cannot duplicate BATs.
        this.tokens.push({
          id: proof.id,
          secret: proof.secret,
          C: proof.C,
        });
      }
    }
  }

  get size(): number {
    return this.tokens.length;
  }

  takeHeader(pad = false): string | null {
    const next = this.tokens.shift();
    if (!next) {
      return null;
    }
    return serializeBat(next, pad);
  }
}
