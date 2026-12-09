import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireFromTest = createRequire(import.meta.url);
const reach = requireFromTest('../infra/audience-content-reach.cjs');

const periods = ['total', '7d', '30d', '90d', '12m', 'ytd'];
const languages = ['en', 'es', 'all'];
const observedAt = '2026-12-01T12:00:00.000Z';
const editorialTimeZone = 'America/Argentina/Cordoba';
const intervalByPeriod = {
  '7d': { startDate: '2026-11-22', endDate: '2026-11-28' },
  '30d': { startDate: '2026-10-30', endDate: '2026-11-28' },
  '90d': { startDate: '2026-08-31', endDate: '2026-11-28' },
  '12m': { startDate: '2025-11-29', endDate: '2026-11-28' },
  ytd: { startDate: '2026-01-01', endDate: '2026-11-28' }
};

function v2Contribution({ format, sourceId, language, value, partial = false }) {
  return {
    format,
    sourceId,
    language,
    value,
    ...(value === null ? {} : {
      basis: 'recorded-total',
      observedAt,
      startDate: '2026-01-01',
      endDate: '2026-11-28',
      timeZone: 'America/Argentina/Cordoba'
    }),
    ...(format === 'articles' ? { views: value } : {}),
    ...(partial ? { partial: true } : {})
  };
}

function v2Result({ format, period, language, unit, value, coverage, contributions, views }) {
  const result = {
    format,
    period,
    language,
    unit,
    value,
    coverage,
    ...(period === 'total' ? {} : { interval: intervalByPeriod[period] ?? null }),
    contributions
  };
  // The browser's v1 article reader continues to use `views` while v2 gives
  // every format the common `value` field.
  if (format === 'articles') result.views = views ?? value;
  return result;
}

function unavailableContribution({ format, sourceId, language }) {
  return {
    format,
    sourceId,
    language,
    value: null,
    ...(format === 'articles' ? { views: null } : {})
  };
}

function articleRows(period, language) {
  const values = { en: 10, es: 0, all: 10 };
  const contributions = language === 'en'
    ? [v2Contribution({ format: 'articles', sourceId: 'simple-aws', language: 'en', value: 10 })]
    : language === 'es'
      ? [v2Contribution({ format: 'articles', sourceId: 'builder-center', language: 'es', value: 0 })]
      : [
        v2Contribution({ format: 'articles', sourceId: 'simple-aws', language: 'en', value: 10 }),
        v2Contribution({ format: 'articles', sourceId: 'builder-center', language: 'es', value: 0 })
      ];
  return v2Result({
    format: 'articles', period, language, unit: 'views', value: period === 'total' ? values[language] : null,
    views: period === 'total' ? values[language] : null,
    coverage: period === 'total' ? 'complete' : 'unavailable',
    contributions: period === 'total' ? contributions : contributions.map(unavailableContribution)
  });
}

function recordingRows(period, language) {
  const values = { en: 7, es: 11, all: 18 };
  const contributions = language === 'en'
    ? [v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'en', value: 7, partial: true })]
    : language === 'es'
      ? [v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'es', value: 11, partial: true })]
      : [
        v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'en', value: 7, partial: true }),
        v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'es', value: 11, partial: true })
      ];
  return v2Result({
    format: 'recordings', period, language, unit: 'views', value: period === 'total' ? values[language] : null,
    coverage: period === 'total' ? 'partial' : 'unavailable',
    contributions: period === 'total' ? contributions : contributions.map(unavailableContribution)
  });
}

function attendanceRows(period, language) {
  const values = { en: null, es: 4, all: 4 };
  const contributions = language === 'en'
    ? [v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'en', value: null })]
    : language === 'es'
      ? [v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'es', value: 4 })]
      : [
        v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'en', value: null }),
        v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'es', value: 4 })
      ];
  return v2Result({
    format: 'attendance', period, language, unit: 'attendances', value: period === 'total' ? values[language] : null,
    coverage: period === 'total'
      ? (language === 'es' ? 'complete' : language === 'all' ? 'partial' : 'unavailable')
      : 'unavailable',
    contributions: period === 'total' ? contributions : contributions.map(unavailableContribution)
  });
}

