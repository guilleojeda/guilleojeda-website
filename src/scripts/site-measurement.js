const CONSENT_STORAGE_KEY = 'guilleojeda.measurement-consent';
const PUBLIC_HOSTNAME = 'guilleojeda.com';
const PUBLIC_HOSTNAMES = new Set([PUBLIC_HOSTNAME, `www.${PUBLIC_HOSTNAME}`]);
const MEASURED_PATHS = new Set([
  '/',
  '/es/',
  '/articles/',
  '/es/articles/',
  '/taskonomics/',
  '/es/taskonomics/',
  '/terms/',
  '/es/terms/',
  '/content-statistics/privacy/',
  '/es/content-statistics/privacy/'
]);
const CONSENT_GRANTED = 'granted';
const CONSENT_DENIED = 'denied';
const CAMPAIGN_KEYS = [
  ['utm_source', 'campaign_source'],
  ['utm_medium', 'campaign_medium'],
  ['utm_campaign', 'campaign_name'],
  ['utm_content', 'campaign_content'],
  ['utm_term', 'campaign_term']
];
const CAMPAIGN_VALUE = /^[\p{L}\p{N}._~+%-]{1,100}$/u;
const MAX_PATH_LENGTH = 512;

function configuredMeasurementId() {
  const meta = document.querySelector('meta[name="site-measurement-id"]');
  const value = meta?.getAttribute('content')?.trim().toUpperCase() ?? '';
  return /^G-[A-Z0-9]{10,}$/.test(value) ? value : null;
}

function readConsentState() {
  try {
    const value = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    return {
      available: true,
      value: value === CONSENT_GRANTED || value === CONSENT_DENIED ? value : null
    };
  } catch {
    return { available: false, value: null };
  }
}

function readConsent() {
  return readConsentState().value;
}

function writeConsent(value) {
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, value);
  } catch {
    // Private browsing modes can deny storage. The current tab still honours the choice.
  }
}

function normalizedPath(pathname) {
  const value = typeof pathname === 'string' && pathname.startsWith('/') ? pathname : '/';
  return value.slice(0, MAX_PATH_LENGTH).replace(/[\u0000-\u001f\u007f]/g, '');
}

function safeCampaignValue(value) {
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  return CAMPAIGN_VALUE.test(candidate) ? candidate : null;
}

function campaignParameters(search) {
  const params = new URLSearchParams(search);
  const result = {};
  for (const [queryKey, eventKey] of CAMPAIGN_KEYS) {
    const value = safeCampaignValue(params.get(queryKey));
    if (value) result[eventKey] = value;
  }
  return result;
}

function originOnly(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null;
  } catch {
    return null;
  }
}

function isSensitivePath(pathname) {
  return /(?:^|\/)(?:api|auth|callback|dashboard|login|logout|oauth|reset|signin|signup)(?:\/|$)/i.test(pathname);
}

function isPublicSiteLocation(location) {
  if (!location || location.hostname !== PUBLIC_HOSTNAME) return false;
  const path = normalizedPath(location.pathname);
  return MEASURED_PATHS.has(path) && !isSensitivePath(path);
}

function pageContext(locale) {
  const location = window.location;
  const path = normalizedPath(location.pathname);
  const context = {
    page_hostname: PUBLIC_HOSTNAME,
    page_path: path,
    page_location: `https://${PUBLIC_HOSTNAME}${path}`,
    content_language: locale === 'es' ? 'es' : 'en'
  };
  const referrer = originOnly(document.referrer);
  context.page_referrer = referrer ?? '';
  return { context, campaigns: campaignParameters(location.search) };
}

