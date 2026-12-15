import assert from "node:assert/strict";
import test from "node:test";
import { summarizeQuantity, combineQuantities } from "../infra/audience-measurement.cjs";

const count = (overrides = {}) => ({ selectedCount: 1, knownSum: 7, hasNull: false,
  unassignedKnownSum: 0, unassignedHasNull: false, coverage: "complete", language: "all", unit: "views", ...overrides });
const result = (input) => {
  const { value, quantityStatus, coverage, basis } = summarizeQuantity(input);
  return [value, quantityStatus, coverage, basis];
};

test("a count preserves nulls, explicit zeros, capture limits and absence evidence", () => {
  for (const [input, expected] of [
    [count({ selectedCount: 2, hasNull: true }), [7, "partial", "complete", "observed"]],
    [count({ knownSum: 0, hasNull: true }), [null, "unknown", "complete", "observed"]],
    [count({ knownSum: null, hasNull: true }), [null, "unknown", "complete", "observed"]],
    [count({ knownSum: 0 }), [0, "complete", "complete", "observed"]],
    [count({ coverage: "partial" }), [7, "partial", "partial", "observed"]],
    [count({ knownSum: 0, coverage: "partial" }), [null, "unknown", "partial", "observed"]],
    [count({ coverage: "unknown" }), [7, "partial", "unknown", "observed"]],
    [count({ selectedCount: 0, knownSum: null, absenceEntitled: true }), [0, "complete", "complete", "observed"]],
    [count({ selectedCount: 0, knownSum: null }), [null, "unknown", "complete", "observed"]],
    [count({ selectedCount: 0, knownSum: 0 }), [null, "unknown", "complete", "observed"]],
    [count({ hasNull: true, basis: "conditional" }), [7, "partial", "complete", "conditional"]],
    [count({ notApplicable: true }), [null, "not-applicable", "complete", "observed"]],
  ]) assert.deepEqual(result(input), expected);
});

test("a missing witness cannot certify a complete count or a zero", () => {
  for (const key of ["selectedCount", "knownSum", "hasNull", "coverage"]) {
    const input = count();
    delete input[key];
    assert.equal(summarizeQuantity(input).value, null, key);
    assert.equal(summarizeQuantity(input).quantityStatus, "unknown", key);
  }
  for (const language of ["es", "en"]) {
    for (const key of ["unassignedKnownSum", "unassignedHasNull"]) {
      const input = count({ language });
      delete input[key];
      assert.equal(summarizeQuantity(input).quantityStatus, "unknown", key);
    }
  }
});

test("classification uncertainty is symmetric and retains the independent Both count", () => {
  for (const language of ["es", "en"]) {
    assert.deepEqual(result(count({ language, unassignedKnownSum: 9 })), [7, "partial", "complete", "observed"]);
    assert.deepEqual(result(count({ language, knownSum: 0, unassignedKnownSum: 9 })), [null, "unknown", "complete", "observed"]);
    assert.deepEqual(result(count({ language, unassignedHasNull: true })), [7, "partial", "complete", "observed"]);
    assert.deepEqual(result(count({ language, knownSum: 0 })), [0, "complete", "complete", "observed"]);
  }
  assert.deepEqual(result(count({ knownSum: 16, unassignedKnownSum: 9 })), [16, "complete", "complete", "observed"]);
});

// Test evidence is formed from original rows. No displayed value is used to
// compose groups, so an unknown zero can never erase its null witness.
function evidence(rows, language, coverage) {
  const selected = rows.filter(row => language === "all" || row.language === language);
  const known = selected.filter(row => row.value !== null);
  const unassigned = rows.filter(row => row.language === "unassigned");
  return count({ language, coverage, selectedCount: selected.length,
    knownSum: known.length ? known.reduce((sum, row) => sum + row.value, 0) : null,
    hasNull: selected.some(row => row.value === null),
    unassignedKnownSum: unassigned.reduce((sum, row) => sum + (row.value ?? 0), 0),
    unassignedHasNull: unassigned.some(row => row.value === null), absenceEntitled: true });
}

test("disjoint SQL groups preserve the count under every partition and language", () => {
  for (const es of [null, 0, 7]) for (const en of [null, 0, 7]) for (const unassigned of [null, 0, 7]) {
    const rows = [{ language: "es", value: es }, { language: "en", value: en }, { language: "unassigned", value: unassigned }];
    for (const language of ["all", "es", "en"]) for (const coverage of ["complete", "partial"]) {
      const together = summarizeQuantity(evidence(rows, language, coverage));
      for (const order of [rows, rows.slice().reverse()]) for (let split = 0; split <= order.length; split++) {
        const parts = [evidence(order.slice(0, split), language, coverage), evidence(order.slice(split), language, coverage)];
        const joined = combineQuantities(parts, { language, coverage, absenceEntitled: true, unit: "views" });
        for (const field of ["value", "quantityStatus", "coverage", "basis", "selectedCount", "knownSum", "hasNull", "unassignedKnownSum", "unassignedHasNull"]) {
          assert.deepEqual(joined[field], together[field], JSON.stringify({ rows, language, coverage, split, field }));
        }
      }
    }
  }
});

test("composition keeps missing evidence and mixed origins visible", () => {
  const incomplete = count();
  delete incomplete.hasNull;
  assert.equal(combineQuantities([count(), incomplete], { coverage: "complete" }).quantityStatus, "unknown");
  assert.equal(combineQuantities([count({ basis: "observed" }), count({ basis: "conditional" })], { coverage: "complete" }).basis, "mixed");
  assert.equal(combineQuantities([{ value: 0, status: "complete" }], { coverage: "complete" }).quantityStatus, "unknown");
});