function mixedRows(period, language) {
  const values = { en: 17, es: 15, all: 32 };
  const contributions = language === 'en'
    ? [
      v2Contribution({ format: 'articles', sourceId: 'simple-aws', language: 'en', value: 10 }),
      v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'en', value: 7, partial: true }),
      v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'en', value: null })
    ]
    : language === 'es'
      ? [
        v2Contribution({ format: 'articles', sourceId: 'builder-center', language: 'es', value: 0 }),
        v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'es', value: 11, partial: true }),
        v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'es', value: 4 })
      ]
      : [
        v2Contribution({ format: 'articles', sourceId: 'simple-aws', language: 'en', value: 10 }),
        v2Contribution({ format: 'articles', sourceId: 'builder-center', language: 'es', value: 0 }),
        v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'en', value: 7, partial: true }),
        v2Contribution({ format: 'recordings', sourceId: 'youtube', language: 'es', value: 11, partial: true }),
        v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'en', value: null }),
        v2Contribution({ format: 'attendance', sourceId: 'talk-attendance', language: 'es', value: 4 })
      ];
  return v2Result({
    format: 'all', period, language, unit: 'views-and-attendances', value: period === 'total' ? values[language] : null,
    coverage: period === 'total' ? 'partial' : 'unavailable',
    contributions: period === 'total' ? contributions : contributions.map(unavailableContribution)
  });
}

function recordedReachV2() {
  return {
    definitionVersion: 2,
    eventRecordings: [
      { language: 'es', views: 50, coverage: 'complete', observedAt }
    ],
    results: periods.flatMap((period) => languages.flatMap((language) => [
      articleRows(period, language),
      recordingRows(period, language),
      attendanceRows(period, language),
      mixedRows(period, language)
    ]))
  };
}

function articleReachV1() {
  const totalContribution = {
    sourceId: 'simple-aws',
    language: 'en',
    views: 10,
    basis: 'recorded-total',
    observedAt,
    startDate: '2026-01-01',
    endDate: '2026-11-28',
    timeZone: editorialTimeZone
  };
  const results = periods.flatMap((period) => languages.map((language) => {
    const total = period === 'total';
    const english = total && language === 'en';
    const all = total && language === 'all';
    return {
      format: 'articles', period, language, unit: 'views', views: english || all ? 10 : null,
      coverage: english || all ? 'complete' : 'unavailable',
      ...(total ? {} : { interval: period === 'ytd' ? null : intervalByPeriod[period] }),
      contributions: english || all ? [totalContribution] : []
    };
  }));
  return { definitionVersion: 1, results };
}

test('recorded reach v2 preserves article compatibility while validating all formats and exact windows', () => {
  const group = recordedReachV2();
  assert.equal(reach.isValidContentReachGroup(group), true,
    'the shared public reader accepts the v2 four-format projection');
  assert.equal(group.results.length, periods.length * languages.length * 4);

  for (const period of periods) {
    for (const language of languages) {
      const rows = group.results.filter((row) => row.period === period && row.language === language);
      assert.deepEqual(rows.map(({ format }) => format).sort(), ['all', 'articles', 'attendance', 'recordings']);
      for (const row of rows) {
        if (period !== 'total') assert.deepEqual(row.interval, intervalByPeriod[period]);
        if (row.format === 'articles') assert.equal(row.views, row.value,
          'article rows retain the v1 views field alongside common v2 value');
      }
    }
  }
});

