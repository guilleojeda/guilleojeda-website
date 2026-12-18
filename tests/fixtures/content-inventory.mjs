export const collectedAt = '2026-08-04T00:00:00.000Z';

export const talksCollectedAt = '2026-07-28T00:00:00.000Z';

export const booksCollectedAt = '2026-06-30T00:00:00.000Z';

export const newsletterCollectedAt = '2026-08-01T00:00:00.000Z';

export const caylent = { id: 'caylent', label: 'Caylent' };

export const builderCenter = { id: 'builder-center', label: 'AWS Builder Center' };

export const websiteInventory = { id: 'website-inventory', label: 'Website inventory' };

export const simpleAws = { id: 'simple-aws', label: 'Simple AWS' };

export const cloudyThings = { id: 'cloudy-things', label: 'Cloudy Things' };

export const dondeAprendoAws = { id: 'donde-aprendo-aws', label: 'Dónde Aprendo AWS' };

export const awsForEngineers = { id: 'aws-for-engineers', label: 'AWS for Engineers' };

export const devCommunity = { id: 'dev-community', label: 'DEV Community' };

export const linkedinArticles = { id: 'linkedin-articles', label: 'LinkedIn' };

export const spainClouds = { id: 'spainclouds', label: 'SpainClouds' };

export const hackerNoon = { id: 'hackernoon', label: 'HackerNoon' };

export const automaticArticleSources = [caylent, builderCenter, simpleAws, cloudyThings, dondeAprendoAws, awsForEngineers];

export const individualArticleSources = [devCommunity, linkedinArticles, spainClouds, hackerNoon];

export function aggregateGroup({
  counts,
  collectedAt: groupCollectedAt = collectedAt,
  scopeId = 'scope-2026-08',
  sources = [caylent],
  definitionVersion = 1
}) {
  return {
    definitionVersion,
    basis: 'cumulative',
    collectedAt: groupCollectedAt,
    scopeId,
    sources,
    counts
  };
}

export function snapshot({ sources = [caylent], schemaVersion = 1, definitionVersion = 1 } = {}) {
  return {
    schemaVersion,
    groups: {
      articles: aggregateGroup({
        definitionVersion,
        sources,
        counts: { all: 40, en: 40, es: 0 }
      })
    }
  };
}

export function datedArticleFixtures(counts = { all: 11, en: 7, es: 4 }, collectedAt = '2026-08-04T00:00:00.000Z') {
  const records = [];
  const collectedDate = typeof collectedAt === 'string' && /^\d{4}-\d{2}-\d{2}/u.test(collectedAt)
    ? new Date(`${collectedAt.slice(0, 10)}T00:00:00.000Z`)
    : new Date('2026-08-03T00:00:00.000Z');
  collectedDate.setUTCDate(collectedDate.getUTCDate() - 1);
  const publishedAt = collectedDate.toISOString().slice(0, 10);
  for (const [language, count] of [['en', counts.en], ['es', counts.es]]) {
    for (let index = 0; index < count; index += 1) {
      const number = records.length + 1;
      const title = `Fixture article ${String(number).padStart(2, '0')}`;
      records.push({
        id: number.toString(16).padStart(64, '0'),
        title,
        language,
        publishedAt,
        publications: [{
          sourceId: 'caylent',
          title,
          publishedAt,
          url: `https://caylent.com/blog/fixture-article-${number}`,
          emailOnly: false
        }]
      });
    }
  }
  return records;
}

export function datedTalkFixtures() {
  return [
    ...Array.from({ length: 2 }, () => ({ language: 'en', delivery: { earliest: '2026-07-27', latest: '2026-07-27' } })),
    ...Array.from({ length: 4 }, () => ({ language: 'es', delivery: { earliest: '2026-07-27', latest: '2026-07-27' } }))
  ];
}

export function threeGroupSnapshot({ legacy = false } = {}) {
  let articles = aggregateGroup({
    sources: [caylent, builderCenter],
    scopeId: 'article-scope-2026-08',
    counts: { all: 11, en: 7, es: 4 }
  });
  let talks = aggregateGroup({
    collectedAt: talksCollectedAt,
    scopeId: 'talks-scope-2026-07',
    sources: [websiteInventory],
    counts: { all: 6, en: 2, es: 4 }
  });
  if (!legacy) {
    articles.definitionVersion = 2;
    articles.records = datedArticleFixtures(articles.counts, articles.collectedAt);
    talks.definitionVersion = 2;
    talks.occurrences = datedTalkFixtures();
  }
  return {
    schemaVersion: 1,
    groups: {
      articles,
      talks,
      books: aggregateGroup({
        collectedAt: booksCollectedAt,
        scopeId: 'books-scope-2026-06',
        sources: [websiteInventory],
        counts: { all: 3, en: 2, es: 1 }
      })
    }
  };
}

export function newsletterGroup({
  subscribers = 27,
  collectedAt: groupCollectedAt = newsletterCollectedAt,
  scopeId = 'a'.repeat(64),
  publication = { ...simpleAws, language: 'en' },
  definitionVersion = 1,
  basis = 'current'
} = {}) {
  return { definitionVersion, basis, collectedAt: groupCollectedAt, scopeId, publication, subscribers };
}

export function snapshotWithNewsletter({ legacy = false, ...options } = {}) {
  const data = threeGroupSnapshot({ legacy });
  data.groups.newsletter = newsletterGroup(options);
  return data;
}
