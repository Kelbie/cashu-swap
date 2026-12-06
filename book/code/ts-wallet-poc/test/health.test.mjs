import test from "node:test";
import assert from "node:assert/strict";
import { MintClient, Wallet } from "../dist/index.js";

function mockFetch(routes) {
  return async (input) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const hit = routes[url.pathname];
    if (!hit) {
      return new Response(JSON.stringify({ detail: "route not found", code: 10000 }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify(hit.body), {
      status: hit.status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

test("MintClient strips trailing slashes per NUT-00", () => {
  const mint = new MintClient("https://mint.example///");
  assert.equal(mint.mintUrl, "https://mint.example");
});

test("Wallet.connect verifies health and caches /v1/info", async () => {
  const fetchFn = mockFetch({
    "/health": { status: 200, body: { status: "ok", name: "test-mint", version: "0.1.0" } },
    "/v1/info": { status: 200, body: { name: "test-mint", version: "mastering-cashu/0.1.0" } },
  });

  const wallet = new Wallet("http://127.0.0.1:3338/", fetchFn);
  const { health, info } = await wallet.connect();

  assert.equal(health.status, "ok");
  assert.equal(info.name, "test-mint");
  assert.deepEqual(wallet.cachedInfo, info);
});

test("Wallet.connect rejects unhealthy mint", async () => {
  const fetchFn = mockFetch({
    "/health": { status: 200, body: { status: "degraded", name: "test-mint", version: "0.1.0" } },
  });

  const wallet = new Wallet("http://127.0.0.1:3338", fetchFn);
  await assert.rejects(() => wallet.connect(), /Mint unhealthy/);
});
