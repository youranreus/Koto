import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Run outside the GUI for a read-only smoke check. No SMAppService mutation.
const native = createRequire(import.meta.url)(resolve(process.argv[2]));
assert.equal(typeof native.register, "function");
assert.equal(typeof native.service, "function");
assert.equal(native.automation, undefined);
assert.equal(native.requestAutomation, undefined);
assert.equal(typeof native.disk, "function");
const ids = native.browsers();
assert.ok(Array.isArray(ids));
assert.ok(ids.every((id) => typeof id === "string" && id.length > 0));
assert.equal(ids.length, new Set(ids).size);
console.log("N-API load and browser enumeration OK", ids.length);
