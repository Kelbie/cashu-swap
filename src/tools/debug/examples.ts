// Test vectors from the NUTs (tests/18-tests.md, tests/26-test.md) and BOLT11, plus demo data:
// the demo invoice is signed by a throwaway key and the mint is real, but nothing here is payable.

const demoInvoice =
  "lnbc210u1p4tmg5qpp5ncqwjwfcy89509mpe06nusuaygvsn08fj66l4v2qdpsph4u2td2qsp54vw4r8y6mtth6kh64fmacpkx8yg7j5z9kvas904ujy0fq5gsc7esdpvgekxzapqwa5xjar99ssyketvvf5k2fmnyppk7enxv4jsxqxfvcqcqcqzys9qzsqaqh2p6ppuat63k0uldna657hjjr9x9qyywhmupc2camnfjgc8zes3zyd05q8u9y5sr5tsxh0y77dgpt06j3pwxuejqxm7l95mfzdgssq4pf52n";
const demoCashu =
  "CREQB1QYQQKCM0VENX2EFDXQCRGVSZQQYQQQQQQQQQQ5SGQVQQZQQYQQQSZPGQYF58GARSWVAZ7TMDD9H8GTNDD9HXJCNFW3EJUCMPWD5Z7SNFW33K76TWQCQPK3NVV96ZQAMGD96X2TPQFDJKCCNFV5NHXGZRDANXVET9KRV24Q";

/** `start` puts an example on the start screen, under the name it goes by there. */
export const examples: { label: string; value: string; start?: string }[] = [
  {
    label: "bitcoin: link · on-chain, Lightning and Cashu",
    start: "Unified Bitcoin link",
    value: `bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.00021&label=Kelbie%27s%20Coffee&lightning=${demoInvoice}&creq=${demoCashu}`,
  },
  { label: "Lightning invoice", start: "Lightning invoice", value: demoInvoice },
  {
    label: "Lightning invoice · expired",
    value:
      "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh",
  },
  { label: "Lightning offer", value: "lno1pgx9getnwss8vetrw3hhyuckyypwa3eyt44h6txtxquqh7lz5djge4afgfjn7k4rgrkuag0jsd5xvxg" },
  { label: "Lightning address", value: "satoshi@example.com" },
  { label: "Taproot address", value: "bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297" },
  { label: "Cashu request · creqB", start: "Cashu request", value: demoCashu },

  {
    label: "creqA · POST",
    value:
      "creqApWF0gaJhdGRwb3N0YWF4H2h0dHBzOi8vYXBpLmV4YW1wbGUuY29tL3JlY2VpdmVhaWhhMmMxMmY0NWFhGDJhdWNzYXRhbYF4GWh0dHBzOi8vY2FzaHUuZXhhbXBsZS5jb20=",
  },
  {
    label: "creqA · P2PK",
    value:
      "creqApWFpaGM5ZTQ1ZDJhYWEZAfRhdWNzYXRhbYF4GGh0dHBzOi8vbWludC5leGFtcGxlLmNvbWVudXQxMKNha2RQMlBLYWR4QjAyYzNiNWJiMjdlMzYxNDU3YzkyZDkzZDc4ZGQ3M2QzZDUzNzMyMTEwYjJjZmU4YjUwZmJjMGFiYzYxNWU5YzMzMWF0gYJndGltZW91dGQzNjAw",
  },
  {
    label: "creqB · HTLC (malformed hash)",
    value:
      "CREQB1QYQQJ6R5D3347AR9WD6QYQQGQQQQQQQQQQP7SQCQQYQQ2QQCDP68GURN8GHJ7MTFDE6ZUETCV9KHQMR99E3K7MGXQQF5S4ZVGVSXCMMRDDJKGGRSV9UK6ETWWSYQPTGPQQQSZQSQGFS46VR9XCMRSV3SVFNXYDP3XGERZVNRVCMKZC3NV3JKYVP5X5UKXEFJ8QEXZVTZXQ6XVERPXUMX2CFKXQERVCFKXAJNGVTPV5ERVE3NV33SXQQ5PPKX7CMTW35K6EG2XYMNQVPSXQCRQVPSQVQY5PNJV4N82MNYGGCRXVEJ8QCKXVEHXCMNWETPXGMNXETZXUCNSVMZXUURXVPKXANR2V35XSUNXVM9VCMNSEPCVVEKVVF4VGCKZDEHVD3RYDPKXQUNJCEJXEJS4EHJHC",
  },

  {
    label: "Payment payload",
    value: JSON.stringify(
      {
        id: "b7a90176",
        memo: "Thanks!",
        mint: "https://8333.space:3338",
        unit: "sat",
        proofs: [
          { id: "009a1f293253e41e", amount: 8, secret: "acc12435e7b8484c3cf1850149218af90f716a52bf4a5ed347e48ecc13f77388", C: "0244538319de485d55bed3b29a642bee5879375ab9e7a620e11e48ba482421f3cf" },
          { id: "009a1f293253e41e", amount: 2, secret: "1323d3d4707a58ad2e23ada4e9f1f49f5a5b4ac7b708eb0d61f738f48307e8ee", C: "023456aa110d84b4ac747aebd82c3b005aca50bf457ebd5737a4414fac3ae7d94d" },
        ],
      },
      null,
      2,
    ),
  },
];
