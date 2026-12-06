import { describe, expect, test } from "bun:test";
import { bech32m } from "@scure/base";
import { paymentRequest } from "./payment-request";

function tlv(tag: number, value: Uint8Array): Uint8Array {
  const out = new Uint8Array(3 + value.length);
  out[0] = tag;
  out[1] = (value.length >> 8) & 0xff;
  out[2] = value.length & 0xff;
  out.set(value, 3);
  return out;
}

describe("paymentRequest NUT-26 flag validation", () => {
  test("flags invalid single_use byte (0x02) as a NUT-26 fail", () => {
    const unit = tlv(0x03, new TextEncoder().encode("sat"));
    const badSingleUse = tlv(0x04, new Uint8Array([0x02]));
    const payload = new Uint8Array(unit.length + badSingleUse.length);
    payload.set(unit, 0);
    payload.set(badSingleUse, unit.length);

    const creqB = bech32m.encode("creqb", bech32m.toWords(payload), 2048).toUpperCase();
    const report = paymentRequest.inspect(creqB);
    const fail = report.checks.find((c) => c.level === "fail" && c.text.includes("single_use"));
    expect(fail).toBeDefined();
    expect(fail?.spec).toBe("NUT-26");
  });
});
