const ACCOUNT = "719535286359";
const REGION = "us-east-1";

const clusterArnPattern = new RegExp(`^arn:aws:rds:${REGION}:${ACCOUNT}:cluster:guilleojeda-audience-aurora-[a-z0-9-]+$`, "u");
const secretArnPattern = new RegExp(`^arn:aws:secretsmanager:${REGION}:${ACCOUNT}:secret:[a-zA-Z0-9/_+=.@-]+$`, "u");
const rdsSecretArnPattern = new RegExp(`^arn:aws:secretsmanager:${REGION}:${ACCOUNT}:secret:rds!cluster-[a-zA-Z0-9-]+$`, "u");
const roleArnPattern = new RegExp(`^arn:aws:iam::${ACCOUNT}:role/[A-Za-z0-9+=,.@_/-]+$`, "u");
const candidateBucketPattern = /^guilleojeda-website-audiencedatabucket-[a-z0-9]+$/u;
const productionBucketPattern = /^guilleojeda-website-sitebucket-[a-z0-9]+$/u;
const candidateDatabasePattern = /^audience_catalog_test_[a-z0-9_]{1,36}$/u;
const targetNames = new Set(["candidate", "production", "test"]);
const candidateKey = "audience/candidate/v1/public/current.json";
const productionKey = "content-stats/v1/current.json";
const productionDatabase = "audience_production";
// These versions are registered by audience-catalog-store.sql and
// audience-measurements.sql. Keep target validation tied to the migrations,
// rather than accepting an arbitrary positive version from the environment.
const catalogMigrationVersion = 4;
const measurementsMigrationVersion = 5;
// These are the credentials used by the operator CLIs. The scheduled
// collector and hosted reader bind their own /collector and /reader secrets in
// their respective runtimes and do not invoke the mutating CLI.
const roleSecretNames = Object.freeze({
  catalog: "operator",
  measurements: "operator",
  publication: "operator",
  collector: "collector",
  reader: "reader",
  // Migrations run with the RDS-managed cluster credential (or the reviewed
  // migration secret), never with an application/operator login.
  migration: "migration",
});

function failure(code, cause) {
  return Object.assign(new Error(code, cause ? { cause } : undefined), { code });
}

function value(env, name) {
  const candidate = env?.[name];
  return typeof candidate === "string" ? candidate.trim() : candidate;
}

function firstValue(env, names) {
  for (const name of names) {
    const candidate = value(env, name);
    if (candidate !== undefined && candidate !== null && candidate !== "") return candidate;
  }
  return undefined;
}

function targetValue(env, kind, database) {
  const suffix = kind.toUpperCase();
  const scoped = value(env, `AUDIENCE_${suffix}_TARGET`);
  const generic = value(env, "AUDIENCE_TARGET");
  const catalog = value(env, "AUDIENCE_CATALOG_TARGET");
  if (scoped && generic && scoped !== generic) throw failure("AUDIENCE_TARGET_MIXED");
  if (scoped && catalog && scoped !== catalog) throw failure("AUDIENCE_TARGET_MIXED");
  const selected = scoped ?? generic ?? catalog;
  if (selected !== undefined) {
    if (!targetNames.has(selected)) throw failure("AUDIENCE_TARGET_INVALID");
    return selected;
  }

  // Existing disposable candidate runs predate the explicit target marker.
  // Infer only those safe local/candidate names. Production never receives an
  // implicit target, so an operator cannot accidentally write a new database.
  if (database && candidateDatabasePattern.test(database)) return "test";
  if (database === "audience_candidate") return "candidate";
  if (database === undefined || database === null || database === "") return null;
  throw failure(["catalog", "migration"].includes(kind) ? "CATALOG_TARGET_INVALID" : "MEASUREMENT_TARGET_INVALID");
}

