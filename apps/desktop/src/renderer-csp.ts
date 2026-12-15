import { setNonce } from "get-nonce";
import { z } from "zod";

// Configure before the workspace imports protocol schemas. Zod otherwise probes
// dynamic compilation, which this renderer deliberately forbids.
z.config({ jitless: true });

// Radix scroll locking uses react-style-singleton. Give that stylesheet the
// document's own nonce without changing how arbitrary style tags are created.
const nonce = document.currentScript?.nonce;
if (nonce) setNonce(nonce);
