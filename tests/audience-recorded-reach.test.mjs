import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireFromTest = createRequire(import.meta.url);
const reach = requireFromTest('../infra/audience-content-reach.cjs');
const { validateOwnerInputs } = requireFromTest('../infra/audience-owner-inputs.cjs');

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

test('phase 5 projects only selected, compatible article observations and replaces downward corrections', () => {
  const contentId = 'https://www.linkedin.com/pulse/verified-article-123';
  const hiddenContentId = 'https://www.linkedin.com/pulse/withdrawn-article-456';
  const publication = (url) => ({ sourceId: 'linkedin-articles', url, language: 'es' });
  const inventory = { publications: [publication(contentId), publication(hiddenContentId)], exclusions: [] };
  const configuration = { sources: [], audienceReach: { recordings: [] } };
  const selected = {
    id: 'private-article-observation', metric: 'content-performance', sourceId: 'linkedin-articles',
    contentId, measure: 'article-views', language: 'es', value: 23,
    startDate: '2026-11-01', endDate: '2026-11-28', timeZone: editorialTimeZone, observedAt,
    coverage: 'complete', source: 'LinkedIn owner report', evidence: 'private-evidence-canary'
  };
  const older = { ...selected, id: 'previous-cut', value: 78, endDate: '2026-11-20',
    observedAt: '2026-11-27T12:00:00.000Z' };
  const excluded = { ...selected, id: 'excluded-article', contentId: hiddenContentId, value: 301 };
  const impressions = { ...selected, id: 'private-impressions',
    contentId: 'urn:li:activity:123', measure: 'post-impressions', value: 2000 };
  const input = (rows, ids) => ({ schemaVersion: 1, observations: rows, effort: [], publicSelection: {
    builderArticleViews: null, talkAttendance: [], recordingViews: [], contentPerformance: ids
  } });
  const project = (ownerInput, activeInventory = inventory) => reach.makeContentReach(configuration,
    {}, activeInventory, {}, new Date(observedAt), { ownerInput });
  const result = (group, format, language, period = 'total') => group.results.find((row) =>
    row.format === format && row.language === language && row.period === period);

  const rows = [older, selected, excluded, impressions];
  const group = project(input(rows, [older.id, selected.id]));
  assert.equal(reach.isValidContentReachGroup(group), true);
  assert.equal(result(group, 'articles', 'es').value, 23, 'overlapping snapshots of one article are not added');
  assert.equal(result(group, 'articles', 'es').coverage, 'partial', 'another eligible Spanish article is still unmeasured');
  assert.equal(result(group, 'articles', 'en').value, null);
  assert.equal(result(group, 'all', 'all').value, 23);
  assert.equal(result(group, 'articles', 'es', '7d').value, null, 'a larger cumulative interval cannot become a weekly observation');
  assert.equal(result(group, 'articles', 'es').contributions[0].observedAt, selected.observedAt);

  const corrected = project(input([older, { ...selected, value: 5 }, excluded, impressions], [older.id, selected.id]));
  assert.equal(result(corrected, 'all', 'all').value, 5);
  const removed = project(input(rows, [older.id, selected.id]), {
    publications: inventory.publications,
    exclusions: [{ sourceId: 'linkedin-articles', url: contentId }]
  });
  assert.equal(result(removed, 'all', 'all').value, null, 'an excluded destination cannot retain either prior cut');
  assert.equal(result(project(input(rows, [])), 'all', 'all').value, null, 'withdrawal removes prior selected views');
  const publicJson = JSON.stringify(group);
  for (const privateField of [contentId, hiddenContentId, selected.id, selected.evidence, impressions.contentId]) {
    assert.equal(publicJson.includes(privateField), false, 'the projection does not expose private observation details');
  }
});