function roleArn(env, kind, target) {
  const suffix = kind.toUpperCase();
  const selected = firstValue(env, [`AUDIENCE_${suffix}_ROLE_ARN`, "AUDIENCE_ROLE_ARN"]);
  if (selected !== undefined && !roleArnPattern.test(selected)) throw failure("AUDIENCE_ROLE_INVALID");
  return selected ?? null;
}

function secretRoleMatches(secretArn, kind, target) {
  if (target !== "production") {
    return !/^guilleojeda-audience\/(reader|collector|operator|migration)(?:-|$)/u.test(secretArn?.split(":secret:")[1] ?? "");
  }
  if (kind === "migration") {
    if (rdsSecretArnPattern.test(secretArn ?? "")) return true;
    const migrationName = secretArn?.split(":secret:")[1] ?? "";
    return /^guilleojeda-audience\/migration(?:-[A-Za-z0-9]+)?$/u.test(migrationName);
  }
  const role = roleSecretNames[kind];
  const name = secretArn?.split(":secret:")[1] ?? "";
  return new RegExp(`^guilleojeda-audience/${role}(?:-[A-Za-z0-9]+)?$`, "u").test(name);
}

function validateTargetAgreement(env, kind, target) {
  const values = [
    value(env, "AUDIENCE_TARGET"),
    value(env, "AUDIENCE_CATALOG_TARGET"),
    value(env, "AUDIENCE_MEASUREMENTS_TARGET"),
    value(env, "AUDIENCE_PUBLICATION_TARGET"),
    value(env, "AUDIENCE_COLLECTOR_TARGET"),
    value(env, "AUDIENCE_READER_TARGET"),
  ].filter(Boolean);
  if (values.some((candidate) => candidate !== target)) throw failure("AUDIENCE_TARGET_MIXED");
  return target;
}

function expectedSchemaVersion(kind) {
  if (kind === "catalog") return catalogMigrationVersion;
  if (kind === "measurements" || kind === "collector" || kind === "reader" || kind === "publication" || kind === "migration") {
    return measurementsMigrationVersion;
  }
  return null;
}

export function resolveCatalogTarget(env = process.env, { kind = "catalog" } = {}) {
  const database = value(env, "AUDIENCE_CATALOG_DATABASE");
  const target = targetValue(env, kind, database);
  if (!target) return null;
  validateTargetAgreement(env, kind, target);

  const resourceArn = value(env, "AUDIENCE_CATALOG_CLUSTER_ARN");
  const secretArn = value(env, "AUDIENCE_CATALOG_SECRET_ARN");
  if (!database || !resourceArn || !secretArn || !clusterArnPattern.test(resourceArn) ||
      !(secretArnPattern.test(secretArn) || rdsSecretArnPattern.test(secretArn))) {
    throw failure("AUDIENCE_CATALOG_TARGET_INVALID");
  }
  if (target === "test" && !candidateDatabasePattern.test(database)) throw failure("AUDIENCE_TARGET_INVALID");
  if (target === "candidate" && database !== "audience_candidate") throw failure("AUDIENCE_TARGET_INVALID");
  if (target === "production" && database !== productionDatabase) {
    throw failure("AUDIENCE_TARGET_INVALID");
  }
  if (!secretRoleMatches(secretArn, kind, target)) throw failure("AUDIENCE_ROLE_SECRET_INVALID");
  const scopedSchemaName = kind === "catalog" ? "AUDIENCE_CATALOG_SCHEMA_VERSION"
    : kind === "migration" ? null : "AUDIENCE_MEASUREMENTS_SCHEMA_VERSION";
  const scopedSchemaVersion = scopedSchemaName ? value(env, scopedSchemaName) : undefined;
  const genericSchemaVersion = value(env, "AUDIENCE_SCHEMA_VERSION");
  if (scopedSchemaVersion !== undefined && genericSchemaVersion !== undefined && scopedSchemaVersion !== genericSchemaVersion) {
    throw failure("AUDIENCE_SCHEMA_INVALID");
  }
  const configuredSchemaVersion = scopedSchemaVersion ?? genericSchemaVersion;
  const migrationVersion = configuredSchemaVersion === undefined ? null : Number(configuredSchemaVersion);
  const validGenericCatalogVersion = kind === "catalog" && scopedSchemaVersion === undefined &&
    genericSchemaVersion !== undefined && [catalogMigrationVersion, measurementsMigrationVersion].includes(migrationVersion);
  if (configuredSchemaVersion !== undefined && (!/^\d+$/u.test(configuredSchemaVersion) ||
      validGenericCatalogVersion === false && migrationVersion !== expectedSchemaVersion(kind))) {
    throw failure("AUDIENCE_SCHEMA_INVALID");
  }
  return {
    target,
    database,
    resourceArn,
    secretArn,
    roleArn: roleArn(env, kind, target),
    roleSecretName: target === "production" ? roleSecretNames[kind] : null,
    schemaVersion: configuredSchemaVersion === undefined ? null : Number(configuredSchemaVersion),
  };
}