function removeMeasurementCookies() {
  try {
    const names = document.cookie
      .split(';')
      .map((item) => item.trim().split('=')[0])
      .filter((name) => name.startsWith('guilleojeda'));
    for (const name of names) {
      document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax; Secure`;
    }
  } catch {
    // Cookie access can be unavailable; denying future events remains effective.
  }
}

function installTag({ measurementId, locale }) {
  if (window.__guilleojedaMeasurementLoaded) return;
  window.__guilleojedaMeasurementLoaded = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag() {
    window.dataLayer.push(arguments);
  };
  const tag = document.createElement('script');
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
  document.head.appendChild(tag);

  const { context, campaigns } = pageContext(locale);
  window.gtag('js', new Date());
  window.gtag('config', measurementId, {
    send_page_view: false,
    cookie_prefix: 'guilleojeda',
    cookie_domain: 'none',
    cookie_flags: 'SameSite=Lax;Secure',
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    ...campaigns,
    ...context
  });
  window.gtag('event', 'page_view', {
    ...context,
    ...campaigns
  });
}

function setupMeasurement() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!isPublicSiteLocation(window.location)) return;
  const measurementId = configuredMeasurementId();
  if (!measurementId) return;

  const locale = document.documentElement.lang === 'es' ? 'es' : 'en';
  const consent = document.querySelector('[data-measurement-consent]');
  const accept = document.querySelector('[data-measurement-accept]');
  const reject = document.querySelector('[data-measurement-reject]');
  const manage = document.querySelector('[data-measurement-manage]');
  const status = document.querySelector('[data-measurement-status]');
  if (!consent || !accept || !reject || !manage) return;

  let currentConsent = readConsent();
  if (currentConsent === CONSENT_DENIED) {
    window[`ga-disable-${measurementId}`] = true;
    window.__guilleojedaMeasurementDisabled = true;
  }
  const updateControls = (value) => {
    currentConsent = value;
    consent.hidden = value !== null;
    manage.hidden = value === null;
    if (status) {
      status.textContent = value === CONSENT_GRANTED
        ? (locale === 'en' ? 'Measurement is on.' : 'La medición está activa.')
        : (locale === 'en' ? 'Measurement is off.' : 'La medición está desactivada.');
      status.hidden = value === null;
    }
  };

  const applyConsent = (value, { persist = false } = {}) => {
    if (persist && value) writeConsent(value);
    if (value === CONSENT_GRANTED) {
      window[`ga-disable-${measurementId}`] = false;
      window.__guilleojedaMeasurementDisabled = false;
      updateControls(CONSENT_GRANTED);
      installTag({ measurementId, locale });
      return;
    }
    window[`ga-disable-${measurementId}`] = true;
    window.__guilleojedaMeasurementDisabled = true;
    removeMeasurementCookies();
    updateControls(value === CONSENT_DENIED ? CONSENT_DENIED : null);
  };
  const grant = () => applyConsent(CONSENT_GRANTED, { persist: true });
  const deny = () => applyConsent(CONSENT_DENIED, { persist: true });
  const manageChoice = () => {
    consent.hidden = false;
    accept.focus();
  };

  accept.addEventListener('click', grant);
  reject.addEventListener('click', deny);
  manage.addEventListener('click', manageChoice);
  window.addEventListener('storage', (event) => {
    if (event.key !== CONSENT_STORAGE_KEY && event.key !== null) return;
    const persisted = readConsentState();
    if (!persisted.available) return;
    applyConsent(persisted.value);
  });

  const trackOutbound = (event) => {
    const persisted = readConsentState();
    if (persisted.available && persisted.value !== currentConsent) {
      applyConsent(persisted.value);
    }
    if (currentConsent !== CONSENT_GRANTED || window.__guilleojedaMeasurementDisabled) return;
    const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!target) return;
    let destination;
    try {
      destination = new URL(target.href, document.baseURI);
    } catch {
      return;
    }
    if (!['http:', 'https:'].includes(destination.protocol)
      || (PUBLIC_HOSTNAMES.has(destination.hostname) && PUBLIC_HOSTNAMES.has(window.location.hostname))
      || isSensitivePath(destination.pathname)
      || /(?:^|[?&])(code|id_token|access_token|auth|state|token|nonce|code_verifier)=/i.test(destination.search)) return;
    const { context } = pageContext(locale);
    window.gtag?.('event', 'click', {
      ...context,
      link_domain: destination.hostname.toLowerCase(),
      outbound: true
    });
  };

  document.addEventListener('click', trackOutbound, true);
  document.addEventListener('auxclick', (event) => {
    if (event.button === 1) trackOutbound(event);
  }, true);

  updateControls(currentConsent);
  if (currentConsent === CONSENT_GRANTED) {
    installTag({ measurementId, locale });
  }
}

setupMeasurement();

export {
  campaignParameters,
  isPublicSiteLocation,
  normalizedPath,
  originOnly,
  safeCampaignValue
};