test('public article reach keeps an admitted zero when another source is unknown', () => {
  const observedAt = '2026-12-01T12:00:00.000Z';
  const inventory = {
    publications: [
      { id: 'known-zero', sourceId: 'linkedin-articles', url: 'https://www.linkedin.com/pulse/known-zero', language: 'es' },
      { id: 'pending-source', sourceId: 'caylent', url: 'https://caylent.com/blog/pending-source', language: 'es' }
    ],
    exclusions: []
  };
  const configuration = { sources: [] };
  const observation = {
    id: 'known-zero-observation', metric: 'content-performance', sourceId: 'linkedin-articles',
    contentId: 'https://www.linkedin.com/pulse/known-zero', measure: 'article-views', language: 'es', value: 0,
    startDate: '2026-11-01', endDate: '2026-11-28', timeZone: editorialTimeZone, observedAt,
    coverage: 'complete', source: 'manual report', evidence: 'private evidence'
  };
  const project = (observations) => reach.makeContentReach(configuration, {}, inventory, {}, new Date(observedAt), {
    ownerInput: {
      status: 'read',
      value: { observations, publicSelection: { contentPerformance: observations.map(({ id }) => id) } }
    }
  });
  const result = (group) => group.results.find(({ format, language, period }) =>
    format === 'articles' && language === 'es' && period === 'total');

  const partial = result(project([observation]));
  assert.equal(partial.views, 0, 'the known admitted zero remains visible');
  assert.equal(partial.value, undefined, 'v1 article reach does not add a private value alias');
  assert.equal(partial.coverage, 'partial', 'the unknown source qualifies coverage only');
  assert.equal(reach.isValidContentReachGroup(project([observation])), true);

  const unknown = result(project([]));
  assert.equal(unknown.views, null, 'no admitted source observation remains unknown');
  assert.equal(unknown.coverage, 'unavailable');
});