export function resolveMeasurementTarget(env = process.env) {
  return resolveCatalogTarget(env, { kind: "measurements" });
}

export function resolveMigrationTarget(env = process.env) {
  return resolveCatalogTarget(env, { kind: "migration" });
}

export function resolveCollectorTarget(env = process.env) {
  return resolveCatalogTarget(env, { kind: "collector" });
}

export function resolveReaderTarget(env = process.env) {
  return resolveCatalogTarget(env, { kind: "reader" });
}

export function rehearsalKey(database) {
  const suffix = /^audience_catalog_test_([0-9a-f]{16})$/u.exec(database ?? "")?.[1];
  return suffix ? `audience/rehearsal/${suffix}/current.json` : null;
}

export function resolvePublicationTarget(env = process.env, { kind = "publication" } = {}) {
  const database = value(env, "AUDIENCE_CATALOG_DATABASE");
  const target = targetValue(env, "publication", database);
  if (!target) throw failure("AUDIENCE_PUBLICATION_TARGET_INVALID");
  validateTargetAgreement(env, "publication", target);
  const legacyBucket = value(env, "AUDIENCE_MEASUREMENTS_PUBLISH_BUCKET");
  const statsBucket = value(env, "STATS_BUCKET");
  const statsKey = value(env, "STATS_OUTPUT_KEY");
  if (target === "candidate") {
    const bucket = legacyBucket ?? statsBucket;
    const key = statsKey ?? candidateKey;
    if (!candidateBucketPattern.test(bucket ?? "") || key !== candidateKey || statsBucket && legacyBucket && statsBucket !== legacyBucket) {
      throw failure("AUDIENCE_PUBLICATION_TARGET_INVALID");
    }
    if (database !== undefined && database !== "audience_candidate") throw failure("AUDIENCE_TARGET_INVALID");
    return { target, bucket, key, roleArn: roleArn(env, kind, target), roleSecretName: roleSecretNames[kind] ?? null };
  }
  if (target === "test") {
    const key = rehearsalKey(database);
    const name = value(env, "AUDIENCE_CATALOG_SECRET_ARN")?.split(":secret:")[1] ?? "";
    const role = roleSecretNames[kind];
    const suffix = database?.slice("audience_catalog_test_".length);
    if (!key || !candidateBucketPattern.test(statsBucket ?? "") || statsKey !== key || legacyBucket !== undefined ||
        !new RegExp(`^guilleojeda-audience/rehearsal/${suffix}/${role}-[A-Za-z0-9]{6}$`, "u").test(name)) {
      throw failure("AUDIENCE_PUBLICATION_TARGET_INVALID");
    }
    return { target, bucket: statsBucket, key, roleArn: roleArn(env, kind, target), roleSecretName: role };
  }
  if (!productionBucketPattern.test(statsBucket ?? "") || statsKey !== productionKey || legacyBucket !== undefined) {
    throw failure("AUDIENCE_PUBLICATION_TARGET_INVALID");
  }
  if (database !== undefined && database !== productionDatabase) {
    throw failure("AUDIENCE_TARGET_INVALID");
  }
  const secretArn = value(env, "AUDIENCE_CATALOG_SECRET_ARN");
  if (!secretRoleMatches(secretArn, kind, target)) throw failure("AUDIENCE_ROLE_SECRET_INVALID");
  return { target, bucket: statsBucket, key: statsKey, roleArn: roleArn(env, kind, target), roleSecretName: roleSecretNames[kind] ?? null };
}

