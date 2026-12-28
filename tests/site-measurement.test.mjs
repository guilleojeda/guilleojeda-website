import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/scripts/site-measurement.js', import.meta.url), 'utf8');

class FakeElement {
  constructor({ tagName = 'div', attrs = {}, text = '', hidden = false } = {}) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.textContent = text;
    this.hidden = hidden;
    this.listeners = new Map();
    this.focused = false;
    this.async = false;
    this.src = '';
    this.href = attrs.href ?? '';
  }

  getAttribute(name) {
    return this.attrs[name] ?? null;
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  dispatch(type, event = {}) {
    this.listeners.get(type)?.({ target: this, ...event });
  }

  focus() {
    this.focused = true;
  }

  closest(selector) {
    return selector === 'a[href]' && this.tagName === 'A' && this.href ? this : null;
  }
}

function createHarness({ hostname = 'guilleojeda.com', locale = 'en', consent = null, href = 'https://guilleojeda.com/?utm_source=codex-acceptance&utm_campaign=fixture-40b7a6bf&email=private@example.invalid#fragment', referrer = 'https://referrer.example/path?email=private@example.invalid', cookie = '' } = {}) {
  const elements = {
    meta: new FakeElement({ tagName: 'meta', attrs: { content: 'G-FIXTURE12345' } }),
    consent: new FakeElement({ hidden: true }),
    accept: new FakeElement(),
    reject: new FakeElement(),
    manage: new FakeElement(),
    status: new FakeElement()
  };
  const body = new FakeElement({ tagName: 'body' });
  const injectedScripts = [];
  const clickListeners = [];
  const auxClickListeners = [];
  const storageListeners = [];
  const stored = new Map(consent ? [['guilleojeda.measurement-consent', consent]] : []);
  const storageWrites = [];
  const events = [];
  const cookieWrites = [];
  const parsed = new URL(href);
  const documentRef = {
    referrer,
    baseURI: 'https://guilleojeda.com/',
    cookie,
    head: { appendChild: (element) => injectedScripts.push(element) },
    documentElement: { lang: locale },
    createElement: (tagName) => new FakeElement({ tagName }),
    querySelector: (selector) => ({
      'meta[name="site-measurement-id"]': elements.meta,
      '[data-measurement-consent]': elements.consent,
      '[data-measurement-accept]': elements.accept,
      '[data-measurement-reject]': elements.reject,
      '[data-measurement-manage]': elements.manage,
      '[data-measurement-status]': elements.status
    }[selector] ?? null),
    addEventListener: (type, listener) => {
      if (type === 'click') clickListeners.push(listener);
      if (type === 'auxclick') auxClickListeners.push(listener);
    }
  };
  Object.defineProperty(documentRef, 'cookie', {
    get: () => cookie,
    set: (value) => cookieWrites.push(value)
  });
  const windowRef = {
    location: { hostname, pathname: parsed.pathname, search: parsed.search, origin: parsed.origin },
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        storageWrites.push([key, value]);
        stored.set(key, value);
      }
    },
    dataLayer: [],
    gtag: (...args) => events.push(args),
    addEventListener: (type, listener) => {
      if (type === 'storage') storageListeners.push(listener);
    }
  };
  const context = {
    window: windowRef,
    document: documentRef,
    URL,
    URLSearchParams,
    Element: FakeElement,
    console,
    Date
  };
  vm.runInNewContext(source.replace(/export\s+\{[\s\S]*?\};\s*$/u, ''), context, { filename: 'src/scripts/site-measurement.js' });
  return {
    elements,
    injectedScripts,
    clickListeners,
    auxClickListeners,
    events,
    cookieWrites,
    stored,
    storageWrites,
    storageListeners,
    dispatchStorage: (newValue, key = 'guilleojeda.measurement-consent') => storageListeners.forEach((listener) => listener({
      key,
      newValue
    })),
    window: windowRef,
    document: documentRef
  };
}

test('measurement stays quiet until explicit consent and sends one sanitized page view after acceptance', () => {
  const harness = createHarness();
  assert.equal(harness.injectedScripts.length, 0);
  assert.equal(harness.events.length, 0);
  assert.equal(harness.elements.consent.hidden, false);

  harness.elements.accept.dispatch('click');
  assert.equal(harness.injectedScripts.length, 1);
  assert.match(harness.injectedScripts[0].src, /googletagmanager\.com\/gtag\/js\?id=G-FIXTURE12345/);
  assert.deepEqual(harness.events.map(([name, ...args]) => [name, args[0]]), [
    ['js', harness.events[0][1]],
    ['config', 'G-FIXTURE12345'],
    ['event', 'page_view']
  ]);
  const pageView = harness.events[2][2];
  assert.equal(pageView.page_path, '/');
  assert.equal(pageView.page_location, 'https://guilleojeda.com/');
  assert.equal(pageView.page_referrer, 'https://referrer.example');
  assert.equal(pageView.content_language, 'en');
  assert.equal(pageView.campaign_source, 'codex-acceptance');
  assert.equal(pageView.campaign_name, 'fixture-40b7a6bf');
  assert.equal('email' in pageView, false);
  assert.equal('fragment' in pageView, false);
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], false);
});

