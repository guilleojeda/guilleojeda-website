import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { dondeSignupMonth } from './fixtures/donde-signup-month.mjs';
import {
  buildMeasurementImportPlan,
  normalizeMeasurementCut,
  normalizeCurrentMeasurementReports,
  reconcileMeasurementCut
} from '../scripts/build-audience-measurement-cut.mjs';

const observedAt = '2026-12-09T12:00:00.000Z';
const dondeSignupScope = dondeSignupMonth.reports['verified-signups'].scopeId;
const dondeSelection = {
  propertyId: '424203315',
  hostname: 'dondeaprendoaws.com',
  timeZone: 'UTC',
  recordedSince: '2026-01-01'
};

// This is an independently calculated legacy scope ID.  The expectation does
// not import the old scope helper while still supplying a valid SHA-256 scope.
function ga4Scope(report) {
  return createHash('sha256').update(JSON.stringify({
    definitionVersion: 1,
    source: 'donde-aprendo-aws',
    report,
    propertyId: dondeSelection.propertyId,
    hostname: dondeSelection.hostname,
    timeZone: dondeSelection.timeZone,
    recordedSince: dondeSelection.recordedSince
  })).digest('hex');
}

const dondeTrafficScope = ga4Scope('traffic');
const dondeSessionsScope = ga4Scope('sessions');
const catalogRevision = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function trafficMonth() {
  return {
    schemaVersion: 1,
    source: 'donde-aprendo-aws',
    month: '2026-12',
    reports: {
      traffic: {
        scopeId: dondeTrafficScope,
        timeZone: 'UTC',
        startDate: '2026-12-01',
        endDate: '2026-12-08',
        observedAt,
        status: 'complete',
        // The provider response is intentionally not in canonical order.
        rows: [
          { date: '2026-12-07', language: 'es', path: '/blog/dos', views: 6 },
          { date: '2026-12-07', language: 'es', path: '/blog/uno', views: 4 }
        ]
      },
      sessions: {
        scopeId: dondeSessionsScope,
        timeZone: 'UTC',
        startDate: '2026-12-01',
        endDate: '2026-12-08',
        observedAt,
        status: 'complete',
        rows: [{ date: '2026-12-07', sessions: 17 }]
      }
    }
  };
}

function protectedInput() {
  return {
    schemaVersion: 15,
    definitionVersion: 1,
    sources: [
      { id: 'caylent', authorId: 'measurement-test-author', apiKey: 'measurement-test-key', language: 'en', originality: 'original' },
      { id: 'builder-center', authorId: 'measurement-test-builder' },
      { id: 'donde-aprendo-aws' }
    ],
    curated: { talks: [], books: [], courses: [] },
    articleInventory: { publications: [], exclusions: [] },
    builderArticleDates: [],
    audienceReach: { builderAuthority: 'private', recordings: [] },
    audienceHistory: {
      'donde-aprendo-aws': {
        ga4: {
          propertyId: '424203315',
          hostname: 'dondeaprendoaws.com',
          timeZone: 'UTC',
          recordedSince: '2026-01-01'
        },
        signups: true
      }
    }
  };
}

function ownerInputs() {
  const observation = {
    id: 'builder-december',
    metric: 'builder-article-views',
    sourceId: 'builder-center',
    scopeId: '3333333333333333333333333333333333333333333333333333333333333333',
    observedAt: '2026-12-10T12:00:00.000Z',
    startDate: '2026-01-06',
    views: { en: 4, es: 2 },
    provenance: 'manual'
  };
  return {
    schemaVersion: 1,
    observations: [observation],
    publicSelection: {
      builderArticleViews: observation.id,
      talkAttendance: [],
      recordingViews: []
    },
    effort: []
  };
}

function catalog() {
  return {
    revision: catalogRevision,
    previousRevision: null,
    sources: [
      { id: 'builder-center', acquisition: 'automatic', selector: { authorId: 'measurement-test-builder' } },
      { id: 'donde-aprendo-aws', acquisition: 'automatic', selector: {} }
    ],
    references: {
      talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: []
    }
  };
}

