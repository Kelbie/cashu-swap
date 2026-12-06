import { MintClient, type FetchFn, type HealthResponse, type MintInfoStub } from "./mint.js";

/**
 * High-level Wallet facade.
 * Mirrors cashu-ts's Wallet: mostly stateless, delegating HTTP calls to MintClient.
 */
export class Wallet {
  readonly mint: MintClient;
  private info: MintInfoStub | null = null;

  constructor(mintUrl: string, fetchFn?: FetchFn) {
    this.mint = new MintClient(mintUrl, fetchFn);
  }

  /** Verify the Mint is reachable and cache its info stub. */
  async connect(): Promise<{ health: HealthResponse; info: MintInfoStub }> {
    const health = await this.mint.checkHealth();
    if (health.status !== "ok") {
      throw new Error(`Mint unhealthy: status=${health.status}`);
    }
    const info = await this.mint.getInfo();
    this.info = info;
    return { health, info };
  }

  get cachedInfo(): MintInfoStub | null {
    return this.info;
  }
}
