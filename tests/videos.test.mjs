import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import forecast from '../infra/audience-forecast.cjs';
import { buildContentStatsInputs } from '../scripts/build-content-stats-inputs.mjs';
import { linkedVideos } from './fixtures/linked-videos.mjs';

const json = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const talks = json('src/content/talks.json');
const inputs = {
  // Use a small legacy selector fixture for projection tests. The static
  // protected input is retired; the migration reads equivalent data from its
  // pre-cut revision.
  articleConfig: {
    schemaVersion: 2,
    definitionVersion: 1,
    sources: [{ id: 'caylent' }, { id: 'builder-center' }],
    audienceReach: { builderAuthority: 'private' },
    audienceHistory: {
      'robot-runner': {
        ga4: {
          propertyId: '123456789',
          hostname: 'robotrunner.guilleojeda.com',
          timeZone: 'UTC',
          recordedSince: '2025-01-01'
        }
      }
    }
  },
  articles: { publications: [], exclusions: [] },
  books: json('src/content/books.json'),
  talks
};

test('the editorial catalog keeps the original video destinations and exact participations', () => {
  assert.ok(existsSync(new URL('../src/content/videos.json', import.meta.url)), 'Missing editorial video catalog');
  const videos = json('src/content/videos.json');
  assert.doesNotMatch(JSON.stringify(talks), /youtube\.com\/|youtu\.be\//i, 'no copied YouTube links in talks');
  for (const { videoId, talkId, href, deliveryIds, archiveHref } of linkedVideos) {
    const talk = talks.find(row => row.id === talkId);
    const matches = videos.filter(row => row.href === href);
    assert.equal(matches.length, 1, href);
    assert.deepEqual(matches[0].deliveryIds.toSorted(), deliveryIds.toSorted(), videoId);
    if (archiveHref === href || talk.recording) assert.equal(talk.videoId, videoId);
  }
});

test('podcast deliveries keep their audio links while selecting their confirmed YouTube recordings', () => {
  const videos = json('src/content/videos.json');
  const expected = [
    {
      talkId: 'charlas-tecnicas-freelance',
      videoId: 'bb2ZsoZ_g5I',
      language: 'es',
      audioHref: 'https://podcast.marcia.dev/932377/episodes/14763977-5-04-la-vida-del-freelance-en-la-nube'
    },
    {
      talkId: 'neural-nebulai-agentic-ai',
      videoId: '_kGv9qKEUuU',
      language: 'en',
      audioHref: 'https://podcasts.apple.com/us/podcast/agentic-ai/id1705439260?i=1000715625161'
    }
  ];
  for (const item of expected) {
    const talk = talks.find(row => row.id === item.talkId);
    const video = videos.find(row => row.href === `https://www.youtube.com/watch?v=${item.videoId}`);
    assert.ok(talk, item.talkId);
    assert.ok(video, item.videoId);
    assert.equal(talk.href, item.audioHref, `${item.talkId} retains its podcast audio link`);
    assert.equal(talk.videoId, item.videoId);
    assert.deepEqual(talk.recording, { language: item.language });
    assert.deepEqual(video.deliveryIds, [`${item.talkId}/main`]);
    assert.equal(video.language, item.language);
  }
});

test('the measured inventory and forecast preserve the existing videos and include the two podcast recordings', () => {
  const videos = json('src/content/videos.json');
  const configuration = buildContentStatsInputs({ ...inputs, videos });
  const prior = json('tests/fixtures/recording-selectors-before.json');
  const selectors = new Map(configuration.audienceReach.recordings.map(row => [row.videoId, row]));
  assert.equal(configuration.audienceReach.recordings.length, videos.length);
  assert.equal(Object.hasOwn(inputs.articleConfig.audienceReach, 'recordings'), false,
    'the maintained input has no second video selector list');
  for (const selector of prior) {
    const { deliveryIds, ...current } = selectors.get(selector.videoId);
    const expected = linkedVideos.find(row => row.videoId === selector.videoId);
    assert.deepEqual(deliveryIds, expected.deliveryIds);
    if (selector.language === 'unassigned') {
      assert.notEqual(current.evidence, selector.evidence);
      assert.match(current.evidence, /audio/i);
      assert.deepEqual(current, {
        ...selector, language: expected.language, evidence: current.evidence,
        scope: selector.scope === 'unverified' ? 'attributable' : selector.scope
      });
    } else {
      assert.deepEqual(current, selector, `existing measurement metadata is preserved for ${selector.videoId}`);
    }
  }
  assert.deepEqual(configuration.audienceReach.recordings.reduce((counts, row) => {
    counts[row.scope] = (counts[row.scope] ?? 0) + 1;
    return counts;
  }, {}), { attributable: 22, 'full-event': 5 });
  assert.deepEqual(selectors.get('gcOj4RcE-Ug'), {
    videoId: 'gcOj4RcE-Ug', talkIds: ['reinvent-2026-agent-evaluations'], language: 'en',
    deliveryIds: ['reinvent-2026-agent-evaluations/com317-r1'],
    scope: 'attributable', evidence: 'AWS Events recording; opening slide identifies Guille Ojeda and COM317-R1.'
  });
  const activities = forecast.forecastActivities({}, configuration);
  assert.equal(configuration.audienceReach.recordings.length, 27,
    'the published catalog and measurement selector include the same videos, including the four recovered recordings');
  for (const { videoId, talkId, deliveryIds, scope, language } of linkedVideos) {
    const talk = talks.find(row => row.id === talkId);
    const selectors = configuration.audienceReach.recordings.filter(row => row.videoId === videoId);
    assert.equal(selectors.length, 1, videoId);
    assert.deepEqual(selectors[0].talkIds, [talkId]);
    assert.equal(selectors[0].scope, scope);
    assert.equal(selectors[0].language, language);
    assert.ok(selectors[0].evidence.trim());
    for (const key of deliveryIds) {
      const occurrence = talk.occurrences.find(row => talk.id + '/' + row.id === key);
      const scenarios = activities.filter(row => row.deliveryId === key);
      assert.ok(scenarios.length, key);
      assert.ok(scenarios.every(row => row.talkId === talkId && row.language === occurrence.language &&
        row.title.startsWith(talk.title.en)), key);
      assert.deepEqual(new Set(scenarios.map(row => row.prepared)), new Set([true, false]), key);
    }
    assert.ok(!activities.some(row => row.id === 'video:youtube:' + videoId), videoId);
  }
});

test('recovered video metadata keeps publication dates and existing talk relationships separate', () => {
  const videos = json('src/content/videos.json');
  const expected = [
    {
      id: 'mh4foNwrrvo', publication: true, language: 'es', published: '2026-12-18', deliveryIds: undefined
    },
    {
      id: 'WrpVCb0quLE', publication: true, language: 'es', published: '2026-12-21', deliveryIds: undefined
    },
    {
      id: '-ahjSY-KQE0', publication: undefined, language: 'es', published: '2025-09-03',
      deliveryIds: ['tribu-llm-evaluations/main']
    },
    {
      id: 'tIRQVqGZy_w', publication: undefined, language: 'en', published: '2025-06-03',
      deliveryIds: ['agentful-architectures/main']
    }
  ];
  for (const item of expected) {
    const video = videos.find(row => row.href === `https://www.youtube.com/watch?v=${item.id}`);
    assert.ok(video, item.id);
    assert.equal(video.publication, item.publication, item.id);
    assert.equal(video.language, item.language, item.id);
    assert.deepEqual(video.deliveryIds, item.deliveryIds, item.id);
    assert.match(video.evidence, new RegExp(item.published), item.id);
  }
  const talks = json('src/content/talks.json');
  for (const [talkId, videoId, language, date] of [
    ['tribu-llm-evaluations', '-ahjSY-KQE0', 'es', '2025-09-03'],
    ['agentful-architectures', 'tIRQVqGZy_w', 'en', '2025-05-28']
  ]) {
    const talk = talks.find(row => row.id === talkId);
    assert.equal(talk.videoId, videoId, talkId);
    assert.deepEqual(talk.recording, { language }, talkId);
    assert.equal(talk.occurrences[0].delivery.earliest, date, talkId);
    assert.equal(talk.occurrences[0].delivery.latest, date, talkId);
  }
  assert.equal(videos.filter(row => row.deliveryIds?.includes('tribu-llm-evaluations/main')).length, 1);
  assert.equal(videos.filter(row => row.deliveryIds?.includes('agentful-architectures/main')).length, 1);
});

function linkedExample() {
  const talk = structuredClone(talks.find(row => row.id === 'cordoba-agent-economics-2026'));
  delete talk.href;
  talk.videoId = 'AbC12345678';
  talk.recording = { language: 'es' };
  const articleConfig = structuredClone(inputs.articleConfig);
  const videos = [
    { href: 'https://www.youtube.com/live/AbC12345678?t=80s', deliveryIds: [talk.id + '/talk', talk.id + '/certification-panel'],
      language: 'es', fullEvent: true, evidence: 'Test event',
      context: { en: 'Full event, talk and panel', es: 'Evento completo, charla y panel' } },
    { href: 'https://www.youtube.com/watch?v=abc12345678', deliveryIds: [talk.id + '/talk'], title: 'Clip' }
  ];
  return { ...inputs, talks: [talk], articleConfig, videos };
}

test('adding a second clip and correcting a start time measure both videos without duplicating the activity', () => {
  const input = linkedExample();
  const first = buildContentStatsInputs({ ...input, videos: input.videos.slice(0, 1) });
  input.videos[0].href = 'https://www.youtube.com/watch?v=AbC12345678&t=91s';
  const changed = buildContentStatsInputs(input);
  assert.deepEqual(changed.audienceReach.recordings.map(({ videoId, talkIds, scope }) => ({ videoId, talkIds, scope })), [
    { videoId: 'AbC12345678', talkIds: ['cordoba-agent-economics-2026'], scope: 'full-event' },
    { videoId: 'abc12345678', talkIds: ['cordoba-agent-economics-2026'], scope: 'attributable' }
  ], 'each video is measured automatically with the catalog scope');
  assert.deepEqual(changed.curated.talks.map(row => row.id).sort(),
    ['cordoba-agent-economics-2026/certification-panel', 'cordoba-agent-economics-2026/talk']);
  assert.deepEqual(changed.curated, first.curated);
  assert.deepEqual(forecast.forecastActivities({}, changed), forecast.forecastActivities({}, first));
});

test('the protected build rejects invalid editorial links and associations, identifying the affected record', async t => {
  const badUrls = [
    'http://www.youtube.com/watch?v=abc12345678', 'https://www.youtube.com.example.org/watch?v=abc12345678',
    'https://youtu.be/abc12345678', 'https://www.youtube.com/shorts/abc12345678',
    'https://www.youtube.com/watch?v=bad', 'https://www.youtube.com/watch?v=abc12345678&list=PL1',
    'https://www.youtube.com/watch?v=abc12345678&t=1s&t=2s', 'https://www.youtube.com/live/abc12345678?t=-2s',
    'https://www.youtube.com/watch?v=abc12345678&si=test', 'https://www.youtube.com/watch?v=abc12345678#t=2',
    'https://www.youtube.com/watch?v=abc12345678&v=AbC12345678', 'https://www.youtube.com/watch?v=AbC12345678'
  ];
  const cases = [
    ...badUrls.map(url => [url, ({ videos }) => { videos[1].href = url; }]),
    ['missing activity', ({ videos }) => { videos[1].deliveryIds = []; }],
    ['unknown occurrence', ({ videos }) => { videos[1].deliveryIds = ['cordoba-agent-economics-2026/missing']; }],
    ['repeated occurrence', ({ videos }) => { videos[1].deliveryIds.push(videos[1].deliveryIds[0]); }],
    ['missing selection', ({ talks }) => { talks[0].videoId = 'Missing0001'; }],
    ['wrong selection', ({ talks }) => {
      talks.push({ ...talks[0], id: 'another-event' });
    }],
    ['contradictory language', ({ videos }) => { videos[0].language = 'en'; }],
    ['unknown attribution marker', ({ videos }) => { videos[0].attribution = 'pending'; }]
  ];
  for (const [label, change] of cases) {
    await t.test(label, () => {
      const input = linkedExample();
      change(input);
      assert.throws(() => buildContentStatsInputs(input), /abc12345678|Missing0001|cordoba-agent|another-event|videos?\s*(?:\[|#|row |index )?\d|watch\?v=bad/i, label);
    });
  }
});

function isolatedSite(t) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'videos-astro-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (const path of ['src', 'infra', 'public', 'scripts', 'astro.config.mjs', 'package.json', 'tsconfig.json']) {
    cpSync(join(root, path), join(cwd, path), { recursive: true });
  }
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'dir');
  cpSync(join(root, 'tests/fixtures/linked-videos.mjs'), join(cwd, 'tests/fixtures/linked-videos.mjs'));
  return cwd;
}

test('a three-video edit keeps the profiles above the selected recordings without a disclosure in either language', t => {
  const cwd = isolatedSite(t);
  const videos = [
    { href: 'https://www.youtube.com/watch?v=NewClip1234', title: 'Panel clip',
      deliveryIds: ['cordoba-agent-economics-2026/certification-panel'],
      context: { en: 'Panel excerpt', es: 'Fragmento del panel' } },
    { href: 'https://www.youtube.com/watch?v=QKM876A_AM4&t=20s', language: 'en',
      deliveryIds: ['unit-economics-ai-agents/main'] },
    { href: 'https://www.youtube.com/live/QLt6OAZhNxw?t=90s', language: 'es', fullEvent: true,
      deliveryIds: ['cordoba-agent-economics-2026/talk', 'cordoba-agent-economics-2026/certification-panel'],
      context: { en: 'Full event, talk and panel', es: 'Evento completo, charla y panel' } }
  ];
  const content = join(cwd, 'src/content');
  const selected = talks.filter(talk => ['cordoba-agent-economics-2026', 'unit-economics-ai-agents'].includes(talk.id));
  for (const [name, data] of Object.entries({ talks: selected, appearances: [], videos })) {
    writeFileSync(join(content, name + '.json'), JSON.stringify(data));
  }
  execFileSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], {
    cwd, env: { ...process.env, SITE_URL: 'https://example.test', ASTRO_TELEMETRY_DISABLED: '1' }
  });
  for (const page of ['index.html', 'es/index.html']) {
    const html = readFileSync(join(cwd, 'dist', page), 'utf8');
    const section = html.match(/<section\b[^>]*id="videos"[^>]*>([\s\S]*?)<\/section>/i)?.[1];
    assert.ok(section, page + ' exposes the edited video list');
    assert.doesNotMatch(section, /<details\b/i);
    const destinations = source => [...source.matchAll(/<a\b[^>]*\shref="([^"]+)"/gi)].map(m => m[1].replaceAll('&amp;', '&'));
    const listStart = section.indexOf('<ul class="video-list">');
    assert.ok(listStart > 0);
    const heading = section.slice(0, listStart);
    const list = section.slice(listStart);
    assert.deepEqual(destinations(heading), [
      'https://www.youtube.com/@soyguilleojeda',
      'https://www.instagram.com/soyguilleojeda/',
      'https://www.tiktok.com/@soyguilleojeda'
    ]);
    assert.deepEqual(destinations(list), videos.map(row => row.href));
    assert.match(section, /Panel clip/);
    assert.ok(section.includes(videos[0].context[page.startsWith('es/') ? 'es' : 'en']));
    const outside = destinations(html.replace(section, ''));
    assert.ok(!outside.includes(videos[0].href), 'the new clip must not replace a selected action');
    assert.equal(outside.filter(href => href === videos[1].href).length, page === 'index.html' ? 2 : 1);
    assert.equal(outside.filter(href => href === videos[2].href).length, page === 'index.html' ? 1 : 2);
    assert.ok(outside.includes('https://www.andmore.dev/talks/aws-summit-la-2026'));
  }
});