function inputs() {
  return {
    history: {
      'donde-aprendo-aws': {
        '2026-12': {
          ...structuredClone(dondeSignupMonth),
          reports: {
            ...structuredClone(dondeSignupMonth.reports),
            traffic: trafficMonth().reports.traffic,
            sessions: trafficMonth().reports.sessions
          }
        }
      }
    },
    ownerInputs: ownerInputs(),
    protectedInput: protectedInput(),
    // No legacy current state is needed for this candidate.  Adjacent report
    // preservation is checked with the independent sessions report below.
    current: null,
    catalog: catalog()
  };
}

function report(cut, sourceId, reportKind) {
  const result = cut.reports?.find((item) =>
    item.scope?.surfaceId === sourceId && item.scope?.kind === reportKind);
  assert.ok(result, `missing normalized report ${sourceId}/${reportKind}`);
  return result;
}

function rowByDate(reportValue, date) {
  const result = reportValue.rows?.find((item) => item.date === date);
  assert.ok(result, `missing normalized row ${date}`);
  return result;
}

function rowByPath(reportValue, path) {
  const result = reportValue.rows?.find((item) => item.path === path);
  assert.ok(result, `missing normalized row ${path}`);
  return result;
}

const signupCoverage = [
  { start: '2026-12-01', end: '2026-12-07', status: 'unknown' },
  { start: '2026-12-07', end: '2026-12-08', status: 'partial' },
  { start: '2026-12-08', end: '2026-12-09', status: 'complete' }
];

test('normalizes legacy reports, owner observations and selections into a deterministic measurement cut', () => {
  const cut = normalizeMeasurementCut(inputs());
  const signup = report(cut, 'donde-aprendo-aws', 'verified-signups');
  const traffic = report(cut, 'donde-aprendo-aws', 'traffic');

  assert.deepEqual(
    {
      scope: signup.scope,
      sliceKey: signup.sliceKey,
      start: signup.start,
      end: signup.end,
      coverage: signup.coverage,
      observedAt: signup.observedAt
    },
    {
      scope: {
        id: dondeSignupScope,
        surfaceId: 'donde-aprendo-aws',
        provider: 'donde-aprendo-aws',
        kind: 'verified-signups',
        definitionVersion: 1,
        timeZone: 'UTC',
        selector: { source: 'donde-aprendo-aws', report: 'verified-signups' }
      },
      sliceKey: '2026-12',
      start: '2026-12-01',
      end: '2026-12-09',
      coverage: signupCoverage,
      observedAt: '2026-12-09T12:00:00.000Z'
    }
  );

  assert.equal(signup.rows.length, 8, 'unknown days remain rows with their coverage');
  assert.deepEqual(rowByDate(signup, '2026-12-07'), {
    date: '2026-12-07',
    language: 'unassigned',
    coverage: 'partial',
    value: null,
    observedCount: 2,
    observedIntervals: [{
      start: '2026-12-07T14:27:04.454Z',
      end: '2026-12-08T00:00:00.000Z'
    }]
  });
  assert.deepEqual(rowByDate(signup, '2026-12-08'), {
    date: '2026-12-08',
    language: 'unassigned',
    coverage: 'complete',
    value: 0,
    observedCount: null,
    observedIntervals: []
  });

  assert.deepEqual(
    traffic.rows.slice().sort((left, right) => JSON.stringify([left.date, left.language, left.path]).localeCompare(JSON.stringify([right.date, right.language, right.path]))).map((row) => ({
      date: row.date,
      language: row.language,
      path: row.path,
      value: row.views
    })),
    [
      { date: '2026-12-07', language: 'es', path: '/blog/dos', value: 6 },
      { date: '2026-12-07', language: 'es', path: '/blog/uno', value: 4 }
    ],
    'rows retain stable date/language/path identities independent of provider order'
  );
  assert.deepEqual(traffic.scope, {
    id: dondeTrafficScope,
    surfaceId: 'donde-aprendo-aws',
    provider: 'ga4',
    kind: 'traffic',
    definitionVersion: 1,
    timeZone: 'UTC',
    selector: dondeSelection
  });
  assert.deepEqual([traffic.sliceKey, traffic.start, traffic.end], ['2026-12', '2026-12-01', '2026-12-09']);
  assert.deepEqual(traffic.coverage, [{ start: '2026-12-01', end: '2026-12-09', status: 'complete' }]);

  assert.deepEqual(cut.observations, ownerInputs().observations);
  assert.deepEqual(cut.publicSelection, ownerInputs().publicSelection);
  assert.doesNotMatch(JSON.stringify(cut), /measurement-test-key/,
    'the normalized measurement cut does not carry protected credentials');
  const adjacent = report(cut, 'donde-aprendo-aws', 'sessions');
  assert.equal(adjacent.scope.id, dondeSessionsScope);
  assert.deepEqual(adjacent.rows, [{ date: '2026-12-07', sessions: 17 }],
    'an adjacent report is retained without rewriting its value');
});

