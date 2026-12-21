const {
  normalizeCatalogTitle,
  publicArticleRows,
  projectCatalog
} = require("./audience-catalog-public.cjs");
const { isDeepStrictEqual } = require("node:util");

function hasText(value) {
  return typeof value === "string" && value.trim() !== "";
}

function textOrNull(value) {
  return hasText(value) ? value : null;
}

function valuesFromIdentityField(value) {
  if (hasText(value)) return [value];
  if (!Array.isArray(value)) return [];
  const values = [];
  for (const item of value) {
    if (hasText(item)) values.push(item);
    else if (item && typeof item === "object") {
      for (const key of ["value", "providerId", "id", "key"]) {
        if (hasText(item[key])) values.push(item[key]);
      }
    }
  }
  return values;
}

function sourceIdentityValues(row) {
  const values = [];
  for (const value of valuesFromIdentityField(row.providerId)) values.push(["provider", value]);
  for (const field of ["aliases", "sourceAliases", "identityAliases", "publicationKeys", "keys"]) {
    for (const value of valuesFromIdentityField(row[field])) values.push(["alias", value]);
  }
  // A URL is a source identity only when the source did not provide a stable
  // ID.  It is still a useful alias for a source ID when both are present.
  for (const field of ["url", "canonicalUrl", "canonical_url"]) {
    if (hasText(row[field])) values.push(["url", row[field]]);
  }
  for (const field of ["path", "canonicalPath", "canonical_path", "paths"]) {
    for (const value of valuesFromIdentityField(row[field])) values.push(["path", value]);
  }
  return [...new Map(values.map(([kind, value]) => [`${kind}\u0000${value}`, [kind, value]])).values()];
}

function sourceIdentityKeys(row) {
  if (!hasText(row?.sourceId)) return [];
  return sourceIdentityValues(row).flatMap(([kind, value]) => [
    `${row.sourceId}\u0000${kind}\u0000${value}`,
    // Aliases are evidence for the same source identity even when the
    // provider changed the key kind or promoted an alias to the current key.
    `${row.sourceId}\u0000identity\u0000${value}`
  ]);
}

function aliasMetadata(row) {
  return sourceIdentityValues(row)
    .filter(([kind]) => kind === "alias")
    .map(([, value]) => value)
    .sort();
}

function pathMetadata(row) {
  return sourceIdentityValues(row)
    .filter(([kind]) => kind === "path")
    .map(([, value]) => value)
    .sort();
}

function publicCopyKey(copy) {
  return JSON.stringify([
    copy?.sourceId ?? null, copy?.title ?? null, copy?.publishedAt ?? null,
    copy?.url ?? null, copy?.emailOnly === true
  ]);
}

function publicCopyFromRow(row) {
  return {
    sourceId: row?.sourceId ?? null,
    title: row?.title ?? null,
    publishedAt: row?.publishedAt ?? null,
    url: row?.url ?? null,
    emailOnly: row?.emailOnly === true || row?.channel === "email"
  };
}

function publicMetadataKey(row) {
  const copy = publicCopyFromRow(row);
  return JSON.stringify([
    copy.sourceId, copy.title, copy.publishedAt, copy.url, copy.emailOnly,
    row?.language ?? null
  ]);
}

function publicationMetadata(row) {
  return {
    id: row?.id ?? null,
    sourceId: row?.sourceId ?? null,
    providerId: textOrNull(row?.providerId),
    aliases: aliasMetadata(row),
    paths: pathMetadata(row),
    title: row?.title ?? null,
    language: row?.language ?? null,
    publishedAt: row?.publishedAt ?? null,
    url: row?.url ?? null,
    path: row?.path ?? null,
    channel: row?.channel ?? null,
    presence: row?.presence ?? null,
    policy: row?.policy ?? null
  };
}

function sameValue(left, right) {
  return isDeepStrictEqual(left, right);
}

function comparePublicationMetadata(left, right) {
  const leftMetadata = publicationMetadata(left);
  const rightMetadata = publicationMetadata(right);
  const fields = Object.keys(leftMetadata);
  return fields.filter((field) => !sameValue(leftMetadata[field], rightMetadata[field]));
}

function recordMap(records) {
  const map = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const id = hasText(record?.id) ? record.id : null;
    if (id !== null && !map.has(id)) map.set(id, record);
  }
  return map;
}

function pushDifference(differences, type, reason, details = {}) {
  differences.push({ type, reason, ...details });
}

