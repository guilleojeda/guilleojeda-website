const { createHash } = require("node:crypto");
const { GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");

const {
  makeContentReach,
  makeVideoStats,
  projectPrivateBuilder
} = require("./audience-content-reach.cjs");
const { PUBLIC_FAMILIES, validateOutput: validateCanonicalPublicOutput } = require("./content-stats-collector.cjs");

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/*
 * The snapshot is trusted only at the Aurora read boundary.  This projection
 * deliberately copies only the known public families, never configuration,
 * owner input, or raw measurement evidence.  It also rejects an unknown field
 * instead of silently leaking a future private field into the public object.
 */
function validatePublicGroup(family, group) {
  if (!PUBLIC_FAMILIES.includes(family) || !isObject(group)) return false;
  try {
    validateCanonicalPublicOutput({ schemaVersion: 1, groups: { [family]: group } });
    return true;
  } catch {
    return false;
  }
}

function parseNow(value) {
  const timestamp = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new TypeError("public projection requires a valid timestamp");
  return timestamp;
}

function clone(value) {
  return structuredClone(value);
}

function projectPublicSnapshot(snapshot, { now = new Date() } = {}) {
  if (!isObject(snapshot) || !isObject(snapshot.groups)) throw new TypeError("confirmed snapshot is invalid");
  const families = Object.keys(snapshot.groups);
  if (families.length === 0 || families.some((family) => !PUBLIC_FAMILIES.includes(family))) {
    throw new TypeError("confirmed snapshot contains an unsupported public family");
  }

  const groups = {};
  for (const family of families) {
    if (family === "contentReach" || family === "videos") continue;
    const group = snapshot.groups[family];
    if (!validatePublicGroup(family, group)) throw new TypeError(`invalid public group: ${family}`);
    groups[family] = clone(group);
  }

  // Builder views are a selected owner observation in schema 14+.  Resolve
  // that selection before calculating contentReach, then retain only the
  // public aggregate returned by the shared reach helper.
  if (isObject(snapshot.configuration) && snapshot.configuration.audienceReach?.builderAuthority === "private" &&
      snapshot.ownerInput?.status === "read") {
    const { group } = projectPrivateBuilder(snapshot.configuration, snapshot.ownerInput, groups);
    if (group === undefined) {
      // An explicit owner selection withdrawal supersedes a retained legacy
      // group.  Never let stale Builder bytes survive the new confirmed cut.
      delete groups.builderArticleViews;
    } else {
      if (!validatePublicGroup("builderArticleViews", group)) {
        throw new TypeError("invalid public group: builderArticleViews");
      }
      groups.builderArticleViews = clone(group);
    }
  }

  // contentReach is always derived from this same confirmed snapshot.  A
  // precomputed group without configuration and inventory is not a candidate
  // snapshot: accepting it would mask a partial SQL import.
  let reach = null;
  if (isObject(snapshot.configuration) && isObject(snapshot.articleInventory)) {
    try {
      reach = makeContentReach(snapshot.configuration, groups, snapshot.articleInventory,
        snapshot.articleReachFacts ?? {}, new Date(parseNow(now)), {
          ownerInput: snapshot.ownerInput,
          orders: snapshot.orders,
          socialViews: snapshot.socialViews,
          recordings: Array.isArray(snapshot.recordings) ? snapshot.recordings : []
        });
    } catch (error) {
      throw new TypeError(`unable to project confirmed content reach: ${error.message}`);
    }
  }
  if (!reach || !validatePublicGroup("contentReach", reach)) {
    throw new TypeError("confirmed snapshot has no valid content reach projection");
  }
  groups.contentReach = reach;
  if (snapshot.configuration.audienceReach) {
    groups.videos = makeVideoStats(snapshot.configuration, snapshot.ownerInput, snapshot.recordings);
  }
  const output = { schemaVersion: 1, groups };
  try {
    validateCanonicalPublicOutput(output);
  } catch (error) {
    throw new TypeError(`public projection failed canonical validation: ${error.message}`);
  }
  return output;
}

async function bodyToString(body) {
  if (typeof body === "string") return body;
  if (Buffer.isBuffer(body)) return body.toString("utf8");
  if (body && typeof body.transformToString === "function") return body.transformToString();
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  }
  throw new TypeError("public object body is unreadable");
}

function publicationError(message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = "OUTPUT_WRITE_FAILED";
  return error;
}

async function readExactObject(s3, bucket, key) {
  const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return bodyToString(response?.Body);
}

async function publishAudienceMeasurements({ readSnapshot, s3, bucket, key, now } = {}) {
  if (typeof readSnapshot !== "function" || !s3 || typeof s3.send !== "function" ||
      typeof bucket !== "string" || bucket === "" || typeof key !== "string" || key === "") {
    throw new TypeError("publishAudienceMeasurements requires snapshot reader, S3 client, bucket and key");
  }

  // Keep the read and projection together.  The reader owns the repeatable
  // read transaction and returns one confirmed candidate snapshot.
  const snapshot = await readSnapshot();
  const output = projectPublicSnapshot(snapshot, { now: now ?? new Date() });
  const body = JSON.stringify(output);
  const hash = createHash("sha256").update(body).digest("hex");
  const metadata = {
    "data-revision": String(snapshot.dataRevision ?? snapshot.data_revision ?? ""),
    "config-revision": String(snapshot.configRevision ?? snapshot.config_revision ?? ""),
    sha256: hash
  };
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: "application/json",
    CacheControl: "public,max-age=0,must-revalidate",
    Metadata: metadata
  });

  try {
    await s3.send(command);
  } catch (error) {
    try {
      const actual = await readExactObject(s3, bucket, key);
      if (actual === body) return { output, body, sha256: hash, confirmed: true };
    } catch {
      // A failed or ambiguous write is not a confirmed publication.
    }
    throw publicationError("public measurement publication failed", error);
  }

  // Confirm the effective object, including successful responses.  This makes
  // the returned receipt about bytes actually served by the destination, not
  // merely about the provider's Put response.
  try {
    const actual = await readExactObject(s3, bucket, key);
    if (actual !== body) throw new Error("public object readback differs from intended bytes");
  } catch (error) {
    throw publicationError("public measurement publication readback failed", error);
  }
  return { output, body, sha256: hash, confirmed: true };
}

module.exports = {
  PUBLIC_FAMILIES,
  projectPublicSnapshot,
  publishAudienceMeasurements,
  validatePublicGroup
};
