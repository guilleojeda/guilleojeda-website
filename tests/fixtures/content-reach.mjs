export const contentReachPeriods = ['7d', '30d', '90d', '12m', 'ytd', 'total'];

function contentReachInterval(period) {
  const intervals = {
    '7d': { startDate: '2026-11-29', endDate: '2026-12-05' },
    '30d': { startDate: '2026-11-06', endDate: '2026-12-05' },
    '90d': { startDate: '2026-09-07', endDate: '2026-12-05' },
    '12m': { startDate: '2025-12-06', endDate: '2026-12-05' },
    ytd: { startDate: '2026-01-01', endDate: '2026-12-05' }
  };
  return intervals[period] ?? null;
}

function contentReachContribution(sourceId, language, views, period) {
  if (views === null) return { sourceId, language, views: null };

  const totalObservations = {
    'builder-center': '2026-11-16T17:30:00.000Z',
    'simple-aws': '2026-12-07T20:34:25.261Z',
    'cloudy-things': '2026-11-28T15:45:00.000Z'
  };
  const finiteObservations = {
    'simple-aws': '2026-12-08T09:00:00.000Z',
    'donde-aprendo-aws': '2026-12-08T12:00:00.000Z'
  };
  const interval = contentReachInterval(period);
  const basis = period === 'total'
    ? ({ 'builder-center': 'manual', 'simple-aws': 'recorded-total', 'cloudy-things': 'cumulative' }[sourceId])
    : 'period';
  const contribution = {
    sourceId,
    language,
    views,
    basis,
    observedAt: (period === 'total' ? totalObservations : finiteObservations)[sourceId]
  };

  if (interval) {
    Object.assign(contribution, interval, {
      timeZone: sourceId === 'donde-aprendo-aws' ? 'America/Buenos_Aires' : 'America/Argentina/Cordoba'
    });
  } else if (sourceId === 'builder-center') {
    contribution.startDate = '2026-01-06';
  } else if (sourceId === 'simple-aws') {
    Object.assign(contribution, {
      startDate: '2023-05-02',
      endDate: '2026-12-04',
      timeZone: 'America/Cordoba'
    });
  }
  return contribution;
}

function contentReachContributions(period, language, periodIndex) {
  const english = period === 'total'
    ? [
        contentReachContribution('builder-center', 'en', 10 + periodIndex, period),
        contentReachContribution('simple-aws', 'en', 100 + 2 * periodIndex, period),
        contentReachContribution('cloudy-things', 'en', 20 + periodIndex, period)
      ]
    : [
        contentReachContribution('builder-center', 'en', null, period),
        contentReachContribution('simple-aws', 'en', 100 + 2 * periodIndex, period),
        contentReachContribution('cloudy-things', 'en', null, period)
      ];
  const spanish = period === 'total'
    ? [
        contentReachContribution('builder-center', 'es', 0, period),
        contentReachContribution('donde-aprendo-aws', 'es', null, period),
        contentReachContribution('spainclouds', 'es', null, period)
      ]
    : [
        contentReachContribution('builder-center', 'es', null, period),
        contentReachContribution('donde-aprendo-aws', 'es', period === '7d' ? 99 : null, period),
        contentReachContribution('spainclouds', 'es', null, period)
      ];
  if (language === 'en') return english;
  if (language === 'es') return spanish;
  return [...english, ...spanish];
}

function contentReachResult(period, language, periodIndex) {
  const contributions = contentReachContributions(period, language, periodIndex);
  const known = contributions.filter(({ views }) => Number.isSafeInteger(views));
  const views = known.length ? known.reduce((sum, contribution) => sum + contribution.views, 0) : null;
  const coverage = known.length === 0
    ? 'unavailable'
    : known.length < contributions.length ? 'partial' : 'complete';
  return {
    format: 'articles',
    period,
    language,
    unit: 'views',
    views,
    coverage,
    ...(contentReachInterval(period) ? { interval: contentReachInterval(period) } : {}),
    contributions
  };
}

export function contentReachGroup() {
  return {
    definitionVersion: 1,
    results: contentReachPeriods.flatMap((period, periodIndex) =>
      ['en', 'es', 'all'].map((language) => contentReachResult(period, language, periodIndex)))
  };
}

export function recordedReachGroup(attendanceValue = 4) {
  const observedAt = '2026-12-07T15:45:00.000Z';
  function withContributions(article, format, unit, contributions) {
    const known = contributions.filter(({ value }) => value !== null);
    return {
      format,
      period: article.period,
      language: article.language,
      unit,
      value: known.length ? known.reduce((sum, row) => sum + row.value, 0) : null,
      coverage: known.length === 0 ? 'unavailable'
        : known.length !== contributions.length || known.some(({ partial }) => partial) ? 'partial' : 'complete',
      ...(article.interval ? { interval: article.interval } : {}),
      contributions
    };
  }
  const results = contentReachGroup().results.flatMap((article) => {
    const articles = {
      ...article,
      value: article.views,
      contributions: article.contributions.map((row) => ({ ...row, format: 'articles', value: row.views }))
    };
    const recordings = ['en', 'es', 'unassigned']
      .filter((language) => article.language === 'all' || article.language === language)
      .map((language) => ({
        format: 'recordings', sourceId: 'youtube', language,
        ...(article.period === 'total'
          ? { value: { en: 7, es: 11, unassigned: 5 }[language], observedAt, basis: 'cumulative' }
          : { value: null })
      }));
    const attendance = ['en', 'es']
      .filter((language) => article.language === 'all' || article.language === language)
      .map((language) => ({
        format: 'attendance', sourceId: 'talk-attendance', language,
        ...(language === 'es' && ['total', '7d'].includes(article.period)
          ? { value: attendanceValue, observedAt, basis: 'manual', startDate: '2026-12-02', endDate: '2026-12-02',
            timeZone: 'America/Argentina/Cordoba', partial: true }
          : { value: null })
      }));
    return [
      withContributions(article, 'all', 'views-and-attendances', [...articles.contributions, ...recordings, ...attendance]),
      articles,
      withContributions(article, 'recordings', 'views', recordings),
      withContributions(article, 'attendance', 'attendances', attendance)
    ];
  });
  return {
    definitionVersion: 2,
    results,
    eventRecordings: [{ language: 'es', views: 56, coverage: 'complete', observedAt }]
  };
}
