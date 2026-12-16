import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkedVideos } from '../tests/fixtures/linked-videos.mjs';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');

const rawSiteUrl = process.env.SITE_URL;
assert.ok(rawSiteUrl, 'SITE_URL is required for output checks');
let siteUrl;
try {
  siteUrl = new URL(rawSiteUrl);
} catch {
  throw new Error(`SITE_URL must be an absolute URL: ${rawSiteUrl}`);
}
assert.equal(siteUrl.protocol, 'https:', 'SITE_URL must use HTTPS');
assert.equal(siteUrl.pathname, '/', 'SITE_URL must be an origin without a path');
assert.equal(siteUrl.search, '', 'SITE_URL must be an origin without a query');
assert.equal(siteUrl.hash, '', 'SITE_URL must be an origin without a fragment');
assert.equal(siteUrl.username, '', 'SITE_URL must not include a username');
assert.equal(siteUrl.password, '', 'SITE_URL must not include a password');

function read(relativePath) {
  const filePath = join(dist, relativePath);
  assert.ok(existsSync(filePath), `missing build output: dist/${relativePath}`);
  return readFileSync(filePath, 'utf8');
}

function readContent(relativePath) {
  return JSON.parse(readFileSync(join(root, 'src/content', relativePath), 'utf8'));
}

const talks = readContent('talks.json');
const books = readContent('books.json');
const projects = readContent('projects.json');
const profile = readContent('profile.json');
const videoCatalog = readContent('videos.json');

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function mustContainText(html, value, message = value) {
  assert.ok(html.includes(value) || html.includes(escapeHtml(value)), `expected ${message}`);
}

function mustContain(html, fragment, message = fragment) {
  assert.ok(html.includes(fragment), `expected ${message}`);
}

function mustNotContain(html, fragment, message = fragment) {
  assert.ok(!html.toLowerCase().includes(fragment.toLowerCase()), `unexpected ${message}`);
}

function extractElement(html, tagName, attributeName, attributeValue) {
  const tagPattern = tagName ?? '[a-z][a-z0-9:-]*';
  const valueMatcher = attributeValue === undefined
    ? ''
    : `(?=[^>]*\\b${attributeName}=["']${attributeValue}["'])`;
  const opening = new RegExp(`<(${tagPattern})\\b(?=[^>]*\\b${attributeName}(?:\\s|=|>))${valueMatcher}[^>]*>`, 'i');
  const match = opening.exec(html);
  if (!match) return null;

  const start = match.index;
  const matchedTag = match[1];
  const tokenPattern = new RegExp(`<\\/?${matchedTag}\\b[^>]*>`, 'gi');
  tokenPattern.lastIndex = start;
  let depth = 0;
  for (const token of html.matchAll(tokenPattern)) {
    const isClosing = /^<\//.test(token[0]);
    const isSelfClosing = /\/>$/.test(token[0]);
    if (isClosing) depth -= 1;
    else if (!isSelfClosing) depth += 1;
    if (depth === 0) {
      const end = token.index + token[0].length;
      return { html: html.slice(start, end), start, end };
    }
  }
  return null;
}

function normalizedPlainText(value) {
  return value.replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function normalizedText(value) {
  // Decode Astro text once, after stripping tags. An escaped ampersand may start a literal entity.
  return normalizedPlainText(value.replace(/<[^>]*>/g, ' ')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&'));
}

function listOutputFiles(directory, prefix = '') {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listOutputFiles(absolutePath, relativePath));
    else if (entry.isFile()) {
      const isText = /\.(?:html?|css|js|mjs|json|txt|xml)$/i.test(relativePath);
      files.push({ path: relativePath, contents: isText ? readFileSync(absolutePath, 'utf8') : null });
    }
  }
  return files;
}

function checkAppearanceNavigation(locale, html) {
  const homePath = locale === 'en' ? '/' : '/es/';
  const label = locale === 'en' ? 'Where to find me' : 'Dónde encontrarme';
  const desktop = extractElement(html, 'nav', 'class', 'desktop-nav');
  const mobile = extractElement(html, 'details', 'class', 'mobile-nav');
  for (const [kind, navigation] of [['desktop', desktop], ['mobile', mobile]]) {
    assert.ok(navigation, `${locale} retains ${kind} navigation`);
    const links = [...navigation.html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)];
    assert.ok(links.length >= 4, `${locale} ${kind} navigation retains agenda, work, talks and about`);
    const first = links[0][0];
    assert.match(first, new RegExp(`href=["']${homePath}#where-to-find-me["']`),
      `${locale} ${kind} first link reaches the homepage agenda`);
    assert.equal(normalizedText(first), normalizedText(label), `${locale} ${kind} agenda link is localized`);
    for (const id of ['work', 'talks', 'about']) {
      mustContain(navigation.html, `href="${homePath}#${id}"`, `${locale} ${kind} retains ${id} link`);
    }
  }
}

