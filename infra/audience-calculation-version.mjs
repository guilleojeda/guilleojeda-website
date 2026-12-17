// Increment when a private read's attribution or calculation semantics change.
// This invalidates cursors and dependent requests even when the underlying
// catalog and measurements have not changed.
export const CALCULATION_VERSION = 7;