test('recorded reach keeps measured zero and unknown attendance distinct, and excludes full-event context from mixed totals', () => {
  const group = recordedReachV2();
  const row = (format, language) => group.results.find((item) => item.period === 'total'
    && item.format === format && item.language === language);
  assert.equal(row('articles', 'es').value, 0, 'a measured article zero remains zero');
  assert.equal(row('attendance', 'en').value, null, 'missing attendance remains unknown');
  assert.equal(row('attendance', 'en').coverage, 'unavailable');
  assert.equal(row('recordings', 'es').value, 11, 'full-event views do not enter attributable recordings');
  assert.equal(row('all', 'es').value, 15, 'the mixed total is article zero + attributable recording views + attendance');
  assert.equal(row('all', 'all').value, 32, 'the same-cut combined total sums known formats once');
  for (const language of languages) {
    const formats = ['articles', 'recordings', 'attendance'].map((format) => row(format, language));
    const knownSubtotal = formats.reduce((sum, item) => sum + (item.value ?? 0), 0);
    assert.equal(row('all', language).value, knownSubtotal,
      `${language} combined value equals each selected format exactly once`);
    const contributionRows = formats.flatMap((item) => item.contributions)
      .map((item) => JSON.stringify(item)).sort();
    assert.deepEqual(row('all', language).contributions.map((item) => JSON.stringify(item)).sort(), contributionRows,
      `${language} combined contributions preserve the same format/source rows`);
  }
  for (const result of group.results.filter(({ period, coverage }) => period === 'total' && coverage === 'partial')) {
    assert.ok(result.contributions.some(({ value, partial }) => value === null || partial === true),
      `${result.format}/${result.language} partial coverage has an explicit partial or unknown contribution`);
  }
  assert.deepEqual(group.eventRecordings, [
    { language: 'es', views: 50, coverage: 'complete', observedAt }
  ], 'full-event context is reported separately from counted recordings');
  assert.equal(row('all', 'all').contributions.some(({ sourceId }) => sourceId === 'youtube-full-events'), false,
    'full-event context never appears as a counted contribution in the mixed total');
  assert.equal(JSON.stringify(group).includes('videoId'), false,
    'the public aggregate does not expose recording inventory identifiers');
  assert.equal(JSON.stringify(group).includes('deliveryIds'), false,
    'private attendance evidence is not published');

  for (const [field, value] of [
    ['videoId', 'QKM876A_AM4'],
    ['talkIds', ['same-session-at-first-event']],
    ['evidence', 'private editorial note'],
    ['deliveryIds', ['same-session-at-first-event/main']]
  ]) {
    const leaked = recordedReachV2();
    leaked.eventRecordings[0][field] = value;
    assert.equal(reach.isValidContentReachGroup(leaked), false,
      `public event context rejects private ${field}`);
  }

  const duplicatedUnit = recordedReachV2();
  const articleContribution = duplicatedUnit.results.find((result) => result.period === 'total'
    && result.format === 'articles' && result.language === 'en').contributions[0];
  articleContribution.unit = 'views';
  assert.equal(reach.isValidContentReachGroup(duplicatedUnit), false,
    'unit belongs to the result format and is not duplicated on a contribution');
});

test('recorded reach rejects overlapping source reports and shifted finite windows instead of summing them', () => {
  const duplicateSource = recordedReachV2();
  for (const result of duplicateSource.results.filter(({ period, format, language }) =>
    period === 'total' && ['recordings', 'all'].includes(format) && ['en', 'all'].includes(language))) {
    const repeated = result.contributions.find(({ format, language }) => format === 'recordings' && language === 'en');
    result.contributions.push({ ...repeated });
    result.value += repeated.value;
  }
  assert.equal(reach.isValidContentReachGroup(duplicateSource), false,
    'even consistent sums across all rows cannot count the same source report twice');

  const shifted = recordedReachV2();
  const sevenDay = shifted.results.find((row) => row.period === '7d'
    && row.format === 'recordings' && row.language === 'en');
  sevenDay.interval = { startDate: '2026-11-21', endDate: '2026-11-28' };
  assert.equal(reach.isValidContentReachGroup(shifted), false,
    'a report outside the requested calendar window is not silently included');
});

test('recorded reach rejects inconsistent metric aliases and combined evidence even when totals agree', () => {
  const divergentViews = recordedReachV2();
  for (const result of divergentViews.results.filter(({ period, format, language }) =>
    period === 'total' && ['articles', 'all'].includes(format) && ['en', 'all'].includes(language))) {
    const article = result.contributions.find(({ sourceId }) => sourceId === 'simple-aws');
    article.views = article.value + 1;
  }
  assert.equal(reach.isValidContentReachGroup(divergentViews), false, 'views must preserve the same recorded article value');

  const inconsistentDates = recordedReachV2();
  const combined = inconsistentDates.results.find(({ period, format, language }) =>
    period === 'total' && format === 'all' && language === 'es');
  combined.contributions.find(({ format }) => format === 'attendance').observedAt = '2026-12-02T12:00:00.000Z';
  assert.equal(reach.isValidContentReachGroup(inconsistentDates), false,
    'the mixed result must preserve the attendance evidence used by the corresponding format');
});

test('article-only v1 public snapshots remain readable without inventing recorded formats', () => {
  const group = articleReachV1();
  assert.equal(reach.isValidContentReachGroup(group), true);
  assert.equal(group.results.every(({ format }) => format === 'articles'), true);
  assert.equal(group.results.some(({ format }) => format !== 'articles'), false);
});
