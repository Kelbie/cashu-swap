declare module "node:crypto" {
  export interface Hash {
    update(data: Uint8Array | string): Hash;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: "sha256"): Hash;
  export function createHmac(
    algorithm: "sha256" | "sha512",
    key: Uint8Array | string
  ): Hash;
  export function pbkdf2Sync(
    password: Uint8Array | string,
    salt: Uint8Array | string,
    iterations: number,
    keylen: number,
    digest: "sha512"
  ): Uint8Array;
  export function randomBytes(size: number): Uint8Array;
}
