import reach from '../../infra/audience-reach-selector.cjs';

// Editorial links are deliberately narrower than the forms accepted for counter lookup.
const youtube = /^https:\/\/www\.youtube\.com\/(?:watch\?v=([\w-]+)(?:&t=\d+s)?|live\/([\w-]+)(?:\?t=\d+s)?)$/;

function contextFor(video, talk, label) {
  if (video.context !== undefined) {
    const context = video.context;
    if (!['en', 'es'].every(lang => typeof context?.[lang] === 'string' && context[lang].trim())) {
      throw new Error(`${label} needs context in both languages`);
    }
    return context;
  }
  if (video.publication) return { en: 'YouTube video', es: 'Video de YouTube' };
  if (video.fullEvent || video.deliveryIds.length > 1) {
    throw new Error(`${label} needs context explaining the participation`);
  }
  return {
    en: `${talk.event.en}, ${talk.format.en}`,
    es: `${talk.event.es}, ${talk.format.es}`
  };
}

export function resolveVideos(talks, videos) {
  if (!Array.isArray(videos)) throw new Error('Expected a list in videos.json');
  const deliveries = new Map();
  for (const talk of talks) {
    for (const occurrence of talk.occurrences) deliveries.set(`${talk.id}/${occurrence.id}`, talk);
  }

  /** @type {Map<string, {href: string, title: string, context: import('./types').LocalizedText,
   *   publication: boolean, deliveryIds: string[], talkIds: Set<string>, fullEvent: boolean, language: string}>} */
  const byId = new Map();
  for (const [index, video] of videos.entries()) {
    const label = `videos[${index}] (${video?.href})`;
    const match = typeof video?.href === 'string' && video.href.trim() === video.href && youtube.exec(video.href);
    if (!match) throw new Error(`${label} needs a canonical YouTube URL`);
    const id = reach.canonicalYouTubeVideoId(match[1] ?? match[2], label);
    if (byId.has(id)) throw new Error(`${label} repeats a YouTube ID`);
    const { href, deliveryIds, fullEvent = false, language = 'unassigned',
      attribution = 'attributable', evidence } = video;
    if (typeof fullEvent !== 'boolean' || !reach.RECORDING_LANGUAGES.has(language)) {
      throw new Error(`${label} has invalid event or language metadata`);
    }
    if (!['attributable', 'unverified'].includes(attribution) || (fullEvent && attribution === 'unverified')) {
      throw new Error(`${label} has invalid attribution metadata`);
    }
    if (evidence !== undefined && (typeof evidence !== 'string' || !evidence.trim() ||
        evidence.length > reach.MAX_EVIDENCE_LENGTH || /[\u0000-\u001f\u007f]/u.test(evidence))) {
      throw new Error(`${label} has invalid measurement evidence`);
    }
    if (Object.hasOwn(video, 'publication')) {
      if (video.publication !== true || Object.hasOwn(video, 'deliveryIds') || fullEvent ||
          !reach.validVideoTitle(video.title) || !Object.hasOwn(video, 'language')) {
        throw new Error(`${label} needs a standalone publication with title, language and no participations`);
      }
      byId.set(id, { href, title: video.title, context: contextFor(video, null, label),
        publication: true, deliveryIds: [], talkIds: new Set(), fullEvent, language, attribution, evidence });
      continue;
    }
    if (!Array.isArray(deliveryIds) || !deliveryIds.length || new Set(deliveryIds).size !== deliveryIds.length) {
      throw new Error(`${label} needs distinct participation IDs`);
    }
    const talkIds = new Set();
    for (const key of deliveryIds) {
      const talk = deliveries.get(key);
      if (!talk) throw new Error(`${label} references missing participation ${key}`);
      talkIds.add(talk.id);
    }
    const first = deliveries.get(deliveryIds[0]);
    const title = video.title ?? first.title.en;
    if (typeof title !== 'string' || !title.trim()) throw new Error(`${label} needs a title`);
    byId.set(id, { href, title, context: contextFor(video, first, label), publication: false,
      deliveryIds, talkIds, fullEvent, language, attribution, evidence });
  }

  for (const talk of talks) {
    if (talk.videoId === undefined && !talk.recording) continue;
    const video = byId.get(talk.videoId);
    if (!video?.talkIds.has(talk.id)) throw new Error(`${talk.id} cannot select video ${talk.videoId}`);
    if (talk.recording && (talk.recording.language !== video.language || video.language === 'unassigned')) {
      throw new Error(`${talk.id} needs matching confirmed speech language for ${talk.videoId}`);
    }
  }
  return byId;
}

export function audienceReachSelectionFromVideos(byId, knownTalkIds) {
  const recordings = [...byId.entries()].map(([videoId, video]) => ({
    videoId,
    talkIds: [...video.talkIds],
    deliveryIds: video.deliveryIds,
    language: video.language,
    scope: video.fullEvent ? 'full-event' : video.attribution,
    evidence: video.evidence ?? (video.attribution === 'unverified'
      ? 'Editorial YouTube entry; attribution is unverified.'
      : video.fullEvent ? 'Editorial YouTube entry; full-event scope applies.'
        : 'Editorial YouTube entry; attributable scope is the default.')
  }));
  try {
    return reach.validateAudienceReachSelection({ builderAuthority: 'private', recordings }, { knownTalkIds });
  } catch (error) {
    if (error?.name === 'AudienceReachSelectorError') {
      throw new Error(error.message.replace(/^Invalid audience reach selector: /, ''));
    }
    throw error;
  }
}

export function checkMeasuredVideos(byId, recordings) {
  for (const { videoId, talkIds, language, scope } of recordings) {
    const video = byId.get(videoId);
    if (!video || video.talkIds.size !== talkIds.length || talkIds.some(id => !video.talkIds.has(id))) {
      throw new Error(`Recording ${videoId} does not match the linked activities`);
    }
    if (video.language !== language || video.fullEvent !== (scope === 'full-event')) {
      throw new Error(`Recording ${videoId} disagrees with the video language or event scope`);
    }
  }
}