test('manual article reports combine disjoint intervals without crossing definitions or requested windows', () => {
  const observedAt = '2026-12-01T12:00:00.000Z';
  const sourceId = 'linkedin-articles';
  const contentId = 'https://www.linkedin.com/pulse/disjoint-article-789';
  const inventory = {
    publications: [{ sourceId, url: contentId, language: 'es' }],
    exclusions: []
  };
  const configuration = { sources: [], audienceReach: { recordings: [] } };
  const row = (id, value, startDate, endDate, overrides = {}) => ({
    id, metric: 'content-performance', sourceId, contentId, measure: 'article-views', language: 'es', value,
    startDate, endDate, timeZone: editorialTimeZone, observedAt, coverage: 'complete',
    source: 'manual disjoint report', evidence: 'private disjoint evidence', ...overrides
  });
  const project = (rows, activeInventory = inventory) => reach.makeContentReach(configuration, {}, activeInventory, {},
    new Date(observedAt), { ownerInput: { observations: rows, publicSelection: { contentPerformance: rows.map(({ id }) => id) } } });
  const result = (group, period) => group.results.find((item) =>
    item.format === 'articles' && item.language === 'es' && item.period === period);

  const disjoint = project([
    row('first-disjoint-slice', 10, '2026-11-01', '2026-11-10'),
    row('second-disjoint-slice', 20, '2026-11-11', '2026-11-20')
  ]);
  assert.equal(reach.isValidContentReachGroup(disjoint), true);
  assert.equal(result(disjoint, 'total').views, 30, 'disjoint dated reports are additive in recorded total');
  assert.equal(result(disjoint, 'total').coverage, 'complete', 'contiguous observed slices form a complete recorded span');
  assert.equal(result(disjoint, '30d').views, 30, 'disjoint reports inside the requested window remain known');
  const thirtyDay = result(disjoint, '30d').contributions[0];
  assert.deepEqual([thirtyDay.startDate, thirtyDay.endDate], ['2026-11-01', '2026-11-20']);
  assert.equal(thirtyDay.partial, true, 'the November slices leave the 30-day endpoints unknown');

  const secondContentId = 'https://www.linkedin.com/pulse/disjoint-article-790';
  const separateArticles = project([
    row('article-one-report', 10, '2026-11-01', '2026-11-10'),
    row('article-two-report', 20, '2026-11-11', '2026-11-20', {
      contentId: secondContentId, source: 'different article report', timeZone: 'UTC'
    })
  ], {
    publications: [...inventory.publications, { sourceId, url: secondContentId, language: 'es' }],
    exclusions: []
  });
  assert.equal(result(separateArticles, 'total').views, 30,
    'disjoint article identities can retain their own compatible source and timezone');

  const greedySelection = project([
    row('greedy-first', 10, '2026-11-01', '2026-11-04'),
    row('greedy-middle', 100, '2026-11-03', '2026-11-07'),
    row('greedy-last', 20, '2026-11-06', '2026-11-10')
  ]);
  assert.equal(result(greedySelection, 'total').views, 30,
    'a lower-priority slice disjoint from kept rows remains eligible after an overlapping row is skipped');

  const overlappingDefinitions = project([
    row('definition-a', 10, '2026-11-01', '2026-11-10', { source: 'definition A' }),
    row('definition-b', 20, '2026-11-11', '2026-11-20', { source: 'definition B' })
  ]);
  assert.equal(result(overlappingDefinitions, 'total').views, 20,
    'different report definitions for one article are not summed as if they were disjoint facts');
  assert.equal(result(overlappingDefinitions, 'total').coverage, 'partial',
    'a discarded incompatible definition keeps the selected subtotal partial');

  const equalDefinition = project([
    row('same-span-a', 10, '2026-11-01', '2026-11-10', { source: 'definition A' }),
    row('same-span-b', 20, '2026-11-01', '2026-11-10', { source: 'definition B' })
  ]);
  assert.equal(result(equalDefinition, 'total').views, 10,
    'an incompatible equal-span report is not added to the selected primary');
  assert.equal(result(equalDefinition, 'total').coverage, 'complete',
    'the selected primary fully covers its declared scope despite an equal-span alternative');

  const mixedZones = project([
    row('cordoba-zone', 10, '2026-11-01', '2026-11-10'),
    row('utc-zone', 20, '2026-11-11', '2026-11-20', { timeZone: 'UTC' })
  ]);
  assert.equal(result(mixedZones, 'total').views, 20,
    'different time zones for one article are not combined into one dated total');
  assert.equal(result(mixedZones, 'total').coverage, 'partial',
    'a discarded timezone footprint remains unknown rather than complete');

  const partialAggregate = project([
    row('aggregate-crossing-start', 100, '2026-10-25', '2026-11-05'),
    row('in-window-slice', 7, '2026-11-06', '2026-11-10')
  ]);
  assert.equal(result(partialAggregate, '30d').views, 7,
    'an aggregate that only partially overlaps a finite window is not allocated into it');
  assert.equal(result(partialAggregate, '30d').coverage, 'partial');

  const measuredZero = project([row('measured-zero', 0, '2026-10-30', '2026-11-28')]);
  assert.equal(result(measuredZero, 'total').views, 0, 'an exact zero remains a known total');
  assert.equal(result(measuredZero, '30d').views, 0, 'an exact zero remains known for an exact window');
  assert.equal(result(measuredZero, '30d').coverage, 'complete');
  for (const privateValue of [contentId, 'private disjoint evidence', 'definition A', 'definition B']) {
    assert.equal(JSON.stringify(disjoint).includes(privateValue), false,
      'manual report identity and provenance stay out of the public projection');
  }
});

