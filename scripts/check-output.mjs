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

function pageLinks(source) {
  return [...source.matchAll(/<a\b[^>]*\shref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map(([, href, label]) => ({ href: href.replaceAll('&amp;', '&'), label: normalizedText(label) }));
}

function checkCreatorLinks(html, context) {
  const group = extractElement(html, 'div', 'class', 'creator-links');
  assert.ok(group, `${context} has creator profiles`);
  mustContainText(normalizedText(group.html), '@soyguilleojeda', `${context} creator handle`);
  assert.deepEqual(pageLinks(group.html).map(({ href, label }) => [href, label.replace(/ ↗$/, '')]), [
    ['https://www.youtube.com/@soyguilleojeda', 'youtube'],
    ['https://www.instagram.com/soyguilleojeda/', 'instagram'],
    ['https://www.tiktok.com/@soyguilleojeda', 'tiktok']
  ], `${context} profile destinations and labels`);
  for (const [link] of group.html.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/gi)) {
    const name = normalizedText(link).replace(/ ↗$/, '');
    const icon = extractElement(link, 'svg', 'class', `bi bi-${name}`);
    assert.ok(icon, `${context} shows the ${name} icon`);
    mustContain(icon.html, 'aria-hidden="true"', `${context} uses the visible ${name} label for accessibility`);
  }
  return group;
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
  checkCreatorLinks(extractElement(agenda.html, 'header', 'class', 'appearances-heading').html, `${locale} agenda`);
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
    ? [['Subscribe to Simple AWS', 'https://newsletter.simpleaws.dev/subscribe?utm_source=guilleojeda&utm_medium=referral&utm_campaign=evergreen&utm_content=home_en_subscribe'], ['Read the newsletter', 'https://newsletter.simpleaws.dev/?utm_source=guilleojeda&utm_medium=referral&utm_campaign=evergreen&utm_content=home_en_read']]
    : [['Suscribite a Simple AWS', 'https://newsletter.simpleaws.dev/subscribe?utm_source=guilleojeda&utm_medium=referral&utm_campaign=evergreen&utm_content=home_es_subscribe'], ['Leé el newsletter', 'https://newsletter.simpleaws.dev/?utm_source=guilleojeda&utm_medium=referral&utm_campaign=evergreen&utm_content=home_es_read']];
  for (const [index, [label, href]] of expected.entries()) {
    const link = links[index];
    const actualHref = (link[1].match(/\bhref=["']([^"']+)["']/i)?.[1] ?? '').replace(/&amp;/g, '&');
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
  const footer = extractElement(html, 'footer', 'class', 'site-footer')?.html ?? '';
  checkCreatorLinks(footer, `${page.lang} footer`);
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
  ['en', 'terms/index.html'], ['es', 'es/terms/index.html'],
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

assert.equal(existsSync(join(dist, '_content-stats/inputs.json')), false, 'the build must not emit retired protected collector inputs');
assert.equal(existsSync(join(root, 'public/_content-stats/inputs.json')), false, 'protected collector inputs are no longer maintained in the site source');
assert.equal(publicArtifacts.some(({ path }) => path.startsWith('_content-stats/')), false, 'the public artifact must not contain protected collector inputs');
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
  const statsPrivacy = homeHtml.match(/<a\b[^>]*\bclass=["']content-stats-privacy["'][^>]*\bhref=["']([^"']+)["']/i);
  assert.equal(statsPrivacy?.[1], page.canonicalPath, `${page.lang} home keeps its privacy link outside the report detail`);
}

console.log('Static output checks passed for both content-statistics privacy routes.');

function checkContentStatsShell(page, html) {
  const locale = page.lang;
  const homePath = locale === 'en' ? '/' : '/es/';
  const statsMatch = html.match(/<section\b[^>]*\bid=["']content-stats["'][^>]*>/i);
  assert.ok(statsMatch, `${locale} statistics section is present`);
  const sectionStart = statsMatch.index;
  const talksStart = html.indexOf('id="talks"');
  const workStart = html.indexOf('id="work"');
  assert.ok(sectionStart > workStart && sectionStart < talksStart,
    `${locale} statistics section stays between work and talks`);
  const stats = extractElement(html, 'section', 'id', 'content-stats');
  assert.ok(stats, `${locale} statistics section can be extracted`);
  const statsHtml = stats.html;

  mustContain(statsHtml, 'data-stats-source="/content-stats/v1/current.json"', `${locale} statistics source URL`);
  mustContain(statsHtml, `data-stats-locale="${locale}"`, `${locale} statistics locale`);
  const title = extractElement(statsHtml, 'h2', 'id', 'content-stats-title');
  assert.ok(title, `${locale} statistics heading exists`);
  assert.equal(normalizedText(title.html), locale === 'en' ? 'statistics' : 'estadisticas',
    `${locale} statistics heading is localized`);

  const reach = extractElement(statsHtml, null, 'data-content-reach');
  assert.ok(reach, `${locale} recorded reach region exists`);
  assert.match(reach.html.match(/^<[^>]*>/)?.[0] ?? '', /\sdata-stats-interactive\s+hidden(?:\s|=|>)/i,
    `${locale} reach stays hidden until the client initializes`);
  const reachText = normalizedText(reach.html);
  assert.match(reachText, locale === 'en' ? /recorded views and attendance/ : /vistas y asistencias registradas/,
    `${locale} recorded reach has direct copy`);
  const period = extractElement(statsHtml, 'select', 'data-reach-period');
  assert.ok(period, `${locale} has one period selector`);
  assert.equal([...statsHtml.matchAll(/<select\b/gi)].length, 1, `${locale} has no duplicate statistics selectors`);
  const periodOptions = [...period.html.matchAll(/<option\b[^>]*\bvalue=["']([^"']+)["'][^>]*>/gi)]
    .map(([, value]) => value);
  assert.deepEqual(periodOptions, ['total', '7d', '30d', '90d', '12m', 'ytd'], `${locale} period options stay ordered`);
  const selected = periodOptions.findIndex((value) => {
    const tag = period.html.match(new RegExp(`<option\\b[^>]*\\bvalue=["']${value}["'][^>]*>`, 'i'))?.[0] ?? '';
    return /\sselected(?:\s|=|>)/i.test(tag);
  });
  assert.equal(selected, 0, `${locale} period starts at all time`);
  const periodLabel = statsHtml.match(/<label\b[^>]*\bfor=["']content-stats-reach-period["'][^>]*>([\s\S]*?)<\/label>/i)?.[1] ?? '';
  assert.match(normalizedText(periodLabel), locale === 'en' ? /period/ : /periodo/, `${locale} period label is localized`);

  const status = extractElement(reach.html, null, 'data-reach-status');
  assert.ok(status, `${locale} recorded reach has a status region`);
  assert.match(status.html, /role=["']status["']|aria-live=["']polite["']/i,
    `${locale} recorded reach status is announced`);
  for (const hook of ['data-reach-value', 'data-reach-unit', 'data-reach-bar']) {
    assert.ok(reach.html.includes(hook), `${locale} recorded reach has ${hook}`);
  }
  const shareHooks = [...reach.html.matchAll(/\bdata-reach-share=["']([^"']+)["']/gi)].map(([, value]) => value);
  assert.deepEqual(shareHooks, ['es', 'en', 'unassigned'], `${locale} share hooks stay ordered`);
  const segmentHooks = [...reach.html.matchAll(/\bdata-reach-segment=["']([^"']+)["']/gi)].map(([, value]) => value);
  assert.deepEqual(segmentHooks, ['es', 'en', 'unassigned'], `${locale} bar segments stay ordered`);

  const overview = extractElement(statsHtml, null, 'data-stats-overview');
  assert.ok(overview, `${locale} compact trajectory overview exists`);
  assert.equal([...statsHtml.matchAll(/\bdata-stats-overview(?:\s|=|>)/gi)].length, 1,
    `${locale} statistics have one trajectory overview`);
  const overviewKinds = [...overview.html.matchAll(/\bdata-stats-overview-value=["']([^"']+)["']/gi)]
    .map(([, value]) => value);
  assert.deepEqual(overviewKinds, ['articles', 'talks', 'videos', 'books', 'newsletter'],
    `${locale} overview exposes the five fixed indicators`);
  for (const kind of overviewKinds) {
    const value = extractElement(overview.html, null, 'data-stats-overview-value', kind);
    assert.ok(value, `${locale} overview exposes ${kind}`);
    assert.doesNotMatch(normalizedText(value.html), /\d/, `${locale} ${kind} is not hardcoded`);
  }
  const overviewText = normalizedText(overview.html);
  for (const pattern of locale === 'en'
    ? [/\barticles?\b/, /talks?.{0,30}sessions?/, /videos?/, /\bbooks?\b/, /simple aws.{0,30}subscribers?/]
    : [/\barticulos?\b/, /charlas?.{0,40}sesiones?/, /videos?/, /\blibros?\b/, /suscriptores?.{0,30}simple aws/]) {
    assert.match(overviewText, pattern, `${locale} overview label is present`);
  }
  assert.doesNotMatch(overviewText, /all content languages|todos? los idiomas de contenido/,
    `${locale} overview omits the redundant scope label`);

  const report = extractElement(statsHtml, 'details', 'data-stats-report');
  assert.ok(report, `${locale} statistics have one native detail`);
  assert.equal([...statsHtml.matchAll(/<details\b/gi)].length, 1, `${locale} statistics have one native detail`);
  assert.doesNotMatch(report.html.match(/^<details\b[^>]*>/i)?.[0] ?? '', /\sopen(?:\s|=|$)/i,
    `${locale} detail starts closed`);
  const summary = report.html.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? '';
  assert.equal(normalizedText(summary), locale === 'en' ? 'more statistics' : 'mas estadisticas',
    `${locale} detail summary is localized`);
  const blocks = ['reach', 'sources', 'activity', 'orders', 'catalog', 'videos'];
  for (const kind of blocks) {
    const block = extractElement(statsHtml, null, 'data-stats-block', kind);
    assert.ok(block, `${locale} ${kind} block exists`);
    const table = extractElement(block.html, 'table', 'data-stats-table', kind);
    assert.ok(table, `${locale} ${kind} table exists`);
    const headers = [...table.html.matchAll(/<th\b[^>]*\bscope=["']col["'][^>]*>([\s\S]*?)<\/th>/gi)]
      .map(([, value]) => normalizedText(value));
    if (kind === 'orders') {
      assert.deepEqual(headers, locale === 'en' ? ['product', 'metric', 'total'] : ['producto', 'metrica', 'total'],
        `${locale} ${kind} table uses localized product columns`);
    } else {
      assert.equal(headers.length, 4, `${locale} ${kind} table has four column headers`);
      assert.deepEqual(headers.slice(1), locale === 'en' ? ['spanish', 'english', 'total'] : ['espanol', 'ingles', 'total'],
        `${locale} ${kind} table uses bilingual columns`);
    }
    const tbody = table.html.match(/<tbody\b[^>]*>[\s\S]*?<\/tbody>/i)?.[0] ?? '';
    assert.ok(tbody, `${locale} ${kind} table includes a tbody`);
    assert.equal([...tbody.matchAll(/<tr\b/gi)].length, 0, `${locale} ${kind} tbody is static and empty`);
    if (kind !== 'reach' && kind !== 'orders') assert.ok(block.html.includes('data-stats-date'), `${locale} ${kind} keeps a date hook`);
  }
  const reachHeaders = normalizedText(extractElement(statsHtml, 'table', 'data-stats-table', 'reach')?.html ?? '')
    .match(/formato|format/);
  assert.ok(reachHeaders, `${locale} reach table names its format column`);

  const catalogLink = extractElement(statsHtml, 'a', 'class', 'content-stats-catalog-link');
  assert.ok(catalogLink, `${locale} statistics keep the local catalog link`);
  assert.match(catalogLink.html, new RegExp(`href=["']${homePath}articles/["']`), `${locale} catalog link stays local`);
  const privacyLink = statsHtml.match(/<a\b[^>]*class=["']content-stats-privacy["'][^>]*href=["']([^"']+)["']/i)?.[1];
  assert.equal(privacyLink, `${homePath}content-statistics/privacy/`, `${locale} privacy link stays local`);
  const noScript = [...statsHtml.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)];
  assert.equal(noScript.length, 1, `${locale} statistics have one no-JavaScript notice`);
  assert.match(normalizedText(noScript[0][1]), locale === 'en'
    ? /enable javascript/ : /activa javascript/, `${locale} no-JavaScript notice is localized`);

  for (const forbidden of [
    'recorded reach', 'partial coverage', 'cobertura parcial', 'unique people', 'personas únicas',
    'SpainClouds', 'email opens', 'aperturas de emails', 'emails sent', 'emails enviados',
    'directory traffic', 'tráfico del directorio', 'external link clicks', 'clics en enlaces externos',
    'Search clicks', 'clics de búsqueda', 'Beehiiv', 'Google Search Console'
  ]) {
    mustNotContain(statsHtml, forbidden, `${locale} retired operational metric ${forbidden}`);
  }
}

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
  const writing = extractElement(homeHtml, 'section', 'id', 'work');
  mustContain(statistics?.html ?? '', `href="${catalogPath}"`, `${locale} statistics links to its complete catalog`);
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
  const target = lang === 'en' ? '/#videos' : '/es/#videos';
  for (const nav of [extractElement(html, 'nav', 'class', 'desktop-nav'), extractElement(html, 'details', 'class', 'mobile-nav')]) {
    assert.deepEqual(pageLinks(nav.html).filter(link => link.href === target), [{ href: target, label: 'videos' }]);
  }
  const catalog = videoCatalog;
  const destinations = catalog.map(video => video.href);
  const profiles = checkCreatorLinks(section.html, `${lang} Videos`);
  assert.ok(profiles.end <= section.html.indexOf('<ul'), `${lang} profiles precede the video list`);
  const recordings = section.html.replace(profiles.html, '');
  assert.deepEqual(pageLinks(recordings).map(link => link.href), destinations, `${lang} editorial video order`);
  const disclosures = [...section.html.matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details>/gi)];
  assert.equal(disclosures.length, destinations.length > 3 ? 1 : 0);
  if (disclosures.length) {
    const [all, attributes, body] = disclosures[0];
    assert.doesNotMatch(attributes, /\bopen\b/i);
    const summary = body.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i);
    assert.ok(summary && normalizedText(summary[1]), 'native video disclosure has a label');
    assert.equal(pageLinks(summary[1]).length, 0);
    assert.deepEqual(pageLinks(recordings.replace(all, '')).map(link => link.href), destinations.slice(0, 3));
    assert.deepEqual(pageLinks(body).map(link => link.href), destinations.slice(3));
  }
  const entries = [...section.html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => match[1]);
  assert.equal(entries.length, destinations.length, 'one list item per video');
  const otherActions = new Set(pageLinks(html.replace(section.html, '')).map(link => link.href));
  for (const [index, video] of catalog.entries()) {
    if (video.publication !== true) continue;
    const entry = entries[index];
    const [action] = pageLinks(entry);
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
    const [action] = pageLinks(entry);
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
    assert.deepEqual(pageLinks(row).map(link => link.href), [archiveHref], talkId);
    assert.ok(pageLinks(row)[0].label.includes(normalizedPlainText(talk.cta[lang])), talkId);
  }
}