test('reconciliation rejects different rows when their aggregate totals agree', () => {
  const expected = normalizeMeasurementCut(inputs());
  const observed = structuredClone(expected);
  const expectedTraffic = report(expected, 'donde-aprendo-aws', 'traffic');
  const observedTraffic = report(observed, 'donde-aprendo-aws', 'traffic');
  const expectedUno = rowByPath(expectedTraffic, '/blog/uno');
  const observedUno = rowByPath(observedTraffic, '/blog/uno');
  const expectedDos = rowByPath(expectedTraffic, '/blog/dos');
  const observedDos = rowByPath(observedTraffic, '/blog/dos');
  observedUno.views = 8;
  observedDos.views = 2;
  assert.equal(expectedUno.views + expectedDos.views, 10);
  assert.equal(observedUno.views + observedDos.views, 10);

  const result = reconcileMeasurementCut(expected, observed);
  assert.equal(result.ok, false);
  assert.ok(Array.isArray(result.differences) && result.differences.length > 0);
  assert.ok(result.differences.some((difference) =>
    JSON.stringify(difference).includes('/blog/uno') &&
    JSON.stringify(difference).includes('8')),
  'same-total row substitutions are reported by row identity and value');
});

test('reconciliation compares exact values and report metadata, including null versus zero', () => {
  const expected = normalizeMeasurementCut(inputs());
  const observed = structuredClone(expected);

  const nullVsZero = rowByDate(report(observed, 'donde-aprendo-aws', 'verified-signups'), '2026-12-07');
  nullVsZero.value = 0;
  const observedSignup = report(observed, 'donde-aprendo-aws', 'verified-signups');
  observedSignup.scope.timeZone = 'America/Argentina/Cordoba';
  observedSignup.coverage[1].status = 'complete';
  const result = reconcileMeasurementCut(expected, observed);

  assert.equal(result.ok, false);
  assert.ok(Array.isArray(result.differences) && result.differences.length > 0);
  assert.ok(result.differences.some((difference) =>
    JSON.stringify(difference).includes('2026-12-07') &&
    JSON.stringify(difference).includes('null') &&
    JSON.stringify(difference).includes('0')),
  'null and measured zero are different values');
  assert.ok(result.differences.some((difference) =>
    JSON.stringify(difference).includes('America/Argentina/Cordoba')),
  'timezone metadata is reconciled');
  assert.ok(result.differences.some((difference) =>
    JSON.stringify(difference).includes('completeness') || JSON.stringify(difference).includes('status')),
  'completeness metadata is reconciled');
});

test('reconciliation reports a missing adjacent report instead of accepting matching imported totals', () => {
  const expected = normalizeMeasurementCut(inputs());
  const observed = structuredClone(expected);
  observed.reports = observed.reports.filter((item) =>
    !(item.scope?.surfaceId === 'donde-aprendo-aws' && item.scope?.kind === 'sessions'));
  const result = reconcileMeasurementCut(expected, observed);

  assert.equal(result.ok, false);
  assert.ok(result.differences.some((difference) =>
    JSON.stringify(difference).includes('donde-aprendo-aws') && JSON.stringify(difference).includes('sessions')));
});

test('preserves a historical scope when the active GA4 selector no longer matches', () => {
  const mismatched = inputs();
  mismatched.protectedInput.audienceHistory['donde-aprendo-aws'].ga4.propertyId = '999999999';
  const cut = normalizeMeasurementCut(mismatched);
  const traffic = report(cut, 'donde-aprendo-aws', 'traffic');
  assert.equal(traffic.scope.id, dondeTrafficScope, 'captured report identity is retained');
  assert.deepEqual(traffic.scope.selector, { legacyScopeId: dondeTrafficScope },
    'an incompatible report is not assigned the active selector');
  assert.equal(traffic.scope.compatibility, 'incompatible');
  assert.equal(traffic.scope.capturedScopeId, dondeTrafficScope);
  assert.notEqual(traffic.scope.expectedScopeId, dondeTrafficScope);
});

