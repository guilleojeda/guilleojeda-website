import assert from "node:assert/strict";
import test from "node:test";

import { makeContentReach } from "../infra/audience-content-reach.cjs";

const NOW = new Date("2026-12-21T21:40:28.963Z");

function result(group, format, sourceId, period = "7d", language = "all") {
  const row = group.results.find((candidate) => candidate.format === format &&
    candidate.period === period && candidate.language === language);
  return row.contributions.find((candidate) => candidate.sourceId === sourceId && candidate.language === "en");
}

function fixture() {
  const recordings = [
    { videoId: "VideoA", language: "en", scope: "attributable", views: 112, observedAt: "2026-12-18T18:00:00.000Z" },
    { videoId: "VideoB", language: "en", scope: "attributable", views: 30, observedAt: "2026-12-18T18:10:00.000Z" }
  ];
  return {
    configuration: {
      schemaVersion: 15,
      sources: [
        { id: "dev-community", acquisition: "manual", language: "en", selector: { username: "author" } },
        { id: "builder-center", authorId: "builder-author" },
        { id: "cloudy-things", authorName: "Author", language: "en" }
      ],
      articleInventory: { publications: [
        { id: "dev-1", sourceId: "dev-community", language: "en", url: "https://dev.to/author/one" },
        { id: "dev-2", sourceId: "dev-community", language: "en", url: "https://dev.to/author/two" },
        { id: "builder-1", sourceId: "builder-center", language: "en", url: "https://builder.aws/content/one" },
        { id: "cloudy-1", sourceId: "cloudy-things", language: "en", url: "https://blog.guilleojeda.com/one" }
      ], exclusions: [] },
      audienceReach: { recordings }
    },
    groups: {},
    articleInventory: {
      publications: [
        { id: "dev-1", sourceId: "dev-community", language: "en", url: "https://dev.to/author/one" },
        { id: "dev-2", sourceId: "dev-community", language: "en", url: "https://dev.to/author/two" },
        { id: "builder-1", sourceId: "builder-center", language: "en", url: "https://builder.aws/content/one" },
        { id: "cloudy-1", sourceId: "cloudy-things", language: "en", url: "https://blog.guilleojeda.com/one" }
      ], exclusions: []
    },
    ownerInput: { status: "read", value: { observations: [], publicSelection: {
      builderArticleViews: null, contentPerformance: [], recordingViews: [], talkAttendance: []
    } } },
    recordings
  };
}

function article(sourceId, subjectKey, value, observedAt, contentId = undefined) {
  return { sourceId, subjectKey, value, language: "en", observedAt, timeZone: "UTC", scopeKey: sourceId,
    ...(contentId ? { contentId } : {}) };
}

function recording(videoId, value, observedAt) {
  return { sourceId: "youtube", subjectKey: videoId, videoId, scope: "attributable", language: "en",
    value, observedAt, timeZone: "UTC", scopeKey: `youtube/${videoId}` };
}

test("cumulative counters derive partial finite deltas independently per subject", () => {
  const base = fixture();
  const group = makeContentReach(base.configuration, {}, base.articleInventory, {}, NOW, {
    ownerInput: base.ownerInput, recordings: base.recordings, counterHistory: {
      articles: [
      article("dev-community", "dev-1", 10, "2026-12-13T12:00:00.000Z"),
      article("dev-community", "dev-1", 15, "2026-12-18T12:00:00.000Z"),
      // The old DEV capture was read at a different second for each article.
      article("dev-community", "dev-2", 20, "2026-12-13T12:01:00.000Z"),
      article("dev-community", "dev-2", 28, "2026-12-18T12:01:00.000Z"),
      article("builder-center", "builder:en", 100, "2026-12-13T12:01:30.000Z"),
      article("builder-center", "builder:en", 104, "2026-12-18T12:01:30.000Z"),
      article("cloudy-things", "cloudy-1", 5, "2026-12-13T12:02:00.000Z", "https://blog.guilleojeda.com/one"),
      article("cloudy-things", "cloudy-1", 8, "2026-12-18T12:02:00.000Z", "https://blog.guilleojeda.com/one")
      ],
      recordings: [
      recording("VideoA", 100, "2026-12-13T12:03:00.000Z"),
      recording("VideoA", 112, "2026-12-18T12:03:00.000Z"),
      recording("VideoB", 20, "2026-12-13T12:04:00.000Z"),
      recording("VideoB", 30, "2026-12-18T12:04:00.000Z")
      ]
    }
  });
  assert.equal(result(group, "articles", "dev-community").views, 13);
  assert.equal(result(group, "articles", "builder-center").views, 4);
  assert.equal(result(group, "articles", "cloudy-things").views, 3);
  const video = group.results.find((row) => row.format === "recordings" && row.period === "7d" && row.language === "all");
  assert.equal(video.value, 22);
  assert.ok(video.contributions.every((row) => row.partial === true));
  assert.deepEqual(video.contributions.map(({ startDate, endDate }) => [startDate, endDate]), [
    ["2026-12-13", "2026-12-18"]
  ]);
});

test("a cumulative reset stays unavailable instead of producing a negative period", () => {
  const base = fixture();
  const group = makeContentReach(base.configuration, {}, base.articleInventory, {}, NOW, {
    ownerInput: base.ownerInput, recordings: base.recordings, counterHistory: { articles: [
      article("dev-community", "dev-1", 30, "2026-12-13T12:00:00.000Z"),
      article("dev-community", "dev-1", 2, "2026-12-18T12:00:00.000Z")
    ], recordings: [] }
  });
  assert.equal(result(group, "articles", "dev-community").views, null);
});

test("projecting more counters in the same zone does not construct a formatter per row", () => {
  const base = fixture();
  const entries = Array.from({ length: 100 }, (_, i) =>
    recording("VideoA", 100 + i, new Date(Date.UTC(2026, 11, 13, i)).toISOString()));
  const original = Intl.DateTimeFormat;
  let created = 0;
  try {
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        created++;
        return Reflect.construct(target, args);
      }
    });
    const project = rows => makeContentReach(base.configuration, {}, base.articleInventory, {}, NOW, {
      ownerInput: base.ownerInput, recordings: base.recordings, counterHistory: { recordings: rows }
    });
    project(entries.slice(0, 2));
    const baseline = created;
    created = 0;
    const group = project(entries);
    assert.equal(result(group, "recordings", "youtube").value, 76);
    assert.ok(created <= baseline + 5, `Created ${created} formatters for a single time zone`);
  } finally {
    Intl.DateTimeFormat = original;
  }
});
