const { createHash } = require("node:crypto");

// Keep this list in the same order as the legacy public article catalog.  The
// order is part of the JSON contract: it determines the order of copies when
// two public copies belong to one work.
const ARTICLE_SOURCE_ORDER = Object.freeze([
  "caylent", "builder-center", "simple-aws", "cloudy-things", "donde-aprendo-aws",
  "aws-for-engineers", "dev-community", "linkedin-articles", "spainclouds", "hackernoon"
]);
const SUPPORTED_LANGUAGES = new Set(["en", "es"]);

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeCatalogTitle(value) {
  if (typeof value !== "string") throw new TypeError("catalog title must be a string");
  const normalized = value.normalize("NFC")
    .replace(/^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu, "")
    .replace(/[\s\p{White_Space}]+/gu, " ")
    .toLowerCase();
  if (normalized === "") throw new TypeError("catalog title must not be empty");
  return normalized;
}

function isRealIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// Dates are compared without reducing the source literal to JavaScript
// milliseconds.  The public contract preserves fractions and offsets, and
// AWS for Engineers can expose more than six fractional digits.
function preciseCatalogTimestamp(value) {
  if (isRealIsoDate(value)) {
    return {
      nanoseconds: BigInt(Date.parse(`${value}T00:00:00.000Z`)) * 1_000_000n,
      subNanosecondDigits: ""
    };
  }
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = "", zone] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (hour > 23 || minute > 59 || second > 59) return null;

  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, 0);
  if (!Number.isFinite(local.getTime()) ||
      local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 ||
      local.getUTCDate() !== day || local.getUTCHours() !== hour ||
      local.getUTCMinutes() !== minute || local.getUTCSeconds() !== second) {
    return null;
  }

  let offsetMinutes = 0;
  if (zone !== "Z") {
    const offset = zone.match(/^([+-])(\d{2}):(\d{2})$/);
    if (!offset) return null;
    const offsetHours = Number(offset[2]);
    const offsetRemainder = Number(offset[3]);
    if (offsetHours > 14 || offsetRemainder > 59 ||
        (offsetHours === 14 && offsetRemainder !== 0)) return null;
    offsetMinutes = (offsetHours * 60 + offsetRemainder) * (offset[1] === "+" ? 1 : -1);
  }

  const utcMilliseconds = local.getTime() - offsetMinutes * 60_000;
  if (!Number.isSafeInteger(utcMilliseconds)) return null;
  return {
    nanoseconds: BigInt(utcMilliseconds) * 1_000_000n +
      BigInt(fraction.slice(0, 9).padEnd(9, "0") || "0"),
    subNanosecondDigits: fraction.slice(9)
  };
}

function compareCatalogDates(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined ? 0 : -1;
  if (right === null || right === undefined) return 1;
  const leftTimestamp = preciseCatalogTimestamp(left);
  const rightTimestamp = preciseCatalogTimestamp(right);
  if (leftTimestamp === null || rightTimestamp === null) return compareStrings(String(left), String(right));
  if (leftTimestamp.nanoseconds < rightTimestamp.nanoseconds) return -1;
  if (leftTimestamp.nanoseconds > rightTimestamp.nanoseconds) return 1;
  const leftRemainder = leftTimestamp.subNanosecondDigits.replace(/0+$/, "");
  const rightRemainder = rightTimestamp.subNanosecondDigits.replace(/0+$/, "");
  const width = Math.max(leftRemainder.length, rightRemainder.length);
  return compareStrings(leftRemainder.padEnd(width, "0"), rightRemainder.padEnd(width, "0")) ||
    compareStrings(String(left), String(right));
}

function compareCatalogPublications(left, right) {
  const sourceOrder = ARTICLE_SOURCE_ORDER.indexOf(left.sourceId) - ARTICLE_SOURCE_ORDER.indexOf(right.sourceId);
  if (sourceOrder !== 0) return sourceOrder;
  if (left.url === null && right.url !== null) return -1;
  if (left.url !== null && right.url === null) return 1;
  if (left.url !== right.url) return compareStrings(left.url, right.url);
  return compareCatalogDates(left.publishedAt, right.publishedAt) ||
    compareStrings(left.title, right.title) ||
    Number(left.emailOnly) - Number(right.emailOnly);
}

