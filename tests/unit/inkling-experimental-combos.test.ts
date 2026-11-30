import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createComboSchema } from "../../src/shared/validation/schemas/combo.ts";
const combos = JSON.parse(
  fs.readFileSync(new URL("../../scripts/inkling/experimental-combos.json", import.meta.url), "utf8")
);
test("the Inkling experimental combos are valid combo creations", () => {
  assert.ok(combos.length >= 1);
  for (const combo of combos) {
    const parsed = createComboSchema.safeParse(combo);
    assert.equal(parsed.success, true, JSON.stringify(parsed.success ? null : parsed.error.issues));
  }
});
test("every Inkling combo is single-leg, named experimental/, and advertises the slot window", () => {
  for (const combo of combos) {
    assert.match(combo.name, /^experimental\/inkling/);
    assert.deepEqual(combo.models, ["inkling/inkling-2-mini"]);
    assert.equal(combo.context_length, 163_840);
    assert.equal(combo.strategy, "priority");
  }
});