test('manual article projection compares overlapping reports with their candidate scope and groups mixed local windows', () => {
  const sourceId = 'linkedin-articles';
  const firstContentId = 'https://www.linkedin.com/pulse/candidate-scope-article-791';
  const secondContentId = 'https://www.linkedin.com/pulse/candidate-scope-article-792';
  const inventory = {
    publications: [
      { sourceId, url: firstContentId, language: 'es' },
      { sourceId, url: secondContentId, language: 'es' }
    ],
    exclusions: []
  };
  const configuration = { sources: [], audienceReach: { recordings: [] } };
  const project = (rows, activeInventory = inventory) => reach.makeContentReach(configuration, {}, activeInventory, {},
    new Date('2026-12-02T12:00:00.000Z'), {
      ownerInput: {
        observations: rows,
        publicSelection: { contentPerformance: rows.map(({ id }) => id) }
      }
    });
  const result = (group) => group.results.find((item) =>
    item.format === 'articles' && item.language === 'es' && item.period === 'total');
  const row = (id, contentId, value, startDate, endDate, timeZone, observedAt) => ({
    id, metric: 'content-performance', sourceId, contentId, measure: 'article-views', language: 'es', value,
    startDate, endDate, timeZone, observedAt, coverage: 'complete',
    source: 'manual report', evidence: 'private evidence'
  });

  const singleArticleInventory = { publications: [inventory.publications[0]], exclusions: [] };
  const overlapping = project([
    row('older-overlap', firstContentId, 100, '2026-11-01', '2026-11-10', editorialTimeZone,
      '2026-12-01T12:00:00.000Z'),
    row('newer-overlap', firstContentId, 90, '2026-11-06', '2026-11-15', editorialTimeZone,
      '2026-12-02T12:00:00.000Z')
  ], singleArticleInventory);
  const overlappingResult = result(overlapping);
  assert.equal(overlappingResult.views, 90, 'the newer overlapping report is selected once');
  assert.equal(overlappingResult.coverage, 'partial',
    'the selected 6-15 report does not cover the candidate 1-15 scope');
  assert.equal(overlappingResult.contributions[0].partial, true);

  const contiguous = project([
    row('first-contiguous', firstContentId, 10, '2026-11-01', '2026-11-10', editorialTimeZone,
      '2026-12-01T12:00:00.000Z'),
    row('second-contiguous', firstContentId, 20, '2026-11-11', '2026-11-20', editorialTimeZone,
      '2026-12-02T12:00:00.000Z')
  ], singleArticleInventory);
  const contiguousResult = result(contiguous);
  assert.equal(contiguousResult.views, 30);
  assert.equal(contiguousResult.coverage, 'complete',
    'different fetch dates do not make an exactly contiguous scope partial');
  assert.equal(Object.hasOwn(contiguousResult.contributions[0], 'partial'), false);

  const mixedZones = project([
    row('cordoba-footprint', firstContentId, 10, '2026-11-01', '2026-11-10', editorialTimeZone,
      '2026-12-01T12:00:00.000Z'),
    row('utc-footprint', secondContentId, 20, '2026-11-11', '2026-11-20', 'UTC',
      '2026-12-02T12:00:00.000Z')
  ]);
  const mixedResult = result(mixedZones);
  assert.equal(mixedResult.views, 30, 'distinct article footprints remain additive');
  assert.equal(mixedResult.coverage, 'complete', 'each included article has complete local coverage');
  assert.deepEqual(mixedResult.contributions[0].windows, [
    { startDate: '2026-11-01', endDate: '2026-11-10', timeZone: editorialTimeZone },
    { startDate: '2026-11-11', endDate: '2026-11-20', timeZone: 'UTC' }
  ], 'mixed zones retain grouped local windows without piece identities');
  assert.equal(Object.hasOwn(mixedResult.contributions[0], 'startDate'), false);
  assert.equal(Object.hasOwn(mixedResult.contributions[0], 'timeZone'), false);
  const mixedFinite = mixedZones.results.find((item) =>
    item.format === 'articles' && item.language === 'es' && item.period === '30d');
  assert.equal(mixedFinite.views, 30, 'mixed local windows keep the known finite subtotal');
  assert.equal(mixedFinite.coverage, 'partial',
    'mixed local zones do not claim complete coverage of one finite common window');
  const mixedJson = JSON.stringify(mixedZones);
  for (const privateValue of [firstContentId, secondContentId, 'cordoba-footprint', 'utc-footprint']) {
    assert.equal(mixedJson.includes(privateValue), false, 'mixed windows do not leak per-piece details');
  }

  const aliasZones = project([
    row('cordoba-alias-first', firstContentId, 10, '2026-11-01', '2026-11-10', 'America/Cordoba',
      '2026-12-01T12:00:00.000Z'),
    row('cordoba-alias-second', firstContentId, 20, '2026-11-11', '2026-11-20', 'America/Argentina/Cordoba',
      '2026-12-02T12:00:00.000Z')
  ], singleArticleInventory);
  const aliasTotal = result(aliasZones);
  assert.equal(aliasTotal.views, 30, 'equivalent IANA aliases keep disjoint reports additive');
  assert.equal(aliasTotal.coverage, 'complete', 'equivalent aliases do not create a mixed-zone gap');
  assert.deepEqual({ startDate: aliasTotal.contributions[0].startDate,
    endDate: aliasTotal.contributions[0].endDate, timeZone: aliasTotal.contributions[0].timeZone }, {
    startDate: '2026-11-01', endDate: '2026-11-20', timeZone: 'America/Cordoba'
  }, 'the merged window preserves a valid source timezone spelling');
  const aliasFinite = aliasZones.results.find((item) =>
    item.format === 'articles' && item.language === 'es' && item.period === '30d');
  assert.equal(aliasFinite.views, 30, 'equivalent aliases retain the known finite subtotal');
  assert.equal(aliasFinite.coverage, 'partial', 'the selected reports still leave the finite endpoints unknown');
});

