export function pathIntervalKey(row) {
  return `${row.surfaceId}\u0000${row.path}\u0000${row.validStart ?? ""}\u0000${row.validEnd ?? ""}`;
}

export function pathIdentityConflict(rows) {
  const owners = new Map();
  for (const row of rows) {
    const owner = row.publicationId ?? null;
    const key = pathIntervalKey(row);
    if (owners.has(key) && owners.get(key) !== owner) return { key, previousOwner: owners.get(key), owner };
    owners.set(key, owner);
  }
  return null;
}
