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

export function pathStateConflict(rows, { rejectExactDuplicate = false } = {}) {
  const identity = pathIdentityConflict(rows);
  if (identity) return identity;
  const finite = rows.filter((row) => row.validStart && row.validEnd)
    .sort((left, right) => left.validStart.localeCompare(right.validStart) || left.validEnd.localeCompare(right.validEnd));
  for (let index = 1; index < finite.length; index += 1) {
    if (finite[index].validStart === finite[index - 1].validStart && finite[index].validEnd === finite[index - 1].validEnd) {
      if (rejectExactDuplicate) return { duplicate: true, key: pathIntervalKey(finite[index]) };
      continue;
    }
    if (finite[index].validStart < finite[index - 1].validEnd) {
      return { key: pathIntervalKey(finite[index]), previous: finite[index - 1], current: finite[index] };
    }
  }
  return null;
}

export function pendingPathCorrection(from, to) {
  return Boolean(from && to && to.publicationId !== null &&
    from.publicationId !== to.publicationId && from.validStart === null && from.validEnd === null &&
    to.validStart === null && to.validEnd === null && Object.keys(to.provenance ?? {}).length);
}

// A historical reimport is not a new succession. Only newly supplied evidence
// for the last dated owner may advance an existing current lookup.
export function routeOwnerAfterClaims(currentOwner, existing, proposed) {
  const finite = [...existing, ...proposed].filter((row) => row.validStart && row.validEnd);
  if (!finite.length) {
    if (currentOwner) return currentOwner;
    const owners = new Set(proposed.map((row) => row.publicationId).filter(Boolean));
    return owners.size === 1 ? [...owners][0] : null;
  }
  const lastEnd = finite.reduce((end, row) => row.validEnd > end ? row.validEnd : end, "");
  const owners = new Set(finite.filter((row) => row.validEnd === lastEnd).map((row) => row.publicationId));
  if (owners.size !== 1) return currentOwner;
  const latest = [...owners][0];
  if (!currentOwner) return latest;
  if (!latest || latest === currentOwner) return currentOwner;
  const prior = finite.filter((row) => row.publicationId === currentOwner);
  if (!prior.length) return currentOwner;
  const priorEnd = prior.reduce((end, row) => row.validEnd > end ? row.validEnd : end, "");
  const forward = finite.some((row) => row.publicationId === latest && row.validStart >= priorEnd);
  const fresh = proposed.some((row) => row.publicationId === latest && row.validStart && row.validEnd && Object.keys(row.provenance ?? {}).length &&
    !existing.some((old) => old.publicationId === row.publicationId && old.validStart === row.validStart && old.validEnd === row.validEnd));
  return forward && fresh ? latest : currentOwner;
}