test('content observation identity keeps distinct snapshots and canonicalizes only dated-zone comparison', () => {
  const base = {
    metric: 'content-performance', sourceId: 'linkedin-articles', contentId: 'urn:li:share:identity-snapshot',
    measure: 'post-impressions', language: 'unassigned', startDate: null, endDate: null,
    timeZone: 'America/Argentina/Cordoba', source: 'LinkedIn native analytics', evidence: 'owner export', coverage: 'complete'
  };
  const snapshot = (id, observedAt, value, overrides = {}) => ({ ...base, id, observedAt, value, ...overrides });
  const document = (observations) => ({ schemaVersion: 1, observations,
    publicSelection: { builderArticleViews: null, talkAttendance: [], recordingViews: [],
      contentPerformance: observations.filter(({ measure }) => measure === 'article-views').map(({ id }) => id) }, effort: [] });
  assert.doesNotThrow(() => validateOwnerInputs(document([
    snapshot('snapshot-early', '2026-11-28T15:00:00.000Z', 120),
    snapshot('snapshot-late', '2026-11-29T15:00:00.000Z', 125)
  ]), { allowHistorical: true }, new Date('2026-12-01T12:00:00.000Z')),
  'different observation instants are distinct snapshot facts');
  const datedAliases = [
    snapshot('dated-alias-a', '2026-12-01T12:00:00.000Z', 10, {
      contentId: 'https://www.linkedin.com/pulse/identity-dated-alias', measure: 'article-views', language: 'es',
      startDate: '2026-11-01', endDate: '2026-11-10', timeZone: 'America/Cordoba'
    }),
    snapshot('dated-alias-b', '2026-12-02T12:00:00.000Z', 9, {
      contentId: 'https://www.linkedin.com/pulse/identity-dated-alias', measure: 'article-views', language: 'es',
      startDate: '2026-11-01', endDate: '2026-11-10', timeZone: 'America/Argentina/Cordoba'
    })
  ];
  const activeConfiguration = { articleInventory: { publications: [{ sourceId: 'linkedin-articles',
    url: 'https://www.linkedin.com/pulse/identity-dated-alias', language: 'es' }] } };
  assert.doesNotThrow(() => validateOwnerInputs(document(datedAliases), { allowHistorical: true }, new Date('2026-12-03T12:00:00.000Z')),
    'accepted persisted aliases remain readable through historical paths');
  assert.throws(() => validateOwnerInputs(document(datedAliases), activeConfiguration, new Date('2026-12-03T12:00:00.000Z')), /OBSERVATION_DUPLICATE/,
    'new aliases that collapse to one dated natural key are rejected');
  const priorConfiguration = { ...activeConfiguration, previousObservations: datedAliases };
  assert.doesNotThrow(() => validateOwnerInputs(document(datedAliases), priorConfiguration,
    new Date('2026-12-03T12:00:00.000Z')),
    'an unchanged persisted alias pair remains writable');
  assert.throws(() => validateOwnerInputs(document([{ ...datedAliases[0], value: 11 }, datedAliases[1]]),
    priorConfiguration, new Date('2026-12-03T12:00:00.000Z')), /OBSERVATION_DUPLICATE/,
    'a correction cannot silently preserve a semantic collision');
  assert.doesNotThrow(() => validateOwnerInputs(document([{ ...datedAliases[0], value: 11 }]),
    priorConfiguration, new Date('2026-12-03T12:00:00.000Z')),
    'removing the old alias permits a correction');
  assert.doesNotThrow(() => validateOwnerInputs(document([snapshot('local-end', '2026-11-09T13:00:00.000Z', 8, {
    contentId: 'https://www.linkedin.com/pulse/identity-dated-alias', measure: 'article-views', language: 'es',
    startDate: '2026-11-01', endDate: '2026-11-10', timeZone: 'Australia/Sydney'
  })]), activeConfiguration, new Date('2026-12-03T12:00:00.000Z')),
  'a valid local end date is accepted even when its UTC calendar date is earlier');
});