function publicCopy(row) {
  return {
    sourceId: row.sourceId,
    title: row.title,
    publishedAt: row.publishedAt ?? null,
    url: row.url ?? null,
    emailOnly: row.emailOnly === true || row.channel === "email"
  };
}

function isEligibleCatalogRow(row) {
  if (!row || typeof row !== "object") return false;
  if (Object.hasOwn(row, "presence") && row.presence !== "present") return false;
  if (Object.hasOwn(row, "policy") && !["include", "automatic"].includes(row.policy)) return false;
  return SUPPORTED_LANGUAGES.has(row.language);
}

// These are standalone Simple AWS sends, rather than articles. The catalog
// keeps them as private provider history, but the public article count should
// not present them as published content. Promotion sends are excluded by their
// verified newsletterPromotions relationship below.
const SIMPLE_AWS_NON_ARTICLE_TITLES = new Set([
  "Email: Lambda Web Functions part 2",
  "Email: Lambda Web Functions, part 2",
  "Email: Architecting with AWS Lambda",
  "Email: DynamoDB Database Design in 2025",
  "No Simple AWS for this week and the next",
  "Christmas AWS Made Simple and Fun",
  "Christmas Node.js on AWS"
].map(normalizeCatalogTitle));

function isSimpleAwsEmailOnly(row) {
  return row?.sourceId === "simple-aws" &&
    (row.emailOnly === true || row.channel === "email") &&
    (row.url === null || row.url === undefined);
}

function publicArticleRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError("catalog rows must be an array");
  const promotionIds = new Set(rows.flatMap((row) => {
    if (row?.sourceId !== "simple-aws" || !Array.isArray(row.newsletterPromotions)) return [];
    return row.newsletterPromotions
      .filter((promotion) => promotion?.active !== false)
      .map((promotion) => promotion?.promotionId)
      .filter((promotionId) => typeof promotionId === "string" && promotionId !== "");
  }));
  return rows.filter((row) => {
    if (row?.sourceId !== "simple-aws") return true;
    if (typeof row.id === "string" && promotionIds.has(row.id)) return false;
    return !isSimpleAwsEmailOnly(row) || !SIMPLE_AWS_NON_ARTICLE_TITLES.has(normalizeCatalogTitle(row.title));
  });
}

function projectCatalog(rows) {
  if (!Array.isArray(rows)) throw new TypeError("catalog rows must be an array");
  const groups = new Map();
  for (const row of rows) {
    if (!isEligibleCatalogRow(row)) continue;
    const identityTitle = row.identityTitle ?? normalizeCatalogTitle(row.title);
    const identityKey = JSON.stringify([identityTitle, row.language]);
    if (!groups.has(identityKey)) groups.set(identityKey, []);
    groups.get(identityKey).push(row);
  }

  const records = [];
  for (const [identityKey, rowsForGroup] of groups) {
    const exactCopies = new Map();
    for (const row of rowsForGroup) {
      const copy = publicCopy(row);
      const copyKey = JSON.stringify([
        copy.sourceId, copy.title, copy.publishedAt, copy.url, copy.emailOnly
      ]);
      if (!exactCopies.has(copyKey)) exactCopies.set(copyKey, copy);
    }

    const publications = [...exactCopies.values()].sort(compareCatalogPublications);
    const first = publications[0];
    let publishedAt = null;
    for (const copy of publications) {
      if (copy.publishedAt !== null &&
          (publishedAt === null || compareCatalogDates(copy.publishedAt, publishedAt) < 0)) {
        publishedAt = copy.publishedAt;
      }
    }
    const [, language] = JSON.parse(identityKey);
    records.push({
      id: createHash("sha256").update(identityKey).digest("hex"),
      title: first.title,
      language,
      publishedAt,
      publications
    });
  }

  records.sort((left, right) => compareStrings(left.id, right.id));
  return {
    records,
    counts: {
      all: records.length,
      en: records.filter(({ language }) => language === "en").length,
      es: records.filter(({ language }) => language === "es").length
    }
  };
}

module.exports = {
  ARTICLE_SOURCE_ORDER,
  SUPPORTED_LANGUAGES,
  compareCatalogDates,
  compareCatalogPublications,
  normalizeCatalogTitle,
  preciseCatalogTimestamp,
  isEligibleCatalogRow,
  isSimpleAwsEmailOnly,
  publicArticleRows,
  projectCatalog
};
