"use strict";

// SQL supplies evidence for one population before filtering display rows.
// Only this calculation decides whether a count is complete, partial or unknown.
function summarizeQuantity(input = {}) {
  const reasons = Array.isArray(input.reasons ?? input.causes)
    ? [...new Set((input.reasons ?? input.causes).filter(reason => typeof reason === "string" && reason))] : [];
  const numeric = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const language = input.language ?? "all";
  const coverage = input.coverage ?? "unknown";
  const countValid = Number.isSafeInteger(input.selectedCount) && input.selectedCount >= 0;
  const sumValid = input.knownSum === null || numeric(input.knownSum);
  const nullValid = typeof input.hasNull === "boolean";
  const coverageValid = ["complete", "partial", "unknown", "unavailable", "not-applicable"].includes(input.coverage);
  const classified = language === "en" || language === "es";
  const languageValid = !classified || (numeric(input.unassignedKnownSum) && typeof input.unassignedHasNull === "boolean");
  const missing = !countValid || !sumValid || !nullValid || !coverageValid || !languageValid;
  if (!countValid) reasons.push("missing-selected-count");
  if (!sumValid) reasons.push("missing-known-sum");
  if (!nullValid) reasons.push("missing-null-witness");
  if (!coverageValid) reasons.push("missing-coverage");
  if (!languageValid) reasons.push("missing-language-witness");
  const unclassified = classified && (input.unassignedKnownSum > 0 || input.unassignedHasNull === true);
  const incomplete = input.hasNull === true || unclassified ||
    language === "all" && input.unassignedHasNull === true || coverage !== "complete";
  const inconsistent = countValid && input.selectedCount === 0 && numeric(input.knownSum) && input.knownSum > 0;
  if (inconsistent) reasons.push("quantity-without-selected-rows");
  const absentZero = input.absenceEntitled === true && input.selectedCount === 0;
  let status = "unknown";
  let value = null;
  if (input.notApplicable === true || input.quantityStatus === "not-applicable") status = "not-applicable";
  else if (!missing && !inconsistent) {
    if (incomplete) {
      if (input.knownSum > 0) { value = input.knownSum; status = "partial"; }
    } else if (numeric(input.knownSum) && input.selectedCount > 0 || absentZero) {
      value = input.knownSum ?? 0;
      status = "complete";
    }
  }
  if (input.hasNull === true) reasons.push("null-quantity");
  if (unclassified) reasons.push("unresolved-language-quantity");
  if (coverage !== "complete") reasons.push("coverage-" + coverage);
  if (status === "unknown" && !reasons.length) reasons.push("absence-unproven");
  return { ...input, value, status, quantityStatus: status, coverage,
    basis: input.basis ?? "observed", reasons: [...new Set(reasons)],
    selectedCount: countValid ? input.selectedCount : null,
    knownSum: sumValid ? input.knownSum : null };
}

// Parts are disjoint evidence groups for the same question, never pages or
// displayed values. Callers resolve the required interval union as coverage.
function combineQuantities(parts, context = {}) {
  if (!Array.isArray(parts) || parts.length === 0) return summarizeQuantity(context);
  const coverage = context.coverage ?? (parts.every(part => part.coverage === "complete") ? "complete"
    : parts.every(part => part.coverage === "unknown") ? "unknown" : "partial");
  const numericSums = parts.filter(part => typeof part.knownSum === "number").map(part => part.knownSum);
  const completeInputs = parts.every(part => Number.isSafeInteger(part.selectedCount) && part.selectedCount >= 0 &&
    Object.hasOwn(part, "knownSum") && (part.knownSum === null || typeof part.knownSum === "number" && Number.isFinite(part.knownSum) && part.knownSum >= 0) &&
    typeof part.hasNull === "boolean");
  const language = context.language ?? parts[0].language ?? "all";
  const languageInputs = language === "all" || parts.every(part => typeof part.unassignedKnownSum === "number" && part.unassignedKnownSum >= 0 &&
    typeof part.unassignedHasNull === "boolean");
  const bases = new Set(parts.map(part => part.basis ?? "observed"));
  return summarizeQuantity({ ...context, language, coverage,
    unit: context.unit ?? parts[0].unit,
    basis: context.basis ?? (bases.size === 1 ? [...bases][0] : "mixed"),
    selectedCount: completeInputs ? parts.reduce((sum, part) => sum + part.selectedCount, 0) : null,
    knownSum: numericSums.length ? numericSums.reduce((sum, value) => sum + value, 0) : null,
    hasNull: parts.some(part => part.hasNull === true),
    unassignedKnownSum: languageInputs ? parts.reduce((sum, part) => sum + (part.unassignedKnownSum ?? 0), 0) : undefined,
    unassignedHasNull: languageInputs ? parts.some(part => part.unassignedHasNull === true) : undefined,
    absenceEntitled: context.absenceEntitled === true,
    reasons: parts.flatMap(part => part.reasons ?? part.causes ?? []) });
}

module.exports = { summarizeQuantity, combineQuantities };