function checkUpcomingAppearances(page, html) {
  const locale = page.lang;
  const agenda = extractElement(html, 'section', 'id', 'where-to-find-me');
  assert.ok(agenda, `${locale} homepage has its own Where to find me section`);
  assert.equal([...html.matchAll(/<section\b[^>]*\bid=["']where-to-find-me["']/gi)].length, 1,
    `${locale} homepage has one agenda`);
  const hero = extractElement(html, 'section', 'aria-labelledby', 'hero-title');
  const work = extractElement(html, 'section', 'id', 'work');
  const statistics = extractElement(html, 'section', 'id', 'content-stats');
  assert.ok(hero && work && statistics, `${locale} retains introduction, work and statistics`);
  assert.ok(hero.end <= agenda.start && agenda.end <= work.start && work.end <= statistics.start,
    `${locale} journey is introduction, upcoming events, prior work and statistics`);

  const headingId = agenda.html.match(/^<section\b[^>]*\baria-labelledby=["']([^"']+)["']/i)?.[1];
  assert.ok(headingId, `${locale} agenda has an accessible heading`);
  const heading = extractElement(agenda.html, 'h2', 'id', headingId);
  assert.ok(heading, `${locale} agenda label identifies its h2`);
  assert.equal(normalizedText(heading.html), normalizedText(locale === 'en' ? 'Where to find me' : 'Dónde encontrarme'));
  mustContainText(agenda.html, locale === 'en' ? 'Upcoming events I’ll be at' : 'Próximos eventos en los que voy a estar',
    `${locale} agenda introduction uses the chosen direct copy`);
  mustNotContain(agenda.html, 'en los que voy a enseñar', `${locale} agenda avoids narrative introduction`);
  mustNotContain(agenda.html, 'where I’ll teach, speak', `${locale} agenda avoids narrative introduction`);

  // Inert facts may be templates or JSON; before client initialization, only
  // the fallback is readable. Clock-driven cases exercise the real resolver.
  const templates = [...agenda.html.matchAll(/<template\b[^>]*>[\s\S]*?<\/template>/gi)];
  const jsonBlocks = [...agenda.html.matchAll(/<script\b[^>]*\btype=["']application\/json["'][^>]*>[\s\S]*?<\/script>/gi)];
  assert.ok(templates.length + jsonBlocks.length > 0, `${locale} embeds inert agenda facts`);
  const fallback = agenda.html.replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  assert.doesNotMatch(fallback, /<h3\b/i, `${locale} uninitialized agenda does not announce stale event cards`);
  const agendaDataMatch = agenda.html.match(/<script\b[^>]*\bid=["']appearances-data["'][^>]*>([\s\S]*?)<\/script>/i);
  assert.ok(agendaDataMatch, `${locale} embeds agenda facts for the client resolver`);
  const agendaData = JSON.parse(agendaDataMatch[1]);
  const utnAppearance = agendaData.entries?.find((entry) => entry.id === 'utn-2026');
  assert.ok(utnAppearance, `${locale} agenda facts retain the UTN occurrence`);
  assert.equal(utnAppearance.status, 'delivered', `${locale} UTN facts carry delivered status`);
  assert.equal(utnAppearance.when.date, '2026-11-14', `${locale} UTN facts retain the original agenda date`);
  assert.equal(Object.hasOwn(utnAppearance, 'titleNote'), false, `${locale} delivered UTN facts omit the stale title note`);
  mustNotContain(agenda.html, locale === 'en' ? 'Title to be confirmed' : 'Título por confirmar',
    `${locale} delivered UTN agenda has no stale title note`);
  mustNotContain(fallback, talks.find((talk) => talk.id === 'student-community-day-utn-2026').title[locale],
    `${locale} delivered UTN occurrence is absent from the uninitialized upcoming agenda`);
  mustContain(fallback, profile.site.linkedin, `${locale} fallback offers LinkedIn`);
  assert.match(normalizedText(fallback), locale === 'en' ? /unavailable|enable javascript|javascript is required/
    : /no disponible|no se pudo|activa[r]? javascript|habilita[r]? javascript/,
  `${locale} fallback is understandable without a working script`);

  for (const id of ['student-community-day-utn-2026', 'reinvent-2026-agent-evaluations', 'opensearch-partner-breakfast-2026']) {
    const talk = talks.find((entry) => entry.id === id);
    assert.ok(talk, `the maintained archive includes ${id}`);
    mustContainText(agenda.html, talk.title[locale], `${locale} agenda resolves the canonical title of ${id}`);
  }
  mustContain(agenda.html, 'https://aws-sbg-utn-frc.com.ar/', `${locale} UTN public destination`);
  mustContain(agenda.html, 'https://builder.aws.com/', `${locale} re:Invent public destination`);
  mustContain(agenda.html, 'https://aws-experience.com/', `${locale} OpenSearch public destination`);
  mustContainText(agenda.html, locale === 'en' ? 'Time to be confirmed' : 'Horario por confirmar', `${locale} UTN time is not invented`);
  const talksSection = extractElement(html, 'section', 'id', 'talks');
  assert.ok(talksSection, `${locale} homepage keeps its Talks archive for delivered-date checks`);
  const talkArchive = extractElement(talksSection.html, 'details', 'class', 'talk-archive');
  assert.ok(talkArchive, `${locale} Talks archive is available for delivered-date checks`);
  const utnTitle = talks.find((talk) => talk.id === 'student-community-day-utn-2026').title[locale];
  const utnArchiveArticle = [...talkArchive.html.matchAll(/<article\b[^>]*\bclass=["']talk-archive-item["'][^>]*>[\s\S]*?<\/article>/gi)]
    .map(([article]) => article)
    .find((article) => normalizedText(article).includes(normalizedText(utnTitle)));
  assert.ok(utnArchiveArticle, `${locale} Talks archive contains the UTN title`);
  mustContainText(utnArchiveArticle, locale === 'en' ? 'Delivered: Nov 14, 2026' : 'Realizada: 14 nov 2026',
    `${locale} UTN archive article shows the localized delivered date`);
  mustContainText(agenda.html, locale === 'en' ? 'Breakfast hours' : 'Horario del desayuno', `${locale} OpenSearch hours are the event interval`);
  assert.match(normalizedText(agenda.html), /partner/, `${locale} OpenSearch access restriction stays visible`);
  for (const forbidden of ['Stripe Hangout', 'Redis Welcome Party', 'Caylent & Partners LIVE!', 'mail.google.com', 'google.com/calendar/event', 'invite.ics']) {
    mustNotContain(agenda.html, forbidden, `${locale} agenda excludes private sources and excluded registrations`);
  }
  for (const id of ['student-community-day-unc-2026', 'student-community-day-utn-2026']) {
    assert.ok(!talks.find((talk) => talk.id === id)?.featured, `${id} is not featured`);
  }
  const skip = html.match(/<a\b[^>]*\bclass=["']skip-link["'][^>]*>/i)?.[0] ?? '';
  assert.match(skip, /href=["']#where-to-find-me["']/, `${locale} homepage skip reaches the first section after the introduction`);
  checkAppearanceNavigation(locale, html);
}

function checkHomeIntroduction(page, html) {
  const { lang } = page;
  const expectedByLocale = {
    en: {
      headline: 'AWS architecture and AI agents in production.',
      intro: 'I’m Guille Ojeda, Principal Innovation Architect at Caylent. I design systems on AWS and work with AI agents. I focus on evaluating their quality, understanding their costs, and bringing them into production. I share those decisions through articles, talks, and projects.',
      recognition: 'AWS Ambassador, Golden Jacket holder, AWS Builder of the Year - LATAM-ES 2025'
    },
    es: {
      headline: 'Arquitectura AWS y agentes de IA en producción.',
      intro: 'Soy Guille Ojeda, Principal Innovation Architect en Caylent. Diseño sistemas sobre AWS y trabajo con agentes de IA. Me enfoco en cómo evaluar su calidad, entender sus costos y llevarlos a producción. Comparto esas decisiones en artículos, charlas y proyectos.',
      recognition: 'AWS Ambassador, Golden Jacket holder, AWS Builder of the Year - LATAM-ES 2025'
    }
  };
  const heroSections = [...html.matchAll(/<section\b(?=[^>]*\baria-labelledby=["']hero-title["'])[^>]*>/gi)];
  assert.equal(heroSections.length, 1, `${lang} homepage has one hero section`);

  const hero = extractElement(html, 'section', 'aria-labelledby', 'hero-title');
  assert.ok(hero, `${lang} homepage has a labeled hero section`);
  const title = extractElement(hero.html, 'h1', 'id', 'hero-title');
  const intro = extractElement(hero.html, 'p', 'class', 'hero-intro');
  const actions = extractElement(hero.html, 'div', 'class', 'hero-actions');
  assert.ok(title, `${lang} hero has its existing title`);
  assert.ok(intro, `${lang} hero has its existing introduction`);
  assert.ok(actions, `${lang} hero has its existing actions region`);
  assert.equal([...hero.html.matchAll(/<h1\b/gi)].length, 1, `${lang} hero has exactly one h1`);
  assert.equal(normalizedText(title.html), normalizedText(expectedByLocale[lang].headline),
    `${lang} hero keeps the localized headline`);
  assert.equal(normalizedText(intro.html), normalizedText(expectedByLocale[lang].intro),
    `${lang} hero keeps the localized introduction`);
  assert.ok(title.end <= intro.start, `${lang} hero headline precedes the introduction`);

  const introToActions = hero.html.slice(intro.end, actions.start).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(normalizedText(introToActions), normalizedText(expectedByLocale[lang].recognition),
    `${lang} hero surfaces all approved recognitions between the introduction and actions`);

  const actionLinks = [...actions.html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)];
  assert.equal(actionLinks.length, 2, `${lang} hero has two ordinary action links`);
  const readAction = (match) => {
    const openingTag = match[0].match(/^<a\b[^>]*>/i)?.[0] ?? '';
    const labelHtml = match[0].slice(openingTag.length).replace(/<[^>]*\baria-hidden=["']true["'][^>]*>[\s\S]*?<\/[^>]+>/gi, ' ');
    const href = openingTag.match(/\bhref=["']([^"']+)["']/i)?.[1] ?? '';
    return { href, label: normalizedText(labelHtml) };
  };
  const [primaryAction, linkedInAction] = actionLinks.map(readAction);
  assert.equal(primaryAction.label, lang === 'en' ? 'view my work' : 'ver mi trabajo',
    `${lang} primary hero action has its approved localized label`);
  assert.equal(primaryAction.href, lang === 'en' ? '/#work' : '/es/#work',
    `${lang} primary hero action targets the work section`);
  assert.equal(linkedInAction.href, profile.site.linkedin, `${lang} secondary hero action targets LinkedIn`);
  assert.match(linkedInAction.label, lang === 'en'
    ? /(?:contact\w*|view|visit|open|connect\w*).{0,30}linkedin|linkedin.{0,30}(?:profile|contact)/
    : /(?:contact\w*|ver|visitar|escrib\w*|conectar\w*).{0,30}linkedin|linkedin.{0,30}(?:perfil|contact\w*)/,
  `${lang} LinkedIn action has a descriptive localized label`);

  const portraitImages = [...hero.html.matchAll(/<img\b[^>]*>/gi)];
  assert.equal(portraitImages.length, 1, `${lang} hero keeps one portrait image`);
  const portraitTag = portraitImages[0][0];
  const portraitAttribute = (name) => portraitTag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'))?.[1] ?? '';
  assert.equal(portraitAttribute('src'), '/images/guille-portrait.jpg', `${lang} hero uses the existing local portrait`);
  assert.equal([...html.matchAll(/<img\b(?=[^>]*\bsrc=["']\/images\/guille-portrait\.jpg["'])[^>]*>/gi)].length, 1,
    `${lang} homepage does not duplicate the portrait`);
  assert.equal(portraitAttribute('alt'), profile.site.portraitAlt[lang], `${lang} portrait keeps its localized alt text`);
  assert.equal(portraitAttribute('width'), '800', `${lang} portrait keeps its intrinsic width`);
  assert.equal(portraitAttribute('height'), '800', `${lang} portrait keeps its intrinsic height`);
  assert.ok(actions.end <= portraitImages[0].index,
    `${lang} hero places the portrait after its actions in DOM order`);

  const about = extractElement(html, 'section', 'id', 'about');
  assert.ok(about, `${lang} homepage keeps its About section`);
  assert.match(normalizedText(about.html), /aws builder of the year.{0,40}latam-es 2025/,
    `${lang} About section retains the award`);
}

function checkNewsletterActions(page, html) {
  const { lang } = page;
  const feature = extractElement(html, 'article', 'class', 'lead-work');
  assert.ok(feature, `${lang} homepage keeps its newsletter feature`);
  const heading = feature.html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ?? '';
  assert.equal(normalizedText(heading), 'simple aws', `${lang} newsletter feature names Simple AWS`);
  const actions = extractElement(feature.html, 'div', 'class', 'feature-actions');
  assert.ok(actions, `${lang} newsletter feature has its actions together`);
  const links = [...actions.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  assert.equal(links.length, 2, `${lang} newsletter offers distinct Subscribe and Read links`);

  const expected = lang === 'en'
    ? [['Subscribe to Simple AWS', 'https://newsletter.simpleaws.dev/subscribe'], ['Read the newsletter', 'https://newsletter.simpleaws.dev/']]
    : [['Suscribite a Simple AWS', 'https://newsletter.simpleaws.dev/subscribe'], ['Leé el newsletter', 'https://newsletter.simpleaws.dev/']];
  for (const [index, [label, href]] of expected.entries()) {
    const link = links[index];
    const actualHref = link[1].match(/\bhref=["']([^"']+)["']/i)?.[1] ?? '';
    const labelHtml = link[2].replace(/<span\b[^>]*\baria-hidden=["']true["'][^>]*>[\s\S]*?<\/span>/gi, ' ');
    assert.equal(normalizedText(labelHtml), normalizedText(label), `${lang} newsletter action ${index + 1} has its descriptive localized label`);
    assert.equal(actualHref, href, `${lang} newsletter action ${index + 1} has its distinct approved destination`);
  }

  const offer = normalizedText(feature.html.slice(0, actions.start));
  assert.match(offer, lang === 'en' ? /\bbiweekly\b|every (?:two|2) weeks/ : /quincenal|cada (?:dos|2) semanas/,
    `${lang} newsletter visibly states its biweekly cadence before the actions`);
  const kicker = extractElement(feature.html, 'div', 'class', 'work-kicker');
  assert.ok(kicker, `${lang} newsletter has a visible cadence and language label`);
  assert.equal(normalizedText(kicker.html), normalizedText(lang === 'en'
    ? 'Biweekly newsletter, in English' : 'Newsletter quincenal, en inglés'),
    `${lang} newsletter states its English content language before navigation`);
  const description = normalizedText(feature.html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '');
  assert.match(description, /\baws\b/, `${lang} newsletter description names AWS`);
  assert.match(description, /arquitectur|architectur/, `${lang} newsletter description names architecture`);
  assert.match(description, lang === 'en' ? /choices|decisions|trade.?offs/ : /decisiones|elecciones|opciones/,
    `${lang} newsletter description identifies architecture choices`);
  assert.match(description, lang === 'en' ? /understand|choos|why|fits?/ : /entend|comprend|eleg|por que/,
    `${lang} newsletter description explains the reader benefit`);

  const sponsor = extractElement(feature.html, 'a', 'class', 'sponsor-note');
  assert.ok(sponsor, `${lang} newsletter keeps its sponsorship action in the feature`);
  const sponsorHref = sponsor.html.match(/^<a\b[^>]*\bhref=["']([^"']+)["']/i)?.[1] ?? '';
  assert.equal(sponsorHref, 'https://www.passionfroot.me/guilleojeda', `${lang} newsletter sponsorship keeps its destination`);
  assert.match(normalizedText(sponsor.html), lang === 'en' ? /sponsor/ : /patrocin/,
    `${lang} newsletter sponsorship keeps its descriptive localized label`);
  assert.ok(actions.end <= sponsor.start, `${lang} subscription and reading actions precede sponsorship`);
  assert.doesNotMatch(feature.html, /<(?:form|input|iframe|script)\b/i,
    `${lang} newsletter uses ordinary links without embedded subscription handling`);
  assert.doesNotMatch(feature.html, /\son[a-z]+\s*=/i, `${lang} newsletter links need no inline event handlers`);
}

function checkAuthorshipAndAbout(page, html) {
  const { lang } = page;
  const authorship = extractElement(html, 'section', 'aria-labelledby', 'authorship-title');
  assert.ok(authorship, `${lang} homepage keeps its Books and course section`);
  const booksHeading = extractElement(authorship.html, 'h2', 'id', 'authorship-title');
  assert.ok(booksHeading, `${lang} Books and course section has its heading`);
  const visibleHeading = (element) => element.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  assert.equal(visibleHeading(booksHeading.html), lang === 'en' ? 'Books and a course' : 'Libros y un curso',
    `${lang} Books and course section uses its direct descriptive heading`);
  assert.equal(normalizedText(authorship.html.slice(0, booksHeading.start)), '',
    `${lang} Books and course section has no decorative prefix`);
  mustContainText(authorship.html, profile.authorship.intro[lang], `${lang} Books and course introduction`);
  for (const book of books) {
    mustContainText(authorship.html, book.title[lang], `${lang} book title ${book.id}`);
    mustContainText(authorship.html, book.text[lang], `${lang} book text ${book.id}`);
    mustContainText(authorship.html, book.meta[lang], `${lang} book status and metadata ${book.id}`);
    if (book.href) mustContain(authorship.html, `href="${escapeHtml(book.href)}"`, `${lang} book destination ${book.id}`);
    if (book.cta) mustContainText(authorship.html, book.cta[lang], `${lang} book action ${book.id}`);
  }
  const course = extractElement(authorship.html, 'article', 'class', 'course-card');
  assert.ok(course, `${lang} Books and course section retains its course card`);
  mustContainText(course.html, profile.authorship.courseTitle[lang], `${lang} course title`);
  mustContainText(course.html, profile.authorship.courseMeta[lang], `${lang} course status`);
  mustContainText(course.html, profile.authorship.courseText[lang], `${lang} course details`);

  const about = extractElement(html, 'section', 'id', 'about');
  assert.ok(about, `${lang} homepage keeps its About section`);
  const aboutHeading = extractElement(about.html, 'h2', 'id', 'about-title');
  assert.ok(aboutHeading, `${lang} About section has its heading`);
  assert.equal(visibleHeading(aboutHeading.html), lang === 'en' ? 'About me' : 'Sobre mí',
    `${lang} About section uses its direct descriptive heading`);
  assert.equal(normalizedText(about.html.slice(0, aboutHeading.start)), '',
    `${lang} About section has no decorative prefix`);
  for (const key of ['intro', 'community']) {
    mustContainText(about.html, profile.about[key][lang], `${lang} About ${key} copy`);
  }
  for (const [index, fact] of profile.about.facts.entries()) {
    mustContainText(about.html, fact.label[lang], `${lang} About fact ${index + 1} label`);
    mustContainText(about.html, fact.value[lang], `${lang} About fact ${index + 1} value`);
  }
  for (const activity of profile.about.activities) {
    mustContainText(about.html, activity.title[lang], `${lang} activity title ${activity.id}`);
    mustContainText(about.html, activity.text[lang], `${lang} activity text ${activity.id}`);
    if (activity.href) mustContain(about.html, `href="${escapeHtml(activity.href)}"`, `${lang} activity destination ${activity.id}`);
    if (activity.cta) mustContainText(about.html, activity.cta[lang], `${lang} activity action ${activity.id}`);
  }
}

function checkWorkHighlights(page, html) {
  const { lang } = page;
  const work = extractElement(html, 'section', 'id', 'work');
  assert.ok(work, `${lang} homepage keeps its Work section`);
  const heading = extractElement(work.html, 'h2', 'id', 'work-title');
  assert.ok(heading, `${lang} Work has its section heading`);
  const expectedHeading = lang === 'en' ? 'Highlights of my work' : 'Trabajos destacados';
  assert.equal(normalizedText(heading.html), normalizedText(expectedHeading),
    `${lang} Work uses its approved descriptive heading`);

  const highlights = extractElement(work.html, 'div', 'class', 'work-highlights');
  assert.ok(highlights, `${lang} Work offers a row of direct recommendations`);
  assert.equal(normalizedText(work.html.slice(0, highlights.start)), normalizedText(expectedHeading),
    `${lang} Work introduces the choices without a redundant kicker or narrative paragraph`);
  assert.doesNotMatch(work.html.slice(0, highlights.start), /<(?:details|summary)\b/i,
    `${lang} work highlights are visible without opening a disclosure`);
  const newsletter = extractElement(work.html, 'article', 'class', 'lead-work');
  const supporting = extractElement(work.html, 'div', 'class', 'supporting-work');
  assert.ok(newsletter && supporting, `${lang} Work retains the newsletter and broader work cards`);
  assert.ok(highlights.end <= newsletter.start && newsletter.end <= supporting.start,
    `${lang} direct choices precede the newsletter and broader work`);

  const selectedTalkId = lang === 'en' ? 'unit-economics-ai-agents' : 'cordoba-agent-economics-2026';
  const selectedTalk = talks.find((talk) => talk.id === selectedTalkId);
  const selectedProject = projects.find((project) => project.id === 'prompt-runner-game');
  assert.ok(selectedTalk && selectedProject, `${lang} selected talk and game records remain available`);
  const expectedTalkHref = lang === 'en'
    ? 'https://www.youtube.com/watch?v=QKM876A_AM4'
    : 'https://www.youtube.com/live/QLt6OAZhNxw?t=5325s';
  const selectedRecording = selectedTalk.videoId
    ? linkedVideos.find(video => video.videoId === selectedTalk.videoId)?.href : selectedTalk.recording?.href;
  assert.equal(selectedRecording, expectedTalkHref, `${lang} selected talk retains its direct recording`);
  assert.equal(selectedTalk.recording?.language, lang, `${lang} selected talk records its confirmed speech language`);
  const expected = [
    {
      title: lang === 'en' ? 'How to improve an agent after the first prototype' : 'Cómo mejorar un agente después del primer prototipo',
      detail: 'Amazon Bedrock AgentCore Optimization',
      href: 'https://caylent.com/blog/from-prompt-edits-to-performance-loops-hands-on-with-amazon-bedrock-agentcore-optimization',
      label: lang === 'en' ? 'Read - English' : 'Leer - Inglés',
      description: lang === 'en'
        ? 'For builders improving an agent after its first working version.'
        : 'Para quienes quieren mejorar un agente después de su primera versión funcional.',
      purpose: lang === 'en' ? /improv[\s\S]*agent|agent[\s\S]*improv/ : /mejor[\s\S]*agente|agente[\s\S]*mejor/
    },
    {
      title: selectedTalk.title[lang],
      href: expectedTalkHref,
      label: lang === 'en' ? 'Watch - English' : 'Ver - Español',
      description: lang === 'en'
        ? 'Understand workflow costs and value per outcome.'
        : 'Cuánto cuesta que un agente resuelva una tarea y cómo calcularlo antes de llevarlo a producción.',
      purpose: lang === 'en' ? /cost[\s\S]*value|value[\s\S]*cost/ : /cuanto[\s\S]*agente[\s\S]*tarea[\s\S]*calcularlo[\s\S]*produccion/
    },
    {
      title: selectedProject.title[lang],
      href: 'https://robotrunner.guilleojeda.com/',
      label: lang === 'en' ? 'Play - Spanish' : 'Jugar - Español',
      purpose: lang === 'en' ? /tools[\s\S]*instructions|instructions[\s\S]*tools/ : /herramientas[\s\S]*instrucciones|instrucciones[\s\S]*herramientas/
    }
  ];
  const links = [...highlights.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  assert.equal(links.length, 3, `${lang} work highlights offer exactly one Read, Watch and Play choice`);
  for (const [index, item] of expected.entries()) {
    const [, attributes, body] = links[index];
    const href = attributes.match(/\shref=["']([^"']+)["']/i)?.[1] ?? '';
    assert.equal(href, item.href, `${lang} highlight ${index + 1} opens its approved work directly`);
    const title = body.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    assert.ok(title, `${lang} highlight ${index + 1} has a readable title`);
    assert.equal(normalizedText(title[1]), normalizedText(item.title),
      `${lang} highlight ${index + 1} names the selected work`);
    assert.equal(normalizedText(body.slice(0, title.index)), normalizedText(item.label),
      `${lang} highlight ${index + 1} labels its action and actual content language`);
    const detail = body.match(/<span\b[^>]*\bclass=["']work-highlight-detail["'][^>]*>([\s\S]*?)<\/span>/i);
    if (index === 0) {
      assert.ok(detail, `${lang} article highlight has its concise source detail`);
      assert.equal(normalizedText(detail[1]), normalizedText(item.detail),
        `${lang} article highlight names AgentCore in its detail`);
      assert.doesNotMatch(normalizedText(detail[1]), /english|spanish|ingl[eé]s|espa[nñ]ol/,
        `${lang} article detail does not repeat the content language`);
      assert.equal(normalizedText(body.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? ''),
        normalizedText(item.description), `${lang} article highlight preserves its description`);
    } else {
      assert.equal(detail, null, `${lang} non-article highlight has no article-only detail`);
    }
    const description = body.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    assert.match(normalizedText(description), item.purpose,
      `${lang} highlight ${index + 1} explains its relevant purpose`);
    if (index === 1) assert.equal(normalizedText(description), normalizedText(item.description),
      `${lang} recording recommendation keeps its approved cost, outcome and production purpose`);
    if (index === 2) assert.match(normalizedText(body), lang === 'en' ? /desktop/ : /computadora|escritorio/,
      `${lang} game recommendation states desktop play before navigation`);
  }
  assert.doesNotMatch(highlights.html, /<(?:form|input|iframe|script|details)\b/i,
    `${lang} recommendations are ordinary visible links rather than embeds or hidden content`);
  assert.doesNotMatch(highlights.html, /\son[a-z]+\s*=/i,
    `${lang} recommendations need no inline event handlers`);

  const broaderLinks = [...supporting.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const featuredRecords = projects.filter((project) => project.featured);
  assert.equal(featuredRecords.length, 2, `${lang} Work shows exactly two principal project cards`);
  assert.equal(broaderLinks.length, featuredRecords.length, `${lang} supporting work has one card per featured project`);
  for (const project of featuredRecords) {
    const card = broaderLinks.find(([, attributes]) => attributes.match(/\shref=["']([^"']+)["']/i)?.[1] === project.href);
    assert.ok(card, `${lang} supporting work retains the destination for ${project.id}`);
    assert.match(normalizedText(card[1] + card[2]), new RegExp(normalizedText(project.title[lang]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      `${lang} supporting work names ${project.id}`);
  }
  const archive = extractElement(work.html, 'details', 'class', 'talk-archive work-archive');
  assert.ok(archive, `${lang} Work keeps its native broader-resource archive`);
  assert.doesNotMatch(archive.html.match(/^<details\b[^>]*>/i)?.[0] ?? '', /\sopen(?:\s|=|>)/i,
    `${lang} broader-resource archive starts closed`);
  const archivedLinks = [...archive.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const highlightedProjectHrefs = new Set(expected
    .map((item) => item.href)
    .filter((href) => projects.some((project) => project.href === href)));
  const expectedArchiveRecords = projects.filter((project) => !project.featured && !highlightedProjectHrefs.has(project.href));
  assert.equal(archivedLinks.length, expectedArchiveRecords.length, `${lang} archive has one row per non-featured, non-highlighted project`);
  assert.equal(archivedLinks.length, 21, `${lang} archive exposes all 21 remaining project records`);
  for (const project of expectedArchiveRecords) {
    assert.ok(archive.html.includes(project.title[lang]), `${lang} archive retains the title for ${project.id}`);
  }
  const broaderDestinations = [...broaderLinks, ...archivedLinks]
    .map(([, attributes]) => attributes.match(/\shref=["']([^"']+)["']/i)?.[1] ?? '')
    .sort();
  const expectedDestinations = projects
    .filter((project) => !highlightedProjectHrefs.has(project.href))
    .map((project) => project.href)
    .sort();
  assert.deepEqual(broaderDestinations, expectedDestinations,
    `${lang} supporting cards and archive preserve every non-highlighted project destination exactly once per record`);
  for (const href of highlightedProjectHrefs) {
    assert.equal(broaderDestinations.includes(href), false,
      `${lang} project represented by a highlight is absent from supporting cards and archive`);
  }
  assert.equal(work.html.split(selectedProject.href).length - 1, 1,
    `${lang} Robot Runner appears only once as a Work destination`);
  assert.equal((work.html.match(/Robot Runner/gi) ?? []).length, 1,
    `${lang} Robot Runner appears only once in Work copy`);
}

function checkOctoberMeetup(page, html) {
  const talksSection = extractElement(html, 'section', 'id', 'talks');
  const year = extractElement(talksSection.html, 'section', 'aria-labelledby', 'talk-year-2026');
  assert.ok(year, `${page.lang} speaking archive retains its 2026 group`);
  const title = 'La Economía de los Agentes de IA';
  const rows = [...year.html.matchAll(/<article\b[^>]*class="talk-archive-item"[^>]*>([\s\S]*?)<\/article>/g)]
    .map((match) => match[1]).filter((row) => row.includes(title));
  assert.equal(rows.length, 1, `${page.lang} October meetup has one archive entry`);
  const row = rows[0];
  const expected = page.lang === 'en' ? {
    format: 'Meetup talk and panel',
    text: 'On October 22, 2026, I spoke about calculating cost per outcome and the real costs of an Amazon Bedrock AgentCore agent before production. I also joined the event’s AWS certification panel.',
    cta: 'Watch the talk'
  } : {
    format: 'Charla de meetup y panel',
    text: 'El 22 de octubre de 2026 hablé sobre cómo calcular el costo por resultado y los costos reales de un agente con Amazon Bedrock AgentCore antes de llevarlo a producción. También participé del panel sobre certificaciones de AWS.',
    cta: 'Ver la charla'
  };
  for (const value of [title, 'AWS User Group Córdoba & AWS AI User Group Argentina', expected.format, expected.text]) {
    mustContainText(row, value, `${page.lang} confirmed October meetup copy: ${value}`);
  }
  assert.doesNotMatch(row, /\bupcoming\b|pr[oó]xima/i, `${page.lang} delivered meetup is no longer upcoming`);
  const links = [...row.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 1, `${page.lang} meetup has one ordinary recording link`);
  assert.equal(links[0][1].match(/\shref="([^"]+)"/)?.[1], 'https://www.youtube.com/live/QLt6OAZhNxw?t=5325s',
    `${page.lang} meetup opens its verified talk timestamp`);
  assert.equal(normalizedText(links[0][2]).replace(/\s*↗$/, ''), normalizedText(expected.cta),
    `${page.lang} meetup recording action is localized`);
}

// Approved speaker-resource content and owner-confirmed presentation languages.
// Inventory title language and recording speech language are separate facts.
function checkSpeakerResources(page, html) {
  const { lang } = page;
  const expected = lang === 'en' ? {
    title: 'Talks',
    availability: 'Open to speaking opportunities.',
    invite: 'Invite me to speak at your event',
    summary: 'Speaker resources',
    labels: ['Bio', 'Topics', 'Presentation languages', 'Photo', 'Recording'],
    bio: "Guille Ojeda is a Principal Innovation Architect in Caylent's Office of the CTO. He writes a newsletter called Simple AWS with 42,000 subscribers, has published more than 250 articles and 2 books, and speaks about AWS architecture and applied AI at events such as AWS Summits and re:Invent. He is an AWS Ambassador, Golden Jacket holder, and AWS Community Builder. He leads AWS AI User Group Argentina and was named AWS Builder of the Year for LATAM-ES 2025.",
    topics: ['Agent evaluation', 'Agent economics', 'AWS architecture'],
    languages: 'English and Spanish',
    download: 'Download Guille’s photo',
    recordingLanguage: 'In English'
  } : {
    title: 'Charlas',
    availability: 'Abierto a propuestas para dar charlas.',
    invite: 'Invitame a dar una charla en tu evento',
    summary: 'Recursos para organizadores',
    labels: ['Biografía', 'Temas', 'Idiomas de las charlas', 'Foto', 'Grabación'],
    bio: 'Guille Ojeda es Principal Innovation Architect en la oficina del CTO de Caylent. Escribe una newsletter llamada Simple AWS con 42,000 suscriptores, ha publicado más de 250 artículos y 2 libros, y da charlas sobre arquitectura AWS e IA aplicada en eventos como AWS Summits y re:Invents. Es AWS Ambassador, Golden Jacket holder y AWS Community Builder. Lidera AWS AI User Group Argentina y fue reconocido como AWS Builder del Año para LATAM-ES 2025.',
    topics: ['Evaluación de agentes', 'Economía de agentes', 'Arquitectura AWS'],
    languages: 'Inglés y español',
    download: 'Descargar foto de Guille',
    recordingLanguage: 'En inglés'
  };
  const visibleText = (value) => normalizedText(value
    .replace(/&#(?:39|x27);|&apos;/gi, "'")
    .replace(/[↗↘↓]/g, ''));
  const href = (attributes) => attributes.match(/\shref=["']([^"']+)["']/i)?.[1] ?? '';
  const opening = (element, tag) => element.html.match(new RegExp(`^<${tag}\\b[^>]*>`, 'i'))?.[0] ?? '';
  const talksSection = extractElement(html, 'section', 'id', 'talks');
  assert.ok(talksSection, `${lang} homepage keeps its Talks section`);
  const heading = extractElement(talksSection.html, 'h2', 'id', 'talks-title');
  assert.ok(heading, `${lang} Talks has its section heading`);
  assert.equal(visibleText(heading.html), visibleText(expected.title), `${lang} Talks uses its descriptive heading`);
  const featured = extractElement(talksSection.html, 'div', 'class', 'talk-grid');
  assert.ok(featured, `${lang} Talks keeps its featured cards`);
  assert.equal(visibleText(talksSection.html.slice(0, featured.start)), visibleText(expected.title),
    `${lang} Talks has no redundant kicker or narrative introduction`);
  assert.doesNotMatch(talksSection.html.slice(0, featured.start), /<(?:details|summary)\b/i,
    `${lang} featured talks stay outside disclosures`);

  const featuredRecords = talks.filter((talk) => talk.featured);
  const cards = [...featured.html.matchAll(/<(a|article)\b([^>]*\sclass=["']talk-card["'][^>]*)>([\s\S]*?)<\/\1>/gi)];
  assert.equal(cards.length, featuredRecords.length, `${lang} Talks retains every featured card`);
  for (const [index, talk] of featuredRecords.entries()) {
    mustContainText(cards[index][3], talk.title[lang], `${lang} featured talk ${talk.id}`);
    const original = linkedVideos.find(video => video.talkId === talk.id);
    assert.equal(href(cards[index][2]), original?.archiveHref ?? talk.href ?? '', `${lang} featured talk ${talk.id} keeps its destination`);
    const scheduledCount = talk.occurrences.filter((occurrence) => occurrence.status === 'scheduled').length;
    const scheduledLabels = normalizedText(cards[index][3]).match(lang === 'en' ? /scheduled/g : /programada/g) ?? [];
    assert.equal(scheduledLabels.length, scheduledCount,
      `${lang} featured talk ${talk.id} retains a dated status for each scheduled occurrence`);
  }

  const archive = extractElement(talksSection.html, 'details', 'class', 'talk-archive');
  const availability = extractElement(talksSection.html, 'div', 'class', 'availability');
  assert.ok(archive && availability, `${lang} Talks retains its archive and speaking invitation`);
  assert.ok(featured.end <= archive.start && archive.end <= availability.start,
    `${lang} speaking invitation follows the featured talks and complete archive`);
  assert.doesNotMatch(opening(archive, 'details'), /\sopen(?:\s|=|>)/i, `${lang} speaking archive starts closed`);
  assert.equal((archive.html.match(/class=["']talk-archive-item["']/g) ?? []).length, talks.length,
    `${lang} complete archive retains every speaking record`);
  for (const talk of talks) {
    mustContainText(archive.html, talk.title[lang], `${lang} archive title for ${talk.id}`);
    mustContainText(archive.html, talk.text[lang], `${lang} archive description/status for ${talk.id}`);
    if (talk.href) mustContain(archive.html, `href="${escapeHtml(talk.href)}"`, `${lang} archive destination for ${talk.id}`);
  }

  const resources = extractElement(availability.html, 'details', 'class', 'speaker-resources');
  assert.ok(resources, `${lang} speaking invitation offers native speaker resources`);
  assert.equal((html.match(/<details\b[^>]*\sclass=["']speaker-resources["']/gi) ?? []).length, 1,
    `${lang} homepage has one speaker-resource disclosure`);
  assert.doesNotMatch(opening(resources, 'details'), /\sopen(?:\s|=|>)/i, `${lang} speaker resources start closed`);
  const archiveName = opening(archive, 'details').match(/\sname=["']([^"']+)["']/i)?.[1];
  const resourcesName = opening(resources, 'details').match(/\sname=["']([^"']+)["']/i)?.[1];
  assert.ok(!archiveName || archiveName !== resourcesName, `${lang} archive and resources do not form an exclusive accordion`);
  const summary = resources.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? '';
  assert.equal(visibleText(summary), visibleText(expected.summary), `${lang} speaker-resource summary is localized`);

  const invitation = availability.html.slice(0, resources.start);
  const inviteLinks = [...invitation.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  assert.equal(inviteLinks.length, 1, `${lang} speaking invitation has one direct contact action`);
  assert.equal(href(inviteLinks[0][1]), 'https://www.linkedin.com/in/guilleojeda', `${lang} speaking inquiry still opens LinkedIn`);
  assert.equal(visibleText(inviteLinks[0][2]), visibleText(expected.invite), `${lang} invitation clearly refers to speaking at the visitor's event`);
  assert.equal(visibleText(invitation), visibleText(`${expected.availability} ${expected.invite}`),
    `${lang} availability stays outside the closed kit without a redundant Speaking label`);

  const fields = ['bio', 'topics', 'languages', 'photo', 'recording'].map((name, index) => {
    const id = `speaker-${name}-title`;
    const field = extractElement(resources.html, 'section', 'aria-labelledby', id);
    assert.ok(field, `${lang} resources include the ${name} field`);
    const label = extractElement(field.html, 'h3', 'id', id);
    assert.ok(label, `${lang} ${name} field has its accessible heading`);
    assert.equal(visibleText(label.html), visibleText(expected.labels[index]), `${lang} ${name} label is localized`);
    return field;
  });
  let previousEnd = 0;
  for (const [index, field] of fields.entries()) {
    assert.ok(field.start >= previousEnd, `${lang} speaker-resource fields retain their reading order`);
    assert.equal(visibleText(resources.html.slice(previousEnd, field.start)), index === 0 ? visibleText(expected.summary) : '',
      `${lang} speaker resources avoid additional introductory or decorative copy`);
    previousEnd = field.end;
  }
  assert.equal(visibleText(resources.html.slice(previousEnd)), '', `${lang} speaker resources have no trailing internal notes`);
  const [bio, topics, languages, photo, recording] = fields;
  assert.equal(visibleText(bio.html), visibleText(`${expected.labels[0]} ${expected.bio}`), `${lang} speaker bio matches the approved facts`);
  assert.deepEqual([...topics.html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((match) => visibleText(match[1])),
    expected.topics.map(visibleText), `${lang} speaker topics match the three approved subjects`);
  assert.equal(visibleText(topics.html), visibleText(`${expected.labels[1]} ${expected.topics.join(' ')}`),
    `${lang} topic copy stays concise`);
  assert.equal(visibleText(languages.html), visibleText(`${expected.labels[2]} ${expected.languages}`),
    `${lang} offered talk languages are owner-confirmed English and Spanish`);

  const resourceLinks = [...resources.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  assert.equal(resourceLinks.length, 2, `${lang} kit has direct photo and recording links`);
  const photoLink = photo.html.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
  assert.ok(photoLink, `${lang} photo is an ordinary link`);
  assert.equal(href(photoLink[1]), '/images/guille-portrait.jpg', `${lang} photo uses the same repository-owned image`);
  assert.match(photoLink[1], /\sdownload=["']guille-ojeda\.jpg["']/i, `${lang} photo requests a named native download`);
  assert.equal(visibleText(photoLink[2]), visibleText(expected.download), `${lang} photo download has its localized label`);
  assert.equal(visibleText(photo.html), visibleText(`${expected.labels[3]} ${expected.download} JPG, 800 × 800`),
    `${lang} photo copy contains only the useful label, action and file facts`);
  const recordingLink = recording.html.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
  assert.ok(recordingLink, `${lang} representative recording is an ordinary link`);
  assert.equal(href(recordingLink[1]), 'https://www.youtube.com/watch?v=QKM876A_AM4', `${lang} kit opens the direct approved recording`);
  assert.equal(visibleText(recordingLink[2]), visibleText('The Unit Economics of AI Agents'), `${lang} recording retains its original title`);
  assert.equal(visibleText(recording.html), visibleText(`${expected.labels[4]} The Unit Economics of AI Agents ${expected.recordingLanguage}`),
    `${lang} representative recording identifies its English speech independently of offered languages`);
  assert.doesNotMatch(resources.html, /<(?:form|input|iframe|script|button)\b/i,
    `${lang} resources use readable text and links without embeds, forms or custom controls`);
  assert.equal((resources.html.match(/<details\b/gi) ?? []).length, 1, `${lang} kit fields need no nested disclosures`);
  assert.doesNotMatch(availability.html, /\son[a-z]+\s*=/i, `${lang} invitation and resources need no inline event handlers`);
}

function checkActivityUnavailableFallbacks(locale, statsHtml) {
  for (const attribute of [
    'data-stats-views-unavailable',
    'data-stats-search-unavailable',
    'data-stats-newsletter-email-opens-unavailable',
    'data-stats-newsletter-email-verified-clicks-unavailable',
    'data-stats-directory-views-unavailable',
    'data-stats-directory-outbound-clicks-unavailable'
  ]) {
    const value = statsHtml.match(new RegExp(`\\b${attribute}=["']([^"']+)["']`, 'i'))?.[1] ?? '';
    const text = normalizedText(value);
    assert.match(text, locale === 'en' ? /\bdata\b/ : /\bdatos\b/,
      `${locale} ${attribute} explains missing data`);
    assert.match(text, locale === 'en' ? /unavailable|not available/ : /no.*disponible|no se pueden/,
      `${locale} ${attribute} has localized unavailable copy`);
    assert.doesNotMatch(text, /unsupported|not supported|does not (?:offer|support)|no (?:ofrece|admite|soporta)/,
      `${locale} ${attribute} does not infer an unsupported period from missing data`);
    assert.doesNotMatch(text, /only.{0,40}(?:english|spanish)|solo.{0,40}(?:ingles|espanol)/,
      `${locale} ${attribute} does not infer source language from missing data`);
    assert.doesNotMatch(text, /\b(?:failed|failure|error|fallo|falla|fallaron)\b/,
      `${locale} ${attribute} does not invent a collection failure`);
  }
}

function checkContentStatsShell(page, html) {
  const locale = page.lang;
  const sectionIdPosition = html.indexOf('id="content-stats"');
  const workPosition = html.indexOf('id="work"');
  const talksPosition = html.indexOf('id="talks"');
  assert.ok(sectionIdPosition > workPosition && sectionIdPosition < talksPosition, `${locale} statistics section must sit between work and talks`);
  const sectionPosition = html.lastIndexOf('<', sectionIdPosition);
  const statsHtml = html.slice(sectionPosition, talksPosition);
  mustContain(statsHtml, 'data-stats-source="/content-stats/v1/current.json"', `${locale} statistics source URL`);
  checkActivityUnavailableFallbacks(locale, statsHtml);
  const overview = extractElement(statsHtml, null, 'data-stats-overview');
  assert.ok(overview, `${locale} statistics show a separate compact overview`);
  assert.equal([...statsHtml.matchAll(/\bdata-stats-overview(?:\s|=|>)/gi)].length, 1,
    `${locale} statistics have one overview region`);
  const sectionTitle = extractElement(statsHtml, 'h2', 'id', 'content-stats-title');
  assert.ok(sectionTitle, `${locale} statistics have a section heading`);
  assert.equal(normalizedText(sectionTitle.html), locale === 'en' ? 'statistics' : 'estadisticas',
    `${locale} statistics heading stays direct`);
  const headerText = normalizedText(statsHtml.slice(0, overview.start));
  assert.doesNotMatch(headerText, locale === 'en'
    ? /content statistics|at a glance|a snapshot of my published work and its reach across selected platforms/
    : /estadisticas de contenido|de un vistazo|un vistazo a mi trabajo publicado y su alcance en distintas plataformas/,
  `${locale} statistics omit the redundant kicker and introduction`);
  const reportDisclosure = extractElement(statsHtml, 'details', 'data-stats-report');
  assert.ok(reportDisclosure, `${locale} full statistics report uses a native disclosure`);
  assert.equal([...statsHtml.matchAll(/<details\b[^>]*\bdata-stats-report(?:\s|=|>)/gi)].length, 1,
    `${locale} statistics have one full-report disclosure`);
  const reportOpeningTag = reportDisclosure.html.match(/^<details\b[^>]*>/i)?.[0] ?? '';
  assert.doesNotMatch(reportOpeningTag, /\sopen(?:\s|=|$)/i, `${locale} full report starts closed`);
  const reportSummary = reportDisclosure.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? '';
  assert.ok(reportSummary, `${locale} full report has a native summary label`);
  assert.match(normalizedText(reportSummary), locale === 'en' ? /^explore statistics$/ : /^explorar estadisticas$/,
    `${locale} full-report summary is localized and describes the action`);
  assert.ok(overview.end <= reportDisclosure.start, `${locale} overview stays outside and before the closed report`);
  const contentReach = extractElement(statsHtml, null, 'data-content-reach');
  assert.ok(contentReach && contentReach.end <= overview.start,
    `${locale} registered article views are visible above the count overview and Explore statistics`);
  assert.doesNotMatch(contentReach.html.match(/^<[^>]*>/)?.[0] ?? '', /\shidden(?:\s|=|>)/i,
    `${locale} the recorded reach summary starts visible`);
  assert.match(normalizedText(contentReach.html), locale === 'en'
    ? /recorded views and attendance|views and attendance recorded/
    : /vistas y asistencias registradas/,
    `${locale} the visible summary identifies the recorded mixed measure`);
  for (const [control, options] of [
    ['language', ['all', 'en', 'es']],
    ['format', ['all', 'articles', 'recordings', 'attendance']],
    ['period', ['total', '7d', '30d', '90d', '12m', 'ytd']]
  ]) {
    const selector = extractElement(contentReach.html, 'select', `data-reach-${control}`);
    assert.ok(selector, `${locale} article reach has a native ${control} selector`);
    const optionTags = [...selector.html.matchAll(/<option\b[^>]*\bvalue=["']([^"']+)["'][^>]*>/gi)];
    assert.deepEqual(optionTags.map(([, value]) => value).sort(), options.toSorted(),
      `${locale} article reach offers every approved ${control} option`);
    const defaultOption = optionTags.find(([tag]) => /\sselected(?:\s|=|>)/i.test(tag)) ?? optionTags[0];
    assert.equal(defaultOption?.[1], options[0], `${locale} article reach starts with ${options[0]} selected`);
  }
  const reachStatus = extractElement(contentReach.html, null, 'data-reach-status');
  assert.ok(reachStatus, `${locale} article reach has a status region`);
  assert.match(reachStatus.html, /role=["']status["']|aria-live=["']polite["']/i,
    `${locale} article reach changes can be announced`);
  assert.doesNotMatch(reachStatus.html.match(/^<[^>]*>/)?.[0] ?? '', /\s(?:hidden(?:\s|=|>)|aria-hidden=["']true["'])/i,
    `${locale} the status region is exposed before the first change`);
  assert.ok(extractElement(contentReach.html, null, 'data-reach-event-recordings'),
    `${locale} full-event recordings have their own markup outside the subtotal`);
  const reportStatus = extractElement(reportDisclosure.html, null, 'data-stats-report-status');
  assert.ok(reportStatus, `${locale} report has one persistent status region`);
  mustContain(reportStatus.html, 'role="status"', `${locale} report status has a status role`);
  mustContain(reportStatus.html, 'aria-live="polite"', `${locale} report status announces changes politely`);
  mustContain(reportStatus.html, 'aria-atomic="true"', `${locale} report status is atomic`);
  assert.doesNotMatch(reportStatus.html, /\shidden(?:\s|=|>)/i, `${locale} report status stays mounted and exposed`);
  const overviewAndScopeText = normalizedText(statsHtml.slice(0, reportDisclosure.start));
  assert.match(overviewAndScopeText, locale === 'en' ? /all content languages/ : /todos? los idiomas de contenido/,
    `${locale} visible overview identifies its all-language scope`);
  assert.match(overviewAndScopeText, locale === 'en' ? /covered|coverage/ : /cobertura|cubiert|incluye|abarca/,
    `${locale} visible overview identifies its covered scope`);

  const overviewKinds = [...overview.html.matchAll(/\bdata-stats-overview-value=["']([^"']+)["']/gi)]
    .map((match) => match[1]);
  assert.deepEqual(overviewKinds, ['articles', 'talks', 'books', 'newsletter'],
    `${locale} overview binds exactly one value to each approved headline metric`);
  assert.deepEqual([...statsHtml.matchAll(/\bdata-stats-overview-value=["']([^"']+)["']/gi)].map((match) => match[1]),
    overviewKinds, `${locale} overview value hooks are unique to the overview`);
  const overviewLabels = locale === 'en' ? [
    [/published articles?/, 'published article count'],
    [/delivered talks?.{0,30}sessions?|talks?.{0,20}sessions?/, 'delivered talks and sessions'],
    [/published books?/, 'published book count'],
    [/(?:current|active) .{0,20}subscribers?|subscribers?.{0,20}(?:current|active)/, 'current subscriber count']
  ] : [
    [/articulos publicados?/, 'published article count'],
    [/(?:charlas|sesiones).{0,40}(?:realizadas?|dictadas?|presentadas?)|(?:realizadas?|dictadas?|presentadas?).{0,40}(?:charlas|sesiones)/, 'delivered talks and sessions'],
    [/libros publicados?/, 'published book count'],
    [/(?:suscriptores?|suscripciones?).{0,30}(?:actuales?|activos?|vigentes?)/, 'current subscriber count']
  ];
  const overviewText = normalizedText(overview.html);
  assert.match(overviewText, /simple aws/, `${locale} current audience figure identifies Simple AWS`);
  for (const [pattern, description] of overviewLabels) {
    assert.match(overviewText, pattern, `${locale} overview labels its ${description}`);
  }
  for (const kind of overviewKinds) {
    const value = extractElement(overview.html, null, 'data-stats-overview-value', kind);
    assert.ok(value, `${locale} overview has a ${kind} value hook`);
    assert.doesNotMatch(normalizedText(value.html), /\d/, `${locale} ${kind} overview does not hardcode a count in the static HTML`);
  }

  const reportCardKinds = [...reportDisclosure.html.matchAll(/\bdata-stats-kind=["']([^"']+)["']/gi)]
    .map((match) => match[1]);
  assert.equal(reportCardKinds.length, 6, `${locale} closed report contains the complete six-card dashboard`);
  assert.deepEqual(reportCardKinds, ['articles', 'talks', 'videos', 'books', 'newsletter', 'directory-views'],
    `${locale} closed report keeps every detailed card in order`);
  for (const attribute of ['data-stats-language', 'data-stats-period']) {
    assert.equal([...statsHtml.matchAll(new RegExp(`\\b${attribute}(?:\\s|=|>)`, 'gi'))].length, 1,
      `${locale} statistics keep one ${attribute} control`);
    assert.equal([...reportDisclosure.html.matchAll(new RegExp(`\\b${attribute}(?:\\s|=|>)`, 'gi'))].length, 1,
      `${locale} ${attribute} control stays inside the full report`);
  }
  const reportSourcesDisclosure = extractElement(reportDisclosure.html, 'details', 'class', 'content-stats-sources');
  assert.ok(reportSourcesDisclosure, `${locale} counting methodology is inside the full report`);
  mustContain(reportSourcesDisclosure.html, `href="${locale === 'en' ? '/content-statistics/privacy/' : '/es/content-statistics/privacy/'}"`,
    `${locale} privacy link stays inside the full report`);

  const sourcesDisclosure = extractElement(statsHtml, 'details', 'class', 'content-stats-sources');
  assert.ok(sourcesDisclosure, `${locale} statistics need the source and counting disclosure`);
  const sourcesCopy = normalizedText(sourcesDisclosure.html);
  const sourceBullets = [...sourcesDisclosure.html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((match) => normalizedText(match[1]));
  const recordedTrafficDisclosure = sourceBullets.find((bullet) => /recorded traffic totals|totales de trafico registrados/.test(bullet));
  assert.ok(recordedTrafficDisclosure, `${locale} disclosure preserves the recorded-traffic history limit`);
  if (locale === 'en') {
    assert.match(recordedTrafficDisclosure, /activity available since the start date shown/,
      'English recorded totals identify the displayed start date');
    assert.match(recordedTrafficDisclosure, /earlier activity.{0,80}tracking gaps? may be missing/,
      'English recorded totals warn that earlier activity and tracking gaps may be missing');
  } else {
    assert.match(recordedTrafficDisclosure, /actividad disponible desde la fecha de inicio indicada/,
      'Spanish recorded totals identify the displayed start date');
    assert.match(recordedTrafficDisclosure, /puede faltar actividad anterior.{0,100}periodos? sin seguimiento/,
      'Spanish recorded totals warn that earlier activity and tracking gaps may be missing');
  }
  const metadataDisclosures = [...statsHtml.matchAll(/<details class="content-stats-details">[\s\S]*?<\/details>/gi)];
  const metadataLists = [...statsHtml.matchAll(/<dl class="content-stats-meta\b/gi)];
  assert.equal(metadataLists.length, metadataDisclosures.length, `${locale} each metadata list stays inside a disclosure`);
  assert.equal([...reportDisclosure.html.matchAll(/<details class="content-stats-details">[\s\S]*?<\/details>/gi)].length,
    metadataDisclosures.length, `${locale} all per-metric metadata disclosures stay inside the full report`);
  assert.equal([...reportDisclosure.html.matchAll(/<dl class="content-stats-meta\b/gi)].length,
    metadataLists.length, `${locale} all metric source/date lists stay inside the full report`);
  for (const [index, match] of metadataDisclosures.entries()) {
    const disclosure = match[0];
    const summary = disclosure.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? '';
    const isVideosDisclosure = /data-stats-videos-source/.test(disclosure);
    const summaryPattern = isVideosDisclosure
      ? (locale === 'en' ? /(?:source[\s&and]{0,8}dates?|breakdown[\s&and]{0,8}source)/ : /(?:fuente[\s&y]{0,8}fechas?|desglose[\s&y]{0,8}fuente)/)
      : (locale === 'en' ? /source[\s&and]{0,8}dates?/ : /fuente[\s&y]{0,8}fechas?/);
    assert.match(normalizedText(summary), summaryPattern,
      `${locale} metadata disclosure ${index + 1} has a meaningful localized summary`);
    assert.doesNotMatch(disclosure.match(/^<details[^>]*>/i)?.[0] ?? '', /\sopen(?:\s|=|$)/i,
      `${locale} metric metadata starts collapsed`);
    assert.match(disclosure, /<dl class="content-stats-meta\b/, `${locale} metadata disclosure contains its metric data list`);
    assert.equal([...disclosure.matchAll(/<dl class="content-stats-meta\b/gi)].length, 1,
      `${locale} each metadata disclosure contains exactly one metric list`);
  }

  const cardKinds = [...statsHtml.matchAll(/\bdata-stats-kind=["']([^"']+)["']/gi)].map((match) => match[1]);
  assert.equal(cardKinds.length, 6, `${locale} statistics add separate video and Dónde Aprendo AWS cards`);
  assert.deepEqual(cardKinds.filter((kind) => ['articles', 'talks', 'books', 'newsletter'].includes(kind)),
    ['articles', 'talks', 'books', 'newsletter'], `${locale} statistics retain the existing four content groups`);
  assert.equal(cardKinds.filter((kind) => kind === 'directory-views').length, 1, `${locale} has exactly one directory Views card`);
  assert.equal(cardKinds.filter((kind) => kind === 'videos').length, 1, `${locale} has exactly one Videos card`);
  mustContain(statsHtml, 'data-stats-kind="articles"', `${locale} Articles card`);
  mustContainText(statsHtml, locale === 'en' ? 'Articles' : 'Artículos', `${locale} Articles card title`);
  mustContainText(statsHtml, locale === 'en' ? 'Talks & sessions' : 'Charlas y sesiones', `${locale} speaking card title`);
  const videosCard = extractElement(statsHtml, 'article', 'data-stats-kind', 'videos')?.html;
  assert.ok(videosCard, `${locale} needs a separate Videos card`);
  mustContainText(videosCard, 'Videos', `${locale} Videos card title`);
  for (const field of ['status', 'results', 'count', 'total-views', 'coverage', 'sessions', 'other', 'events', 'source', 'observed']) {
    assert.ok(videosCard.includes(`data-stats-videos-${field}`), `${locale} Videos card needs ${field}`);
  }
  const talksCard = extractElement(statsHtml, 'article', 'data-stats-kind', 'talks').html;
  assert.match(talksCard, /data-stats-talks-attendance[^>]*>-<\/dd>/);
  assert.ok(talksCard.includes('data-stats-talks-recordings-value'));
  for (const label of locale === 'en'
    ? ['Total video views', 'Session recordings', 'Other videos', 'Full-event recordings']
    : ['Vistas totales', 'Grabaciones de sesiones', 'Otros videos', 'Eventos completos']) {
    mustContainText(videosCard, label, `${locale} Videos card includes ${label}`);
  }
  mustContainText(statsHtml, locale === 'en' ? 'Books' : 'Libros', `${locale} books card title`);
  const directoryViewsCard = extractElement(statsHtml, 'article', 'data-stats-kind', 'directory-views')?.html;
  assert.ok(directoryViewsCard, `${locale} needs a separate Dónde Aprendo AWS page-views card`);
  mustContainText(directoryViewsCard, 'Dónde Aprendo AWS', `${locale} directory card identity`);
  const directoryCardText = normalizedText(directoryViewsCard);
  if (locale === 'en') assert.match(directoryCardText, /page views?/, 'English directory unit identifies page views');
  else assert.match(directoryCardText, /vistas? de paginas?/, 'Spanish directory unit identifies page views');
  for (const field of ['status', 'results', 'value', 'unit', 'coverage', 'interval', 'collected-date', 'qualifications']) {
    assert.ok(directoryViewsCard.includes(`data-stats-directory-views-${field}`), `${locale} directory page views need ${field}`);
  }
  assert.equal(directoryViewsCard.includes('data-stats-count'), false, `${locale} directory page views are a period metric, not a count card`);
  const directoryViewsStatus = extractElement(directoryViewsCard, null, 'data-stats-directory-views-status');
  assert.ok(directoryViewsStatus, `${locale} directory Views needs its own loading/unavailable status`);
  mustContain(directoryViewsStatus.html, 'role="status"', `${locale} directory status has a status role`);
  mustContain(directoryViewsStatus.html, 'aria-live="polite"', `${locale} directory status announces updates politely`);
  const directoryViewsStatusText = normalizedText(directoryViewsStatus.html);
  if (locale === 'en') assert.match(directoryViewsStatusText, /loading.*views?/i, 'English directory Views status has localized loading copy');
  else assert.match(directoryViewsStatusText, /cargando.*vistas?/i, 'Spanish directory Views status has localized loading copy');
  const directoryUnavailable = directoryViewsCard.match(/data-stats-directory-views-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  const directoryUnavailableText = normalizedText(directoryUnavailable);
  if (locale === 'en') assert.match(directoryUnavailableText, /unavailable|not available/i, 'English directory Views unavailable copy is meaningful');
  else assert.match(directoryUnavailableText, /no disponibles?|no disponible|no se pueden/i, 'Spanish directory Views unavailable copy is meaningful');
  const directoryOutboundClicks = extractElement(directoryViewsCard, null, 'data-stats-directory-outbound-clicks');
  assert.ok(directoryOutboundClicks, `${locale} directory clicks must be rendered in the existing directory card`);
  for (const field of ['status', 'results', 'value', 'unit', 'coverage', 'interval', 'collected-date', 'qualifications']) {
    assert.ok(directoryOutboundClicks.html.includes(`data-stats-directory-outbound-clicks-${field}`),
      `${locale} directory outbound clicks need ${field}`);
  }
  const clickRegionText = normalizedText(directoryOutboundClicks.html);
  if (locale === 'en') assert.match(clickRegionText, /external link clicks?/, 'English directory metric names external-link clicks');
  else assert.match(clickRegionText, /clics? en enlaces externos/, 'Spanish directory metric names external-link clicks');
  const clickStatus = extractElement(directoryOutboundClicks.html, null, 'data-stats-directory-outbound-clicks-status');
  assert.ok(clickStatus, `${locale} directory clicks need their own loading/unavailable status`);
  mustContain(clickStatus.html, 'role="status"', `${locale} click status has a status role`);
  mustContain(clickStatus.html, 'aria-live="polite"', `${locale} click status announces updates politely`);
  const clickStatusText = normalizedText(clickStatus.html);
  if (locale === 'en') assert.match(clickStatusText, /loading.*clicks?/, 'English click status has localized loading copy');
  else assert.match(clickStatusText, /cargando.*clics?/, 'Spanish click status has localized loading copy');
  const clickUnavailable = directoryViewsCard.match(/data-stats-directory-outbound-clicks-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  const clickUnavailableText = normalizedText(clickUnavailable);
  if (locale === 'en') assert.match(clickUnavailableText, /unavailable|not available/, 'English directory click unavailable copy is meaningful');
  else assert.match(clickUnavailableText, /no disponibles?|no disponible|no se pueden/, 'Spanish directory click unavailable copy is meaningful');
  const newsletterCardElement = extractElement(statsHtml, 'article', 'data-stats-kind', 'newsletter');
  const newsletterCard = newsletterCardElement?.html;
  assert.ok(newsletterCard, `${locale} newsletter must have a distinct accessible card`);
  const newsletterHeading = newsletterCard.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i)?.[1]?.replace(/<[^>]*>/g, '').trim() ?? '';
  if (locale === 'en') assert.match(newsletterHeading, /newsletter/i, 'English newsletter card heading');
  else assert.match(newsletterHeading, /newsletter|bolet.n|suscriptores?/i, 'Spanish newsletter card heading');
  const newsletterCardHeader = extractElement(newsletterCard, 'div', 'class', 'content-stats-card-heading');
  assert.ok(newsletterCardHeader, `${locale} newsletter card needs its own heading region`);
  mustNotContain(newsletterCardHeader.html, locale === 'en' ? 'current' : 'actual',
    `${locale} newsletter header must not describe email activity as current`);
  for (const kind of ['articles', 'talks', 'books', 'newsletter']) {
    const card = extractElement(statsHtml, 'article', 'data-stats-kind', kind)?.html;
    assert.ok(card, `${locale} ${kind} must have a distinct accessible card`);
    for (const field of ['status', 'results', 'count', 'count-label', 'coverage', 'collected-date']) {
      assert.ok(new RegExp(`\\bdata-stats-${field}(?:\\s|=|>)`).test(card), `${locale} ${kind} needs its own ${field}`);
    }
    if (kind === 'books' || kind === 'newsletter') {
      for (const attribute of ['data-stats-status', 'data-stats-count-region']) {
        const region = extractElement(card, null, attribute);
        assert.ok(region, `${locale} ${kind} has ${attribute}`);
        mustContain(region.html, 'role="status"', `${locale} ${kind} ${attribute} status role`);
        mustContain(region.html, 'aria-live="polite"', `${locale} ${kind} ${attribute} polite updates`);
      }
    }
  }
  const newsletterUnit = newsletterCard.match(/<[^>]*\bdata-stats-count-label\b[^>]*>([\s\S]*?)<\//i)?.[1]?.replace(/<[^>]*>/g, '').trim() ?? '';
  if (locale === 'en') assert.match(newsletterUnit, /(?:active|current) subscribers?|subscriptions?/i, 'English newsletter count keeps its current-subscriber meaning');
  else assert.match(newsletterUnit, /(?:suscriptores? (?:activos?|actuales?)|suscripciones? (?:activas?|actuales?))/i, 'Spanish newsletter count keeps its current-subscriber meaning');

  const subscriberResults = extractElement(newsletterCard, null, 'data-stats-results');
  assert.ok(subscriberResults, `${locale} current subscribers need their existing results region`);
  mustNotContain(subscriberResults.html, locale === 'en' ? 'cumulative' : 'total acumulado',
    `${locale} current subscribers must not be labeled as a cumulative total`);
  const subscriberCountRegion = extractElement(subscriberResults.html, null, 'data-stats-count-region');
  assert.ok(subscriberCountRegion, `${locale} current subscribers need their own labeled count region`);
  if (locale === 'en') assert.match(normalizedText(subscriberCountRegion.html), /current|currently/i, 'English current label stays with the subscriber count');
  else assert.match(normalizedText(subscriberCountRegion.html), /actual(?:es|mente)?|vigentes?/i, 'Spanish current label stays with the subscriber count');
  const newsletterEmailRegions = [
    {
      attribute: 'data-stats-newsletter-email-opens',
      label: locale === 'en' ? /email opens?/i : /aperturas? de emails?/i,
      loading: locale === 'en' ? /loading.*opens?/i : /cargando.*aperturas?/i
    },
    {
      attribute: 'data-stats-newsletter-email-verified-clicks',
      label: locale === 'en' ? /verified email clicks?/i : /clics? verificados? en emails?/i,
      loading: locale === 'en' ? /loading.*verified.*clicks?/i : /cargando.*clics?.*verificados?/i
    }
  ];
  for (const metric of newsletterEmailRegions) {
    const region = extractElement(newsletterCard, null, metric.attribute);
    assert.ok(region, `${locale} newsletter needs its independent ${metric.attribute} region`);
    assert.ok(region.end <= subscriberResults.start || region.start >= subscriberResults.end,
      `${locale} ${metric.attribute} must be outside the subscriber results so missing subscribers cannot hide it`);
    for (const field of ['status', 'results', 'value', 'unit', 'history-label', 'coverage', 'interval', 'collected-label', 'collected-date']) {
      mustContain(region.html, `${metric.attribute}-${field}`, `${locale} ${metric.attribute} needs its ${field} selector`);
    }
    const results = extractElement(region.html, null, `${metric.attribute}-results`);
    assert.ok(results, `${locale} ${metric.attribute} needs its result region`);
    const historyLabel = extractElement(region.html, null, `${metric.attribute}-history-label`);
    assert.ok(historyLabel, `${locale} ${metric.attribute} needs its reported-history label`);
    assert.ok(historyLabel.start >= results.start && historyLabel.end <= results.end,
      `${locale} ${metric.attribute} reported-history label is result-only`);
    mustContainText(historyLabel.html,
      locale === 'en' ? 'History reported by Beehiiv' : 'Historial reportado por Beehiiv',
      `${locale} ${metric.attribute} reported-history label`);
    const collectedLabel = extractElement(region.html, null, `${metric.attribute}-collected-label`);
    assert.ok(collectedLabel, `${locale} ${metric.attribute} needs its last-valid-query label`);
    mustContainText(collectedLabel.html,
      locale === 'en' ? 'Last valid query' : 'Última consulta válida',
      `${locale} ${metric.attribute} last-valid-query label`);
    assert.doesNotMatch(region.html, /\brole=["']status["']|\baria-live=/i,
      `${locale} ${metric.attribute} has no duplicate row-level live roles`);
    const regionText = normalizedText(region.html);
    assert.match(regionText, metric.label, `${locale} ${metric.attribute} names its event metric`);
    const status = extractElement(region.html, null, `${metric.attribute}-status`);
    assert.ok(status, `${locale} ${metric.attribute} needs its own status`);
    assert.match(status.html, /\shidden(?:\s|=|>)/i, `${locale} ${metric.attribute} loading status starts hidden`);
    assert.match(normalizedText(status.html), metric.loading, `${locale} ${metric.attribute} has a localized loading state`);
    const unavailableAttribute = `${metric.attribute}-unavailable`;
    mustContain(region.html, `${unavailableAttribute}=`, `${locale} ${metric.attribute} needs localized unavailable copy`);
    const unavailable = region.html.match(new RegExp(`\\b${unavailableAttribute}=["']([^"']+)["']`, 'i'))?.[1] ?? '';
    const unavailableText = normalizedText(unavailable);
    if (locale === 'en') assert.match(unavailableText, /unavailable|not available/i, `English ${metric.attribute} unavailable copy is meaningful`);
    else assert.match(unavailableText, /no disponible|no disponibles|no se pueden/i, `Spanish ${metric.attribute} unavailable copy is meaningful`);
  }

  const sentAttribute = 'data-stats-newsletter-sent';
  const sentRegion = extractElement(newsletterCard, null, sentAttribute);
  assert.ok(sentRegion, `${locale} Newsletter needs a separate reported sent-total row`);
  assert.ok(sentRegion.end <= subscriberResults.start || sentRegion.start >= subscriberResults.end,
    `${locale} reported sent total must be outside current-subscriber results`);
  for (const metric of newsletterEmailRegions) {
    const emailRegion = extractElement(newsletterCard, null, metric.attribute);
    assert.ok(emailRegion, `${locale} ${metric.attribute} remains available beside sent totals`);
    assert.ok(sentRegion.end <= emailRegion.start || sentRegion.start >= emailRegion.end,
      `${locale} reported sent total stays separate from email-activity metrics`);
  }
  for (const field of ['status', 'results', 'value', 'coverage', 'collected-date']) {
    mustContain(sentRegion.html, `${sentAttribute}-${field}`, `${locale} reported sent total needs its ${field} selector`);
  }
  assert.ok(!new RegExp(`${sentAttribute}-(?:interval|start-date|end-date)\\b`, 'i').test(sentRegion.html),
    `${locale} reported sent total must not imply a selected activity period or invented coverage dates`);
  const sentLabelReference = sentRegion.html.match(/\baria-labelledby=["']([^"']+)["']/i)?.[1];
  const sentAccessibleName = sentRegion.html.match(/\baria-label=["']([^"']+)["']/i)?.[1];
  assert.ok(sentLabelReference || sentAccessibleName, `${locale} reported sent-total row has an accessible name`);
  const sentHeading = sentLabelReference && extractElement(sentRegion.html, null, 'id', sentLabelReference);
  assert.ok(!sentLabelReference || sentHeading, `${locale} reported sent-total row references its own label`);
  assert.equal(normalizedText(sentHeading?.html ?? sentAccessibleName), locale === 'en' ? 'emails sent' : 'emails enviados',
    `${locale} sent row names the metric in both period and total states`);
  const sentStatus = extractElement(sentRegion.html, null, `${sentAttribute}-status`);
  assert.ok(sentStatus, `${locale} reported sent total needs its own loading and unavailable status`);
  assert.doesNotMatch(sentRegion.html, /\brole=["']status["']|\baria-live=/i,
    `${locale} the shared report status announces sends without duplicate live regions`);
  assert.match(normalizedText(sentStatus.html), locale === 'en' ? /loading.*emails? sent/ : /cargando.*emails? enviados?/,
    `${locale} sent-total status has localized loading copy`);
  assert.match(sentStatus.html, /\shidden(?:\s|=|>)/i, `${locale} sent-total loading copy starts hidden without JavaScript`);
  const sentResults = extractElement(sentRegion.html, null, `${sentAttribute}-results`);
  assert.ok(sentResults, `${locale} reported sent total needs its own results region`);
  assert.match(sentResults.html, /\shidden(?:\s|=|>)/i, `${locale} sent-total results start hidden without JavaScript`);
  assert.match(normalizedText(sentResults.html), locale === 'en' ? /beehiiv cumulative total/ : /acumulado de beehiiv/,
    `${locale} the result identifies the Beehiiv cumulative total`);
  const sentValue = extractElement(sentResults.html, null, `${sentAttribute}-value`);
  assert.ok(sentValue, `${locale} reported sent total needs a value element`);
  assert.equal(normalizedText(sentValue.html), '', `${locale} sent total has no initial placeholder number`);
  const sentUnavailable = sentRegion.html.match(/data-stats-newsletter-sent-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  if (locale === 'en') assert.match(normalizedText(sentUnavailable), /unavailable|not available/, 'English sent-total unavailable copy is meaningful');
  else assert.match(normalizedText(sentUnavailable), /no disponible|no disponibles|no se pueden/, 'Spanish sent-total unavailable copy is meaningful');
  const sentPeriodUnavailable = sentRegion.html.match(/data-stats-newsletter-sent-period-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  const expectedSentPeriodUnavailable = locale === 'en' ? /sends for this period are unavailable/ : /envios del periodo no disponibles/;
  assert.match(normalizedText(sentPeriodUnavailable), expectedSentPeriodUnavailable,
    `${locale} sent row explains that finite-period sends are unavailable`);

  const sentDisclosureParagraph = sourceBullets.find((bullet) => locale === 'en'
    ? /emails? sent/i.test(bullet)
    : /emails? enviados?/i.test(bullet));
  assert.ok(sentDisclosureParagraph, `${locale} sources disclosure explains the sent-email basis`);
  if (locale === 'en') {
    assert.match(sentDisclosureParagraph, /provider|beehiiv/i, 'English disclosure identifies the provider-reported figure');
    assert.match(sentDisclosureParagraph, /reported/i, 'English disclosure qualifies the provider figure as reported');
    assert.match(sentDisclosureParagraph, /cumulative/i, 'English disclosure identifies the figure as cumulative');
    assert.ok([
      /(?:multiple|several|repeated|more than one)[\s\S]{0,50}(?:emails?|sends?)[\s\S]{0,80}(?:one|same|single)[\s\S]{0,30}(?:person|people|recipient|subscriber)/i,
      /(?:one|same|single)[\s\S]{0,30}(?:person|people|recipient|subscriber)[\s\S]{0,80}(?:multiple|several|repeated|more than one)[\s\S]{0,50}(?:emails?|sends?)/i,
      /(?:emails?|sends?)[\s\S]{0,50}(?:per|for each|to each)[\s\S]{0,30}(?:person|people|recipient|subscriber)/i,
      /(?:emails?|sends?)[\s\S]{0,60}(?:can|may|might)[\s\S]{0,50}repeat/i
    ].some((pattern) => pattern.test(sentDisclosureParagraph)),
    'English disclosure says sends can repeat for one person');
    assert.match(sentDisclosureParagraph, /history[\s\S]{0,100}(?:incomplete|partial|gaps?)|(?:incomplete|partial|gaps?)[\s\S]{0,100}history/i,
      'English disclosure says available history can be partial');
    assert.match(sentDisclosureParagraph, /(?:may|can|might|could)[\s\S]{0,80}(?:revis|chang|updat)|(?:revis|chang|updat)[\s\S]{0,80}(?:may|can|might|could)/i,
      'English disclosure says the provider figure may be revised');
    assert.match(sentDisclosureParagraph, /recorded total/i, 'English disclosure identifies the selection that shows sent totals');
  } else {
    assert.match(sentDisclosureParagraph, /proveedor|beehiiv/i, 'Spanish disclosure identifies the provider-reported figure');
    assert.match(sentDisclosureParagraph, /informad|reportad/i, 'Spanish disclosure qualifies the provider figure as reported');
    assert.match(sentDisclosureParagraph, /acumulad/i, 'Spanish disclosure identifies the figure as cumulative');
    assert.ok([
      /(?:varios|multiples|repetidos?|mas de uno)[\s\S]{0,50}(?:emails?|envios?)[\s\S]{0,80}(?:una misma|la misma|una sola|cada)[\s\S]{0,40}(?:personas?|destinatarios?|suscriptores?)/i,
      /(?:una|la misma|cada)[\s\S]{0,30}(?:personas?|destinatarios?|suscriptores?)[\s\S]{0,80}(?:varios|multiples|repetidos?|mas de uno)[\s\S]{0,50}(?:emails?|envios?)/i,
      /(?:emails?|envios?)[\s\S]{0,50}(?:por|para cada|a cada)[\s\S]{0,30}(?:personas?|destinatarios?|suscriptores?)/i,
      /(?:emails?|envios?)[\s\S]{0,60}(?:pueden|puede|podrian|podria)[\s\S]{0,50}repet/i
    ].some((pattern) => pattern.test(sentDisclosureParagraph)),
    'Spanish disclosure says sends can repeat for one person');
    assert.match(sentDisclosureParagraph, /historial[\s\S]{0,100}(?:incompleto|parcial|lagunas?)|(?:incompleto|parcial|lagunas?)[\s\S]{0,100}historial/i,
      'Spanish disclosure says available history can be partial');
    assert.match(sentDisclosureParagraph, /(?:puede|podria|pueden|podrian)[\s\S]{0,80}(?:revis|cambi|actualiz|correg)|(?:revis|cambi|actualiz|correg)[\s\S]{0,80}(?:puede|podria|pueden|podrian)/i,
      'Spanish disclosure says the provider figure may be revised');
    assert.match(sentDisclosureParagraph, /total registrado/i, 'Spanish disclosure identifies the selection that shows sent totals');
  }

  const emailDisclosure = sourcesCopy;
  if (locale === 'en') {
    assert.match(emailDisclosure, /activity\s+date|date\s+of\s+activity|by\s+the\s+date\s+of\s+activity/i,
      'English methodology explains that email engagement is counted by activity date');
    assert.match(emailDisclosure, /(?:omit|skip)\s+(?:some\s+)?(?:days?|dates?)|(?:days?|dates?)\s+(?:without|with no)\s+(?:rows?|data)|(?:rows?|data)[\s\S]{0,90}(?:missing|omitted|absent)\s+(?:for|on)\s+(?:days?|dates?)/i,
      'English methodology explains that Beehiiv history can have missing days');
    assert.match(emailDisclosure, /opens?[\s\S]{0,250}tracking[- ]?pixels?[\s\S]{0,180}(?:privacy|machine|automated|prefetch)|tracking[- ]?pixels?[\s\S]{0,250}opens?[\s\S]{0,180}(?:privacy|machine|automated|prefetch)/i,
      'English disclosure qualifies tracking-pixel opens for privacy or machine loads');
    assert.match(emailDisclosure, /(?:miss|not detect|fail to register|not register|underestimate)[\s\S]{0,100}(?:reads?|opens?)|(?:reads?|opens?)[\s\S]{0,100}(?:miss|not detect|fail to register|not register|underestimate)/i,
      'English disclosure says pixel opens can miss reads');
    const verifiedClickDisclosure = sourceBullets.find((bullet) => /verified(?: email)? clicks?/i.test(bullet));
    assert.ok(verifiedClickDisclosure, 'English disclosure has a verified-email-click explanation');
    assert.match(verifiedClickDisclosure, /verified(?: email)? clicks?[\s\S]{0,180}beehiiv[- ]filtered events?|beehiiv[- ]filtered events?[\s\S]{0,180}verified(?: email)? clicks?/i,
      'English disclosure says verified clicks are filtered events');
    assert.match(emailDisclosure, /verified(?: email)? clicks?[\s\S]{0,180}(?:repeat|more than once|multiple times)|(?:repeat|more than once|multiple times)[\s\S]{0,180}verified(?: email)? clicks?/i,
      'English disclosure says verified clicks can repeat');
    assert.match(emailDisclosure, /verified(?: email)? clicks?[\s\S]{0,180}(?:not|never|do not|does not)[\s\S]{0,80}(?:unique|people)|(?:not|never|do not|does not)[\s\S]{0,80}(?:unique people|distinct people)[\s\S]{0,180}verified(?: email)? clicks?/i,
      'English disclosure says verified clicks are not unique people');
    assert.match(emailDisclosure, /(?:available|returned|provided)[\s\S]{0,120}history|history[\s\S]{0,120}(?:available|returned|provided)|currently available data|data (?:currently )?returned/i,
      'English disclosure limits figures to currently returned history');
    assert.match(emailDisclosure, /(?:can|may|might)[\s\S]{0,60}(?:change|revise|update)[\s\S]{0,80}(?:later|again)|(?:later|again)[\s\S]{0,80}(?:change|revision|update)/i,
      'English disclosure warns reported figures may change');
  } else {
    assert.match(emailDisclosure, /fecha\s+de\s+actividad|fecha[\s\S]{0,60}actividad|actividad[\s\S]{0,60}fecha/i,
      'Spanish methodology explains that email engagement is counted by activity date');
    assert.match(emailDisclosure, /(?:omitir|faltan)\s+(?:algunos?\s+|algunas?\s+)?(?:d[ií]as?|fechas?)|(?:d[ií]as?|fechas?)\s+sin\s+(?:filas?|datos?)|(?:filas?|datos?)[\s\S]{0,90}(?:faltan|faltantes?|omitid[oa]s?)[\s\S]{0,30}(?:d[ií]as?|fechas?)/i,
      'Spanish methodology explains that Beehiiv history can have missing days');
    assert.match(emailDisclosure, /aperturas?[\s\S]{0,250}pixel(?:es)? de seguimiento[\s\S]{0,180}(?:privacidad|maquina|automatic|precarga)|pixel(?:es)? de seguimiento[\s\S]{0,250}aperturas?[\s\S]{0,180}(?:privacidad|maquina|automatic|precarga)/i,
      'Spanish disclosure qualifies tracking-pixel opens for privacy or machine loads');
    assert.match(emailDisclosure, /(?:no detect|no registr|no medir|subestim)[\s\S]{0,100}(?:lecturas?|aperturas?)|(?:lecturas?|aperturas?)[\s\S]{0,100}(?:no detect|no registr|no medir|subestim)/i,
      'Spanish disclosure says pixel opens can miss reads');
    const verifiedClickDisclosure = sourceBullets.find((bullet) => /clics? verificados? en emails?/i.test(bullet));
    assert.ok(verifiedClickDisclosure, 'Spanish disclosure has a verified-email-click explanation');
    assert.match(verifiedClickDisclosure, /clics? verificados? en emails?[\s\S]{0,180}eventos? filtrados? por beehiiv|eventos? filtrados? por beehiiv[\s\S]{0,180}clics? verificados? en emails?/i,
      'Spanish disclosure says verified clicks are filtered events');
    assert.match(emailDisclosure, /clics? verificados?[\s\S]{0,180}(?:repet|mas de una vez|varias veces)|(?:repet|mas de una vez|varias veces)[\s\S]{0,180}clics? verificados?/i,
      'Spanish disclosure says verified clicks can repeat');
    assert.match(emailDisclosure, /clics? verificados?[\s\S]{0,180}(?:no|nunca)[\s\S]{0,80}(?:personas?|unicas?|distintas?)|(?:no|nunca)[\s\S]{0,80}(?:personas? unicas?|personas? distintas?)[\s\S]{0,180}clics? verificados?/i,
      'Spanish disclosure says verified clicks are not unique people');
    assert.match(emailDisclosure, /(?:historial|historia|datos?|informacion)[\s\S]{0,120}(?:disponible|devuelt[oa]s?|proporcionad[oa]s?)|(?:disponible|devuelt[oa]s?|proporcionad[oa]s?)[\s\S]{0,120}(?:historial|historia|datos?|informacion)/i,
      'Spanish disclosure limits figures to currently returned history');
    assert.match(emailDisclosure, /(?:puede|podria|pueden|podrian)[\s\S]{0,60}(?:cambiar|revisar|actualizar)[\s\S]{0,80}(?:despues|mas adelante|nuevamente)|(?:despues|mas adelante)[\s\S]{0,80}(?:cambiar|revision|actualizar)/i,
      'Spanish disclosure warns reported figures may change');
  }
  mustContainText(statsHtml, 'Caylent', `${locale} Caylent source disclosure`);
  mustContainText(statsHtml, 'AWS Builder Center', `${locale} AWS Builder Center source disclosure`);
  for (const phrase of locale === 'en'
    ? ['Translations count by content language', 'matching titles in one language count once', 'partial coverage']
    : ['Las traducciones se cuentan según su idioma', 'los títulos iguales en un mismo idioma cuentan una vez', 'cobertura parcial']) {
    mustContainText(statsHtml, phrase, `${locale} counting disclosure: ${phrase}`);
  }
  mustContainText(statsHtml, locale === 'en'
    ? 'Talk and book languages follow their original titles'
    : 'El idioma de las charlas y los libros se determina por sus títulos originales',
  `${locale} title-language classification disclosure`);
  const disclosure = sourcesDisclosure.html;
  if (locale === 'en') {
    assert.match(disclosure, /active\s+subscriptions?/i, 'English source disclosure names active subscriptions');
    assert.match(disclosure, /current/i, 'English source disclosure says the subscriber total is current');
    assert.match(disclosure, /Simple AWS/i, 'English source disclosure names the newsletter publication');
    assert.match(disclosure, /English/i, 'English source disclosure identifies the supported content language');
  } else {
    assert.match(disclosure, /suscripciones?\s+activas?/i, 'Spanish source disclosure names active subscriptions');
    assert.match(disclosure, /actual(?:es)?|vigentes?/i, 'Spanish source disclosure says the subscriber total is current');
    assert.match(disclosure, /Simple AWS/i, 'Spanish source disclosure names the newsletter publication');
    assert.match(disclosure, /ingl[eé]s/i, 'Spanish source disclosure identifies the supported content language');
  }
  const disclosureText = normalizedText(disclosure);
  // Guard source facts here; direct bilingual verification assesses the full explanation.
  const builderViewsDisclosureFacts = locale === 'en' ? [
    [/builder center/i, 'Builder Center source'],
    [/january\s+6,?\s+2026|2026-01-06/, 'January 6, 2026 tracking boundary'],
    [/24[- ]hours?/i, '24-hour source counting window'],
    [/own visits?|author.{0,40}visits?|visits?.{0,40}author/i, 'author-visit rule'],
    [/repeat|return/i, 'repeat-visit meaning'],
    [/republication|republished/i, 'republication coverage'],
    [/recorded|counter/i, 'recorded counter basis'],
    [/not.{0,40}unique|unique.{0,40}not/i, 'unique-reader limitation'],
    [/not.{0,60}(?:complete lifetime|lifetime total)|incomplete.{0,40}lifetime/i, 'complete-lifetime limitation']
  ] : [
    [/builder center/i, 'fuente Builder Center'],
    [/6 de enero de 2026|2026-01-06/, 'inicio del registro el 6 de enero de 2026'],
    [/24[- ]horas?/i, 'ventana de conteo de 24 horas'],
    [/visitas?.{0,40}(?:propias?|autor|guille)|(?:propias?|autor|guille).{0,40}visitas?/i, 'regla de visitas del autor'],
    [/repet|regresa|vuelve|retorno/i, 'significado de las visitas repetidas'],
    [/republicaciones?|articulos? republicados?/i, 'cobertura de republicaciones'],
    [/registrad|contador/i, 'base del contador registrado'],
    [/no.{0,40}(?:personas? unic|visitantes? unic)/i, 'limite de personas unicas'],
    [/no.{0,60}(?:historial completo|total de por vida|toda la vida)/i, 'limite del historial completo']
  ];
  for (const [pattern, fact] of builderViewsDisclosureFacts) {
    assert.match(disclosureText, pattern, `${locale} source disclosure explains ${fact}`);
  }
  const builderObservationDisclosure = sourceBullets.filter((bullet) => /Builder Center/i.test(bullet)).join(' ');
  assert.match(builderObservationDisclosure, /manual/i, `${locale} Builder Center disclosure identifies manual maintenance`);
  assert.match(builderObservationDisclosure, locale === 'en' ? /observ(?:ation|ed)/i : /observa/i,
    `${locale} Builder Center disclosure distinguishes the observation date from daily collection`);
  const articleCountDisclosure = sourceBullets.find((bullet) =>
    /Simple AWS/i.test(bullet)
      && (locale === 'en' ? /article\s+counts?/i : /conteo\s+de\s+art[ií]culos/i).test(bullet));
  assert.ok(articleCountDisclosure, `${locale} disclosure connects Simple AWS to article-count coverage`);
  assert.match(articleCountDisclosure, /\bweb\b/i, `${locale} Simple AWS count disclosure includes web posts`);
  assert.match(articleCountDisclosure, locale === 'en' ? /\bemail\b|e-mail/i : /correo(?:\s+electr[oó]nico)?|email/i,
    `${locale} Simple AWS count disclosure includes email posts`);
  assert.match(articleCountDisclosure, locale === 'en'
    ? /individually\s+(?:registered|maintained|selected)|selected\s+(?:individual\s+)?articles?/i
    : /art[ií]culos?[\s\S]{0,100}(?:individual|seleccion)|(?:registro|inventario)[\s\S]{0,100}individual/i,
  `${locale} article-count disclosure explains individual article selection`);
  for (const [pattern, name] of [
    [/dev community/i, 'DEV Community'],
    [/linkedin/i, 'LinkedIn'],
    [/hackernoon/i, 'HackerNoon']
  ]) {
    assert.match(articleCountDisclosure, pattern, `${locale} individual article coverage names ${name}`);
  }
  assert.match(articleCountDisclosure, locale === 'en'
    ? /all of this author.s published DEV Community articles/i
    : /todos los art[ií]culos publicados por este autor en DEV Community/i,
  `${locale} article-count disclosure includes all published DEV Community articles`);
  assert.match(articleCountDisclosure, locale === 'en'
    ? /individually selected articles from LinkedIn and HackerNoon/i
    : /art[ií]culos seleccionados individualmente de LinkedIn y HackerNoon/i,
  `${locale} article-count disclosure keeps LinkedIn and HackerNoon individually selected`);
  assert.doesNotMatch(articleCountDisclosure, /spainclouds/i,
    `${locale} individual article coverage omits retired SpainClouds`);
  assert.match(articleCountDisclosure, locale === 'en'
    ? /registered sources?[\s\S]{0,80}(?:updates?|updated|refresh(?:es|ed)?)[\s\S]{0,50}automatic(?:ally)?|registered sources?[\s\S]{0,80}automatic(?:ally)?[\s\S]{0,50}(?:updates?|updated|refresh(?:es|ed)?)|automatic(?:ally)?[\s\S]{0,80}(?:updates?|updated|refresh(?:es|ed)?)[\s\S]{0,50}registered sources?/i
    : /fuentes? registradas?[\s\S]{0,80}(?:se\s+)?actualiz\w*[\s\S]{0,50}automatic(?:amente)?|fuentes? registradas?[\s\S]{0,80}automatic(?:amente)?[\s\S]{0,50}(?:se\s+)?actualiz\w*|automatic(?:amente)?[\s\S]{0,80}(?:se\s+)?actualiz\w*[\s\S]{0,50}fuentes? registradas?/i,
  `${locale} article-count disclosure says registered sources update automatically`);
  assert.match(articleCountDisclosure, locale === 'en'
    ? /On LinkedIn and HackerNoon,[\s\S]{0,100}(?:selection|selected|includes|excludes)/i
    : /En LinkedIn y HackerNoon,[\s\S]{0,100}(?:selecci[oó]n|seleccionad|incluye|excluye)/i,
  `${locale} article-count disclosure scopes editorial selection to LinkedIn and HackerNoon`);
  const personalContentExclusion = locale === 'en'
    ? /(?:personal[\s\S]{0,80}(?:exclud|omit|not included|not counted|left out)|(?:exclud|omit|not included|not counted|left out)[\s\S]{0,80}personal)/i
    : /(?:personales?[\s\S]{0,80}(?:excluid|se excluy|omitid|no se incluye|no se cuenta)|(?:excluid|se excluy|omitid|no se incluye|no se cuenta)[\s\S]{0,80}personales?)/i;
  assert.match(articleCountDisclosure, personalContentExclusion,
    `${locale} editorial selection excludes personal material`);
  const promotionWithoutSubstanceExclusion = locale === 'en'
    ? /(?:promot(?:ion|ional)s?[\s\S]{0,80}(?:without|lacking|with no)[\s\S]{0,40}(?:substantive|substantial)[\s\S]{0,30}(?:content|material)[\s\S]{0,50}(?:exclud|omit|not included|not counted)|(?:exclud|omit|not included|not counted)[\s\S]{0,50}promot(?:ion|ional)s?[\s\S]{0,80}(?:without|lacking|with no)[\s\S]{0,40}(?:substantive|substantial)[\s\S]{0,30}(?:content|material))/i
    : /(?:promocion(?:al(?:es)?)?[\s\S]{0,80}sin[\s\S]{0,40}contenido[\s\S]{0,40}sustantivo[\s\S]{0,50}(?:excluid|omitid|no se incluye|no se cuenta)|(?:excluid|se excluy|omitid|no se incluye|no se cuenta)[\s\S]{0,80}promocion(?:al(?:es)?)?[\s\S]{0,80}sin[\s\S]{0,40}contenido[\s\S]{0,40}sustantivo)/i;
  assert.match(articleCountDisclosure, promotionWithoutSubstanceExclusion,
    `${locale} editorial selection excludes promotion only when it lacks substantive content`);
  assert.match(articleCountDisclosure, locale === 'en'
    ? /professional[\s\S]{0,100}(?:aws|guide)|aws[\s\S]{0,100}professional[\s\S]{0,100}guide/i
    : /(?:gu[ií]as?|art[ií]culos?)[\s\S]{0,80}profesionales?[\s\S]{0,100}aws|aws[\s\S]{0,100}(?:gu[ií]as?|art[ií]culos?)[\s\S]{0,80}profesionales?/i,
  `${locale} editorial selection retains professional AWS guides`);
  const cloudyThingsCountDisclosure = sourceBullets.find((bullet) =>
    /Cloudy Things/i.test(bullet)
      && (locale === 'en' ? /article\s+counts?/i : /conteo\s+de\s+art[ií]culos/i).test(bullet));
  assert.ok(cloudyThingsCountDisclosure, `${locale} disclosure connects Cloudy Things to article-count coverage`);
  assert.match(cloudyThingsCountDisclosure, locale === 'en' ? /\bcan\b|\bmay\b/ : /\bpuede\b|\bpueden\b/,
    `${locale} Cloudy Things count disclosure describes optional coverage`);
  assert.match(disclosureText, /donde aprendo aws/i, `${locale} source disclosure identifies the directory measured by its own Views card`);
  if (locale === 'en') {
    assert.match(disclosureText, /page views?/i, 'English disclosure identifies directory page views');
    assert.match(disclosureText, /full (?:directory|site)|entire (?:directory|website)|all (?:directory )?pages/i, 'English disclosure defines full-directory coverage');
    assert.match(disclosureText, /repeat|more than once|same person|multiple times/i, 'English disclosure makes clear that page views can repeat');
  } else {
    assert.match(disclosureText, /vistas? de paginas?/i, 'Spanish disclosure identifies directory page views');
    assert.match(disclosureText, /directorio completo|todas las paginas|sitio completo|todo el sitio/i, 'Spanish disclosure defines full-directory coverage');
    assert.match(disclosureText, /repetid|varias veces|misma persona/i, 'Spanish disclosure makes clear that page views can repeat');
  }
  const searchDisclosureParagraph = sourceBullets.find((bullet) => /search console/i.test(bullet));
  assert.ok(searchDisclosureParagraph, `${locale} disclosure needs a Search Console explanation`);
  if (locale === 'en') {
    assert.match(disclosureText, /simple aws[\s\S]*views?|views?[\s\S]*simple aws/i, 'English disclosure connects views to Simple AWS');
    assert.match(disclosureText, /page views?|repeated views?|views? can repeat/i, 'English disclosure explains that views can repeat');
    assert.match(disclosureText, /partial[\s\S]{0,100}(coverage|scope)|coverage[\s\S]{0,100}partial/i, 'English disclosure identifies partial views coverage');
    assert.match(disclosureText, /views?[\s\S]{0,100}(coverage|scope)[\s\S]{0,100}(count|article)|count[\s\S]{0,100}views?/i, 'English disclosure distinguishes count and views coverage');
    assert.match(disclosureText, /delay|lag|not immediately current/i, 'English disclosure explains reporting delay');
    assert.match(disclosureText, /revis|updated later|can change/i, 'English disclosure explains later revisions');
    assert.match(searchDisclosureParagraph, /simple aws/i, 'English disclosure connects Search clicks to Simple AWS');
    assert.match(searchDisclosureParagraph, /clicks?/, 'English disclosure identifies Search Console clicks');
    assert.match(searchDisclosureParagraph, /partial|may omit|can omit|filtering|reporting limits/i, 'English disclosure identifies Search clicks as partial');
    assert.match(searchDisclosureParagraph, /canonical.{0,120}(article|url)|(article|url).{0,120}canonical|google.{0,80}(preferred|selected).{0,80}(article|url)/i, 'English disclosure limits Search to canonical or Google-preferred article URLs');
    assert.match(searchDisclosureParagraph, /not unique (people|visitors|readers)|(?:aren't|are not|do not represent) (?:unique )?(?:people|visitors|readers)|not (?:a count of )?(?:unique )?(?:people|visitors|readers)/i, 'English disclosure says clicks do not represent unique people');
    assert.match(searchDisclosureParagraph, /not (?:added to|combined with|summed with)|shown separately|kept separate|separate from|distinct from/i, 'English disclosure keeps Search clicks separate from views');
    assert.match(searchDisclosureParagraph, /views?|analytics/i, 'English separation statement names the existing views metric');
  } else {
    assert.match(disclosureText, /simple aws[\s\S]*vistas?|vistas?[\s\S]*simple aws/i, 'Spanish disclosure connects views to Simple AWS');
    assert.match(disclosureText, /vistas? de paginas?|visitas? repetidas?|se pueden repetir/i, 'Spanish disclosure explains that views can repeat');
    assert.match(disclosureText, /cobertura parcial|parcial[\s\S]{0,100}cobertura/i, 'Spanish disclosure identifies partial views coverage');
    assert.match(disclosureText, /vistas?[\s\S]{0,100}(cobertura|alcance)[\s\S]{0,100}(conteo|articulos?)|conteo[\s\S]{0,100}vistas?/i, 'Spanish disclosure distinguishes count and views coverage');
    assert.match(disclosureText, /demora|retras|tardar|no refleja.{0,30}inmediato/i, 'Spanish disclosure explains reporting delay');
    assert.match(disclosureText, /revis|puede[n]? cambiar|cambiar despues/i, 'Spanish disclosure explains later revisions');
    assert.match(searchDisclosureParagraph, /simple aws/i, 'Spanish disclosure connects Search clicks to Simple AWS');
    assert.match(searchDisclosureParagraph, /clics?/, 'Spanish disclosure identifies Search Console clicks');
    assert.match(searchDisclosureParagraph, /parcial|pueden? omitir|pueden? excluir|filtra|filtrado|limites? de (?:datos|informe)/i, 'Spanish disclosure identifies Search clicks as partial');
    assert.match(searchDisclosureParagraph, /canonicas?.{0,120}(articulos?|url)|(?:articulos?|url).{0,120}canonicas?|google.{0,80}(?:preferida|seleccionada|preferidos|seleccionados).{0,80}(?:articulo|url)/i, 'Spanish disclosure limits Search to canonical or Google-preferred article URLs');
    assert.match(searchDisclosureParagraph, /no (?:son|representan|identifican) (?:personas|visitantes|lectores) unic[oa]s|no representan a personas unicas/i, 'Spanish disclosure says clicks do not represent unique people');
    assert.match(searchDisclosureParagraph, /no se (?:suman|combinan|agregan)|se muestran por separado|se mantienen separad[oa]s?|separad[oa]s? de|distint[oa]s? de/i, 'Spanish disclosure keeps Search clicks separate from views');
    assert.match(searchDisclosureParagraph, /vistas?|analytics/i, 'Spanish separation statement names the existing views metric');
  }
  const directoryOutboundDisclosure = sourceBullets.find((bullet) => /donde aprendo aws/i.test(bullet)
    && (locale === 'en' ? /external[- ]link clicks?/i : /clics? registrados? en enlaces externos/i).test(bullet));
  assert.ok(directoryOutboundDisclosure, `${locale} disclosure explains recorded Dónde Aprendo AWS outbound clicks`);
  if (locale === 'en') {
    assert.match(directoryOutboundDisclosure, /recorded|reported/, 'English disclosure describes source-reported clicks');
    assert.match(directoryOutboundDisclosure, /external|outbound/, 'English disclosure identifies external-link scope');
    assert.match(directoryOutboundDisclosure, /all recorded|site[- ]wide|full directory|whole directory|footer|social|publication/i,
      'English disclosure makes the broad directory link scope clear');
    assert.match(directoryOutboundDisclosure, /repeat|more than once|multiple times/, 'English disclosure says outbound clicks can repeat');
    assert.match(directoryOutboundDisclosure, /separate|not added to|not combined with/,
      'English disclosure keeps outbound clicks separate from page views');
  } else {
    assert.match(directoryOutboundDisclosure, /registrad|informad/, 'Spanish disclosure describes source-reported clicks');
    assert.match(directoryOutboundDisclosure, /enlaces externos|enlaces de salida/, 'Spanish disclosure identifies external-link scope');
    assert.match(directoryOutboundDisclosure, /todos los clics registrados|todo el directorio|pie de pagina|redes sociales|publicacion/i,
      'Spanish disclosure makes the broad directory link scope clear');
    assert.match(directoryOutboundDisclosure, /repet|varias veces|mas de una vez|mas de un clic/, 'Spanish disclosure says outbound clicks can repeat');
    assert.match(directoryOutboundDisclosure, /separad|no se suman|no se combinan|se informan aparte/,
      'Spanish disclosure keeps outbound clicks separate from page views');
  }

  const articlesCard = extractElement(statsHtml, 'article', 'data-stats-kind', 'articles');
  assert.ok(articlesCard, `${locale} needs an Articles card for independent views`);
  const countResults = extractElement(articlesCard.html, null, 'data-stats-results');
  const viewsRegion = extractElement(articlesCard.html, null, 'data-stats-views');
  const viewsHeading = extractElement(viewsRegion?.html ?? '', 'h4', 'id', 'content-stats-views-title');
  assert.ok(viewsHeading, `${locale} article views need a visible source heading`);
  mustContainText(viewsHeading.html, locale === 'en' ? 'Simple AWS page views' : 'Vistas de páginas de Simple AWS', `${locale} Simple AWS views heading`);
  const searchRegion = extractElement(articlesCard.html, null, 'data-stats-search');
  const searchHeading = extractElement(searchRegion?.html ?? '', 'h4', 'id', 'content-stats-search-title');
  assert.ok(searchHeading, `${locale} Search clicks need a visible heading`);
  mustContainText(searchHeading.html, locale === 'en' ? 'Google Search clicks - Simple AWS' : 'Clics de búsqueda de Google - Simple AWS', `${locale} Search heading includes its publication`);
  const builderViewsRegion = extractElement(articlesCard.html, null, 'data-stats-builder-views');
  assert.ok(countResults, `${locale} Articles needs its cumulative count results`);
  assert.ok(viewsRegion, `${locale} Articles needs an independent views region`);
  assert.ok(viewsRegion.start > countResults.start && viewsRegion.start >= countResults.end, `${locale} views region must sit outside and after count results`);
  assert.ok(builderViewsRegion, `${locale} Articles needs a separate Builder Center recorded-views row`);
  assert.ok(builderViewsRegion.start > countResults.start && builderViewsRegion.start >= countResults.end, `${locale} Builder Center views must sit outside count results`);
  assert.ok(builderViewsRegion.end <= viewsRegion.start || viewsRegion.end <= builderViewsRegion.start, `${locale} Builder Center views and GA4 Views must remain independent rows`);
  assert.ok(searchRegion, `${locale} Articles needs an independent Search clicks region`);
  assert.ok(searchRegion.start > countResults.start && searchRegion.start >= countResults.end, `${locale} Search region must sit outside and after count results`);
  assert.ok(searchRegion.end <= viewsRegion.start || viewsRegion.end <= searchRegion.start, `${locale} Search and Views regions must remain independent siblings`);
  assert.ok(builderViewsRegion.end <= searchRegion.start || searchRegion.end <= builderViewsRegion.start, `${locale} Builder Center views and Search clicks must remain independent rows`);
  const builderTitle = extractElement(builderViewsRegion.html, 'h4', 'id', 'content-stats-builder-views-title')
    ?? extractElement(builderViewsRegion.html, 'h3', 'id', 'content-stats-builder-views-title')
    ?? extractElement(builderViewsRegion.html, 'p', 'id', 'content-stats-builder-views-title');
  assert.ok(builderTitle, `${locale} Builder Center row needs its own visible title`);
  mustContainText(builderTitle.html, locale === 'en'
    ? 'Builder Center views - recorded total'
    : 'Vistas en Builder Center - total registrado', `${locale} Builder Center row title`);
  assert.match(disclosureText, /recorded|counter|total/i, `${locale} Builder Center disclosure identifies source-recorded activity`);
  mustContain(builderViewsRegion.html, 'aria-labelledby="content-stats-builder-views-title"', `${locale} Builder Center row is named by its title`);
  for (const field of ['status', 'result', 'value', 'coverage', 'since', 'collected-date', 'provenance']) {
    const attribute = `data-stats-builder-views-${field}`;
    assert.ok(new RegExp(`\\b${attribute}(?:\\s|=|>)`, 'i').test(builderViewsRegion.html), `${locale} Builder Center row needs ${field}`);
  }
  const builderStatus = extractElement(builderViewsRegion.html, null, 'data-stats-builder-views-status');
  assert.ok(builderStatus, `${locale} Builder Center row needs a loading and unavailable status`);
  mustContain(builderStatus.html, 'role="status"', `${locale} Builder Center status has a status role`);
  mustContain(builderStatus.html, 'aria-live="polite"', `${locale} Builder Center status announces updates politely`);
  if (locale === 'en') {
    assert.match(normalizedText(builderStatus.html), /loading.*Builder Center/i, 'English Builder Center status has localized loading copy');
    assert.match(builderViewsRegion.html, /data-stats-builder-views-unavailable=["'][^"']*(?:unavailable|not available)/i, 'English Builder Center row has localized unavailable copy');
    assert.match(normalizedText(builderViewsRegion.html), /coverage|source/i, 'English Builder Center metadata labels source coverage');
    assert.match(normalizedText(builderViewsRegion.html), /since|tracking starts?|tracking begins/i, 'English Builder Center metadata labels the tracking start date');
    assert.match(normalizedText(builderViewsRegion.html), /observ(?:ation|ed)/i, 'English Builder Center metadata labels the observation date');
    assert.match(normalizedText(builderViewsRegion.html), /method|provenance|maintenance/i, 'English Builder Center metadata labels the observation provenance');
  } else {
    assert.match(normalizedText(builderStatus.html), /cargando.*Builder Center/i, 'Spanish Builder Center status has localized loading copy');
    assert.match(builderViewsRegion.html, /data-stats-builder-views-unavailable=["'][^"']*(?:no disponible|no disponibles|no est[aá]n disponibles|no se pueden)/i, 'Spanish Builder Center row has localized unavailable copy');
    assert.match(normalizedText(builderViewsRegion.html), /cobertura|fuente/i, 'Spanish Builder Center metadata labels source coverage');
    assert.match(normalizedText(builderViewsRegion.html), /desde|inicio|inicia|comienza/i, 'Spanish Builder Center metadata labels the tracking start date');
    assert.match(normalizedText(builderViewsRegion.html), /observa/i, 'Spanish Builder Center metadata labels the observation date');
    assert.match(normalizedText(builderViewsRegion.html), /metodo|procedencia|mantenimiento/i, 'Spanish Builder Center metadata labels the observation provenance');
  }
  assert.match(builderStatus.html, /\shidden(?:\s|=|>)/i, `${locale} Builder Center loading status starts hidden without JavaScript`);
  const builderResult = extractElement(builderViewsRegion.html, null, 'data-stats-builder-views-result');
  assert.ok(builderResult, `${locale} Builder Center row needs its independent result region`);
  assert.match(builderResult.html, /\shidden(?:\s|=|>)/i, `${locale} Builder Center result starts hidden without JavaScript`);
  const builderCount = extractElement(builderResult.html, 'p', 'role', 'status');
  assert.ok(builderCount, `${locale} Builder Center value needs an accessible result label`);
  mustContain(builderCount.html, 'aria-live="polite"', `${locale} Builder Center value announces updates politely`);
  mustContain(builderCount.html, 'aria-atomic="true"', `${locale} Builder Center value is announced as one result`);
  const builderValue = extractElement(builderCount.html, null, 'data-stats-builder-views-value');
  assert.ok(builderValue, `${locale} Builder Center accessible result needs its value`);
  assert.equal(normalizedText(builderValue.html), '', `${locale} Builder Center result has no static placeholder number`);
  for (const field of ['coverage', 'since', 'collected-date', 'provenance']) {
    const value = extractElement(builderResult.html, null, `data-stats-builder-views-${field}`);
    assert.ok(value, `${locale} Builder Center result needs its own ${field} metadata`);
    assert.equal(normalizedText(value.html), '', `${locale} Builder Center ${field} is empty before JavaScript loads`);
  }
  assert.ok(!/data-stats-builder-views-(?:interval|period|start-date|end-date)\b/i.test(builderViewsRegion.html), `${locale} Builder Center recorded total must not imply selected-period dates`);
  assert.match(builderViewsRegion.html, /^<[^>]+\saria-busy=["']false["'](?:\s|>)/i, `${locale} Builder Center row is not permanently busy without JavaScript`);
  for (const field of ['status', 'results', 'value', 'coverage', 'interval', 'collected-date', 'qualifications']) {
    const attribute = `data-stats-views-${field}`;
    assert.ok(new RegExp(`\\b${attribute}(?:\\s|=|>)`, 'i').test(viewsRegion.html), `${locale} views region needs ${field}`);
  }
  const viewsStatus = extractElement(viewsRegion.html, null, 'data-stats-views-status');
  assert.ok(viewsStatus, `${locale} views region needs a status message`);
  mustContain(viewsStatus.html, 'aria-live="polite"', `${locale} views status announces changes politely`);
  if (locale === 'en') assert.match(normalizedText(viewsStatus.html), /loading.*views?/i, 'English views status has a localized loading message');
  else assert.match(normalizedText(viewsStatus.html), /cargando.*vistas?/i, 'Spanish views status has a localized loading message');
  mustContain(viewsRegion.html, 'data-stats-views-unavailable=', `${locale} views region needs localized unavailable copy`);
  const unavailableAttribute = viewsRegion.html.match(/\bdata-stats-views-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  const unavailableText = normalizedText(unavailableAttribute);
  if (locale === 'en') assert.match(unavailableText, /unavailable|not available/i, 'English views unavailable copy is meaningful');
  else assert.match(unavailableText, /no disponibles?|no disponible|no se pueden/i, 'Spanish views unavailable copy is meaningful');

  for (const field of ['status', 'results', 'value', 'unit', 'coverage', 'interval', 'collected-label', 'collected-date']) {
    const attribute = `data-stats-search-${field}`;
    assert.ok(new RegExp(`\\b${attribute}(?:\\s|=|>)`, 'i').test(searchRegion.html), `${locale} Search region needs ${field}`);
  }
  const searchStatus = extractElement(searchRegion.html, null, 'data-stats-search-status');
  assert.ok(searchStatus, `${locale} Search region needs a status message`);
  mustContain(searchStatus.html, 'aria-live="polite"', `${locale} Search status announces changes politely`);
  const searchRegionText = normalizedText(searchRegion.html);
  if (locale === 'en') {
    assert.match(searchRegionText, /search[\s\S]{0,40}clicks?|clicks?[\s\S]{0,40}search/, 'English Search region distinguishes Search clicks from Views');
    assert.match(searchRegionText, /clicks?/, 'English Search region labels its unit');
    assert.match(normalizedText(searchStatus.html), /loading[\s\S]{0,50}(search console|search)[\s\S]{0,30}clicks?|loading[\s\S]{0,50}clicks?/, 'English Search status has a localized loading message');
  } else {
    assert.match(searchRegionText, /clics?[\s\S]{0,40}busqueda|busqueda[\s\S]{0,40}clics?/, 'Spanish Search region distinguishes Search clicks from Views');
    assert.match(searchRegionText, /clics?/, 'Spanish Search region labels its unit');
    assert.match(normalizedText(searchStatus.html), /cargando[\s\S]{0,50}(search console|busqueda)[\s\S]{0,30}clics?|cargando[\s\S]{0,50}clics?/, 'Spanish Search status has a localized loading message');
  }
  const searchUnit = extractElement(searchRegion.html, null, 'data-stats-search-unit');
  assert.ok(searchUnit, `${locale} Search region needs a localized unit hook`);
  assert.equal(normalizedText(searchUnit.html), locale === 'en' ? 'clicks' : 'clics',
    `${locale} Search unit starts with localized clicks copy`);
  const searchCollectedLabel = extractElement(searchRegion.html, null, 'data-stats-search-collected-label');
  assert.ok(searchCollectedLabel, `${locale} Search region needs a localized collection-label hook`);
  assert.equal(normalizedText(searchCollectedLabel.html), locale === 'en' ? 'last updated' : 'ultima actualizacion',
    `${locale} Search collection label starts with localized ordinary-period copy`);
  mustContain(searchRegion.html, 'data-stats-search-unavailable=', `${locale} Search region needs localized unavailable copy`);
  const searchUnavailableAttribute = searchRegion.html.match(/\bdata-stats-search-unavailable=["']([^"']+)["']/i)?.[1] ?? '';
  const searchUnavailableText = normalizedText(searchUnavailableAttribute);
  if (locale === 'en') assert.match(searchUnavailableText, /unavailable|not available/i, 'English Search unavailable copy is meaningful');
  else assert.match(searchUnavailableText, /no disponibles?|no disponible|no se pueden/i, 'Spanish Search unavailable copy is meaningful');

  assert.equal([...statsHtml.matchAll(/<select\b[^>]*\bdata-stats-period\b/gi)].length, 1, `${locale} Views and Search share one period selector`);
  const periodSelector = statsHtml.match(/<select\b(?=[^>]*\bdata-stats-period\b)[^>]*>([\s\S]*?)<\/select>/i);
  assert.ok(periodSelector, `${locale} needs a native article-views period selector`);
  const periodSelectorTag = periodSelector[0].match(/^<select\b([^>]*)>/i)?.[1] ?? '';
  const periodOptions = [...periodSelector[1].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)].map((option) => ({
    attributes: option[1],
    label: normalizedText(option[2]),
    value: option[1].match(/\bvalue=["']([^"']+)["']/i)?.[1]
  }));
  assert.deepEqual(periodOptions.map((option) => option.value), ['7d', '30d', '90d', '12m', 'ytd', 'total'], `${locale} views period values`);
  const periodLabels = periodOptions.map((option) => option.label);
  if (locale === 'en') {
    assert.match(periodLabels[0], /7\s+days?/);
    assert.match(periodLabels[1], /30\s+days?/);
    assert.match(periodLabels[2], /90\s+days?/);
    assert.match(periodLabels[3], /12\s+months?/);
    assert.match(periodLabels[4], /year\s+to\s+date/);
    assert.match(periodLabels[5], /recorded\s+total/);
  } else {
    assert.match(periodLabels[0], /7\s+dias?/);
    assert.match(periodLabels[1], /30\s+dias?/);
    assert.match(periodLabels[2], /90\s+dias?/);
    assert.match(periodLabels[3], /12\s+mes(?:es)?/);
    assert.match(periodLabels[4], /ano\s+(?:hasta\s+la\s+fecha|a\s+la\s+fecha)/);
    assert.match(periodLabels[5], /total\s+registrado/);
  }
  const selectedPeriods = periodOptions.flatMap((option, index) => /(?:^|\s)selected(?:\s|=|$)/i.test(option.attributes) ? [index] : []);
  assert.deepEqual(selectedPeriods, [3], `${locale} views default to twelve months`);
  const totalOption = periodOptions[5];
  assert.match(totalOption.attributes, /(?:^|\s)disabled(?:\s|=|$)/i, `${locale} recorded total starts disabled without a source aggregate at build time`);
  const periodId = periodSelectorTag.match(/\bid=["']([^"']+)["']/i)?.[1];
  assert.ok(periodId, `${locale} views period control needs an ID for its native label`);
  const periodLabel = statsHtml.match(new RegExp(`<label\\b(?=[^>]*\\bfor=["']${periodId}["'])[^>]*>([\\s\\S]*?)<\\/label>`, 'i'))?.[1] ?? '';
  assert.ok(periodLabel, `${locale} views period control needs a native label`);
  if (locale === 'en') assert.match(normalizedText(periodLabel), /views|period/i, 'English period label describes views or their period');
  else assert.match(normalizedText(periodLabel), /vistas|periodo/i, 'Spanish period label describes views or their period');

  assert.equal([...statsHtml.matchAll(/<select\b[^>]*\bdata-stats-language\b/gi)].length, 1, `${locale} content types share one language selector`);
  const selector = statsHtml.match(/<select\b(?=[^>]*\bdata-stats-language\b)[^>]*>([\s\S]*?)<\/select>/i);
  assert.ok(selector, `${locale} must use a native content-language selector`);
  const languageSelectorId = selector[0].match(/^<select\b[^>]*\bid=["']([^"']+)["']/i)?.[1];
  assert.ok(languageSelectorId, `${locale} content-language control needs an ID for its native label`);
  const languageLabel = statsHtml.match(new RegExp(`<label\\b(?=[^>]*\\bfor=["']${languageSelectorId}["'])[^>]*>([\\s\\S]*?)<\\/label>`, 'i'))?.[1] ?? '';
  assert.ok(languageLabel, `${locale} content-language control needs a native label`);
  if (locale === 'en') assert.match(normalizedText(languageLabel), /content language/i, 'English language filter label is clear');
  else assert.match(normalizedText(languageLabel), /idioma del contenido/i, 'Spanish language filter label is clear');
  const options = [...selector[1].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)].map((match) => ({
    attributes: match[1],
    label: match[2].replace(/<[^>]*>/g, '').trim(),
    value: match[1].match(/\bvalue=["']([^"']+)["']/i)?.[1]
  }));
  assert.deepEqual(options.map((option) => option.value), ['all', 'en', 'es'], `${locale} content-language options`);
  const optionLabels = options.map((option) => option.label.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, ''));
  if (locale === 'en') {
    assert.ok(/\ball\b/.test(optionLabels[0]) && optionLabels[1].includes('english') && optionLabels[2].includes('espanol'), 'English language filter labels');
  } else {
    assert.ok(/\ball\b|\btodos?\b/.test(optionLabels[0]) && /ingles|english/.test(optionLabels[1]) && optionLabels[2].includes('espanol'), 'Spanish language filter labels');
  }

  for (const forbidden of ['373694636', '5153208352', '424203315', '6662500072', 'oauth2.googleapis.com', 'analyticsdata.googleapis.com', 'clientSecret', 'refreshToken', 'accessToken', 'propertyId', 'streamId']) {
    mustNotContain(statsHtml, forbidden, `${locale} public statistics must not expose provider identifiers, URLs or credentials`);
  }
  const isSelected = (option) => /(?:^|\s)selected(?:\s|=|$)/i.test(option.attributes);
  const selectedOptions = options.flatMap((option, index) => isSelected(option) ? [index] : []);
  assert.ok(selectedOptions.length === 0 || (selectedOptions.length === 1 && selectedOptions[0] === 0), `${locale} must default content language to All`);
  if (locale === 'en') {
    assert.ok(/loading/i.test(statsHtml), 'English statistics need a loading state');
    assert.ok(/unavailable|unable to load|could not load|couldn't load/i.test(statsHtml), 'English statistics need an unavailable state');
  } else {
    assert.ok(/cargando/i.test(statsHtml), 'Spanish statistics need a loading state');
    assert.ok(/no se pudo|no se pueden|no fue posible|no disponibles|no disponible/i.test(statsHtml), 'Spanish statistics need an unavailable state');
  }

  const noScriptBlocks = [...statsHtml.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)];
  assert.equal(noScriptBlocks.length, 1, `${locale} needs one stats-only no-JavaScript message`);
  const noScriptPosition = sectionPosition + noScriptBlocks[0].index;
  assert.ok(noScriptPosition > sectionPosition && noScriptPosition < talksPosition, `${locale} no-JavaScript message must stay within the statistics section`);
  assert.ok(noScriptPosition - sectionPosition < reportDisclosure.start
    || noScriptPosition - sectionPosition >= reportDisclosure.end,
  `${locale} no-JavaScript message stays visible outside the initially closed report`);
  const noScriptText = noScriptBlocks[0][1].replace(/<[^>]*>/g, '').normalize('NFD').replace(/\p{Diacritic}/gu, '');
  if (locale === 'en') {
    assert.ok(/enable JavaScript|turn on JavaScript|JavaScript is required/i.test(noScriptText), 'English statistics need a localized no-JavaScript message');
  } else {
    assert.ok(/activar JavaScript|activa JavaScript|habilita JavaScript|JavaScript es necesario/i.test(noScriptText), 'Spanish statistics need a localized no-JavaScript message');
  }

  const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0])
    .filter((tag) => !/\btype=["']application\/json["']/i.test(tag));
  assert.ok(scriptTags.length > 0, `${locale} homepage loads its client modules`);
  const paths = scriptTags.map((tag) => {
    assert.match(tag, /\btype=["']module["']/i, `${locale} client code uses external modules`);
    const path = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    assert.ok(path?.startsWith('/_astro/'), `${locale} client module uses a built asset`);
    assert.ok(existsSync(join(dist, decodeURIComponent(path.slice(1)))), `${locale} client module exists in build output`);
    return path;
  });
  assert.equal(new Set(paths).size, paths.length, `${locale} does not load a module twice`);
}

const pages = [
  { path: 'index.html', lang: 'en', canonical: new URL('/', siteUrl).href, otherLocale: '/es/' },
  { path: 'es/index.html', lang: 'es', canonical: new URL('/es/', siteUrl).href, otherLocale: '/' }
];

for (const page of pages) {
  const html = read(page.path);
  mustContain(html, `<html lang="${page.lang}">`, `${page.lang} language attribute`);
  mustContain(html, `<link rel="canonical" href="${page.canonical}">`, `${page.lang} canonical URL`);
  mustContain(html, `<link rel="alternate" hreflang="en" href="${new URL('/', siteUrl).href}">`);
  mustContain(html, `<link rel="alternate" hreflang="es" href="${new URL('/es/', siteUrl).href}">`);
  mustContain(html, `<a class="lang-toggle" href="${page.otherLocale}"`);
  for (const section of ['work', 'talks', 'about']) mustContain(html, `id="${section}"`, `${page.lang} ${section} section`);
  mustContain(html, 'src="/images/guille-portrait.jpg"', `${page.lang} local portrait`);
  mustNotContain(html, 'unicorn-images.b-cdn.net', `${page.lang} remote portrait runtime URL`);
  mustNotContain(html, 'design preview', `${page.lang} prototype label`);
  mustNotContain(html, 'consulting', `${page.lang} consulting claim`);
  mustNotContain(html, 'consultoría', `${page.lang} consulting claim`);
  mustNotContain(html, 'buy now', `${page.lang} purchase CTA`);
  mustNotContain(html, 'purchase now', `${page.lang} purchase CTA`);
  mustNotContain(html, 'current sales', `${page.lang} sales claim`);
  mustNotContain(html, 'built as a simple, bilingual static site', `${page.lang} implementation-detail footer`);
  mustNotContain(html, 'un sitio estático, simple y bilingüe', `${page.lang} implementation-detail footer`);
  mustContain(html, 'https://www.linkedin.com/in/guilleojeda', `${page.lang} LinkedIn link`);
  mustContain(html, 'https://www.passionfroot.me/guilleojeda', `${page.lang} sponsorship link`);
  checkHomeIntroduction(page, html);
  checkNewsletterActions(page, html);
  checkContentStatsShell(page, html);

  for (const project of projects) mustContainText(html, project.title[page.lang], `${page.lang} project ${project.id}`);
  const archiveItems = html.match(/class="talk-archive-item"/g) ?? [];
  assert.equal(archiveItems.length, talks.length, `${page.lang} archive item count`);
  const yearGroups = html.match(/class="talk-year-group"/g) ?? [];
  assert.equal(yearGroups.length, new Set(talks.map((talk) => talk.year)).size, `${page.lang} archive year count`);
  for (const talk of talks) mustContainText(html, talk.title[page.lang], `${page.lang} archive item ${talk.id}`);
  checkWorkHighlights(page, html);
  checkAuthorshipAndAbout(page, html);
  checkSpeakerResources(page, html);
  checkOctoberMeetup(page, html);
  checkVideos(page.lang, html);
  checkUpcomingAppearances(page, html);
}

const notFound = read('404.html');
mustContain(notFound, '<meta name="robots" content="noindex">', '404 noindex metadata');
mustNotContain(notFound, '<link rel="canonical"', '404 canonical metadata');
mustContain(notFound, 'href="/"', '404 English recovery link');
mustContain(notFound, 'href="/es/"', '404 Spanish recovery link');

for (const [locale, path] of [
  ['en', 'articles/index.html'], ['es', 'es/articles/index.html'],
  ['en', 'content-statistics/privacy/index.html'], ['es', 'es/content-statistics/privacy/index.html']
]) {
  const html = read(path);
  checkAppearanceNavigation(locale, html);
}

const privacyPages = [
  {
    locale: 'en',
    html: read('content-statistics/privacy/index.html'),
    disclosure: /(?:public|visitor|site|page)/i,
    metrics: /(?:page views?|visits?|outbound|traffic|aggregate)/i,
    consent: /(?:analytics|measurement).{0,160}(?:accept|reject|allow|decline|consent)/i
  },
  {
    locale: 'es',
    html: read('es/content-statistics/privacy/index.html'),
    disclosure: /(?:public|visitante|sitio|pagina)/i,
    metrics: /(?:vistas?|visitas?|enlaces? externos?|trafico|agregad)/i,
    consent: /(?:analitica|medicion|estadistica).{0,160}(?:acept|rechaz|permit|consent)/i
  }
];
for (const { locale, html, disclosure: disclosurePattern, metrics, consent } of privacyPages) {
  const disclosure = normalizedText(html);
  assert.match(disclosure, /google analytics/, `${locale} disclosure names Google Analytics`);
  assert.match(disclosure, disclosurePattern, `${locale} disclosure identifies the public site/pages being measured`);
  assert.match(disclosure, metrics, `${locale} disclosure identifies visitor or outbound measurements`);
  assert.equal(html.includes('https://policies.google.com/privacy'), true,
    `${locale} disclosure links Google's public privacy policy`);
  assert.equal(consent.test(disclosure), true,
    `${locale} disclosure exposes an explicit analytics opt-in choice`);
  assert.doesNotMatch(disclosure, /audience\/v1/,
    `${locale} public disclosure does not expose private dashboard endpoints`);
}

const publicArtifacts = listOutputFiles(dist);
const publicArtifactPaths = publicArtifacts.map(({ path }) => path.toLowerCase());
const publicArtifactText = publicArtifacts
  .filter(({ contents }) => contents !== null)
  .map(({ contents }) => contents)
  .join('\n');
assert.equal(/\bG-[A-Z0-9]{10,}\b/.test(publicArtifactText), true,
  'public build contains its configured GA4 measurement ID');
assert.equal(publicArtifactPaths.some((path) => path.includes('audience-dist') || path.includes('audience-dashboard')), false,
  'public dist must not contain the private dashboard artifact root');
for (const privateMarker of [
  'audience-dashboard-api',
  'audience/v1/',
  'AudienceViewerAuth',
  'AudienceAssetsBucket',
  'AWS_IAM'
]) {
  assert.equal(publicArtifactText.toLowerCase().includes(privateMarker.toLowerCase()), false,
    `public dist must not expose private dashboard marker ${privateMarker}`);
}

const inputs = JSON.parse(read('_content-stats/inputs.json'));
const sourceConfig = JSON.parse(readFileSync(join(root, 'public/_content-stats/inputs.json'), 'utf8'));
const hasNewsletterSelection = Object.hasOwn(inputs, 'newsletter');
const hasAnalyticsSelection = Object.hasOwn(inputs, 'analytics');
const hasSearchConsoleSelection = Object.hasOwn(inputs, 'searchConsole');
const hasDirectoryAnalyticsSelection = Object.hasOwn(inputs, 'directoryAnalytics');
const hasPersonalAnalyticsSelection = Object.hasOwn(sourceConfig, 'personalAnalytics');
const hasRecordedReachSelection = Object.hasOwn(sourceConfig, 'audienceReach');
const hasAudienceHistorySelection = Object.hasOwn(sourceConfig, 'audienceHistory');
const hasNewsletterEngagements = Object.hasOwn(sourceConfig, 'newsletterEngagements');
const hasNewsletterEngagementHistory = Object.hasOwn(sourceConfig, 'newsletterEngagementRecordedSince');
const hasManualBuilderObservation = Object.hasOwn(sourceConfig, 'builderArticleViews');
const hasIndividualArticleInventory = Object.hasOwn(inputs, 'articleInventory');
const hasDatedInventory = Object.hasOwn(sourceConfig, 'builderArticleDates')
  || talks.some(({ occurrences }) => occurrences.some((occurrence) => Object.hasOwn(occurrence, 'delivery')));
if (hasNewsletterEngagements) assert.equal(sourceConfig.newsletterEngagements, true, 'newsletter engagement selection must be the literal true opt-in');
const hasDirectoryOutboundClicks = hasDirectoryAnalyticsSelection
  && Object.hasOwn(sourceConfig.directoryAnalytics ?? {}, 'outboundClicks');
const hasDirectoryRecordedTotal = hasDirectoryAnalyticsSelection
  && Object.hasOwn(sourceConfig.directoryAnalytics ?? {}, 'recordedSince');
assert.deepEqual(Object.keys(inputs).sort(), [
  'curated',
  'definitionVersion',
  ...(hasNewsletterSelection ? ['newsletter'] : []),
  ...(hasNewsletterEngagements ? ['newsletterEngagements'] : []),
  ...(hasNewsletterEngagementHistory ? ['newsletterEngagementRecordedSince'] : []),
  ...(hasAnalyticsSelection ? ['analytics'] : []),
  ...(hasSearchConsoleSelection ? ['searchConsole'] : []),
  ...(hasDirectoryAnalyticsSelection ? ['directoryAnalytics'] : []),
  ...(hasPersonalAnalyticsSelection ? ['personalAnalytics'] : []),
  ...(hasRecordedReachSelection ? ['audienceReach'] : []),
  ...(hasAudienceHistorySelection ? ['audienceHistory'] : []),
  ...(hasManualBuilderObservation ? ['builderArticleViews'] : []),
  ...(hasIndividualArticleInventory ? ['articleInventory'] : []),
  ...(hasDatedInventory ? ['builderArticleDates'] : []),
  'schemaVersion',
  'sources'
].sort(),
'protected build input must combine source configuration and maintained facts without credentials');
assert.equal(hasDirectoryAnalyticsSelection, Object.hasOwn(sourceConfig, 'directoryAnalytics'), 'directory selector and protected input must be published together');
if (hasPersonalAnalyticsSelection) {
  assert.deepEqual(inputs.personalAnalytics, sourceConfig.personalAnalytics,
    'the protected input preserves the validated personal site selector');
  for (const { path, contents } of publicArtifacts) {
    if (contents !== null && !path.includes('_content-stats/')) {
      assert.equal(contents.includes(inputs.personalAnalytics.propertyId), false,
        `the personal Analytics property selector is private in ${path}`);
    }
  }
}
if (hasAudienceHistorySelection) {
  assert.deepEqual(inputs.audienceHistory, sourceConfig.audienceHistory,
    'the protected input preserves the validated history selectors');
  const privateProperties = Object.values(inputs.audienceHistory).flatMap(({ ga4 }) => ga4 ? [ga4.propertyId] : []);
  for (const { path, contents } of publicArtifacts) {
    if (contents !== null && !path.includes('_content-stats/')) {
      for (const marker of ['audienceHistory', ...privateProperties]) {
        assert.equal(contents.includes(marker), false, `audience history selectors remain protected in ${path}`);
      }
    }
  }
}
if (hasDirectoryOutboundClicks) assert.equal(sourceConfig.directoryAnalytics.outboundClicks, true, 'outbound clicks require the literal true selector');
assert.equal(inputs.schemaVersion, hasAudienceHistorySelection ? 15 : hasRecordedReachSelection ? 14 : hasDatedInventory ? 13 : hasIndividualArticleInventory ? 12 : hasManualBuilderObservation ? 11 : hasNewsletterEngagements ? 10 : hasDirectoryRecordedTotal ? 9 : hasDirectoryOutboundClicks ? 8 : hasDirectoryAnalyticsSelection ? 7 : hasSearchConsoleSelection ? 6 : hasAnalyticsSelection ? 5 : hasNewsletterSelection ? 4 : 3, 'protected build input schema version');
assert.equal(inputs.definitionVersion, 1, 'protected build input definition version');
if (hasRecordedReachSelection) {
  assert.equal(hasManualBuilderObservation, false, 'the private authority replaces the editable Builder selector');
  assert.equal(inputs.audienceReach.builderAuthority, 'private');
  const recordings = sourceConfig.audienceReach.recordings ?? videoCatalog.map(video => {
    const url = new URL(video.href);
    return {
      videoId: url.searchParams.get('v') ?? url.pathname.split('/').at(-1),
      talkIds: [...new Set((video.deliveryIds ?? []).map(id => id.slice(0, id.lastIndexOf('/'))))],
      deliveryIds: video.deliveryIds ?? [],
      language: video.language ?? 'unassigned',
      scope: video.fullEvent ? 'full-event' : video.attribution ?? 'attributable',
      evidence: video.evidence ?? 'Editorial YouTube entry; attributable scope is the default.'
    };
  });
  assert.deepEqual(inputs.audienceReach, { builderAuthority: 'private', recordings },
    'every catalog video projects its classification and evidence exactly once');
  for (const { path, contents } of publicArtifacts) {
    if (contents !== null && !path.includes('_content-stats/')) {
      assert.equal(contents.includes('builderAuthority'), false, `recording selector remains protected in ${path}`);
      assert.equal(contents.includes('audience/v1/inputs.json'), false, `only the dashboard uses the owner input key in ${path}`);
    }
  }
}
assert.ok(Array.isArray(inputs.sources), 'protected build input sources must be an array');
if (hasIndividualArticleInventory) {
  const maintainedArticles = readContent('articles.json');
  assert.deepEqual(Object.keys(inputs.articleInventory).sort(), ['exclusions', 'publications'],
    'the article inventory has no separate counts or private provider data');
  assert.deepEqual(inputs.articleInventory.publications, maintainedArticles.publications,
    'protected input preserves the complete maintained publication metadata');
  assert.deepEqual(inputs.articleInventory.exclusions,
    maintainedArticles.exclusions.map(({ sourceId, url }) => ({ sourceId, url })),
    'stable exclusions project once without editorial notes or excluded titles');
  const individuallyMaintainedSources = new Set(['dev-community', 'linkedin-articles', 'hackernoon']);
  assert.equal(inputs.sources.some((source) => individuallyMaintainedSources.has(source.id)), false,
    'an individual publication never enables a complete mixed-platform import');
}
if (hasManualBuilderObservation) {
  assert.deepEqual(Object.keys(sourceConfig.builderArticleViews).sort(), ['observedAt', 'views'], 'maintained Builder observation contains only its real date and language totals');
  assert.deepEqual(Object.keys(sourceConfig.builderArticleViews.views).sort(), ['en', 'es'], 'All is derived, not maintained separately');
  assert.deepEqual(inputs.builderArticleViews, sourceConfig.builderArticleViews, 'protected input projects the manual Builder observation without refreshing its date');
} else {
  assert.equal(Object.hasOwn(inputs, 'builderArticleViews'), false, 'no synthetic manual observation is generated when the owner has not supplied one');
}
if (hasDatedInventory) {
  assert.ok(hasIndividualArticleInventory, 'dated input extends the article catalog input');
  const sortByArticleId = (left, right) => left.articleId.localeCompare(right.articleId);
  assert.deepEqual(inputs.builderArticleDates.toSorted(sortByArticleId),
    (sourceConfig.builderArticleDates ?? []).toSorted(sortByArticleId),
    'protected input preserves verified Builder publication dates by stable article ID');
}
if (hasNewsletterEngagements) {
  assert.ok(hasNewsletterSelection, 'newsletter engagement opt-in requires the existing Newsletter publication');
  assert.equal(Object.hasOwn(inputs, 'newsletterEngagements'), true, 'protected input must include its explicit engagement selector');
  assert.equal(inputs.newsletterEngagements, true, 'engagement selector projects the literal true opt-in');
  assert.equal(sourceConfig.schemaVersion, 2, 'the maintained source selector remains schema 2');
} else {
  assert.equal(Object.hasOwn(inputs, 'newsletterEngagements'), false, 'protected input contains no engagement selector while email activity is disabled');
}
if (hasNewsletterEngagementHistory) {
  assert.ok(hasDatedInventory && hasNewsletterEngagements,
    'newsletter engagement history requires input13 and the existing engagement selection');
  assert.equal(inputs.newsletterEngagementRecordedSince, sourceConfig.newsletterEngagementRecordedSince,
    'protected input preserves the maintained newsletter engagement history start');
}
if (hasNewsletterSelection) {
  assert.ok(sourceConfig.newsletter, 'newsletter build input must come from a maintained newsletter selection');
  assert.deepEqual(Object.keys(sourceConfig.newsletter).sort(), ['id', 'language', 'publicationId'], 'maintained newsletter selection must contain only its identity and content language');
  assert.equal(sourceConfig.newsletter.id, 'simple-aws', 'maintained newsletter selection must name Simple AWS');
  assert.equal(sourceConfig.newsletter.language, 'en', 'Simple AWS initial content-language policy');
  assert.ok(typeof sourceConfig.newsletter.publicationId === 'string' && sourceConfig.newsletter.publicationId.trim() !== '', 'maintained newsletter selection must contain a publication ID');
  assert.deepEqual(inputs.newsletter, sourceConfig.newsletter, 'newsletter build input must project the exact maintained publication selection');
} else {
  assert.ok(!Object.hasOwn(sourceConfig, 'newsletter'), 'schema-v3 output must match a source configuration without a newsletter selection');
}
if (hasAnalyticsSelection) {
  assert.ok(hasNewsletterSelection, 'views inputs must retain the Newsletter publication selection');
  assert.ok(sourceConfig.analytics, 'views build input must come from a maintained analytics selection');
  const analyticsKeys = Object.keys(sourceConfig.analytics).sort();
  assert.deepEqual(analyticsKeys, ['articlePathPattern', 'hostname', 'id', 'language', 'propertyId', 'timeZone'].concat(
    Object.hasOwn(sourceConfig.analytics, 'recordedSince') ? ['recordedSince'] : []
  ).sort(), 'maintained analytics selection must contain only approved source and interval configuration');
  assert.equal(sourceConfig.analytics.id, 'simple-aws', 'maintained analytics selection must name Simple AWS');
  assert.equal(sourceConfig.analytics.propertyId, '373694636', 'maintained analytics selection must use the approved property');
  assert.equal(sourceConfig.analytics.language, 'en', 'Simple AWS initial content-language policy');
  assert.equal(sourceConfig.analytics.hostname, 'newsletter.simpleaws.dev', 'views selection must scope the approved publication host');
  assert.equal(sourceConfig.analytics.articlePathPattern, '/p/[^/]+/?', 'views selection must scope full article paths');
  assert.ok(typeof sourceConfig.analytics.timeZone === 'string' && sourceConfig.analytics.timeZone.trim(), 'views selection must include the verified source timezone');
  if (Object.hasOwn(sourceConfig.analytics, 'recordedSince')) assert.match(sourceConfig.analytics.recordedSince, /^\d{4}-\d{2}-\d{2}$/, 'recorded total needs a configured start date');
  assert.deepEqual(inputs.analytics, sourceConfig.analytics, 'views build input must project the exact maintained analytics selection');
} else {
  assert.ok(!Object.hasOwn(sourceConfig, 'analytics'), 'schema-v3/v4 output must match a source configuration without analytics');
}
if (hasSearchConsoleSelection) {
  assert.ok(hasNewsletterSelection && hasAnalyticsSelection, 'Search Console input6 must retain both input5 selections');
  assert.ok(sourceConfig.searchConsole, 'Search Console input must come from a maintained selector');
  const expectedSearchConsoleKeys = ['articleUrlPattern', 'availableSince', 'id', 'language', 'siteUrl'];
  if (Object.hasOwn(sourceConfig.searchConsole, 'historyMonths')) {
    assert.equal(sourceConfig.searchConsole.historyMonths, 16, 'Search Console history setting must use the approved 16-month value');
    assert.ok([13, 14, 15].includes(inputs.schemaVersion), 'Search Console history is preserved by compatible dated inputs');
    expectedSearchConsoleKeys.push('historyMonths');
  }
  assert.deepEqual(Object.keys(sourceConfig.searchConsole).sort(), expectedSearchConsoleKeys.sort(),
    'maintained Search Console selection must contain only its source, interval configuration, and optional history setting');
  assert.equal(sourceConfig.searchConsole.id, 'simple-aws', 'Search Console selection must name Simple AWS');
  assert.equal(sourceConfig.searchConsole.siteUrl, 'sc-domain:simpleaws.dev', 'Search Console selection must name the approved domain property');
  assert.equal(sourceConfig.searchConsole.language, 'en', 'Simple AWS Search Console content-language policy');
  assert.equal(sourceConfig.searchConsole.articleUrlPattern, '(?-i)^https://newsletter\\.simpleaws\\.dev/p/[^/?#]+/?$', 'Search Console selection must limit results to canonical Simple AWS article URLs');
  const availableSince = sourceConfig.searchConsole.availableSince;
  assert.ok(typeof availableSince === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(availableSince), 'Search Console selection needs a source-verified history boundary');
  const parsedAvailableSince = new Date(`${availableSince}T00:00:00.000Z`);
  assert.ok(Number.isFinite(parsedAvailableSince.getTime()) && parsedAvailableSince.toISOString().slice(0, 10) === availableSince, 'Search Console history boundary must be a real date');
  assert.deepEqual(inputs.searchConsole, sourceConfig.searchConsole, 'Search Console input must project the exact maintained selector');
} else {
  assert.ok(!Object.hasOwn(sourceConfig, 'searchConsole'), 'schema-v3/v4/v5 output must match a source configuration without Search Console');
}
if (hasDirectoryAnalyticsSelection) {
  assert.ok(sourceConfig.directoryAnalytics, 'directory Views input must come from a maintained selector');
  assert.deepEqual(Object.keys(sourceConfig.directoryAnalytics).sort(), [
    'hostname', 'id', 'language', 'propertyId', 'timeZone',
    ...(hasDirectoryOutboundClicks ? ['outboundClicks'] : []),
    ...(hasDirectoryRecordedTotal ? ['recordedSince'] : [])
  ].sort(), 'maintained directory Analytics selector must contain only its source, scope facts, and optional click opt-in and recorded-history date');
  assert.equal(sourceConfig.directoryAnalytics.id, 'donde-aprendo-aws', 'directory selector identity');
  assert.equal(sourceConfig.directoryAnalytics.propertyId, '424203315', 'directory selector uses the verified GA4 property');
  assert.equal(sourceConfig.directoryAnalytics.hostname, 'dondeaprendoaws.com', 'directory selector covers the production apex hostname');
  assert.equal(sourceConfig.directoryAnalytics.language, 'es', 'directory language follows the Spanish original content');
  assert.equal(sourceConfig.directoryAnalytics.timeZone, 'America/Buenos_Aires', 'directory selector uses the verified GA4 property timezone');
  if (hasDirectoryRecordedTotal) {
    const recordedSince = sourceConfig.directoryAnalytics.recordedSince;
    assert.ok(typeof recordedSince === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(recordedSince), 'directory recorded total needs a configured start date');
    const parsedRecordedSince = new Date(`${recordedSince}T00:00:00.000Z`);
    assert.ok(Number.isFinite(parsedRecordedSince.getTime()) && parsedRecordedSince.toISOString().slice(0, 10) === recordedSince,
      'directory recorded-total start must be a real date');
  }
  assert.deepEqual(inputs.directoryAnalytics, sourceConfig.directoryAnalytics,
    `protected input${hasDirectoryRecordedTotal ? '9' : hasDirectoryOutboundClicks ? '8' : '7'} projects the exact maintained selector`);
} else {
  assert.ok(!Object.hasOwn(sourceConfig, 'directoryAnalytics'), 'compatible generated input remains valid before directory enablement');
}
const simpleAwsArticleSource = sourceConfig.sources.find((source) => source?.id === 'simple-aws');
const cloudyThingsArticleSource = sourceConfig.sources.find((source) => source?.id === 'cloudy-things');
const dondeAprendoAwsArticleSource = sourceConfig.sources.find((source) => source?.id === 'donde-aprendo-aws');
const awsForEngineersArticleSource = sourceConfig.sources.find((source) => source?.id === 'aws-for-engineers');
const expectedArticleSourceIds = [
  'builder-center',
  'caylent',
  ...(simpleAwsArticleSource ? ['simple-aws'] : []),
  ...(cloudyThingsArticleSource ? ['cloudy-things'] : []),
  ...(dondeAprendoAwsArticleSource ? ['donde-aprendo-aws'] : []),
  ...(awsForEngineersArticleSource ? ['aws-for-engineers'] : [])
].sort();
assert.deepEqual(inputs.sources.map((source) => source?.id).sort(),
  expectedArticleSourceIds,
  'protected build input must contain exactly the currently selected article sources');
assert.deepEqual(inputs.sources, sourceConfig.sources, 'protected article selection must match the maintained configuration');
if (simpleAwsArticleSource) {
  assert.deepEqual(simpleAwsArticleSource, { id: 'simple-aws' }, 'Simple AWS article selection reuses existing publication facts without credentials or duplicated fields');
  assert.ok(sourceConfig.newsletter, 'Simple AWS article counts require the existing publication selection');
  assert.equal(sourceConfig.newsletter.id, 'simple-aws');
  assert.equal(sourceConfig.newsletter.language, 'en', 'Simple AWS article content language is owner-confirmed English');
}
if (cloudyThingsArticleSource) {
  assert.deepEqual(Object.keys(cloudyThingsArticleSource).sort(), ['authorName', 'id', 'language'],
    'Cloudy Things article selection must contain only its author and content language');
  assert.equal(cloudyThingsArticleSource.id, 'cloudy-things', 'Cloudy Things article source identity');
  assert.equal(typeof cloudyThingsArticleSource.authorName, 'string');
  assert.notEqual(cloudyThingsArticleSource.authorName.trim(), '', 'Cloudy Things author name must be non-empty');
  assert.equal(cloudyThingsArticleSource.language, 'en', 'the selected Cloudy Things inventory uses the currently verified English title policy');
}
if (dondeAprendoAwsArticleSource) {
  assert.deepEqual(dondeAprendoAwsArticleSource, { id: 'donde-aprendo-aws' },
    'Dónde Aprendo AWS article selection fixes the public index and author policy in code, without source-provided selectors');
}
if (awsForEngineersArticleSource) {
  assert.deepEqual(awsForEngineersArticleSource, { id: 'aws-for-engineers' },
    'AWS for Engineers article selection fixes the public index and author policy in code, without source-provided selectors');
}
const caylentSource = inputs.sources.find((source) => source.id === 'caylent');
assert.deepEqual(Object.keys(caylentSource).sort(), ['apiKey', 'authorId', 'id', 'language', 'originality'], 'Caylent input must contain only its public delivery key and counting configuration');
assert.equal(caylentSource.authorId, 'b5b5065ade8c42a6919ca40d1239b37c', 'protected input must keep the configured Caylent author');
assert.ok(typeof caylentSource.apiKey === 'string' && caylentSource.apiKey.length > 0, 'Caylent public delivery key must be configured');
assert.equal(caylentSource.language, 'en', 'Caylent content-language policy');
assert.equal(caylentSource.originality, 'original', 'Caylent source must use its confirmed originality policy');
const builderCenterSource = inputs.sources.find((source) => source.id === 'builder-center');
assert.deepEqual(Object.keys(builderCenterSource).sort(), ['authorId', 'id'], 'Builder Center input must not contain credentials');
assert.equal(builderCenterSource.authorId, '251f1678-ab8f-4f22-afb9-1ee13511c7ee', 'protected input must keep the configured Builder Center author');
const publications = videoCatalog.filter(video => video.publication === true);
assert.deepEqual(Object.keys(inputs.curated).sort(),
  hasAudienceHistorySelection ? ['books', 'courses', 'talks', ...(publications.length ? ['videos'] : [])] : ['books', 'talks'],
  'curated input contains only the maintained metric families for its version');
if (publications.length) {
  assert.equal(inputs.schemaVersion, 15);
  assert.deepEqual(inputs.curated.videos, publications.map(({ href, title, language }) => {
    const url = new URL(href);
    return { videoId: url.searchParams.get('v') ?? url.pathname.split('/').at(-1), title, language };
  }), 'only standalone publications enter the forecast as videos');
}
if (hasAudienceHistorySelection) {
  assert.deepEqual(inputs.curated.courses, [{ id: 'deploying-on-aws', status: 'historical', language: 'en' }],
    'the protected input preserves only the historical course facts');
}
const expectedTalkFacts = talks.flatMap((talk) => {
  assert.ok(Array.isArray(talk.occurrences), `${talk.id} needs explicit occurrence metadata`);
  return talk.occurrences.map((occurrence) => ({
    id: `${talk.id}/${occurrence.id}`,
    kind: occurrence.kind,
    status: occurrence.status,
    language: occurrence.language,
    ...(hasDatedInventory ? { delivery: occurrence.delivery ? {
      earliest: occurrence.delivery.earliest,
      latest: occurrence.delivery.latest,
      ...(hasRecordedReachSelection && Object.hasOwn(occurrence.delivery, 'mode')
        ? { mode: occurrence.delivery.mode } : {})
    } : null } : {}),
    ...(hasAudienceHistorySelection && talk.title?.en !== undefined ? { title: talk.title.en.trim() } : {})
  }));
});
const expectedBookFacts = books.map((book) => {
  assert.ok(book.publication, `${book.id} needs explicit publication metadata`);
  return { id: book.id, status: book.publication.status, language: book.publication.language };
});
assert.deepEqual(inputs.curated.talks, expectedTalkFacts, 'built speaking facts must come from the complete maintained inventory once, not highlights plus archive or a copied catalog');
assert.deepEqual(inputs.curated.books, expectedBookFacts, 'built book facts must come from the maintained book records');
for (const fact of inputs.curated.talks) {
  const expectedFields = hasDatedInventory ? ['delivery', 'id', 'kind', 'language', 'status'] : ['id', 'kind', 'language', 'status'];
  if (hasAudienceHistorySelection && Object.hasOwn(fact, 'title')) expectedFields.push('title');
  assert.deepEqual(Object.keys(fact).sort(), expectedFields, 'speaking inputs project facts and forecast titles without prose, URLs or reach data');
}
for (const fact of inputs.curated.books) {
  assert.deepEqual(Object.keys(fact).sort(), ['id', 'language', 'status'], 'book inputs project publication facts only');
}
assert.ok(!existsSync(join(dist, 'content-stats/v1/current.json')), 'the build must not contain a placeholder or collector-owned public aggregate');

console.log('Static output checks passed for /, /es/, and /404.html.');

const policyPages = [
  {
    path: 'content-statistics/privacy/index.html',
    lang: 'en',
    canonicalPath: '/content-statistics/privacy/',
    alternatePath: '/es/content-statistics/privacy/',
    title: 'Statistics privacy and use - Guille Ojeda',
    heading: 'Statistics privacy and use',
    privacy: 'Privacy',
    use: 'Use',
    skipLabel: 'Skip to privacy',
    homePath: '/'
  },
  {
    path: 'es/content-statistics/privacy/index.html',
    lang: 'es',
    canonicalPath: '/es/content-statistics/privacy/',
    alternatePath: '/content-statistics/privacy/',
    title: 'Privacidad y uso de las estadísticas - Guille Ojeda',
    heading: 'Privacidad y uso de las estadísticas',
    privacy: 'Privacidad',
    use: 'Uso',
    skipLabel: 'Ir a privacidad',
    homePath: '/es/'
  }
];

for (const page of policyPages) {
  const html = read(page.path);
  const canonical = new URL(page.canonicalPath, siteUrl).href;
  const alternate = new URL(page.alternatePath, siteUrl).href;
  const englishPath = page.lang === 'en' ? canonical : alternate;
  const spanishPath = page.lang === 'es' ? canonical : alternate;
  mustContain(html, `<html lang="${page.lang}">`, `${page.lang} privacy-page language`);
  mustContain(html, `<title>${page.title}</title>`, `${page.lang} privacy-page title`);
  const description = html.match(/<meta name="description" content="([^"]*)">/i)?.[1] ?? '';
  assert.ok(description.length > 0, `${page.lang} privacy-page description is present`);
  assert.match(description, /Google Analytics/i, `${page.lang} privacy-page description names Analytics`);
  assert.match(description, /Search Console/i, `${page.lang} privacy-page description names Search Console`);
  if (page.lang === 'en') assert.match(normalizedText(description), /^how\b/, 'English privacy description uses English copy');
  else assert.match(normalizedText(description), /^como\b/, 'Spanish privacy description uses Spanish copy');
  mustContain(html, `<link rel="canonical" href="${canonical}">`, `${page.lang} privacy-page canonical`);
  mustContain(html, `<link rel="alternate" hreflang="en" href="${englishPath}">`, `${page.lang} privacy-page English alternate`);
  mustContain(html, `<link rel="alternate" hreflang="es" href="${spanishPath}">`, `${page.lang} privacy-page Spanish alternate`);
  mustContain(html, `<link rel="alternate" hreflang="x-default" href="${englishPath}">`, `${page.lang} privacy-page default alternate`);
  mustContain(html, `<a class="lang-toggle" href="${page.alternatePath}"`, `${page.lang} privacy-page language switch stays on this page`);
  mustContainText(html, page.heading, `${page.lang} privacy-page heading`);
  mustContainText(html, page.privacy, `${page.lang} privacy section heading`);
  mustContainText(html, page.use, `${page.lang} use section heading`);
  const privacySection = extractElement(html, 'section', 'id', 'privacy');
  const useSection = extractElement(html, 'section', 'id', 'use');
  assert.ok(privacySection, `${page.lang} privacy section has a stable #privacy target`);
  assert.ok(useSection, `${page.lang} use section has a stable #use target`);
  mustContainText(privacySection.html, 'Google Analytics', `${page.lang} privacy text names Analytics`);
  mustContainText(privacySection.html, 'Search Console', `${page.lang} privacy text names Search Console`);
  mustContainText(privacySection.html, 'Dónde Aprendo AWS', `${page.lang} privacy text names directory Analytics use`);
  const privacyText = normalizedText(privacySection.html);
  if (page.lang === 'en') {
    assert.match(privacyText, /aggregate page views?/i, 'English privacy text identifies aggregate directory page views');
    assert.match(privacyText, /aggregate.{0,60}(?:outbound|external)[- ]link clicks?|(?:outbound|external)[- ]link clicks?.{0,60}aggregate/i,
      'English privacy text identifies aggregate outbound-link clicks');
  } else {
    assert.match(privacyText, /vistas? de paginas? agregadas?|vistas? agregadas? de paginas?/i, 'Spanish privacy text identifies aggregate directory page views');
    assert.match(privacyText, /clics?.{0,60}(?:salida|enlaces externos).{0,60}agregad|clics?.{0,60}(?:salida|enlaces externos)/i,
      'Spanish privacy text identifies aggregate outbound-link clicks');
  }
  const skipLink = html.match(/<a class="skip-link" href="([^"]+)">([^<]*)<\/a>/i);
  assert.ok(skipLink, `${page.lang} privacy page has a skip link`);
  assert.equal(skipLink[1], '#privacy', `${page.lang} privacy skip link targets this page`);
  assert.equal(skipLink[2], page.skipLabel, `${page.lang} privacy skip link label`);
  assert.match(privacySection.html, /tabindex="-1"/, `${page.lang} privacy skip target can receive focus`);
  assert.ok(privacySection.start < useSection.start, `${page.lang} Privacy section comes before Use`);
  mustContain(html, '<header class="site-header">', `${page.lang} policy uses the shared header`);
  mustContain(html, '<footer class="site-footer">', `${page.lang} policy uses the shared footer`);

  const homeHtml = read(page.homePath === '/' ? 'index.html' : 'es/index.html');
  const homeSkipLink = homeHtml.match(/<a class="skip-link" href="([^"]+)">([^<]*)<\/a>/i);
  assert.equal(homeSkipLink?.[1], '#where-to-find-me', `${page.lang} home skips to the agenda`);
  const statsDetails = extractElement(homeHtml, 'details', 'class', 'content-stats-sources');
  assert.ok(statsDetails, `${page.lang} home retains the statistics disclosure`);
  mustContain(statsDetails.html, `href="${page.canonicalPath}"`, `${page.lang} statistics disclosure links to its privacy page`);
}

console.log('Static output checks passed for both content-statistics privacy routes.');

function checkArticleCatalogDiscoveryControls(locale, catalogHtml) {
  const queryInputs = [...catalogHtml.matchAll(/<input\b[^>]*>/gi)]
    .filter(([tag]) => /\bdata-catalog-query(?:\s|=|>|\/)/i.test(tag));
  assert.equal(queryInputs.length, 1, `${locale} catalog has one native article search input`);
  const query = queryInputs[0][0];
  assert.match(query, /\btype=["']search["']/i, `${locale} catalog search uses the native search input`);
  assert.match(query, /\bdisabled(?:\s|=|>|\/)/i, `${locale} catalog search waits for a valid catalog`);
  const queryId = query.match(/\bid=["']([^"']+)["']/i)?.[1];
  assert.ok(queryId, `${locale} catalog search has a label target`);
  const queryLabel = extractElement(catalogHtml, 'label', 'for', queryId);
  const searchLabelText = normalizedText(queryLabel?.html ?? '');
  assert.match(searchLabelText, locale === 'en' ? /title/ : /titul/, `${locale} catalog search label identifies titles`);
  assert.match(searchLabelText, locale === 'en' ? /source/ : /fuente/, `${locale} catalog search label identifies sources`);
  assert.equal(query.match(/\bvalue=["']([^"']*)["']/i)?.[1] ?? '', '', `${locale} catalog search is initially empty`);

  const sort = extractElement(catalogHtml, 'select', 'data-catalog-sort');
  assert.ok(sort, `${locale} catalog has a native sort select`);
  const sortId = sort.html.match(/\bid=["']([^"']+)["']/i)?.[1];
  assert.ok(sortId, `${locale} catalog sort has a label target`);
  const sortLabel = extractElement(catalogHtml, 'label', 'for', sortId);
  assert.ok(normalizedText(sortLabel?.html ?? ''), `${locale} catalog sort has a nonempty label`);
  assert.match(normalizedText(sortLabel.html), locale === 'en' ? /sort|order/ : /orden/,
    `${locale} catalog sort label is localized`);
  assert.match(sort.html.slice(0, sort.html.indexOf('>')), /\bdisabled(?:\s|=|$)/i,
    `${locale} catalog sort waits for a valid catalog`);
  const sortChoices = [...sort.html.matchAll(/<option\b[^>]*\bvalue=["']([^"']+)["'][^>]*>[\s\S]*?<\/option>/gi)];
  assert.deepEqual(sortChoices.map((choice) => choice[1]),
    ['date-desc', 'date-asc', 'title-asc', 'title-desc', 'source-asc', 'source-desc'],
    `${locale} catalog offers both directions for publication date, title, and source`);
  for (const choice of sortChoices) {
    assert.ok(normalizedText(choice[0]), `${locale} catalog sort choice ${choice[1]} has a visible name`);
  }
  assert.equal(new Set(sortChoices.map(([option]) => normalizedText(option))).size, 6,
    `${locale} catalog sort choices have distinct visible names`);
  const selected = sortChoices.filter(([option]) => /\bselected(?:\s|=|>)/i.test(option.slice(0, option.indexOf('>') + 1)));
  assert.ok(selected.length <= 1, `${locale} catalog has one initial sort selection`);
  if (selected.length) assert.equal(selected[0][1], 'date-desc', `${locale} catalog defaults to most recent publication`);
}

// The catalog is a daily snapshot consumer. Its shell and source links must
// remain useful before JavaScript or a compatible Articles snapshot is ready.
for (const locale of ['en', 'es']) {
  const catalogPath = locale === 'en' ? '/articles/' : '/es/articles/';
  const alternatePath = locale === 'en' ? '/es/articles/' : '/articles/';
  const homeHtml = read(locale === 'en' ? 'index.html' : 'es/index.html');
  const statistics = extractElement(homeHtml, 'section', 'id', 'content-stats');
  const articlesCard = extractElement(statistics?.html ?? '', 'article', 'data-stats-kind', 'articles');
  const writing = extractElement(homeHtml, 'section', 'id', 'work');
  mustContain(articlesCard?.html ?? '', `href="${catalogPath}"`, `${locale} Articles links to its complete catalog`);
  mustContain(writing?.html ?? '', `href="${catalogPath}"`, `${locale} writing area links to its complete catalog`);

  const html = read(`${catalogPath.slice(1)}index.html`);
  mustContain(html, `<html lang="${locale}">`, `${locale} catalog language`);
  mustContain(html, `<link rel="canonical" href="${new URL(catalogPath, siteUrl).href}">`, `${locale} catalog canonical`);
  for (const [language, path] of [['en', '/articles/'], ['es', '/es/articles/'], ['x-default', '/articles/']]) {
    mustContain(html, `<link rel="alternate" hreflang="${language}" href="${new URL(path, siteUrl).href}">`, `${locale} catalog ${language} alternate`);
  }
  const title = html.match(/<title>([^<]+)<\/title>/i)?.[1] ?? '';
  assert.match(title, locale === 'en' ? /articles/i : /art[ií]culos/i, `${locale} catalog page title`);
  assert.ok((html.match(/<meta name="description" content="([^"]*)">/i)?.[1] ?? '').trim(), `${locale} catalog description`);
  mustContain(html, `<a class="lang-toggle" href="${alternatePath}"`, `${locale} catalog language switch stays in the catalog`);
  mustContain(html, 'href="#article-catalog"', `${locale} catalog skip link`);
  const catalog = extractElement(html, null, 'id', 'article-catalog');
  assert.ok(catalog, `${locale} catalog has its own accessible region`);
  mustContain(catalog.html, 'tabindex="-1"', `${locale} catalog skip target can receive focus`);
  mustContain(catalog.html, 'data-catalog-source="/content-stats/v1/current.json"', `${locale} catalog consumes the same statistics snapshot`);
  mustContain(catalog.html, `data-catalog-locale="${locale}"`, `${locale} catalog interface locale`);
  assert.match(catalog.html, /<h1\b[^>]*>[\s\S]*?<\/h1>/i, `${locale} catalog has a primary heading`);

  for (const [attribute, values] of [['data-catalog-language', ['all', 'en', 'es']], ['data-catalog-size', ['10', '20', '50']]]) {
    const control = extractElement(catalog.html, 'select', attribute);
    assert.ok(control, `${locale} catalog ${attribute} is a native select`);
    const id = control.html.match(/\bid="([^"]+)"/i)?.[1];
    assert.ok(id, `${locale} catalog ${attribute} has a label target`);
    const label = extractElement(catalog.html, 'label', 'for', id);
    assert.ok(normalizedText(label?.html ?? ''), `${locale} catalog ${attribute} has a nonempty label`);
    assert.deepEqual([...control.html.matchAll(/<option\b[^>]*\bvalue="([^"]+)"/gi)].map((match) => match[1]), values,
      `${locale} catalog ${attribute} choices and initial choice`);
    const selected = [...control.html.matchAll(/<option\b[^>]*>/gi)]
      .filter((match) => /\bselected(?:\s|=|>)/i.test(match[0]));
    assert.ok(selected.length <= 1, `${locale} catalog ${attribute} has one initial selection`);
    if (selected.length === 1) {
      assert.equal(selected[0][0].match(/\bvalue="([^"]+)"/i)?.[1], values[0], `${locale} catalog ${attribute} defaults to ${values[0]}`);
    }
    assert.match(control.html.slice(0, control.html.indexOf('>')), /\bdisabled(?:\s|=|$)/i,
      `${locale} catalog ${attribute} waits for valid data`);
  }
  for (const attribute of ['data-catalog-previous', 'data-catalog-next']) {
    const button = extractElement(catalog.html, 'button', attribute);
    assert.ok(button, `${locale} catalog ${attribute} is a native button`);
    assert.match(button.html, /\btype="button"/, `${locale} catalog ${attribute} does not submit a form`);
    assert.match(button.html.slice(0, button.html.indexOf('>')), /\bdisabled(?:\s|=|$)/i, `${locale} catalog ${attribute} starts disabled`);
    assert.ok(normalizedText(button.html), `${locale} catalog ${attribute} has an accessible name`);
  }
  checkArticleCatalogDiscoveryControls(locale, catalog.html);
  for (const attribute of ['data-catalog-query', 'data-catalog-sort']) {
    mustNotContain(homeHtml, attribute, `${locale} homepage keeps catalog discovery controls on their own page`);
  }
  const range = extractElement(catalog.html, null, 'data-catalog-range');
  assert.ok(range, `${locale} catalog result summary exists`);
  mustContain(range.html, 'role="status"', `${locale} catalog announces its result range`);
  mustContain(range.html, 'aria-live="polite"', `${locale} catalog updates without moving focus`);
  const status = extractElement(catalog.html, null, 'data-catalog-status');
  assert.match(normalizedText(status?.html ?? ''), locale === 'en' ? /loading/ : /cargando/, `${locale} catalog initially explains loading`);
  const results = extractElement(catalog.html, null, 'data-catalog-results');
  assert.ok(results, `${locale} catalog result region exists`);
  assert.match(results.html.slice(0, results.html.indexOf('>')), /\bhidden(?:\s|=|$)/i, `${locale} catalog hides unconfirmed results`);
  const list = extractElement(results.html, 'ol', 'data-catalog-list');
  assert.ok(list, `${locale} catalog uses a semantic list for its rows`);
  assert.equal((list.html.match(/<li\b/gi) ?? []).length, 0, `${locale} build does not embed an independently curated catalog`);
  for (const attribute of ['data-catalog-empty', 'data-catalog-collected-date', 'data-catalog-coverage']) {
    assert.ok(extractElement(catalog.html, null, attribute), `${locale} catalog has ${attribute}`);
  }
  const fallback = extractElement(catalog.html, null, 'data-catalog-fallback');
  assert.ok(fallback, `${locale} catalog offers static publication links`);
  assert.ok(!results.html.includes('data-catalog-fallback'), `${locale} fallback links remain outside hidden results`);
  assert.doesNotMatch(fallback.html.slice(0, fallback.html.indexOf('>')), /\bhidden(?:\s|=|$)/i,
    `${locale} fallback links start visible`);
  for (const noScript of catalog.html.matchAll(/<noscript>[\s\S]*?<\/noscript>/gi)) {
    assert.ok(!noScript[0].includes('data-catalog-fallback'), `${locale} fallback links also work when JavaScript loads but the snapshot fails`);
  }
  for (const destination of [
    'https://caylent.com/insights?author=b5b5065ade8c42a6919ca40d1239b37c',
    'https://builder.aws.com/community/@guilleojeda',
    'https://newsletter.simpleaws.dev/',
    'https://blog.guilleojeda.com/',
    'https://dondeaprendoaws.com/',
    'https://awsforengineers.com/'
  ]) {
    mustContain(fallback.html, `href="${escapeHtml(destination)}"`, `${locale} catalog fallback links to ${destination}`);
  }
  assert.match(catalog.html, /<noscript>[\s\S]*?JavaScript[\s\S]*?<\/noscript>/i, `${locale} catalog explains its JavaScript requirement`);
  const description = normalizedText(catalog.html);
  assert.match(description, locale === 'en' ? /daily|once a day|every day/ : /diari[ao]|una vez al dia|cada dia/, `${locale} catalog explains its daily update`);
  assert.match(description, locale === 'en' ? /earliest|oldest/ : /mas antigua|primera fecha/, `${locale} catalog explains the known date of copies`);
  assert.match(description, locale === 'en' ? /known|recorded|documented/ : /conocida|registrada|documentada|respaldada/, `${locale} catalog does not claim the first historical publication`);
  for (const assetPath of [...html.matchAll(/(?:src|href)="(\/_astro\/[^"?#]+\.(?:js|css))"/gi)].map((match) => match[1])) {
    assert.ok(existsSync(join(dist, assetPath.slice(1))), `${locale} catalog asset is packaged: ${assetPath}`);
  }
  assert.match(html, /<script\b[^>]*src="\/_astro\/[^"?#]+\.js"/i, `${locale} catalog loads its local client bundle`);
}
console.log('Static output checks passed for both article catalog routes and homepage entry points.');

function checkVideos(lang, html) {
  const section = extractElement(html, 'section', 'id', 'videos');
  assert.ok(section, `${lang} homepage has a Videos section`);
  assert.equal(html.match(/\sid=["']videos["']/gi)?.length, 1);
  assert.ok(extractElement(html, 'section', 'id', 'talks').end <= section.start, 'Videos follows Talks');
  assert.match(section.html, /<h2\b[^>]*>\s*Videos\s*<\/h2>/i);
  assert.doesNotMatch(section.html, /<(?:iframe|video|img|form|script|input|embed|object)\b/i);
  const links = source => [...source.matchAll(/<a\b[^>]*\shref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map(([, href, label]) => ({ href: href.replaceAll('&amp;', '&'), label: normalizedText(label) }));
  const target = lang === 'en' ? '/#videos' : '/es/#videos';
  for (const nav of [extractElement(html, 'nav', 'class', 'desktop-nav'), extractElement(html, 'details', 'class', 'mobile-nav')]) {
    assert.deepEqual(links(nav.html).filter(link => link.href === target), [{ href: target, label: 'videos' }]);
  }
  const catalog = videoCatalog;
  const destinations = catalog.map(video => video.href);
  assert.deepEqual(links(section.html).map(link => link.href), destinations, `${lang} editorial video order`);
  const disclosures = [...section.html.matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details>/gi)];
  assert.equal(disclosures.length, destinations.length > 3 ? 1 : 0);
  if (disclosures.length) {
    const [all, attributes, body] = disclosures[0];
    assert.doesNotMatch(attributes, /\bopen\b/i);
    const summary = body.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
    assert.ok(summary && normalizedText(summary[1]), 'native video disclosure has a label');
    assert.equal(links(summary[1]).length, 0);
    assert.deepEqual(links(section.html.replace(all, '')).map(link => link.href), destinations.slice(0, 3));
    assert.deepEqual(links(body).map(link => link.href), destinations.slice(3));
  }
  const entries = [...section.html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => match[1]);
  assert.equal(entries.length, destinations.length, 'one list item per video');
  const otherActions = new Set(links(html.replace(section.html, '')).map(link => link.href));
  for (const [index, video] of catalog.entries()) {
    if (video.publication !== true) continue;
    const entry = entries[index];
    const [action] = links(entry);
    assert.ok(action?.href === video.href && action.label.includes(normalizedPlainText(video.title)),
      `${lang} independent video title links to its own destination`);
    const context = normalizedText(entry.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ''));
    assert.ok(context, `${lang} independent video context`);
    if (video.context) assert.ok(context.includes(normalizedPlainText(video.context[lang])));
    assert.ok(!otherActions.has(video.href), `${lang} independent publication is not a speaking action`);
  }
  const archive = extractElement(html, 'details', 'class', 'talk-archive');
  const rows = [...archive.html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(match => match[1]);
  for (const { talkId, href, archiveHref, scope } of linkedVideos) {
    const talk = talks.find(row => row.id === talkId);
    const title = normalizedPlainText(talk.title[lang]);
    const index = destinations.indexOf(href);
    const entry = entries[index];
    assert.ok(entry, `${lang} includes ${href}`);
    const [action] = links(entry);
    assert.ok(action?.href === href && action.label.includes(normalizedPlainText(catalog[index].title ?? talk.title.en)), `${lang} video title links to ${href}`);
    const context = normalizedText(entry.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ''));
    assert.ok(context, `${lang} explains the activity for ${talkId}`);
    if (catalog[index].context) assert.ok(context.includes(normalizedPlainText(catalog[index].context[lang])), talkId);
    if (scope === 'full-event') assert.match(context, lang === 'es' ? /complet[oa]|enter[oa]/ : /full|entire|complete/);
    if (talkId === 'aws-ai-meetup-2-host') assert.match(context, lang === 'es' ? /anfitrion|conduje/ : /host/);
    if (talkId === 'cordoba-agent-economics-2026') {
      assert.match(context, /panel/);
      assert.match(context, lang === 'es' ? /charla|presente|hable/ : /talk|presented|spoke/);
    }
    const row = rows.find(row => normalizedText(row.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1] ?? '') === title &&
      normalizedText(row).includes(normalizedPlainText(talk.event[lang])));
    assert.ok(row, `${lang} retains the archive entry for ${talkId}`);
    assert.deepEqual(links(row).map(link => link.href), [archiveHref], talkId);
    assert.ok(links(row)[0].label.includes(normalizedPlainText(talk.cta[lang])), talkId);
  }
}