test('manual article projection excludes an accepted legacy observation whose fetched date precedes its interval', () => {
  const sourceId = 'linkedin-articles';
  const legacyContentId = 'https://www.linkedin.com/pulse/legacy-date-incompatible-793';
  const validContentId = 'https://www.linkedin.com/pulse/valid-date-compatible-794';
  const inventory = {
    publications: [
      { sourceId, url: legacyContentId, language: 'es' },
      { sourceId, url: validContentId, language: 'es' }
    ],
    exclusions: []
  };
  const configuration = { sources: [], audienceReach: { recordings: [] } };
  const rows = [
    { id: 'legacy-date-row', metric: 'content-performance', sourceId, contentId: legacyContentId,
      measure: 'article-views', language: 'es', value: 10, startDate: '2026-11-01', endDate: '2026-11-10',
      timeZone: editorialTimeZone, observedAt: '2026-11-09T12:00:00.000Z', coverage: 'complete',
      source: 'legacy report', evidence: 'legacy evidence' },
    { id: 'valid-date-row', metric: 'content-performance', sourceId, contentId: validContentId,
      measure: 'article-views', language: 'es', value: 20, startDate: '2026-11-11', endDate: '2026-11-20',
      timeZone: editorialTimeZone, observedAt: '2026-11-21T12:00:00.000Z', coverage: 'complete',
      source: 'current report', evidence: 'current evidence' }
  ];
  const group = reach.makeContentReach(configuration, {}, inventory, {}, new Date('2026-11-22T12:00:00.000Z'), {
    ownerInput: { observations: rows, publicSelection: { contentPerformance: rows.map(({ id }) => id) } }
  });
  const result = group.results.find(({ format, language, period }) =>
    format === 'articles' && language === 'es' && period === 'total');
  assert.equal(result.views, 20, 'a valid observation remains public when the legacy row is excluded');
  assert.equal(result.coverage, 'partial', 'the excluded legacy article remains unknown rather than zero');
});