test('types current state intervals and article-reach coverage for SQL projection', () => {
  const current = {
    groups: {
      articleViews: {
        records: {
          '7d': {
            scopeId: 'a'.repeat(64), startDate: '2026-12-01', endDate: '2026-12-07',
            views: 4, observedAt, timeZone: 'America/Argentina/Cordoba'
          }
        }
      },
      articles: {
        scopeId: 'd'.repeat(64), collectedAt: observedAt,
        counts: { en: 1, es: 2, all: 3 }
      }
    },
    articleReachFacts: {
      donde: {
        scopeId: 'b'.repeat(64), observedAt, indexConfirmed: true,
        paths: ['/a', '/b', '/c'],
        reports: {
          '7d': {
            scopeId: 'c'.repeat(64), startDate: '2026-12-01', endDate: '2026-12-07',
            collectedAt: observedAt, views: 8, basis: 'period', qualifications: ['partial-day-overlap']
          }
        }
      }
    },
    audienceCurrent: {
      'robot-runner': {
        product: {
          asOf: observedAt, generatedAt: observedAt, registeredUsers: 2,
          newUsers: { days7: 1 }, activeUsers: { days7: 2 }, bedrockCostUsd: { days7: 0 }
        }
      }
    }
  };
  const reports = normalizeCurrentMeasurementReports(current);
  const articleViews = reports.find((item) => item.scope.kind === 'article-views');
  assert.equal(articleViews.scope.timeZone, 'America/Cordoba');
  assert.equal(articleViews.scope.originalTimeZone, 'America/Argentina/Cordoba');
  assert.equal(articleViews.observations[0].periodEnd, '2026-12-08', 'inclusive state end becomes exclusive');
  assert.equal(articleViews.observations[0].provenance.sourcePeriodEndInclusive, '2026-12-07');
  assert.equal(articleViews.observations[0].period, '7d');
  const inventory = reports.find((item) => item.scope.kind === 'articles-count');
  assert.deepEqual(inventory.observations.map((item) => item.language), ['en', 'es', null],
    'the combined inventory count uses nullable language and remains distinct from unassigned');
  const reach = reports.find((item) => item.scope.surfaceId === 'donde-aprendo-aws' && item.sliceKey === '7d');
  assert.deepEqual(reach.facts, { recordCount: 0, reportCount: 1, pathCount: 3, pathsDigest: reach.facts.pathsDigest, indexConfirmed: true });
  assert.equal(reach.observations[0].periodEnd, '2026-12-08');
  assert.deepEqual(reach.qualifications, ['partial-day-overlap']);
  const robot = reports.find((item) => item.scope.kind === 'robot-product');
  assert.deepEqual(robot.observations.map((item) => item.period).sort(), ['days7', 'days7', 'days7', 'total']);
  assert.ok(robot.observations.every((item) => item.provenance.scopeId === robot.scope.id));
});

test('imports only unambiguous catalog paths with explicitly unknown validity', () => {
  const candidate = inputs();
  candidate.catalog = {
    publications: [
      { id: 'pub-a', sourceId: 'donde-aprendo-aws', paths: ['/same', '/unique', { path: '/finite', validDuring: { start: '2026-01-01', end: '2026-02-01' } }] },
      { id: 'pub-b', sourceId: 'donde-aprendo-aws', paths: ['/same'] },
      { id: 'pub-c', sourceId: 'simple-aws', paths: ['/unique'] }
    ]
  };
  const cut = normalizeMeasurementCut(candidate);
  assert.deepEqual(cut.publicationPaths, [
    { surfaceId: 'donde-aprendo-aws', path: '/finite', validStart: '2026-01-01', validEnd: '2026-02-01', publicationId: 'pub-a' },
    { surfaceId: 'donde-aprendo-aws', path: '/same', validStart: null, validEnd: null, publicationId: null },
    { surfaceId: 'donde-aprendo-aws', path: '/unique', validStart: null, validEnd: null, publicationId: 'pub-a' },
    { surfaceId: 'simple-aws', path: '/unique', validStart: null, validEnd: null, publicationId: 'pub-c' }
  ]);
  assert.deepEqual(cut.publicationPathCoverage, {
    candidateRoutes: 4, importedRoutes: 4, ambiguousRoutes: 1, importedPaths: 4, unresolvedPaths: 1, unknownValidity: 3
  });
  const plan = buildMeasurementImportPlan(cut);
  assert.deepEqual(plan.ownerBatch.publicationPaths, cut.publicationPaths);
});