const publication = {
  publication: true, href: 'https://www.youtube.com/watch?v=VideoPub001',
  title: 'Cómo leer una factura de AWS', language: 'es'
};

test('one independent publication reaches both homepages and the forecast without creating an event', t => {
  const cwd = isolatedSite(t);
  const catalog = json('src/content/videos.json');
  const initial = buildContentStatsInputs({ ...inputs, videos: catalog });
  const activityId = 'video:youtube:VideoPub001';
  const linked = catalog.find(row => row.href.endsWith('vmIBPjb2qkw'));
  linked.title = `What's new in "AWS" & cloud?`;
  linked.context = { en: "Guille's talk", es: 'Charla de "AWS"' };
  const edited = {
    ...publication, title: `AWS's "Free Tier" & costos`, href: publication.href + '&t=45s',
    context: { en: "Guille's guide", es: 'Guía de "AWS"' }
  };
  for (const video of [publication, edited]) {
    writeFileSync(join(cwd, 'src/content/videos.json'), JSON.stringify([video, ...catalog]));
    const run = args => execFileSync(process.execPath, args, {
      cwd, stdio: 'pipe', env: { ...process.env, SITE_URL: 'https://example.test', ASTRO_TELEMETRY_DISABLED: '1' }
    });
    run(['node_modules/astro/bin/astro.mjs', 'build']);
    run(['scripts/check-output.mjs']);
    const built = buildContentStatsInputs({ ...inputs, videos: [video, ...catalog] });
    assert.equal(built.schemaVersion, 15);
    const expected = structuredClone(initial);
    expected.audienceReach.recordings.unshift({
      videoId: 'VideoPub001', talkIds: [], deliveryIds: [], language: 'es', scope: 'attributable',
      evidence: 'Editorial YouTube entry; attributable scope is the default.'
    });
    expected.curated.videos = [
      { videoId: 'VideoPub001', title: video.title, language: 'es' }, ...(initial.curated.videos ?? [])
    ];
    assert.deepEqual(built, expected);
    assert.equal(built.audienceReach.recordings.filter(({ videoId }) => videoId === 'VideoPub001').length, 1,
      'the publication gets one selector from the same editorial row');
    const activities = forecast.forecastActivities({}, built);
    assert.deepEqual(activities.filter(row => row.id === activityId).map(({ type, surface, title, language }) =>
      [type, surface, title, language]), [['custom', 'youtube', video.title, 'es']]);
    assert.deepEqual(activities.filter(row => row.id !== activityId), forecast.forecastActivities({}, initial));
    const contexts = [];
    for (const path of ['index.html', 'es/index.html']) {
      const html = readFileSync(join(cwd, 'dist', path), 'utf8');
      const section = html.match(/<section\b[^>]*id="videos"[^>]*>([\s\S]*?)<\/section>/i)[1];
      const first = section.match(/<li\b[^>]*>([\s\S]*?)<\/li>/i)[1];
      assert.equal(first.match(/href="([^"]+)"/)[1].replaceAll('&amp;', '&'), video.href);
      const renderedTitle = video === edited ? 'AWS&#39;s &quot;Free Tier&quot; &amp; costos' : publication.title;
      assert.ok(first.match(/<a\b[^>]*>([\s\S]*?)<\/a>/)[1].includes(renderedTitle));
      assert.ok(section.includes('What&#39;s new in &quot;AWS&quot; &amp; cloud?'));
      const context = first.match(/<p\b[^>]*>([\s\S]*?)<\/p>/)[1].trim();
      assert.ok(context);
      contexts.push(context);
      assert.equal(html.split('VideoPub001').length - 1, 1, 'a single public link, never a second action');
      assert.ok(!html.replace(section, '').includes(renderedTitle), 'no invented entry in Talks or the agenda');
      if (video === edited) assert.ok(!html.includes(publication.title));
    }
    assert.notEqual(contexts[0], contexts[1], 'localize the explanation of a standalone publication');
    if (video === edited) {
      const page = join(cwd, 'dist/es/index.html');
      const html = readFileSync(page, 'utf8');
      writeFileSync(page, html.replace('AWS&#39;s', 'AWS&amp;#39;s'));
      assert.throws(() => run(['scripts/check-output.mjs']), /es independent video title/);
      writeFileSync(page, html.replace('VideoPub001', 'VideoPub002'));
      assert.throws(() => run(['scripts/check-output.mjs']), /es editorial video order/);
    }
  }
});