test('language subtotals qualify unassigned recordings and mixed attendance without changing known totals', () => {
  const observedAt = '2026-12-09T12:00:00.000Z';
  const talks = [
    { id: 'english/live', status: 'delivered', kind: 'talk', language: 'en', delivery: { earliest: '2026-12-01', latest: '2026-12-01' } },
    { id: 'spanish/live', status: 'delivered', kind: 'talk', language: 'es', delivery: { earliest: '2026-12-02', latest: '2026-12-02' } },
    { id: 'english/mixed', status: 'delivered', kind: 'talk', language: 'en', delivery: { earliest: '2026-12-03', latest: '2026-12-03' } },
    { id: 'spanish/mixed', status: 'delivered', kind: 'talk', language: 'es', delivery: { earliest: '2026-12-04', latest: '2026-12-04' } }
  ];
  const attendanceRows = [
    { id: 'english-receipt', metric: 'talk-attendance', deliveryIds: ['english/live'], count: 6,
      observedAt, source: 'owner report', evidence: 'receipt', coverage: 'complete' },
    { id: 'spanish-receipt', metric: 'talk-attendance', deliveryIds: ['spanish/live'], count: 4,
      observedAt, source: 'owner report', evidence: 'receipt', coverage: 'complete' },
    { id: 'mixed-receipt', metric: 'talk-attendance', deliveryIds: ['english/mixed', 'spanish/mixed'], count: 12,
      observedAt, source: 'owner report', evidence: 'receipt', coverage: 'complete' }
  ];
  const ownerInput = {
    status: 'read',
    value: {
      observations: attendanceRows,
      publicSelection: { builderArticleViews: null, contentPerformance: [], recordingViews: [],
        talkAttendance: attendanceRows.map(({ id }) => id) }
    }
  };
  const configuration = {
    sources: [],
    curated: { talks },
    audienceReach: { recordings: [
      { videoId: 'QKM876A_AM4', language: 'en', scope: 'attributable' },
      { videoId: '9oiFdAnsl8c', language: 'es', scope: 'attributable' },
      { videoId: 'XuiX-IprZ-8', language: 'unassigned', scope: 'attributable' }
    ] }
  };
  const recordings = [
    { videoId: 'QKM876A_AM4', language: 'en', scope: 'attributable', views: 10, observedAt },
    { videoId: '9oiFdAnsl8c', language: 'es', scope: 'attributable', views: 20, observedAt },
    { videoId: 'XuiX-IprZ-8', language: 'unassigned', scope: 'attributable', views: 30, observedAt }
  ];
  const group = reach.makeContentReach(configuration, { articles: { records: [] } },
    { publications: [], exclusions: [] }, {}, new Date(observedAt), {
      ownerInput, recordings, talkFacts: talks
    });
  assert.equal(reach.isValidContentReachGroup(group), true);
  const row = (format, language) => group.results.find((item) => item.period === 'total'
    && item.format === format && item.language === language);
  assert.equal(row('recordings', 'en').value, 10);
  assert.equal(row('recordings', 'en').coverage, 'partial');
  assert.equal(row('recordings', 'es').value, 20);
  assert.equal(row('recordings', 'es').coverage, 'partial');
  assert.equal(row('recordings', 'all').value, 60);
  assert.equal(row('attendance', 'en').value, 6);
  assert.equal(row('attendance', 'en').coverage, 'partial');
  assert.equal(row('attendance', 'es').value, 4);
  assert.equal(row('attendance', 'es').coverage, 'partial');
  assert.equal(row('attendance', 'all').value, 22);

  const complete = reach.makeContentReach({
    ...configuration,
    audienceReach: { recordings: configuration.audienceReach.recordings.slice(0, 2) },
    curated: { talks: talks.slice(0, 1) }
  }, { articles: { records: [] } }, { publications: [], exclusions: [] }, {}, new Date(observedAt), {
    recordings: recordings.slice(0, 1),
    talkFacts: talks.slice(0, 1),
    ownerInput: {
      status: 'read',
      value: {
        observations: [attendanceRows[0]],
        publicSelection: { builderArticleViews: null, contentPerformance: [], recordingViews: [], talkAttendance: [attendanceRows[0].id] }
      }
    }
  });
  assert.equal(reach.isValidContentReachGroup(complete), true);
  assert.equal(complete.results.find(({ format, language, period }) => format === 'recordings' && language === 'en' && period === 'total').coverage, 'complete');
  assert.equal(complete.results.find(({ format, language, period }) => format === 'attendance' && language === 'en' && period === 'total').coverage, 'complete');
});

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