for (const [path, locale] of [
  ['/taskonomics/', 'en'], ['/es/taskonomics/', 'es'],
  ['/terms/', 'en'], ['/es/terms/', 'es']
]) {
  test(`${path} requires consent and sends only the sanitized locale-aware page view`, () => {
    const harness = createHarness({
      locale,
      href: `https://guilleojeda.com${path}?utm_campaign=taskonomics-fixture&estimate=private#tools`
    });
    assert.equal(harness.injectedScripts.length, 0, `${path} must not load measurement before consent`);
    assert.equal(harness.events.length, 0, `${path} must not emit events before consent`);
    assert.equal(harness.elements.consent.hidden, false);

    harness.elements.accept.dispatch('click');
    const pageView = harness.events.find(([kind, name]) => kind === 'event' && name === 'page_view')?.[2];
    assert.ok(pageView);
    assert.equal(pageView.page_path, path);
    assert.equal(pageView.page_location, `https://guilleojeda.com${path}`);
    assert.equal(pageView.content_language, locale);
    assert.equal(pageView.campaign_name, 'taskonomics-fixture');
    assert.equal('estimate' in pageView, false);
    assert.equal('fragment' in pageView, false);
    assert.equal(harness.events.filter(([type]) => type === 'event').length, 1);
    const source = new FakeElement({ tagName: 'a', attrs: { href: 'https://caylent.com/taskonomics' } });
    harness.clickListeners[0]({ target: source });
    const clicks = harness.events.filter(([type, name]) => type === 'event' && name === 'click');
    assert.equal(clicks.length, 1);
    assert.equal(clicks[0][2].link_domain, 'caylent.com');
    assert.equal('link_url' in clicks[0][2], false);
    harness.elements.manage.dispatch('click');
    harness.elements.reject.dispatch('click');
    const afterRevoke = harness.events.length;
    harness.clickListeners[0]({ target: source });
    assert.equal(harness.events.length, afterRevoke);
  });
}

test('rejection and revocation prevent collection, clear only the site-prefixed cookies, and allow a later choice', () => {
  const harness = createHarness({ cookie: 'guilleojeda_ga=one; _ga=other' });
  harness.elements.reject.dispatch('click');
  assert.equal(harness.events.length, 0);
  assert.equal(harness.injectedScripts.length, 0);
  assert.equal(harness.stored.get('guilleojeda.measurement-consent'), 'denied');
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], true);
  assert.deepEqual(harness.cookieWrites, ['guilleojeda_ga=; Max-Age=0; Path=/; SameSite=Lax; Secure']);

  harness.elements.manage.dispatch('click');
  assert.equal(harness.elements.consent.hidden, false);
  assert.equal(harness.elements.accept.focused, true);
  harness.elements.accept.dispatch('click');
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], false);
  assert.equal(harness.injectedScripts.length, 1);
});

test('revoke synchronizes across tabs and re-acceptance does not duplicate the initial page view', () => {
  const harness = createHarness();
  harness.elements.accept.dispatch('click');
  const initialEventCount = harness.events.length;
  harness.elements.manage.dispatch('click');
  harness.elements.reject.dispatch('click');
  const outbound = new FakeElement({ tagName: 'a', attrs: { href: 'https://newsletter.simpleaws.dev/' } });
  harness.clickListeners[0]({ target: outbound });
  assert.equal(harness.events.length, initialEventCount);
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], true);

  harness.dispatchStorage('granted');
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], true, 'a stale storage grant cannot override the persisted denial');
  assert.equal(harness.events.length, initialEventCount);
  harness.elements.manage.dispatch('click');
  harness.elements.accept.dispatch('click');
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], false);
  assert.equal(harness.events.length, initialEventCount, 'explicit re-acceptance re-enables an existing tag without a duplicate page view');

  const newTab = createHarness();
  newTab.dispatchStorage('denied');
  assert.equal(newTab.injectedScripts.length, 0);
  assert.equal(newTab.window['ga-disable-G-FIXTURE12345'], true);
  newTab.stored.set('guilleojeda.measurement-consent', 'granted');
  newTab.dispatchStorage('granted');
  assert.equal(newTab.injectedScripts.length, 1);
  assert.equal(newTab.events.filter(([kind, name]) => kind === 'event' && name === 'page_view').length, 1);
});