test('a publication gets a generated measurement selector and forecast activity from one catalog row', () => {
  const source = linkedExample();
  const initial = buildContentStatsInputs(source);
  assert.ok(!Object.hasOwn(initial.curated, 'videos'));
  const other = { ...publication, href: 'https://www.youtube.com/watch?v=videoPub001', language: 'unassigned' };
  source.videos.push(publication, other);
  const output = buildContentStatsInputs(source);
  assert.deepEqual(output.curated.videos, [
    { videoId: 'VideoPub001', title: publication.title, language: 'es' },
    { videoId: 'videoPub001', title: publication.title, language: 'unassigned' }
  ]);
  assert.deepEqual(output.audienceReach.recordings.map(({ videoId, talkIds, language, scope }) =>
    ({ videoId, talkIds, language, scope })), [
    { videoId: 'AbC12345678', talkIds: ['cordoba-agent-economics-2026'], language: 'es', scope: 'full-event' },
    { videoId: 'abc12345678', talkIds: ['cordoba-agent-economics-2026'], language: 'unassigned', scope: 'attributable' },
    { videoId: 'VideoPub001', talkIds: [], language: 'es', scope: 'attributable' },
    { videoId: 'videoPub001', talkIds: [], language: 'unassigned', scope: 'attributable' }
  ]);
  assert.deepEqual(output.curated.talks, initial.curated.talks);
  assert.equal(output.audienceReach.recordings.length, 4,
    'linked and standalone videos share the same generated recording list');
});

