const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const RECORDING_SCOPES = new Set(["attributable", "full-event", "unverified"]);
const RECORDING_LANGUAGES = new Set(["en", "es", "unassigned"]);
const MAX_RECORDINGS = 100;
const MAX_TALK_IDS = 100;
const MAX_EVIDENCE_LENGTH = 2_000;

class AudienceReachSelectorError extends Error {
  constructor(message) {
    super(`Invalid audience reach selector: ${message}`);
    this.name = "AudienceReachSelectorError";
    this.code = "AUDIENCE_REACH_SELECTOR_INVALID";
  }
}

function invalid(message) {
  throw new AudienceReachSelectorError(message);
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, keys) {
  return isObject(value) && Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

function validVideoTitle(value) {
  return typeof value === "string" && value.trim() !== "" && value.length <= 512 &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function validVideoPublications(rows) {
  if (!Array.isArray(rows)) return false;
  const ids = new Set();
  for (const row of rows) {
    if (!exactKeys(row, ["videoId", "title", "language"]) ||
        typeof row.videoId !== "string" || !YOUTUBE_ID_PATTERN.test(row.videoId) || ids.has(row.videoId) ||
        !validVideoTitle(row.title) || !RECORDING_LANGUAGES.has(row.language)) return false;
    ids.add(row.videoId);
  }
  return true;
}

function assertNonEmptyString(value, label, maxLength = Infinity) {
  if (typeof value !== "string" || value.trim() === "" || value.trim() !== value) {
    invalid(`${label} must be a non-empty string`);
  }
  if (value.length > maxLength) invalid(`${label} is too long`);
}

function canonicalYouTubeVideoId(value, label = "videoId") {
  assertNonEmptyString(value, label);
  if (YOUTUBE_ID_PATTERN.test(value)) return value;

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    invalid(`${label} must be a canonical YouTube video ID or URL`);
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port ||
      !["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].includes(host) ||
      parsed.hash) {
    invalid(`${label} must identify a YouTube video`);
  }

  let id = null;
  if (host === "youtu.be") {
    if (/^\/[^/]+\/?$/.test(parsed.pathname)) id = parsed.pathname.slice(1).replace(/\/$/, "");
  } else if (parsed.pathname === "/watch") {
    id = parsed.searchParams.get("v");
  } else if (/^\/(?:live|embed)\/[^/]+\/?$/.test(parsed.pathname)) {
    id = parsed.pathname.split("/").filter(Boolean).at(-1);
  }
  if (!id || !YOUTUBE_ID_PATTERN.test(id)) invalid(`${label} must identify a canonical YouTube video ID`);
  return id;
}

function validateTalkIds(value, knownTalkIds, label) {
  if (!Array.isArray(value) || value.length > MAX_TALK_IDS) invalid(`${label} must be an array`);
  const seen = new Set();
  for (const [index, talkId] of value.entries()) {
    assertNonEmptyString(talkId, `${label}[${index}]`, 256);
    if (seen.has(talkId)) invalid(`${label} contains duplicate talk ID ${talkId}`);
    seen.add(talkId);
    if (knownTalkIds && !knownTalkIds.has(talkId)) invalid(`${label} references unknown talk ID ${talkId}`);
  }
  return [...value];
}

function validateAudienceReachSelection(value, options = {}) {
  const knownTalkIds = options.knownTalkIds ?? null;
  if (!exactKeys(value, ["builderAuthority", "recordings"]) || value.builderAuthority !== "private") {
    invalid("selection must contain private builderAuthority and recordings only");
  }
  if (!Array.isArray(value.recordings) || value.recordings.length > MAX_RECORDINGS) {
    invalid("recordings must be an array with at most 100 records");
  }

  const videoIds = new Set();
  const recordings = value.recordings.map((record, index) => {
    const label = `recording ${index}`;
    const linked = isObject(record) && Object.hasOwn(record, "deliveryIds");
    if (!exactKeys(record, ["videoId", "talkIds", "language", "scope", "evidence", ...(linked ? ["deliveryIds"] : [])])) {
      invalid(`${label} must contain only videoId, talkIds, optional deliveryIds, language, scope, and evidence`);
    }
    assertNonEmptyString(record.videoId, `${label} videoId`, 11);
    if (!YOUTUBE_ID_PATTERN.test(record.videoId)) {
      invalid(`${label} videoId must be a canonical 11-character YouTube ID`);
    }
    if (videoIds.has(record.videoId)) invalid(`duplicate recording video ID ${record.videoId}`);
    videoIds.add(record.videoId);
    if (!RECORDING_LANGUAGES.has(record.language)) invalid(`${label} language is unsupported`);
    if (!RECORDING_SCOPES.has(record.scope)) invalid(`${label} scope is unsupported`);
    assertNonEmptyString(record.evidence, `${label} evidence`, MAX_EVIDENCE_LENGTH);
    const talkIds = validateTalkIds(record.talkIds, knownTalkIds, `${label} talkIds`);
    if (linked) {
      const ids = record.deliveryIds;
      if (!Array.isArray(ids) || new Set(ids).size !== ids.length ||
          ids.some(id => typeof id !== "string" || !/^[^/]+\/.+$/.test(id) ||
            (options.knownDeliveryIds && !options.knownDeliveryIds.has(id)))) invalid(`${label} has invalid deliveryIds`);
      const parents = new Set(ids.map(id => id.split("/")[0]));
      if (parents.size !== talkIds.length || talkIds.some(id => !parents.has(id))) {
        invalid(`${label} deliveryIds must match talkIds`);
      }
    }
    return {
      videoId: record.videoId,
      talkIds,
      ...(linked ? { deliveryIds: [...record.deliveryIds] } : {}),
      language: record.language,
      scope: record.scope,
      evidence: record.evidence
    };
  });
  return { builderAuthority: "private", recordings };
}

module.exports = {
  AudienceReachSelectorError,
  RECORDING_LANGUAGES,
  RECORDING_SCOPES,
  YOUTUBE_ID_PATTERN,
  MAX_EVIDENCE_LENGTH,
  validVideoTitle,
  validVideoPublications,
  canonicalYouTubeVideoId,
  validateAudienceReachSelection,
  // Keep a descriptive alias for the worker integration point.
  parseAudienceReachSelection: validateAudienceReachSelection
};