function comparePublicCopies(baselineRecord, candidateRecord, differences) {
  const baselineCopies = Array.isArray(baselineRecord?.publications) ? baselineRecord.publications : [];
  const candidateCopies = Array.isArray(candidateRecord?.publications) ? candidateRecord.publications : [];
  const baselineByKey = new Map(baselineCopies.map((copy) => [publicCopyKey(copy), copy]));
  const candidateByKey = new Map(candidateCopies.map((copy) => [publicCopyKey(copy), copy]));
  const unmatchedBaseline = baselineCopies.filter((copy) => !candidateByKey.has(publicCopyKey(copy)));
  const unmatchedCandidate = candidateCopies.filter((copy) => !baselineByKey.has(publicCopyKey(copy)));
  const usedCandidate = new Set();

  // Pair one source's changed copy so the report says exactly what changed,
  // instead of hiding it as one removal and one addition.
  for (const baselineCopy of unmatchedBaseline) {
    const matchIndex = unmatchedCandidate.findIndex((candidateCopy, index) => {
      if (usedCandidate.has(index) || candidateCopy?.sourceId !== baselineCopy?.sourceId) return false;
      if (baselineCopy?.url !== null && baselineCopy?.url !== undefined &&
          candidateCopy?.url !== null && candidateCopy?.url !== undefined) {
        return baselineCopy.url === candidateCopy.url;
      }
      return true;
    });
    if (matchIndex >= 0) {
      const candidateCopy = unmatchedCandidate[matchIndex];
      usedCandidate.add(matchIndex);
      pushDifference(differences, "publication-copy", "metadata-changed", {
        sourceId: baselineCopy?.sourceId ?? candidateCopy?.sourceId ?? null,
        baseline: baselineCopy,
        candidate: candidateCopy
      });
    } else {
      pushDifference(differences, "publication-copy", "missing-in-candidate", {
        sourceId: baselineCopy?.sourceId ?? null,
        baseline: baselineCopy,
        candidate: null
      });
    }
  }
  unmatchedCandidate.forEach((candidateCopy, index) => {
    if (usedCandidate.has(index)) return;
    pushDifference(differences, "publication-copy", "added-in-candidate", {
      sourceId: candidateCopy?.sourceId ?? null,
      baseline: null,
      candidate: candidateCopy
    });
  });

  const baselineOrder = baselineCopies.map(publicCopyKey);
  const candidateOrder = candidateCopies.map(publicCopyKey);
  if (!sameValue(baselineOrder, candidateOrder) &&
      baselineOrder.length === candidateOrder.length &&
      baselineOrder.slice().sort().join("\u0000") === candidateOrder.slice().sort().join("\u0000")) {
    pushDifference(differences, "publication-copy", "order-changed", {
      sourceId: baselineCopies[0]?.sourceId ?? candidateCopies[0]?.sourceId ?? null,
      baseline: baselineCopies,
      candidate: candidateCopies
    });
  }
}

function comparePublicRecords(baseline, candidate, differences) {
  const baselineRecords = Array.isArray(baseline.records) ? baseline.records : [];
  const candidateRecords = Array.isArray(candidate.records) ? candidate.records : [];
  const baselineById = recordMap(baselineRecords);
  const candidateById = recordMap(candidateRecords);

  for (const [id, baselineRecord] of baselineById) {
    const candidateRecord = candidateById.get(id);
    if (!candidateRecord) {
      pushDifference(differences, "record", "missing-in-candidate", { id, baseline: baselineRecord, candidate: null });
      continue;
    }
    const changedFields = ["title", "language", "publishedAt"]
      .filter((field) => !sameValue(baselineRecord[field] ?? null, candidateRecord[field] ?? null));
    if (changedFields.length > 0) {
      pushDifference(differences, "record", "metadata-changed", {
        id, fields: changedFields, baseline: baselineRecord, candidate: candidateRecord
      });
    }
    comparePublicCopies(baselineRecord, candidateRecord, differences);
  }
  for (const [id, candidateRecord] of candidateById) {
    if (!baselineById.has(id)) {
      pushDifference(differences, "record", "added-in-candidate", { id, baseline: null, candidate: candidateRecord });
    }
  }

  const baselineOrder = baselineRecords.map((record) => record?.id ?? null);
  const candidateOrder = candidateRecords.map((record) => record?.id ?? null);
  if (!sameValue(baselineOrder, candidateOrder) && baselineOrder.length === candidateOrder.length &&
      baselineOrder.slice().sort().join("\u0000") === candidateOrder.slice().sort().join("\u0000")) {
    pushDifference(differences, "record", "order-changed", {
      baseline: baselineOrder, candidate: candidateOrder
    });
  }
}

