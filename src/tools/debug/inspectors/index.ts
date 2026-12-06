import type { Inspector } from "../inspect";
import { bip321 } from "./bip321";
import { bolt11, bolt12, lnurl } from "./lightning";
import { onchain } from "./onchain";
import { paymentPayload } from "./payment-payload";
import { paymentRequest } from "./payment-request";

/** Tried in order; the first whose detect() accepts the input inspects it. */
export const inspectors: Inspector[] = [bip321, paymentRequest, paymentPayload, bolt11, bolt12, lnurl, onchain];