export function callerRoleMatches(actualArn, expectedArn) {
  if (!expectedArn || typeof actualArn !== "string") return !expectedArn;
  if (actualArn === expectedArn) return true;
  const match = /^arn:aws:sts::(\d+):assumed-role\/([^/]+)\//u.exec(actualArn);
  return Boolean(match && expectedArn === `arn:aws:iam::${match[1]}:role/${match[2]}`);
}

// Validate a revision-bound cut immediately before a CLI mutation. The cut is
// optional for older operational fixtures, but when present it must describe
// the same guarded destination the CLI resolved from its environment.
export function validateOperatorWrite(destination, env) {
  if (destination?.target !== "production") return;
  if (destination.schemaVersion !== measurementsMigrationVersion) throw failure("AUDIENCE_SCHEMA_INVALID");
  if (!destination.roleArn) throw failure("AUDIENCE_ROLE_INVALID");
  resolvePublicationTarget(env);
}

export function validateAudienceTargetBinding(target, { env = process.env, kind = "catalog" } = {}) {
  if (!target || typeof target !== "object" || Array.isArray(target)) throw failure("AUDIENCE_CUT_TARGET_INVALID");
  const environment = target.environment ?? target.destination ?? target.target;
  const normalized = environment === "copy" ? "test" : environment;
  const resolved = resolveCatalogTarget(env, { kind });
  const expectedRoleArn = value(env, "AUDIENCE_ROLE_ARN");
  const targetRole = target.role ?? target.roleArn;
  if (!resolved || normalized !== resolved.target || target.database !== resolved.database ||
      target.account !== ACCOUNT || target.region !== REGION || typeof targetRole !== "string" || targetRole.trim() === "" ||
      target.role !== undefined && target.roleArn !== undefined && target.role !== target.roleArn ||
      expectedRoleArn !== undefined && targetRole !== expectedRoleArn ||
      /^arn:aws:iam:/u.test(targetRole) && !callerRoleMatches(targetRole, resolved.roleArn)) {
    throw failure("AUDIENCE_CUT_TARGET_MISMATCH");
  }
  if (normalized === "production" || target.bucket !== undefined || target.key !== undefined) {
    const publication = resolvePublicationTarget(env, { kind: kind === "collector" ? "collector" : "publication" });
    if (target.bucket !== publication.bucket || target.key !== publication.key) throw failure("AUDIENCE_CUT_TARGET_MISMATCH");
  }
  if (normalized === "production" && target.schemaVersion !== measurementsMigrationVersion) {
    throw failure("AUDIENCE_SCHEMA_INVALID");
  }
  return structuredClone(target);
}

export const AUDIENCE_ACCOUNT = ACCOUNT;
export const AUDIENCE_REGION = REGION;
export const AUDIENCE_CANDIDATE_KEY = candidateKey;
export const AUDIENCE_PRODUCTION_KEY = productionKey;
export const AUDIENCE_CLUSTER_ARN_PATTERN = clusterArnPattern;
export const AUDIENCE_CANDIDATE_BUCKET_PATTERN = candidateBucketPattern;
export const AUDIENCE_PRODUCTION_BUCKET_PATTERN = productionBucketPattern;
export const AUDIENCE_PRODUCTION_DATABASE = productionDatabase;
export const AUDIENCE_CATALOG_MIGRATION_VERSION = catalogMigrationVersion;
export const AUDIENCE_MEASUREMENTS_MIGRATION_VERSION = measurementsMigrationVersion;
