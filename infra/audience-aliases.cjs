"use strict";

// Provider dimensions are user-controlled labels. Keep their canonical
// surface identity in one place so acquisition, history and forecast readers
// do not split the same edge when a provider sends a public hostname instead
// of the configured surface id.
const SURFACE_ALIASES = new Map([
  ["personal-site", "personal-site"], ["guilleojeda.com", "personal-site"],
  ["simple-aws", "simple-aws"], ["simpleaws", "simple-aws"],
  ["simpleaws.dev", "simple-aws"], ["newsletter.simpleaws.dev", "simple-aws"],
  ["donde-aprendo-aws", "donde-aprendo-aws"], ["dondeaprendoaws.com", "donde-aprendo-aws"],
  ["robot-runner", "robot-runner"], ["robotrunner.io", "robot-runner"],
  ["robotrunner.guilleojeda.com", "robot-runner"],
  ["cloudy-things", "cloudy-things"], ["blog.guilleojeda.com", "cloudy-things"],
  ["builder-center", "builder-center"], ["builder.aws.com", "builder-center"],
  ["caylent", "caylent"], ["caylent.com", "caylent"],
  ["aws-for-engineers", "aws-for-engineers"], ["awsforengineers.com", "aws-for-engineers"],
  ["dev-community", "dev-community"], ["dev.to", "dev-community"],
  ["linkedin-articles", "linkedin-articles"], ["linkedin", "linkedin-articles"],
  ["linkedin.com", "linkedin-articles"], ["es.linkedin.com", "linkedin-articles"],
  ["meetup", "meetup"], ["meetup.com", "meetup"],
  ["spainclouds", "spainclouds"],
  ["spainclouds.com", "spainclouds"], ["hackernoon", "hackernoon"],
  ["hackernoon.com", "hackernoon"], ["medium", "medium"], ["medium.com", "medium"],
  ["search", "search"], ["google", "search"], ["google.com", "search"],
  ["bing", "search"], ["bing.com", "search"], ["duckduckgo", "search"],
  ["duckduckgo.com", "search"], ["direct", "direct"],
  ["(not set)", "unknown-referral"], ["(none)", "unknown-referral"], ["(unknown)", "unknown-referral"]
]);

function cleanAlias(value) {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned || cleaned === "unknown") return null;
  return cleaned.replace(/^https?:\/\//u, "").replace(/^www\./u, "").replace(/\/$/u, "");
}

function normalizeSurfaceAlias(value, fallback = "unknown") {
  const cleaned = cleanAlias(value);
  if (!cleaned || cleaned === "(direct)") return cleaned === "(direct)" ? "direct" : fallback;
  return SURFACE_ALIASES.get(cleaned) ?? fallback;
}

function normalizeInboundSurface(value) {
  const cleaned = cleanAlias(value);
  if (!cleaned || cleaned === "(direct)") return cleaned === "(direct)" ? "direct" : "unknown";
  return normalizeSurfaceAlias(cleaned, /^[a-z0-9][a-z0-9._-]{0,127}$/u.test(cleaned) ? cleaned : "external");
}

function normalizeOutboundSurface(value) {
  const cleaned = cleanAlias(value);
  if (!cleaned || cleaned === "(direct)" || ["(not set)", "(none)", "(unknown)"].includes(cleaned)) return "external";
  return normalizeSurfaceAlias(cleaned, /^[a-z0-9][a-z0-9._-]{0,127}$/u.test(cleaned) ? cleaned : "external");
}

function normalizeForecastSurface(value) {
  const cleaned = cleanAlias(value);
  return cleaned ? normalizeSurfaceAlias(cleaned, cleaned) : value;
}

module.exports = {
  SURFACE_ALIASES,
  cleanAlias,
  normalizeSurfaceAlias,
  normalizeInboundSurface,
  normalizeOutboundSurface,
  normalizeForecastSurface
};
