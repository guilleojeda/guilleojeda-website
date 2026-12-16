const lookupBase = "https://audience-path-lookup.invalid";

function boundedPathInput(value, maxBytes) {
  if (typeof value !== "string" || !value || Buffer.byteLength(value) > maxBytes) throw new TypeError("Invalid path");
  if (!value.startsWith("/") && !value.startsWith("https://")) throw new TypeError("Invalid path");
  return value;
}

export function nativePathname(value, { maxBytes = 1400 } = {}) {
  const input = boundedPathInput(value, maxBytes);
  return new URL(input, lookupBase).pathname || "/";
}

export function nativePathLookup(value, options = {}) {
  const pathname = nativePathname(value, options);
  return pathname.length > 1 ? pathname.replace(/\/+$/u, "") || "/" : pathname;
}
