// Migration expectations from the existing public destinations and confirmed roles.
// These rows identify the original set, not the order of future editorial additions.
export const linkedVideos = [
  ['QKM876A_AM4', 'unit-economics-ai-agents', 'attributable', 'en'],
  ['9oiFdAnsl8c', 'valkey-cache', 'attributable', 'es'],
  ['QLt6OAZhNxw', 'cordoba-agent-economics-2026', 'full-event', 'es'],
  ['oq3LS3wnrGg', 'aws-ai-meetup-2-host', 'full-event', 'es'],
  ['3H-PjNG3ylA', 'uruguay-dynamodb', 'full-event', 'es'],
  ['7Xk0MKt69Is', 'cordoba-dynamodb', 'full-event', 'es'],
  ['o1HWddG-em0', 'cordoba-low-cost', 'full-event', 'es'],
  ['an5EbdPG-YA', 'werner-reinvent-2025-keynote-recap', 'attributable', 'en'],
  ['XuiX-IprZ-8', 'summit-nyc-keynote-recap-2026', 'attributable', 'en'],
  ['5ZGrPaSenM0', 'summit-nyc-keynote-recap', 'attributable', 'en'],
  ['0TJ56Mt_Ke0', 'reinvent-know-before-you-go', 'attributable', 'en'],
  ['efSF03l8op4', 'valkey-recommendations', 'attributable', 'es'],
  ['vmIBPjb2qkw', 'clown-architect', 'attributable', 'es'],
  ['AFwKxNBgbV0', 'maxcloud-getting-started', 'attributable', 'es'],
  ['GHyfzgjAM7g', 'carameltalks-getting-started', 'attributable', 'es'],
  ['UqvVg1X4WIg', 'practitioner-databases', 'attributable', 'es'],
  ['s6EYDRgfbDE', 'practitioner-serverless', 'attributable', 'es'],
  ['wAHq25Llhr8', 'practitioner-billing', 'attributable', 'es'],
  ['156Qovhl9tk', 'practitioner-kickoff', 'attributable', 'es'],
  ['IvoBEq1prWk', 'aws-sbg-utn-agent', 'attributable', 'es']
].map(([videoId, talkId, scope, language]) => {
  const cordoba = videoId === 'QLt6OAZhNxw';
  const href = cordoba ? 'https://www.youtube.com/live/QLt6OAZhNxw?t=5325s'
    : 'https://www.youtube.com/watch?v=' + videoId;
  const archiveHref = {
    QKM876A_AM4: 'https://www.andmore.dev/talks/aws-summit-la-2026',
    '9oiFdAnsl8c': 'https://nerdearla.com/nerdflix/9oiFdAnsl8c/'
  }[videoId] ?? href;
  const deliveryIds = (cordoba ? ['talk', 'certification-panel'] : ['main']).map(id => talkId + '/' + id);
  return { videoId, talkId, href, archiveHref, deliveryIds, scope, language };
});