function exclusionMatches(row, exclusions) {
  if (!Array.isArray(exclusions) || exclusions.length === 0) return false;
  const rowIdentityKeys = new Set(sourceIdentityKeys(row));
  for (const exclusion of exclusions) {
    if (hasText(exclusion) && (row?.url === exclusion || row?.providerId === exclusion)) return true;
    if (!exclusion || typeof exclusion !== "object") continue;
    if (hasText(exclusion.sourceId) && exclusion.sourceId !== row?.sourceId) continue;
    if (hasText(exclusion.id) && exclusion.id === row?.id) return true;
    if (hasText(exclusion.providerId) && rowIdentityKeys.has(`${row?.sourceId}\u0000provider\u0000${exclusion.providerId}`)) return true;
    if (hasText(exclusion.url) && rowIdentityKeys.has(`${row?.sourceId}\u0000url\u0000${exclusion.url}`)) return true;
    if (hasText(exclusion.path) && rowIdentityKeys.has(`${row?.sourceId}\u0000path\u0000${exclusion.path}`)) return true;
  }
  return false;
}

function withoutExclusions(rows, exclusions) {
  return Array.isArray(rows) ? rows.filter((row) => !exclusionMatches(row, exclusions)) : [];
}

function snapshotPublications(value) {
  if (Array.isArray(value.publications)) return value.publications;
  if (!Array.isArray(value.pages)) return [];
  return value.pages.flatMap((page) => {
    if (Array.isArray(page)) return page;
    if (Array.isArray(page?.publications)) return page.publications;
    if (Array.isArray(page?.rows)) return page.rows;
    return [];
  });
}

function normalizeSnapshot(snapshot, exclusions) {
  const value = Array.isArray(snapshot)
    ? { publications: snapshot }
    : snapshot && typeof snapshot === "object" ? snapshot : {};
  const publications = withoutExclusions(snapshotPublications(value), exclusions);
  const projected = Array.isArray(value.records) && exclusions.length === 0
    ? { records: value.records, counts: value.counts }
    : projectCatalog(publicArticleRows(publications));
  return {
    ...value,
    publications,
    records: Array.isArray(projected.records) ? projected.records : [],
    counts: projected.counts && typeof projected.counts === "object"
      ? projected.counts : { all: 0, en: 0, es: 0 }
  };
}