test('queued stale grant cannot override a newer persisted denial or echo storage writes', () => {
  const harness = createHarness({ consent: 'denied' });
  const writesBefore = harness.storageWrites.length;
  harness.dispatchStorage('granted');
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], true);
  assert.equal(harness.injectedScripts.length, 0);
  assert.equal(harness.stored.get('guilleojeda.measurement-consent'), 'denied');
  assert.equal(harness.storageWrites.length, writesBefore);
  harness.dispatchStorage('denied');
  assert.equal(harness.storageWrites.length, writesBefore);
});

test('clear events and a pending persisted denial stop a click before its storage event arrives', () => {
  const harness = createHarness({ consent: 'granted' });
  const initialEventCount = harness.events.length;
  harness.stored.delete('guilleojeda.measurement-consent');
  harness.dispatchStorage(null, null);
  assert.equal(harness.window['ga-disable-G-FIXTURE12345'], true);
  assert.equal(harness.elements.consent.hidden, false);
  assert.equal(harness.events.length, initialEventCount);

  const second = createHarness({ consent: 'granted' });
  const secondInitial = second.events.length;
  second.stored.set('guilleojeda.measurement-consent', 'denied');
  second.clickListeners[0]({ target: new FakeElement({ tagName: 'a', attrs: { href: 'https://newsletter.simpleaws.dev/' } }) });
  assert.equal(second.window['ga-disable-G-FIXTURE12345'], true);
  assert.equal(second.events.length, secondInitial);
});

test('preview and private/auth paths do not show consent or load the tag', () => {
  for (const options of [
    { hostname: 'localhost' },
    { hostname: 'guilleojeda.com', href: 'https://guilleojeda.com/login/?code=private' },
    { hostname: 'guilleojeda.com', href: 'https://guilleojeda.com/dashboard/' },
    { hostname: 'guilleojeda.com', href: 'https://guilleojeda.com/reset-like-unexpected-id' },
    { hostname: 'guilleojeda.com', href: 'https://guilleojeda.com/taskonomics/missing/' },
    { hostname: 'guilleojeda.com', href: 'https://guilleojeda.com/es/taskonomics/missing/' },
    { hostname: 'www.guilleojeda.com', href: 'https://www.guilleojeda.com/taskonomics/' }
  ]) {
    const harness = createHarness(options);
    assert.equal(harness.injectedScripts.length, 0);
    assert.equal(harness.elements.consent.hidden, true);
  }
});

test('external activation records one safe outbound host and excludes same-site, auth, and sensitive destinations', () => {
  const harness = createHarness({ consent: 'granted' });
  const listener = harness.clickListeners[0];
  assert.ok(listener);
  const external = new FakeElement({ tagName: 'a', attrs: { href: 'https://newsletter.simpleaws.dev/p/guide?email=private@example.invalid' } });
  listener({ target: external });
  const outbound = harness.events.find(([kind, name]) => kind === 'event' && name === 'click');
  assert.equal(outbound[2].link_domain, 'newsletter.simpleaws.dev');
  assert.equal(outbound[2].outbound, true);
  assert.equal('link_url' in outbound[2], false);

  const before = harness.events.length;
  for (const href of [
    'https://guilleojeda.com/es/',
    'https://www.guilleojeda.com/about/',
    'https://auth.example.com/oauth/callback?code=secret'
  ]) listener({ target: new FakeElement({ tagName: 'a', attrs: { href } }) });
  assert.equal(harness.events.length, before);
});

test('primary pointer/keyboard clicks and middle auxclick each record once while right auxclick is ignored', () => {
  const harness = createHarness({ consent: 'granted' });
  const target = new FakeElement({ tagName: 'a', attrs: { href: 'https://newsletter.simpleaws.dev/' } });
  const initialEventCount = harness.events.length;
  harness.clickListeners[0]({ target, detail: 1 });
  harness.clickListeners[0]({ target, detail: 0 });
  harness.auxClickListeners[0]({ target, button: 1 });
  assert.equal(harness.events.length, initialEventCount + 3);
  harness.auxClickListeners[0]({ target, button: 2 });
  assert.equal(harness.events.length, initialEventCount + 3);
  assert.equal(harness.events.filter(([kind, name]) => kind === 'event' && name === 'click').length, 3);
});