test('retains disjoint dated paths and one separate uncertain association', () => {
  const candidate = inputs();
  candidate.catalog = {
    publications: [
      { id: 'pub-old', sourceId: 'donde-aprendo-aws', paths: [{ path: '/timeline', validDuring: { start: '2024-01-01', end: '2024-02-01' } }] },
      { id: 'pub-new', sourceId: 'donde-aprendo-aws', paths: [{ path: '/timeline', validDuring: { start: '2024-02-01', end: '2024-03-01' } }] },
      { id: 'pub-unknown', sourceId: 'donde-aprendo-aws', paths: ['/timeline'] }
    ]
  };
  const cut = normalizeMeasurementCut(candidate);
  assert.deepEqual(cut.publicationPaths, [
    { surfaceId: 'donde-aprendo-aws', path: '/timeline', validStart: '2024-01-01', validEnd: '2024-02-01', publicationId: 'pub-old' },
    { surfaceId: 'donde-aprendo-aws', path: '/timeline', validStart: '2024-02-01', validEnd: '2024-03-01', publicationId: 'pub-new' },
    { surfaceId: 'donde-aprendo-aws', path: '/timeline', validStart: null, validEnd: null, publicationId: 'pub-unknown' }
  ]);
  assert.deepEqual(cut.publicationPathCoverage, {
    candidateRoutes: 1, importedRoutes: 1, ambiguousRoutes: 1, importedPaths: 3, unresolvedPaths: 0, unknownValidity: 1
  });
});

test('retains owner original timezone for report scope and content provenance', () => {
  const candidate = inputs();
  const observation = {
    id: 'owner-zone', metric: 'content-performance', sourceId: 'dev-community',
    contentId: 'https://dev.to/example', measure: 'article-views', value: 4,
    scopeId: 'e'.repeat(64), observedAt, startDate: '2026-01-01', endDate: '2026-01-02',
    timeZone: 'America/Argentina/Cordoba', coverage: 'complete',
    source: 'DEV dashboard cumulative', evidence: 'owner capture', provenance: {}
  };
  candidate.ownerInputs = { observations: [observation], publicSelection: { contentPerformance: observation.id }, effort: [] };
  candidate.catalog = { publications: [{ id: 'pub-zone', sourceId: 'dev-community', url: observation.contentId }] };
  const cut = normalizeMeasurementCut(candidate);
  const plan = buildMeasurementImportPlan(cut);
  const report = plan.ownerBatch.reports[0];
  assert.equal(report.scope.timeZone, 'America/Cordoba');
  assert.equal(report.scope.originalTimeZone, 'America/Argentina/Cordoba');
  assert.equal(report.observations[0].provenance.timeZone, 'America/Argentina/Cordoba');
  assert.equal(report.observations[0].provenance.source, 'DEV dashboard cumulative');
});

test('reconciliation detects private report evidence and duplicate rows without relying on totals', () => {
  const expected = normalizeMeasurementCut(inputs());
  const selected = report(expected, 'donde-aprendo-aws', 'traffic');
  selected.observations = [{ id: 'private', value: 7, provenance: { source: 'owner' } }];
  for (const change of [
    item => { item.observations[0].value = 8; },
    item => { item.rows.push(structuredClone(item.rows[0])); },
    item => { item.provenance = { source: 'new' }; }
  ]) {
    const observed = structuredClone(expected);
    change(report(observed, 'donde-aprendo-aws', 'traffic'));
    assert.equal(reconcileMeasurementCut(expected, observed).ok, false);
  }
});

test('direct SQL imports preserve the same manual report definition as a cut', async () => {
  const { observationValue } = await import('../infra/audience-measurement-store.mjs');
  const row = observationValue({ metric: 'content-performance', unit: 'article-views', value: 10,
    publicationId: 'dev-post', source: 'DEV dashboard', evidence: 'owner export', observedAt,
    provenance: { measure: 'article-views' } }, { reportId: 'manual' });
  assert.deepEqual(row.provenance, { measure: 'article-views', source: 'DEV dashboard', evidence: 'owner export' });
});