function comparePrivatePublications(baseline, candidate, differences) {
  const baselineRows = Array.isArray(baseline.publications) ? baseline.publications : [];
  const candidateRows = Array.isArray(candidate.publications) ? candidate.publications : [];
  const candidateKeys = candidateRows.map(sourceIdentityKeys);
  const baselineKeys = baselineRows.map(sourceIdentityKeys);
  const matchedCandidate = new Set();
  const matches = [];

  for (const [side, rows, keysByRow] of [["baseline", baselineRows, baselineKeys], ["candidate", candidateRows, candidateKeys]]) {
    const owners = new Map();
    keysByRow.forEach((keys, index) => {
      for (const key of keys) {
        const previous = owners.get(key);
        if (previous !== undefined && previous !== index) {
          pushDifference(differences, "publication", "identity-collision", {
            side, sourceId: rows[index]?.sourceId ?? rows[previous]?.sourceId ?? null,
            baseline: side === "baseline" ? [rows[previous], rows[index]] : null,
            candidate: side === "candidate" ? [rows[previous], rows[index]] : null
          });
        } else {
          owners.set(key, index);
        }
      }
    });
  }

  for (let baselineIndex = 0; baselineIndex < baselineRows.length; baselineIndex += 1) {
    const baselineRow = baselineRows[baselineIndex];
    const keys = baselineKeys[baselineIndex];
    if (keys.length === 0) {
      pushDifference(differences, "publication", "unidentified-baseline", {
        sourceId: baselineRow?.sourceId ?? null, baseline: baselineRow, candidate: null
      });
      continue;
    }
    let candidateIndex = candidateRows.findIndex((candidateRow, index) => {
      if (matchedCandidate.has(index)) return false;
      return keys.some((key) => candidateKeys[index].includes(key));
    });
    if (candidateIndex < 0 && hasText(baselineRow?.id)) {
      candidateIndex = candidateRows.findIndex((candidateRow, index) =>
        !matchedCandidate.has(index) && candidateRow?.id === baselineRow.id);
    }
    if (candidateIndex < 0) {
      const baselinePublicKey = publicMetadataKey(baselineRow);
      candidateIndex = candidateRows.findIndex((candidateRow, index) =>
        !matchedCandidate.has(index) && candidateRow?.sourceId === baselineRow?.sourceId &&
        publicMetadataKey(candidateRow) === baselinePublicKey);
    }
    if (candidateIndex < 0) {
      pushDifference(differences, "publication", "missing-in-candidate", {
        sourceId: baselineRow?.sourceId ?? null, baseline: baselineRow, candidate: null
      });
      continue;
    }
    matchedCandidate.add(candidateIndex);
    matches.push([baselineRow, candidateRows[candidateIndex]]);
  }

  for (let candidateIndex = 0; candidateIndex < candidateRows.length; candidateIndex += 1) {
    if (matchedCandidate.has(candidateIndex)) continue;
    const candidateRow = candidateRows[candidateIndex];
    if (candidateKeys[candidateIndex].length === 0) {
      pushDifference(differences, "publication", "unidentified-candidate", {
        sourceId: candidateRow?.sourceId ?? null, baseline: null, candidate: candidateRow
      });
    } else {
      pushDifference(differences, "publication", "added-in-candidate", {
        sourceId: candidateRow?.sourceId ?? null, baseline: null, candidate: candidateRow
      });
    }
  }

  for (const [baselineRow, candidateRow] of matches) {
    const fields = comparePublicationMetadata(baselineRow, candidateRow);
    if (fields.length === 0) continue;
    const baselineIdentity = new Set(sourceIdentityKeys(baselineRow));
    const candidateIdentity = new Set(sourceIdentityKeys(candidateRow));
    const identityChanged = [...baselineIdentity].every((key) => !candidateIdentity.has(key)) &&
      [...candidateIdentity].every((key) => !baselineIdentity.has(key));
    pushDifference(differences, "publication", identityChanged ? "identity-changed" : "metadata-changed", {
      sourceId: baselineRow?.sourceId ?? candidateRow?.sourceId ?? null,
      fields, baseline: baselineRow, candidate: candidateRow
    });
  }
}

function canonicalExclusions(value) {
  if (!Array.isArray(value)) return null;
  return value.map((item) => item && typeof item === "object" ? {
    sourceId: item.sourceId ?? null,
    providerId: item.providerId ?? null,
    url: item.url ?? null,
    path: item.path ?? null,
    id: item.id ?? null
  } : item).sort((left, right) => {
    const leftText = JSON.stringify(left);
    const rightText = JSON.stringify(right);
    return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
  });
}

/**
 * Compare an identified SQL catalog cut with another cut and retain a useful
 * row-level explanation for every difference.  `exclusions` is optional for a
 * real capture where an operator has explicitly documented source identities
 * outside the comparison; it never creates a private identity from a public
 * SHA or from a title.
 */
function reconcileCatalog({ baseline, candidate, exclusions = [] } = {}) {
  const exclusionList = Array.isArray(exclusions) ? exclusions : [];
  const left = normalizeSnapshot(baseline, exclusionList);
  const right = normalizeSnapshot(candidate, exclusionList);
  const differences = [];

  if (!sameValue(left.counts ?? null, right.counts ?? null)) {
    pushDifference(differences, "counts", "counts-changed", {
      baseline: left.counts ?? null, candidate: right.counts ?? null
    });
  }
  if (left.records.length !== right.records.length) {
    pushDifference(differences, "records", "total-changed", {
      baseline: left.records.length, candidate: right.records.length
    });
  }
  comparePublicRecords(left, right, differences);
  comparePrivatePublications(left, right, differences);

  const leftExclusions = canonicalExclusions(left.exclusions);
  const rightExclusions = canonicalExclusions(right.exclusions);
  if (leftExclusions !== null || rightExclusions !== null) {
    if (!sameValue(leftExclusions, rightExclusions)) {
      pushDifference(differences, "exclusions", "exclusions-changed", {
        baseline: leftExclusions, candidate: rightExclusions
      });
    }
  }

  return { ok: differences.length === 0, differences };
}

module.exports = {
  normalizeCatalogTitle,
  projectCatalog,
  reconcileCatalog
};
