// Migration expectations from the existing public destinations and confirmed roles.
// These rows identify the original set, not the order of future editorial additions.
export const linkedVideos = [
  ['QKM876A_AM4', 'unit-economics-ai-agents', 'attributable', 'en'],
  ['9oiFdAnsl8c', 'valkey-cache', 'attributable', 'es'],
  ['QLt6OAZhNxw', 'cordoba-agent-economics-2026', 'full-event', 'es'],
  ['oq3LS3wnrGg', 'aws-ai-meetup-2-host', 'full-event'],
  ['3H-PjNG3ylA', 'uruguay-dynamodb', 'full-event'],
  ['7Xk0MKt69Is', 'cordoba-dynamodb', 'full-event'],
  ['o1HWddG-em0', 'cordoba-low-cost', 'full-event'],
  ['an5EbdPG-YA', 'werner-reinvent-2025-keynote-recap', 'attributable', 'en'],
  ['XuiX-IprZ-8', 'summit-nyc-keynote-recap-2026'],
  ['5ZGrPaSenM0', 'summit-nyc-keynote-recap'],
  ['0TJ56Mt_Ke0', 'reinvent-know-before-you-go'],
  ['efSF03l8op4', 'valkey-recommendations'],
  ['vmIBPjb2qkw', 'clown-architect'],
  ['AFwKxNBgbV0', 'maxcloud-getting-started'],
  ['GHyfzgjAM7g', 'carameltalks-getting-started'],
  ['UqvVg1X4WIg', 'practitioner-databases'],
  ['s6EYDRgfbDE', 'practitioner-serverless'],
  ['wAHq25Llhr8', 'practitioner-billing', 'unverified'],
  ['156Qovhl9tk', 'practitioner-kickoff', 'unverified'],
  ['IvoBEq1prWk', 'aws-sbg-utn-agent', 'unverified']
].map(([videoId, talkId, scope = 'attributable', language = 'unassigned']) => {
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
