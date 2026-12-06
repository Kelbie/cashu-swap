import type { KeysetEntry, KeysetInfo } from "./keyset.js";

export type FetchFn = typeof fetch;

export interface HealthResponse {
  status: string;
  name: string;
  version: string;
}

export interface MintInfo {
  name?: string;
  pubkey?: string;
  version?: string;
  description?: string;
  description_long?: string;
  motd?: string;
  time?: number;
  max_array_length?: number;
  nuts?: Record<string, unknown>;
}

export type MintInfoStub = MintInfo;

export interface GetKeysResponse {
  keysets: KeysetEntry[];
}

export interface GetKeysetsResponse {
  keysets: KeysetInfo[];
}

export interface PostSwapRequest {
  inputs: Array<{ amount: number; id: string; secret: string; C: string }>;
  outputs: Array<{ amount: number; id: string; B_: string }>;
}

export interface PostSwapResponse {
  signatures: Array<{
    amount: number;
    id: string;
    C_: string;
    dleq?: { e: string; s: string };
  }>;
}

export interface PostCheckStateResponse {
  states: Array<{
    Y: string;
    state: "UNSPENT" | "PENDING" | "SPENT";
    witness: string | null;
  }>;
}

export interface PostRestoreResponse {
  outputs: Array<{ amount: number; id: string; B_: string }>;
  signatures: PostSwapResponse["signatures"];
}

export interface MintQuoteBolt11Response {
  quote: string;
  request: string;
  amount: number;
  unit: string;
  method: string;
  state?: "UNPAID" | "PAID" | "ISSUED";
  amount_paid: number;
  amount_issued: number;
  updated_at: number;
  expiry: number | null;
  pubkey?: string;
}

export interface MeltQuoteBolt11Response {
  quote: string;
  request: string;
  amount: number;
  unit: string;
  method: string;
  fee_reserve: number;
  state: "UNPAID" | "PENDING" | "PAID";
  expiry: number;
  payment_preimage: string | null;
  change?: PostSwapResponse["signatures"];
}

/**
 * Low-level HTTP transport for a single Cashu Mint.
 * Mirrors cashu-ts's Mint class: one method per endpoint, injectable fetch.
 */
export class MintClient {
  readonly mintUrl: string;
  private readonly fetchFn: FetchFn;

  constructor(mintUrl: string, fetchFn: FetchFn = fetch) {
    // Strip trailing slashes (matching NUT-00's token Mint URL rule).
    this.mintUrl = mintUrl.replace(/\/+$/, "");
    this.fetchFn = fetchFn;
  }

  async checkHealth(): Promise<HealthResponse> {
    return this.getJson<HealthResponse>("/health");
  }

  async getInfo(): Promise<MintInfo> {
    return this.getJson<MintInfo>("/v1/info");
  }

  async getKeys(): Promise<GetKeysResponse> {
    return this.getJson<GetKeysResponse>("/v1/keys");
  }

  async getKeysById(keysetId: string): Promise<GetKeysResponse> {
    return this.getJson<GetKeysResponse>(`/v1/keys/${encodeURIComponent(keysetId)}`);
  }

  async getKeysets(): Promise<GetKeysetsResponse> {
    return this.getJson<GetKeysetsResponse>("/v1/keysets");
  }

  async postSwap(req: PostSwapRequest): Promise<PostSwapResponse> {
    return this.postJson<PostSwapResponse>("/v1/swap", req);
  }

  async checkState(ys: readonly string[]): Promise<PostCheckStateResponse> {
    return this.postJson<PostCheckStateResponse>("/v1/checkstate", { Ys: ys });
  }

  async postRestore(
    outputs: readonly { amount: number; id: string; B_: string }[]
  ): Promise<PostRestoreResponse> {
    return this.postJson<PostRestoreResponse>("/v1/restore", { outputs });
  }

  async createMintQuoteBolt11(req: {
    amount: number;
    unit: string;
    description?: string;
    pubkey?: string;
  }): Promise<MintQuoteBolt11Response> {
    return this.postJson<MintQuoteBolt11Response>("/v1/mint/quote/bolt11", req);
  }

  async checkMintQuoteBolt11(quoteId: string): Promise<MintQuoteBolt11Response> {
    return this.getJson<MintQuoteBolt11Response>(
      `/v1/mint/quote/bolt11/${encodeURIComponent(quoteId)}`
    );
  }

  async mintBolt11(req: {
    quote: string;
    outputs: PostSwapRequest["outputs"];
    signature?: string;
  }): Promise<PostSwapResponse> {
    return this.postJson<PostSwapResponse>("/v1/mint/bolt11", req);
  }

  async createMeltQuoteBolt11(req: {
    request: string;
    unit: string;
  }): Promise<MeltQuoteBolt11Response> {
    return this.postJson<MeltQuoteBolt11Response>("/v1/melt/quote/bolt11", req);
  }

  async checkMeltQuoteBolt11(quoteId: string): Promise<MeltQuoteBolt11Response> {
    return this.getJson<MeltQuoteBolt11Response>(
      `/v1/melt/quote/bolt11/${encodeURIComponent(quoteId)}`
    );
  }

  async meltBolt11(req: {
    quote: string;
    inputs: PostSwapRequest["inputs"];
    outputs?: PostSwapRequest["outputs"];
    prefer_async?: boolean;
  }): Promise<MeltQuoteBolt11Response> {
    return this.postJson<MeltQuoteBolt11Response>("/v1/melt/bolt11", req);
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await this.fetchFn(`${this.mintUrl}${path}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Mint HTTP ${res.status} on ${path}: ${text}`);
    }
    return (await res.json()) as T;
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.mintUrl}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Mint HTTP ${res.status} on ${path}: ${text}`);
    }
    return (await res.json()) as T;
  }
}
