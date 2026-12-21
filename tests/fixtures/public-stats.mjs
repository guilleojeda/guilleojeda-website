import { contentReachGroup, recordedReachGroup } from './content-reach.mjs';

function reach(variant) {
  if (variant === 'legacy') return contentReachGroup();
  const group = recordedReachGroup(180);
  for (const row of group.results) {
    // Separate the two manual observation dates. Only one publication has both languages.
    row.contributions = row.contributions.map((item) => {
      const { format, sourceId, language } = item;
      if (variant === 'empty' && ['7d', '30d'].includes(row.period)) {
        if (row.period === '7d' && sourceId === 'simple-aws') return { ...item, value: 0, views: 0 };
        return { format, sourceId, language, value: null, ...(format === 'articles' && { views: null }) };
      }
      if (row.period === 'total' && sourceId === 'builder-center' && language === 'es') {
        return { ...item, value: 12, views: 12, observedAt: '2026-11-25T17:30:00.000Z' };
      }
      if (row.period === '30d' && sourceId === 'donde-aprendo-aws') {
        return { ...item, ...row.interval, value: 99, views: 99, basis: 'period',
          observedAt: '2026-12-08T12:00:00.000Z', timeZone: 'America/Buenos_Aires' };
      }
      return item;
    });
    const measured = row.contributions.filter((item) => item.value !== null);
    row.value = measured.length ? measured.reduce((sum, item) => sum + item.value, 0) : null;
    if (row.format === 'articles') row.views = row.value;
    row.coverage = !measured.length ? 'unavailable'
      : measured.length < row.contributions.length || measured.some((item) => item.partial) ? 'partial' : 'complete';
  }
  if (variant === 'orders') {
    const observedAt = '2026-12-08T12:00:00.000Z';
    const products = [
      ['payhip-reading-lists', 2541], ['payhip-deploying', 212], ['payhip-aws-simple', 1724],
      ['payhip-nodejs', 170], ['payhip-jargon', 1930]
    ].map(([sourceId, value]) => ({ format: 'orders', sourceId, language: 'en', value,
      basis: 'cumulative', observedAt }));
    const orderTotal = products.reduce((sum, row) => sum + row.value, 0);
    for (const row of group.results.filter(({ period, format }) => period === 'total' && format === 'all')) {
      row.unit = 'views-attendances-and-orders';
      if (row.language !== 'es') {
        row.contributions.push(...products.map((item) => ({ ...item })));
        row.value += orderTotal;
      }
    }
    group.results.push(
      { format: 'orders', period: 'total', language: 'en', unit: 'orders', value: orderTotal,
        coverage: 'complete', contributions: products.map((item) => ({ ...item })) },
      { format: 'orders', period: 'total', language: 'es', unit: 'orders', value: null,
        coverage: 'unavailable', contributions: [] },
      { format: 'orders', period: 'total', language: 'all', unit: 'orders', value: orderTotal,
        coverage: 'complete', contributions: products.map((item) => ({ ...item })) }
    );
  }
  return group;
}

export function publicStats(variant) {
  const collectedAt = '2026-12-08T12:00:00.000Z';
  const inventory = {
    basis: 'cumulative', collectedAt, definitionVersion: 2, scopeId: 'a'.repeat(64),
    sources: [{ id: 'website-inventory', label: 'Website inventory' }]
  };
  const records = [
    ['es', '2026-12-02'], ['en', '2026-12-01'], ['es', null], ['en', '2025-12-09']
  ].map(([language, publishedAt], i) => ({
    id: String(i + 1).repeat(64), title: 'Article ' + i, language, publishedAt,
    publications: [{ sourceId: 'builder-center', title: 'Article ' + i, publishedAt,
      url: 'https://builder.aws.com/content/guille/article-' + i, emailOnly: false }]
  }));
  const bucket = (views) => views === undefined ? { count: 0, measured: 0, views: 0 }
    : { count: 1, measured: views === null ? 0 : 1, views };
  return { schemaVersion: 1, groups: {
    contentReach: reach(variant),
    articles: { ...inventory, counts: { es: 2, en: 2, all: 4 }, records,
      sources: [{ id: 'builder-center', label: 'AWS Builder Center' }, { id: 'simple-aws', label: 'Simple AWS' },
        { id: 'cloudy-things', label: 'Cloudy Things' }, { id: 'donde-aprendo-aws', label: 'Dónde Aprendo AWS' }] },
    talks: { ...inventory, collectedAt: '2026-12-08T01:00:00.000Z', counts: { es: 1, en: 2, all: 3 },
      occurrences: [
        { language: 'es', delivery: { earliest: '2026-12-01', latest: '2026-12-01' } },
        { language: 'en', delivery: { earliest: '2026-11-30', latest: '2026-12-02' } },
        { language: 'en', delivery: { earliest: '2026-10-01', latest: '2026-10-01' } }
      ] },
    books: { ...inventory, definitionVersion: 1, counts: { es: 0, en: 2, all: 2 } },
    newsletter: { definitionVersion: 1, basis: 'current', collectedAt, scopeId: 'b'.repeat(64),
      publication: { id: 'simple-aws', label: 'Simple AWS', language: 'en' }, subscribers: 42562 },
    videos: { definitionVersion: 1, observedAt: '2026-12-07T15:45:00.000Z', languages: {
      es: { sessions: bucket(11), other: bucket(null), events: bucket(56) },
      en: { sessions: bucket(7), other: bucket(), events: bucket() },
      unassigned: { sessions: bucket(), other: bucket(5), events: bucket() }
    } }
  } };
}