test('historical video selectors remain readable without merging into the current catalog selector', () => {
  const source = linkedExample();
  delete source.videos[0].evidence;
  source.articleConfig.audienceReach = {
    builderAuthority: 'private',
    recordings: [{ videoId: 'AbC12345678', talkIds: ['cordoba-agent-economics-2026'], language: 'es',
      scope: 'full-event', evidence: 'Historical full-event selector' }]
  };
  const historical = buildContentStatsInputs(source);
  assert.deepEqual(historical.audienceReach.recordings, source.articleConfig.audienceReach.recordings);

  source.videos[0].evidence = 'Migrated catalog evidence';
  assert.throws(() => buildContentStatsInputs(source), /historical audienceReach|both select recordings/i,
    'the new catalog and old list cannot become competing selectors');
});

test('malformed publications cannot replace missing associations or share a linked video ID', async t => {
  const invalid = [
    ['missing marker', { publication: undefined }],
    ['mixed identity', { deliveryIds: ['cordoba-agent-economics-2026/talk'] }],
    ['missing title', { title: undefined }], ['blank title', { title: ' ' }],
    ['control character', { title: 'bad\ntitle' }], ['long title', { title: 'x'.repeat(513) }],
    ['unknown language code', { language: 'de' }], ['other platform', { href: 'https://vimeo.com/1234' }],
    ['duplicate ID across kinds', { href: 'https://www.youtube.com/watch?v=abc12345678&t=12s' }]
  ];
  for (const [label, change] of invalid) await t.test(label, () => {
    const source = linkedExample();
    source.videos.push(JSON.parse(JSON.stringify({ ...publication, ...change })));
    assert.throws(() => buildContentStatsInputs(source), /VideoPub001|abc12345678|videos\[2\]|vimeo\.com/);
  });
});

test('the retired protected-input command does not emit a replacement file', t => {
  const cwd = isolatedSite(t);
  execFileSync(process.execPath, ['scripts/build-content-stats-inputs.mjs'], { cwd, stdio: 'pipe' });
  assert.equal(existsSync(join(cwd, 'dist/_content-stats/inputs.json')), false);
});