test('video statistics use only the linked deliveries and never duplicate views across activities', () => {
  const talks = [
    { id: 'meetup/host', kind: 'hosting', status: 'delivered' },
    { id: 'meetup/panel', kind: 'panel', status: 'delivered' },
    { id: 'meetup/talk', kind: 'talk', status: 'delivered' },
    { id: 'meetup/next', kind: 'talk', status: 'scheduled' }
  ];
  const recordings = [['host'], ['panel', 'talk'], ['next'], []].map((ids, i) => ({
    videoId: 'VideoClip0' + i, talkIds: ids.length ? ['meetup'] : [],
    deliveryIds: ids.map(id => 'meetup/' + id), scope: 'attributable', language: 'es'
  }));
  const config = { curated: { talks }, audienceReach: { recordings } };
  const facts = recordings.map(({ videoId, scope, language }, index) => ({
    videoId, scope, language, views: [6, 22, 3, 0][index], observedAt
  }));
  const group = reach.makeVideoStats(config, null, facts);
  assert.ok(reach.isValidVideoStats(group));
  assert.deepEqual(group.languages.es, {
    sessions: { count: 1, measured: 1, views: 22 },
    other: { count: 3, measured: 3, views: 9 },
    events: { count: 0, measured: 0, views: 0 }
  });
  const missing = reach.makeVideoStats(config, null);
  assert.ok(reach.isValidVideoStats(missing));
  assert.equal(missing.observedAt, null);
  assert.deepEqual(missing.languages.es.sessions, { count: 1, measured: 0, views: null });
  const partial = reach.makeVideoStats(config, null, [facts[3]]);
  assert.deepEqual(partial.languages.es.other, { count: 3, measured: 1, views: 0 });
  for (const bad of [{ views: -1 }, { measured: 2 }, { partial: false }, { evidence: 'private' },
    { views: Number.MAX_SAFE_INTEGER }, { count: 0 }]) {
    const invalid = structuredClone(group);
    Object.assign(invalid.languages.es.sessions, bad);
    assert.equal(reach.isValidVideoStats(invalid), false);
  }
});

test('video statistics keep partial catalog references separate from publishable videos', () => {
  const config = {
    curated: { talks: [{ id: 'meetup/talk', kind: 'talk', status: 'delivered' }] },
    audienceReach: { recordings: [
      { id: 'reference-only', deliveryIds: ['meetup/talk'] },
      { videoId: 'BadScope001', scope: 'pending', language: 'es' },
      { videoId: 'BadLang0001', scope: 'attributable', language: null },
      { videoId: 'not-a-youtube-id', scope: 'attributable', language: 'es' },
      { videoId: 'Pending0001', scope: 'attributable', language: 'es', deliveryIds: ['meetup/talk'] },
      { videoId: 'ZeroCount01', scope: 'attributable', language: 'en', deliveryIds: ['meetup/talk'] }
    ] }
  };
  const before = structuredClone(config);
  const facts = [{ videoId: 'ZeroCount01', scope: 'attributable', language: 'en', views: 0, observedAt }];
  const group = reach.makeVideoStats(config, null, facts);
  assert.ok(reach.isValidVideoStats(group));
  assert.deepEqual(group.languages.es.sessions, { count: 1, measured: 0, views: null });
  assert.deepEqual(group.languages.en.sessions, { count: 1, measured: 1, views: 0 });
  assert.deepEqual(group.languages.unassigned, {
    sessions: { count: 0, measured: 0, views: 0 },
    other: { count: 0, measured: 0, views: 0 },
    events: { count: 0, measured: 0, views: 0 }
  });
  assert.equal(Object.values(group.languages).flatMap(Object.values).reduce((sum, row) => sum + row.count, 0), 2);
  assert.deepEqual(config, before, 'partial SQL references remain unchanged for existing consumers');
});
