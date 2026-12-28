# Guille Ojeda’s website

A bilingual work showcase built with Astro. English is at `/`, Spanish at `/es/`. The generated site is hosted in private S3 behind CloudFront and published by GitHub Actions.

The production canonical origin is `https://guilleojeda.com`. The apex serves the site, while `https://www.guilleojeda.com` permanently redirects to the same apex path and preserves the raw query string. CloudFront's generated hostname remains usable for infrastructure checks and rollback.

## Local development

Use Node 24 LTS (see `.nvmrc`) and npm.

```sh
npm ci
SITE_URL=https://guilleojeda.com npm run dev
```

Open the local URL printed by Astro. `SITE_URL` controls page metadata; navigation between local pages uses relative links. For a production build, supply the actual public HTTPS origin without a path, query, or fragment.

```sh
SITE_URL=https://guilleojeda.com npm run verify
npx playwright install chromium webkit
SITE_URL=https://guilleojeda.com npm run test:e2e
SITE_URL=https://guilleojeda.com npm run preview
```

`verify` runs Astro checks, Node tests, Taskonomics domain and interface tests, a production build and static output checks. `test:e2e` starts its own preview on port 4371 against that build. Run it before starting a separate preview. CI installs Playwright's Linux dependencies as well and packages the tested build without rebuilding.

## Tools and Taskonomics

The homepage section `#tools` links to `/taskonomics/` or `/es/taskonomics/`. Astro owns the page, navigation, attribution and recovery link. The calculator in `src/taskonomics/` runs in the browser on those pages only. Open with `?mode=monthly` for the monthly view. Switching languages opens the example in the current view and asks before discarding work. The calculator never saves the estimate. Copy or download the PNG before leaving the page.

Use `npm run test:taskonomics` for the calculation and component suite. For a browser check start from the monthly example, add one million ordinary AgentCore Gateway operations per month, then halve model cost in the comparison. The included rates give USD 8,005.00 and USD 84.26 per accepted task. The comparison gives USD 7,905.00 and USD 83.21. Check the translated summary and downloaded image in both languages.

The initial example uses illustrative manual costs. AWS options use dated USD references for N. Virginia (us-east-1), checked November 16, 2026 in the source project. There is no price API or currency conversion. To refresh a rate, inspect the linked AWS pricing page for the exact region, tier and billing unit. Update the model entry in `bedrockPrices.ts` or the service module registered in `awsServiceEntries.ts`, its source and date, and the corresponding independent price examples. Check both languages and exported units. Keep unsupported prices explicit and preserve manual alternatives. The font files used for local PNG generation have their OFL notices in `public/taskonomics/fonts/`.

## Update content

Edit the small files in `src/content/`:

| File | Content |
| --- | --- |
| `profile.json` | Bio, role, recognition, section copy, speaker resources, community activities, course, primary links, and metadata |
| `projects.json` | Selected work and its destinations |
| `highlights.json` | The three homepage work recommendations and bilingual purpose copy; existing talks and projects are referenced by ID |
| `talks.json` | Talks, workshops, hosting, podcasts, training, video appearances, and optional video selections |
| `videos.json` | Ordered YouTube links for both homepages, linked to specific participations or published independently |
| `appearances.json` | Public participation dates, places, roles and links; speaking entries reference a talk occurrence |
| `books.json` | Authored books, descriptions, and per-book publication/status labels |
| `certifications.json` | Earned badge names, public Credly links, and local badge images |

Keep common identifiers, dates, and URLs in each record once. Put the two translations beside each other under `en` and `es`. The homepage highlights are ordered in `highlights.json`: the article’s localized editorial title, product detail and URL live with that selection, while the talk choice can reference an existing talk ID per interface locale and the project choice references its existing ID. The selected talk supplies the title and `videoId`. Its `recording.language` confirms the speech language independently of the occurrence language. Recommendation labels use the content language, independent of the visitor’s interface language. Publication titles can stay in their original language.

To add a talk or project, copy an existing record, give it a distinct ID, and update its facts, links, and both translations. Set a project’s `featured: true` to show it among the supporting project cards; other projects appear in the compact work archive. Projects already linked in the highlights are omitted from those two lists so each work appears once. Update page components only when the rendering structure itself changes.

Every record in `talks.json` appears in the complete archive, grouped by its numeric `year`. Set `featured: true` for a talk card; provide paired `event`, `format`, `title`, and `text`. A repeated talk at a different event is a separate record. For an archive action, set a bilingual `cta` and either the event-page `href` or a `videoId` from the catalog. An explicit event page takes precedence in the archive. Highlights and speaker resources open the selected video directly and require a matching, confirmed `recording.language`. A talk can still appear without a recording.

**Videos** follows Talks. Edit `videos.json` manually, with the first three items in the order you want visible. Check the recording and save its canonical `https://www.youtube.com/watch?v=ID` or `https://www.youtube.com/live/ID` link in `href`. Keep a verified start time as `&t=5325s` or `?t=5325s`, respectively. Strip sharing parameters. Update the existing entry for the same case-sensitive ID. Use one of the following forms.

- For a recording of existing activities, list each covered `talkId/occurrenceId` once in `deliveryIds`. Use a separate entry for another video of that participation.
- For a standalone publication, set `publication: true`, keep the original `title` and set `language` to `en`, `es` or `unassigned`. Omit `deliveryIds`. No talk, calendar entry or manual dashboard activity is needed. The site supplies a localized YouTube label unless you provide both `context.en` and `context.es`.

The original talk title and localized event and format are the defaults. Supply a distinct `title` for a different piece. Give `context.en` and `context.es` for a full event (`fullEvent: true`) or multiple participations. Identify Guille’s role. Set `language` to `en` or `es` only for confirmed speech; otherwise it is `unassigned`. Every catalog entry automatically generates a measurement selector. The collector queries YouTube only when its API key secret ARN is configured. `fullEvent: true` keeps event-wide views separate from personal reach. Attribution defaults to `attributable`; use `attribution: "unverified"` when the available evidence cannot establish Guille’s share. Existing evidence is kept on each migrated entry. New entries may omit `evidence`; the selector gets a short default rationale. Verify both homepages, prior destinations, forecast activities and refreshed statistics after publishing.

The generated recording catalog retains the existing limit of 100 videos. The build rejects a larger catalog without truncation.

Each standalone publication is selectable in the private forecast under `video:youtube:<videoId>`. Reserve that prefix for generated activities. Correct the title or start time in the existing row to keep assumptions, effort and observations. Before removing a video or replacing an ID, check the SQL catalog, the Git scenarios and the measurements for references. Preserve referenced keys and compatible readers during rollback. Resolve a pre-existing ID conflict before publishing. Never reassign measurements to a different video.

The **Talks / Charlas** section keeps its featured cards and closed archive, followed by visible availability and an event-focused LinkedIn invitation. Its initially closed **Speaker resources / Recursos para organizadores** disclosure is under that invitation. `profile.json` → `speakerResources` owns the localized bio, topics, offered presentation languages, labels, and photo download details. The photo link reuses `/images/guille-portrait.jpg`; its download name is `guille-ojeda.jpg`. The selected recording is identified there by `recording.talkId`; `src/content/index.ts` resolves the title and confirmed language from the talk and the URL from `videos.json`. Offered presentation languages are separate from recording speech and the title-language tags used for statistics.

Use `format` and the description to distinguish speaking, hosting, and video commentary. Hosting an event does not imply presenting its guest talks, and reacting to a keynote does not imply speaking at the conference. Label announced sessions as scheduled until delivery is confirmed. White papers belong in `projects.json`, with the author or co-author role stated explicitly. If an old publication URL redirects to a different edition, use a reliable link to the original edition or its author announcement.

**Where to find me / Dónde encontrarme** comes immediately after the introduction. Add confirmed public participation to `appearances.json`: reference `talkId` and `occurrenceId` for a presentation, or supply a bilingual event and role for attendance or organizing. Add a known date or confirmed start/end with IANA timezone, the public location and an optional public link. Keep titles and delivery status in `talks.json`. Original presentation titles retain their language; all interface copy stays direct and brief.

The shared resolver validates the inventory at build time. The browser shows the next five event groups and puts the rest in a native disclosure. Repeated sessions at the same event share a title and retain their own dates and locations. JavaScript removes each occurrence at its confirmed end, or at the next event-local midnight when its end is unknown; it never marks a talk delivered. Set `withdrawn: true` on an `appearances.json` row to remove it from upcoming; retain the row and date so the archive keeps the scheduled status. To restore an unexpired occurrence, set it to `false` or remove the field. Withdrawal does not mark a talk delivered or change counter inputs, which remain sourced from `talks.json`. Without a working agenda script, visitors get a short message and LinkedIn. The full speaking archive stays available independently, with dated status labels. Keep expired schedule facts for those labels. Do not add re:Invent parties, private invitations or preparation to the agenda.

Set `when.scope` to `event` when confirmed hours cover the event rather than your own segment; the live label then says “Event in progress.” Speaking entries default to `appearance`, and standalone attendance/organizing entries default to `event`. Confirmed intervals spanning local dates show the end date as well.

After confirming that a presentation took place, update its occurrence status and language, publish, refresh the affected counters and verify their public values. Calendar expiration alone is not confirmation of delivery. The archive count is grouped records; the talks metric counts eligible delivered occurrences.

Community leadership and organizing records are in `profile.json` → `about.activities`. Book `meta` labels distinguish published work from a book in progress. The historical course lives under `authorship.courseTitle`, `courseMeta`, and `courseText`; its unavailable status should remain accurate.

For a role change, update the paired copy in `profile.json`: `hero.intro` (opening bio), `about.intro`, `about.facts[0].value` (Now row), and `site.title`/`site.description` (metadata). `hero.roleContext` controls the organization/team label. These are editable prose, so update both languages together.

The portrait and other public assets live in the repository. The homepage shows the localized introduction, recognition, and actions before its constrained, proportional portrait. Keep the localized `site.portraitAlt` accurate and set the image’s intrinsic `width` and `height` attributes to match its actual dimensions; the current portrait is 800 × 800. Do not add uncertain release dates, availability claims, or live audience counts without confirming them.

The Simple AWS feature in `profile.json` keeps the publication home in `site.newsletter` and the provider's signup page in `site.newsletterSubscribe`. Its `work.newsletterKicker`, `newsletterText`, `newsletterSubscribeCta`, and `newsletterReadCta` fields provide the paired cadence and English content-language label, benefit description, and action labels. The site links to the provider for email entry and subscription handling; it does not collect or submit signup details itself.

### Content statistics

The public statistics block on both homepages answers how much content Guillermo produced and how much was consumed. It starts with one period selector, initially **All time** / **Total histórico**, a large total with its unit, a language distribution when its partition is supported and the total is nonzero, and a matrix with article views, video views, attendance, book copies sold, course enrollments and resource views for Spanish, English and Total. The interface language changes labels and formatting, not the content-language columns.

The **Overall figures** / **Trayectoria** block keeps cumulative published articles, delivered talks and sessions, videos and books, plus current Simple AWS subscribers. These values do not change with the selected period, and subscribers never enter the consumption total. The block keeps its bilingual catalog link.

**More statistics** / **Más estadísticas** is one native disclosure that starts closed. It lists measured article views by source and content language, in descending order, with the relevant dates. A source appears only when it has a measurement for the selected period. Finite periods also show published articles and delivered sessions with their own date ranges. The article catalog by language and the cumulative video breakdown by platform remain identified as historical, and full-event views appear only in the video detail. The privacy link stays outside the disclosure. The detail identifies attendance without a language breakdown separately from video views. When GA4 tracking starts inside the selected period, include the measured part once and show its actual dates. Without JavaScript the section shows only the heading, notice, catalog and privacy links.

The homepage uses the same validated public snapshot for the total, distribution, matrix, **Overall figures** / **Trayectoria** and detail. It fetches once per page, disables the period control until the response arrives, and updates all views synchronously without per-row requests or navigation. A measured zero displays as `0`. A cell without a measurement displays a localized accessible dash. A failed family does not replace known sibling values, and a root failure shows one brief localized notice without inventing a number or reusing the last selection. Unassigned activity contributes to Total and is identified separately in the distribution and detail. The no-JavaScript message remains outside the closed report.

The public object remains the authority for the homepage. The client reads each total from its validated `contentReach` row and does not recalculate subtotals from the matrix, add inventories, or attribute every view of a full event to the speaker. A single cumulative video reading contributes only to lifetime views. The same recording can have separate counters on YouTube, Instagram and TikTok without adding another catalog entry. The six existing periods, source scopes, reporting dates, three-day cutoff, Aurora, S3 and CloudFront are unchanged. Operational and methodological families that are not part of this public presentation remain in their existing JSON and collector contracts; they are not rendered as directory traffic, sends, opens, verified clicks or Search cards on the homepages. The private dashboard and its data are unchanged.

Article views, attributable recording views, reported talk attendance, book sales, course enrollments and resource views remain separate in the public matrix. AWS for Engineers uses its verified GA4 backfill date to request a single range per period for the current article paths. It never adds historical and rolling totals together. Full-event views appear only in the video detail. Article rows retain Simple AWS and Builder views with their own scopes, dates and coverage, which can differ by period. Articles use their earliest documented publication day and talks use their supported delivery day or range. The filtered publication and session counts use the same effective interval as reach. The catalog totals remain cumulative. Count-only snapshots can still provide the cumulative overview. The matrix keeps both language subtotals visible for comparison.

Table headers, aligned numbers, visible focus and text alternatives for every distribution value remain accessible in both languages. Changing the period announces one short localized result and keeps focus on the control. On mobile, the total precedes the matrix, the four overall quantities use two columns, and subscribers occupy the next row. The current section location and anchors remain unchanged.

Books and current subscribers are fixed measures. Simple AWS article Views, Search clicks and email activity keep their individual reporting intervals and English coverage. Dónde Aprendo AWS keeps independent directory Views and outbound clicks under its existing scopes. **All time** / **Total histórico** remains available whenever an applicable article, talk, view, directory, Search Console or Beehiiv family supplies it, but the homepage presents only the approved content matrix and detail. Statistics require JavaScript.

For a verified republication under a different title, use the catalog edit action to set the copy’s editorial title to the original title. Record both URLs and the evidence in provenance. This preserves both publication IDs, their original metadata, views and links across refreshes. The article-count rule is normalized editorial title + actual content language across all sources: matching titles in the same language count once; different titles and published translations count separately. Unicode NFC, lowercase and collapsed whitespace preserve accents and punctuation. This same rule applies to Cloudy Things originals and older republications and to copies across sources; publication URLs and origin/canonical metadata do not override it. Cloudy Things counts its complete current public archive for the selected author, using the archive's own published status, publication dates and validated pagination. A changed, truncated, malformed or incomplete archive fails closed and retains the last complete Articles family with its original coverage, scope and dates; there is no RSS, sitemap or partial-inventory fallback. Simple AWS counts published web and combined posts, plus explicitly approved email-only articles. Exclude drafts, future scheduled posts, archived posts, promotion sends and unclassified email-only posts. Keep the original sends for newsletter analytics. These inventories are not complete histories of deleted or archived posts, proof of email delivery, or complete records of writing. Count deduplication never removes eligible original/copy/translation pages from views. Simple AWS views cover only the configured article hostname and full article-path filter; they are repeated page views, not unique readers, and have different coverage from article counts. Search Console clicks use the exact Domain property and canonical newsletter article URL filter maintained in the protected selector; they use America/Los_Angeles calendar dates, close three days before collection, and keep a full requested period only when it starts on or after the verified `availableSince` boundary. An unsupported period is unavailable rather than shortened. Newsletter reports Beehiiv's current active subscriptions, independently of activity periods. It also reports total opens and verified click events from post emails when usable data is available for the selected activity period. Opens are tracking-pixel events that may include privacy or automated loads and miss actual reads; verified clicks are filtered events that can repeat. Neither is a count of unique people or proof of human intent. Figures use currently returned provider history, which can omit activity or change later. A valid reported integer zero stays zero; an entirely empty period is unavailable, and sparse reports do not prove complete tracking.

Maintain speaking `occurrences` in `talks.json` with a stable per-record ID, `kind`, `status` and `language`. Add verified local delivery dates as `delivery: { earliest, latest }` with inclusive ISO calendar days. Repeat the day in both fields for an exact date. Omit `delivery` when the date is unknown. Retain any appearance row with its confirmed schedule so a delivered archive entry can still display the event date. Count delivered talk/workshop/training/panel/session occurrences; repeated deliveries count separately, while host-only, commentary, podcast/conversation and scheduled/unknown appearances do not. A grouped record has separate occurrence facts for each slot. Maintain `publication: {status, language}` in `books.json`: published records count, including historical unavailable titles; in-progress/unknown records do not. Always assign talk/book language from the original content title, independently of UI descriptions. English brands inside a Spanish title remain Spanish. Both published books are English.

Manual Builder Center views contribute to the historical article detail by language, with their observation date. Builder Center excludes author visits and counts repeat visits to an article once within 24 hours; a later return can count again. Current eligible republication and translation counters contribute even when titles count once. This is recorded activity for the covered publications, with possible revisions or missing earlier activity, rather than unique readers or verified complete lifetime views. Missing/invalid data remains unavailable and numeric zero remains measured data.

Builder Center's public author list supplies inventory. Builder Center checks the original publication metadata on the matching article page only for missing dates. The catalog reuses verified dates by publication ID. A missing or invalid date stays unknown. Use the catalog CLI for verified corrections. Update manually confirmed view totals through the measurement CLI, select the observation and verify publication.

The public `newsletterEmailsSent` family retains Beehiiv's cumulative count for the Simple AWS publication, with its own coverage and fetch date. Beehiiv's publication API provides the cumulative count with no activity interval, so the five finite windows remain unavailable for this measure. A valid count, including zero, remains data; missing or invalid data remains unavailable and does not suppress healthy subscribers or activity. The homepage redesign does not render this operational family. Repeated sends to one person count separately, and Beehiiv may revise the cumulative count. The existing English newsletter selection on protected inputs 4–13 enables this figure without a separate flag or input version. Subscribers and sent share one `expand=stats` publication request and credential read, then validate, refresh and retain independently. A missing, boolean or malformed sent value never becomes zero or suppresses healthy subscribers. A common credential/request/envelope failure affects both. Legacy Spanish subscriber selections do not enable or retain this English sent family; removing Newsletter removes it on the next publication.

The operator loads selectors from `src/content/audience-config.json` together with editorial references. Caylent discovery reads the public author listing, checks the declared result count and preserves existing publication identities by URL. The old Builder.io feed is no longer authoritative. The active SQL configuration selects Caylent, Builder Center, Simple AWS and Cloudy Things. Newsletter, Analytics, Search Console and directory Analytics selectors are independent. Git supplies the reviewed references. Manual article additions and exclusions go through the catalog operator.

An enabled analytics selection contains `id`, decimal `propertyId`, `language`, `hostname`, `articlePathPattern` and verified IANA `timeZone`. The initial source is Simple AWS (`en`, `newsletter.simpleaws.dev`, full-match `/p/[^/]+/?`), using Google's returned timezone `America/Cordoba`. The configured `recordedSince: 2023-05-02` enables its recorded total from the first activity observed in the source's currently available history. This date is backed by reconciled historical aggregate/date reports, not property creation; it does not establish original tracking inception or uninterrupted collection. Earlier activity or tracking gaps may be missing, so this is not a complete lifetime total. The optional field must be a real date supported by available-history evidence; without it, no recorded-total query is made. Removing only this article `recordedSince` through normal CI disables the article total while preserving its five period metrics and the separately configured directory metrics; the next collector publication removes the prior article total. A window beginning before a configured start is unavailable rather than silently shortened. Closed reporting days end three calendar days before collection in the property timezone. Twelve months uses calendar arithmetic; early-January YTD is unavailable until there are reported days in the current year. Values may be revised by Google.

Cloudy Things uses the GA4 property in its `articleAnalytics` selector for finite windows, including only current article paths on blog.guilleojeda.com. Hashnode supplies lifetime counts. Never add a counter difference to an overlapping Analytics report. When only cumulative snapshots are available, compare the same subject within the closed dates of the period. Use the last capture on each boundary day. Omit unknown, conflicting or decreasing series and mark observed growth partial. Two days with the same known value yield zero. A lone observation provides no interval.

Use `scripts/audience-measurements.mjs` to import confirmed per-article HackerNoon reads and LinkedIn Article views with the catalog publication ID, metric and selection purpose `content-performance`, unit `article-views`, snapshot basis, inclusive publication day and exclusive end day. Preserve the evidence and observation time. Do not use LinkedIn post impressions or members reached.

For Instagram or TikTok, import a cumulative owner observation with the platform surface (`instagram` or `tiktok`), selector `{source: surfaceId, metric: "social-video-views"}`, unit `views`, metric and selection purpose `social-video-views`. Set `recordingId` to the linked catalog video ID, `subjectKey` to the platform post ID and use the recording's spoken language. Keep the source URL in private provenance. Use a new dated report and observation IDs for each update. Only the latest selected counter per platform post contributes to lifetime video views. Exclude full-event videos. Author-only counters require new observations from the author dashboards.

For a Payhip update, import the cumulative Orders counters for books and resources and the course Students counter through the measurement CLI. Payhip also creates orders for free preview lessons. Exclude those from course enrollments. Use an owner observation report on the books surface with selector `{"source":"payhip","metric":"product-orders"}`. Each observation uses the product key from `ORDER_PRODUCTS` as subjectKey, language en, metric and public selection purpose product-orders, unit orders, basis cumulative and its own capture time. Preserve prior observations. The latest selected count for each product contributes once to lifetime English and combined activity. The snapshot retains the provider field `orders`. The public page groups it by product into book copies sold, course enrollments and resource views. The latter uses the resource acquisition counter, not storefront visits. Sales amounts and storefront visits stay out of the import. Import dated counts separately using the same selector and basis `period`. Keep one selected complete series per product spanning all supported dates. Replace the series with the extended series on refresh. Exclude customer details, test purchases and free preview lessons. A period count never replaces the lifetime counter.

For manual article reports such as Caylent and dated product counts, store one integer per confirmed day in the private observation's `provenance.dailyValues`, ordered from inclusive `periodStart` through the day before exclusive `periodEnd`. Use zero only for confirmed days without activity. Verify the complete export and the sum against each observation. Keep article observations disjoint per publication, on the same source and timezone. For GA4 use the Date and Page path dimensions from row one, restrict to exact catalog paths, and reconcile each path against the report. A rolling window can use a subset only if the daily counts reconcile. Previously measured dates age out individually. Missing future days require a fresh export. Daily data stays out of the public JSON.

The collector publishes the confirmed SQL projection to `content-stats/v1/current.json`. Only the public schema and its approved fields are served. Compare the effective object after writing.

Site CI cannot overwrite the public aggregate and rejects artifacts containing its prefix. Counts, subscribers, cumulative emails sent, each views period, each Search period, each directory metric/period and each email metric/period refresh independently. A failed supported measure can retain its exact prior record, including value, source, scope, interval, timezone and successful-fetch date, while fresh siblings publish. A shared Google OAuth failure affects all enabled Google families; a failure in one provider report does not suppress other enabled families. Missing/invalid prior data stays unavailable, never zero. No fresh success, invalid root JSON/schema or storage failure means no replacement. One complete validated aggregate publishes; there is no daily history. JSON revalidates through CloudFront without a daily invalidation/rebuild. Object access uses the exact configured keys. Refresh reads the configured Beehiiv secret when Newsletter is selected and the configured Google SSM parameter when a Google family is enabled; publish reads neither credential.

The optional Dónde Aprendo AWS Analytics selector reuses the exact five source and scope fields `{ "id": "donde-aprendo-aws", "propertyId": "424203315", "hostname": "dondeaprendoaws.com", "language": "es", "timeZone": "America/Buenos_Aires" }`. Without `newsletterEngagements`, adding it to a base input3 or existing input4–6 configuration generates input7 without clicks or input8 with `outboundClicks: true` when `recordedSince` is absent; adding a real ISO `recordedSince` selects input9 and permits either click setting. With `newsletterEngagements: true`, the existing English Newsletter selection is required. The build preserves the selected directory `recordedSince` and `outboundClicks` fields. The date and click settings do not change directory period scopes. The build deep-copies selected fields and adds no credential or computed traffic; `recordedSince` must be a real ISO date string, `outboundClicks` accepts only literal `true`, and unknown or private fields are rejected. The maintained input13 includes `newsletterEngagements: true`, `outboundClicks: true` and `recordedSince: 2024-01-21`.

Public `directoryViews` is a family for the Dónde Aprendo AWS directory: 7 days, 30 days, 90 days, 12 months and year to date, with its own interval, timezone, qualifications and fetch date. Inputs 9–14 with a supported `recordedSince` also enable an independent Views recorded total from the first activity observed in reconciled available history, 2024-01-21, through the actual source-local reporting end. This date does not establish tracking inception, continuity, complete lifetime reach or unique people; earlier activity or recording gaps may be missing. The total uses the existing exact Views scope plus its available-history start, while the five ordinary period scopes remain unchanged. Page views can repeat and remain separate from article views/readership. When clicks are selected, public `directoryOutboundClicks` has its own records for the same five periods and can independently include a recorded total on input9–14. It counts GA4-reported `click` events with `outbound=true` on the exact directory host across all paths; recorded events include links to the publication and social channels, including footer links, and repeated clicks can count. This is a count of reported events, not unique people or incoming Search clicks. Each metric total keeps its own value, source, exact scope, interval, actual dates, qualifications and fetch date; failures retain a supported prior record with that exact metadata independently. Directory totals remain in their existing families under public root schema1. The optional email activity families add to the eight pre-existing groups without changing the root schema or those prior group shapes/scopes. The public records contain only aggregate counts and provenance, never provider IDs, hostnames, event rows, destinations, or credentials. Empty reports remain unavailable; only an explicit safe-integer zero is measured zero. Infrastructure and OAuth scope do not change.

Run `npm run verify` with `SITE_URL` set before publishing a content change. See [the website behavior](docs/intent/website.md) for the content and operating decisions.

## AWS setup

Infrastructure is defined in `infra/template.json`. `infra/cloudfront-routing.js` and `infra/content-stats-collector.cjs` are the authoritative function sources; the renderer embeds them into a deployable template so there is no second copy to maintain. Initial setup and infrastructure changes use an operator CloudFormation session. After the one-time CI-policy bootstrap below, collector code-only updates run in the existing main-branch site job; all other infrastructure changes remain operator-managed.

Use a temporary AWS operator session for the intended account and `us-east-1`. Inspect the existing GitHub OIDC provider before setup:

```sh
aws sts get-caller-identity
aws iam list-open-id-connect-providers
```

If the account already has the provider for `https://token.actions.githubusercontent.com`, pass its ARN as `GitHubOidcProviderArn`. Do not create another provider or replace one owned by another application. If none exists, the stack can create it with `CreateOidcProviderIfMissing=true`.

The rendered template exceeds CloudFormation's 51,200-byte direct-body limit. For updates to the existing stack, use its private site bucket for the template and keep the embedded function sources:

```sh
guille_stack_template="$(mktemp)"
node scripts/render-infra.mjs --output "$guille_stack_template"
guille_template_bucket="$(aws cloudformation describe-stacks \
  --stack-name guilleojeda-website --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`BucketName`].OutputValue | [0]' \
  --output text)"
aws cloudformation deploy \
  --stack-name guilleojeda-website \
  --template-file "$guille_stack_template" \
  --s3-bucket "$guille_template_bucket" \
  --s3-prefix _content-stats/templates \
  --region us-east-1 \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides BeehiivApiKeySecretArn=YOUR_FULL_SECRET_ARN \
    GoogleOAuthParameterArn=YOUR_FULL_PARAMETER_ARN \
  --no-execute-changeset
rm "$guille_stack_template"
```

The CLI uploads the template and CloudFormation validates it while creating the change set. Inspect the returned change-set ARN with `aws cloudformation describe-change-set`, confirm only the intended resources change, then use `aws cloudformation execute-change-set` and `aws cloudformation wait stack-update-complete`, all in `us-east-1`. Preserve existing OIDC parameters on updates. This path publishes infrastructure, not site content or collector inputs.

Beehiiv uses an operator-owned Secrets Manager secret in the same account and region, encrypted with the default `aws/secretsmanager` key. Store a JSON SecretString with key `apiKey` and the Beehiiv API key as its value; do not paste the key into chat, the CLI, source files or CI. Pass its full ARN as `BeehiivApiKeySecretArn` when first applying this template. CloudFormation passes that ARN to the collector and grants only `secretsmanager:GetSecretValue` on it; it does not create or manage the secret value. For each selected Beehiiv family, the collector reads the server-side `AWSCURRENT` secret version. Directory-only inputs7–9 do not read Beehiiv. When `newsletterEngagements: true` is set, the collector also requests daily post-email engagement only when the literal-true flag is present. Missing or malformed secrets affect Newsletter and, when Simple AWS article counts are enabled, Articles; other families continue. Inputs1–3 never read it, and directory-only inputs7–9 have no Beehiiv dependency. Engagement collection combines the five UTC activity windows into at most 12 non-overlapping chunks of up to 31 intended dates. Each request has a five-second timeout and one existing transient retry, for a maximum of 24 attempts across the recent windows. With history enabled, the collector reuses those results and requests only the earlier portion after collecting all other metrics. Older chunks share one request for both metrics. They run in batches of up to four and stop before starting a batch if Lambda has less than 40 seconds left. It validates metadata and actual dates and clips an extra boundary day before summing `total_opens` and `total_verified_clicks`; raw daily responses are not stored.

### Google Analytics and Search Console access

The bilingual site uses stream `4297900990` in GA4 property `343213463` and measurement ID `G-BGLH3QHC6X`. Confirm all three in the property before changing the tag. The site sends its own page views and external clicks after opt-in. Keep automatic Enhanced Measurement events off for this stream to prevent duplicates and preserve the documented event parameters. Verify a fresh visitor's consent choices and filtered catalog navigation in the browser, then check processed events in the property. A preview hostname does not send events. For rollback, revert the measurement release through normal site CI and record the resulting coverage gap.

Use one project-owned OAuth client and the owner's existing Google read grants. Input5 uses `https://www.googleapis.com/auth/analytics.readonly`; enabling Search Console requires fresh consent for exactly these two read-only scopes: `https://www.googleapis.com/auth/analytics.readonly` and `https://www.googleapis.com/auth/webmasters.readonly`. The collector never changes tracking or Search Console configuration. Inspect existing projects/clients first; otherwise create a dedicated project, enable **Google Analytics Data API** and **Search Console API**, and configure OAuth branding/audience. The published [statistics privacy page](https://guilleojeda.com/content-statistics/privacy/) explains how Google data is used for the public figures; use it for the consent screen's privacy link and its `#use` section if Google requires a terms link. Keep the disclosure accurate when data use changes. Personal-use apps can skip verification but must still follow Google's User Data Policy. An external app must use the supported production/personal-use path rather than remain in Testing, where Analytics refresh tokens expire after seven days. Actual account policies can require additional setup.

For one-time offline authorization, create a web OAuth client with authorized redirect `https://developers.google.com/oauthplayground`. In Google's [OAuth Playground](https://developers.google.com/oauthplayground/), select **Use your own OAuth credentials**, enter that client, choose Offline/consent and request only the approved read-only scope or, for Search Console enablement, exactly the two approved read-only scopes above. The owner completes consent. Own-client mode avoids the Playground's default 24-hour refresh-token revocation. Keep client secrets and refresh/access tokens out of chat, repository files, shell history and logs; enter them directly through the operator's secure setup flow.

Create one operator-owned **standard SSM SecureString** in the same AWS account/region using the default `aws/ssm` key. Its compact JSON value is `{clientId,clientSecret,refreshToken}` and must fit the 4 KB standard limit. Supply the full ARN as `GoogleOAuthParameterArn`; the template passes only that reference as `GOOGLE_OAUTH_PARAMETER_ARN` and grants only exact-parameter `ssm:GetParameter`. It does not manage the parameter value. When Google metrics are enabled together, the collector decrypts this same parameter once and refreshes one invocation-local token once; the token is shared by all enabled Google families and never published or logged. A shared credential failure affects all enabled Google families while count/newsletter families continue. To recover revoked/expired authorization, repeat the owner consent flow with the exact two read-only scopes and replace this same parameter value; no website rebuild is needed.

Before enabling `analytics`, verify a narrow aggregate API read for the selected property, exact authored host/path scope, content language, returned timezone and requested history. Before adding `searchConsole`, verify the exact Domain property, canonical article URL regex, English scope, Web search type, final aggregate response, useful history and the Pacific date boundary. Configure `availableSince` only from that source proof. Ordinary Search windows require the full requested period on or after `availableSince`. On input13, the optional `searchConsole.historyMonths: 16` adds a single aggregate query for the available rolling history. It starts at the later of `availableSince` and the Pacific collection day minus 16 calendar months, with the day clamped for shorter months. It ends three calendar days before collection. A failed query can retain a compatible record with its original value, dates and successful-fetch time. Fresh results replace the earlier observation even when the number falls. Only an explicit valid integer aggregate measures clicks, including zero. Sampling/threshold/other-row metadata qualifies a displayed value. Date-truncated, missing or malformed reports cannot replace a complete requested-period record.

The maintained input13 carries `newsletterEngagements: true` beside the English newsletter selection. The email groups appear after the collector obtains usable reported rows. See the metric options above for disabling activity or directory totals. For a legacy rollout, Publish and verify the compatible client through normal CI while inputs remain 4, then publish the verified analytics selector through CI to enable 5. After actual Search Console property, authorization and source-history proof, publish the compatible runtime and client that tolerate input6 and its public family, then add the Search Console selector through normal CI to move from input5 to input6. Before restoring older client/runtime, remove other active selectors through CI, invoke the compatible collector to publish the corresponding reduced input and family set, and verify that public snapshot before rollback. This ordering is necessary because older clients reject unknown public families. Do not manually upload site inputs or aggregate results.

For initial setup, the template upload needs an already available private bucket; the site bucket does not exist until the stack creates it. Select either `GitHubOidcProviderArn=YOUR_EXISTING_PROVIDER_ARN` or `CreateOidcProviderIfMissing=true` as appropriate. Do not create a second OIDC provider or reuse another application's resources without confirming ownership.

Read the outputs after the stack finishes:

```sh
aws cloudformation describe-stacks \
  --stack-name guilleojeda-website \
  --region us-east-1 \
  --query 'Stacks[0].Outputs' \
  --output table
```

Configure these GitHub Actions **repository variables**:

| Variable | Value |
| --- | --- |
| `AWS_REGION` | `us-east-1` |
| `AWS_ROLE_ARN` | `DeploymentRoleArn` output |
| `S3_BUCKET` | `BucketName` output |
| `CLOUDFRONT_DISTRIBUTION_ID` | `DistributionId` output |
| `SITE_URL` | `https://guilleojeda.com` |

These values are identifiers, not credentials. For example, `gh variable set AWS_REGION --body us-east-1`. GitHub assumes the deployment role through OIDC; do not add AWS access-key secrets to the repository.

### Bootstrap collector code deployment in CI

The first adoption of collector deployment in CI needs one operator CloudFormation update. It adds only the site role's access to the existing stack and named change sets, exact collector Lambda handler permissions, `iam:GetRole` on the existing collector execution-role and scheduler-role ARNs plus the `arn:${AWS::Partition}:iam::${AWS::AccountId}:role/${AWS::StackName}-SiteDeploymentRole-*` prefix needed to resolve the `DeploymentRoleArn` stack output without a self-`GetAtt` reference, pass-role access to the collector execution role for Lambda only, `route53:GetHostedZone`, `route53:ListTagsForResource`, and `route53:ListQueryLoggingConfigs` on the exact existing `SiteHostedZone` to resolve `HostedZoneNameServers`; `cloudfront:GetDistribution`, `cloudfront:GetDistributionConfig`, and `cloudfront:ListTagsForResource` on the exact existing `SiteDistribution` to resolve `DistributionDomainName` (read-only handler permissions; existing invalidations remain distribution-scoped), and read access to `_content-stats/templates/*`. Keep the current deployed `ContentStatsCollector.Properties.Code.ZipFile` during this bootstrap so the first CI run exercises a real collector code update. The normal workflow keeps the same `production-site` concurrency group and updates the collector before it publishes the matching site build and protected inputs.

In the authorized operator session, render the current template but restore the deployed collector source into this one-time bootstrap copy:

```sh
set -euo pipefail
guille_original_template="$(mktemp)"
guille_rendered_template="$(mktemp)"
guille_bootstrap_template="$(mktemp)"
aws cloudformation get-template \
  --stack-name guilleojeda-website --template-stage Original --region us-east-1 \
  --query TemplateBody --output json > "$guille_original_template"
node scripts/render-infra.mjs --output "$guille_rendered_template"
jq --slurpfile original "$guille_original_template" \
  '.Resources.ContentStatsCollector.Properties.Code.ZipFile = $original[0].Resources.ContentStatsCollector.Properties.Code.ZipFile' \
  "$guille_rendered_template" > "$guille_bootstrap_template"
guille_template_bucket="$(aws cloudformation describe-stacks \
  --stack-name guilleojeda-website --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`BucketName`].OutputValue | [0]' --output text)"
guille_template_key="_content-stats/templates/ci-bootstrap-$(date -u +%s).json"
guille_parameters="$(aws cloudformation describe-stacks \
  --stack-name guilleojeda-website --region us-east-1 \
  --query 'Stacks[0].Parameters[].ParameterKey' --output json | \
  jq 'map({ParameterKey: ., UsePreviousValue: true})')"
aws s3 cp "$guille_bootstrap_template" "s3://$guille_template_bucket/$guille_template_key" \
  --region us-east-1 --content-type application/json --cache-control private,no-store
guille_change_set="collector-ci-bootstrap-$(date -u +%s)"
aws cloudformation create-change-set \
  --stack-name guilleojeda-website --change-set-name "$guille_change_set" \
  --change-set-type UPDATE \
  --template-url "https://s3.us-east-1.amazonaws.com/$guille_template_bucket/$guille_template_key" \
  --parameters "$guille_parameters" --capabilities CAPABILITY_IAM --region us-east-1
aws cloudformation wait change-set-create-complete \
  --stack-name guilleojeda-website --change-set-name "$guille_change_set" --region us-east-1
aws cloudformation describe-change-set \
  --stack-name guilleojeda-website --change-set-name "$guille_change_set" --region us-east-1 \
  --query 'Changes[].ResourceChange.[LogicalResourceId,ResourceType,Action,Replacement]' --output table
```

Inspect the change set and proceed only when it updates the existing `SiteDeploymentRole` policy with no collector-code or other resource change. Then execute it and wait for the stack update:

```sh
aws cloudformation execute-change-set \
  --stack-name guilleojeda-website --change-set-name "$guille_change_set" --region us-east-1
aws cloudformation wait stack-update-complete \
  --stack-name guilleojeda-website --region us-east-1
rm "$guille_original_template" "$guille_rendered_template" "$guille_bootstrap_template"
```

The CI role can upload templates through its existing site-object permission and can read only that template prefix for CloudFormation. It cannot write `content-stats/v1/current.json`, invoke the collector, read protected inputs or the prior aggregate, or read Beehiiv/Google credentials. CloudFormation change-set creation is restricted to the collector change-set name prefix and protected template URL; change-set inspection and execution are scoped to the existing stack. Lambda actions are scoped to the collector. `iam:GetRole` is limited to the existing collector execution-role and scheduler-role ARNs and the same-stack `SiteDeploymentRole-*` prefix needed to read its `DeploymentRoleArn` output without a self-reference; the `HostedZoneNameServers` read handler uses only `route53:GetHostedZone`, `route53:ListTagsForResource`, and `route53:ListQueryLoggingConfigs` on `SiteHostedZone`, while the `DistributionDomainName` read handler uses only `cloudfront:GetDistribution`, `cloudfront:GetDistributionConfig`, and `cloudfront:ListTagsForResource` on `SiteDistribution`; these additions grant no DNS or distribution configuration/tag writes; `iam:PassRole` names only the collector execution role with Lambda as the service. CloudFormation's handler permissions include exact-function configuration, tag and metadata operations; the code-only restriction is enforced by the deployment script, not by IAM's nested property evaluation. The script rejects a nonempty CloudFormation service-role ARN so the existing CI caller permissions remain effective. It checks that its checkout and `GITHUB_SHA` are current `main`, compares the deployed original template to the renderer, and fails before mutation if anything besides the collector's inline code differs. CloudFormation may also preview `ContentStatsSchedulerRole`, `ContentStatsDailySchedule` and `SiteDeploymentRole`. The script accepts at most one `ContentStatsSchedulerRole` preview only when every detail is a dynamic `Properties.Policies` reference caused by `ContentStatsCollector.Arn`; one `ContentStatsDailySchedule` preview only when every detail is a dynamic `Properties.Target` reference caused by either `ContentStatsCollector.Arn` or `ContentStatsSchedulerRole.Arn`; and one `SiteDeploymentRole` preview only when every detail is a dynamic `Properties.Policies` reference caused by `ContentStatsSchedulerRole.Arn`. Direct, static, replacement, duplicate or unknown changes fail before execution. The script creates and inspects one UPDATE change set, preserves every stack parameter with `UsePreviousValue`, waits for the stack, then keeps the Lambda's signed code URL in memory and fetches its code without logging the URL or source. A temporary archive is read with the system `unzip` command to compare the deployed `index.js` bytes and SHA-256 with the rendered source. No-op updates are idempotent and still verify deployed source; failed or uncertain CloudFormation responses fail the job.

### Collector operation

EventBridge Scheduler invokes the collector at 09:15 America/Argentina/Cordoba. The collector and operator use the same SQL catalog. The website uses only the public snapshot. Keep the old private bucket restricted for recovery. Never point the live applications at the migration copy.

Builder Center's `resultsSize` must match the number of articles returned on each page; missing or contradictory metadata fails the Articles group instead of publishing an incomplete inventory. The cursor still determines whether another page is required.

Google reports run concurrently across the at most six periods of each metric family. Families remain sequential, limiting one invocation to six active reports for a property. With the existing retry limits, stalled reports across all three GA4 families take at most 60 seconds of request time rather than a serial 360 seconds. Each period keeps its own failure and retention behavior.

Invoke `{"action":"refresh"}` for normal acquisition or `{"action":"backfill","source":"aws-for-engineers","month":"2026-11"}` for a source month. Check each report and its coverage. When a revision conflicts, reload before reapplying a change. For an unknown commit outcome recover the receipt with the same operation ID. Invoke `{"action":"publish"}` to project the current SQL state without fetching providers. Verify the body actually served, including all source dates, the catalog and language totals.

Invocations can overlap. A delayed public write can leave an earlier complete snapshot visible with its original dates, including a previously selected measure that was later removed. The confirmed private state remains the authority for retention and recovery. Run `publish` with the current input to reconcile the public object, or let the next successful daily collection publish it.

The stack exposes `ContentStatsFunctionName`, `ContentStatsScheduleName` and `ContentStatsScheduleGroupName`. Inspect the current stack outputs and schedule before operating it. After infrastructure and normal site/configuration publication, invoke the actual deployed function for initial output or to verify a repair:

```sh
guille_stats_function="$(aws cloudformation describe-stacks \
  --stack-name guilleojeda-website --region us-east-1 \
  --query 'Stacks[0].Outputs[?OutputKey==`ContentStatsFunctionName`].OutputValue | [0]' \
  --output text)"
aws lambda invoke --function-name "$guille_stats_function" \
  --region us-east-1 /tmp/guille-content-stats-result.json
cat /tmp/guille-content-stats-result.json
```

Check both the invocation metadata for `FunctionError` and the response body, then inspect the private state, public JSON and both language pages. The default invocation refreshes current inputs/source data; it never increments the old total or uses a scheduled event's old timestamp. To finish a pending publication without reacquisition, use the same command with `--cli-binary-format raw-in-base64-out --payload '{"action":"publish"}'` (AWS CLI v2). Logs identify successful counts/pages/dates or sanitized failure codes without recording provider bodies or delivery keys.

EventBridge Scheduler uses the scheduled timestamp in the refresh ID. Reuse an explicit event ID only to recover the same operation. Look up the request ID in the collector log and match each catalog and measurement operation ID to its SQL receipt. Check source, slice, observed date, coverage intervals and counts against the active configuration. A `content_stats_production_collection_partial` event can mean a known tracking start or a failed source. Confirm each exception and inspect the affected periods in the served JSON, even if the published hash matches. A confirmed upload alone cannot prove fresh data.

Beehiiv post counters are lifetime observations grouped by publication month. Refresh revisits older editions. An explicit backfill targets one month. Use the observation date when interpreting a counter and never add successive captures of the same counter.

Preserve the verified SQL candidate when preparing the cut. The legacy S3 snapshot alone lacks route ownership, date corrections, visitor history and newsletter relationships. Copy the candidate with connections restricted, revoke inherited candidate grants, and apply the verified source delta. When moving a manual source from the file selector to the SQL catalog, import its publications and exclusions with the revision and source digest in `cut` before publishing. Check all publication keys, including cross-posts, against the captured inventory.

During cutover, stop old writers and the schedule, drain accepted work including retries, and verify the final source fingerprints before changing authority. Compare the imported data in both directions by identity, dates, value, coverage and selection. Keep the last public JSON available throughout. Apply infrastructure changes as operator before the guarded code-only CI job runs. Reopen just the SQL collector after verifying the dashboard and public projection. Confirm the next daily invocation and return to zero ACUs.

Before the first operational SQL write a rollback can restore the old compatible code and grants with the new writer disabled. After that point use SQL-compatible application code or restore to another cluster at a verified time, reconcile subsequent accepted operations by receipt and compare the projection before switching. Never overwrite the active writer or replay the old S3 state over accepted corrections.

### Audience database operations

The separate `guilleojeda-audience-aurora` stack in `us-east-1` provides one private Aurora PostgreSQL Serverless v2 writer. Use the Data API. Leave minimum capacity at zero, maximum at two and auto-pause at 300 seconds.

Deploy [the database template](infra/audience-aurora-template.json) with the operator's normal CloudFormation change set procedure. Pass a VPC and two existing subnets in different Availability Zones in that VPC. Review the cluster replacement policy, encryption, backup retention, and the writer's private network settings. The initial capacity range is 0 to 2 ACUs, with auto-pause after 300 seconds of inactivity. RDS manages the initial password in Secrets Manager. Use the secret ARN from `describe-db-clusters` and leave its value in Secrets Manager.

To verify operator access and transaction behavior, use a temporary session in the website account and run the isolated test from this checkout:

```sh
RUN_AUDIENCE_AURORA_ACCEPTANCE=1 node --test tests/operational/audience-aurora.test.mjs
```

The test uses the `postgres` database and creates and removes its own synthetic table. Inspect the writer's `ServerlessDatabaseCapacity` metric and RDS pause and resume events before and after querying. Monitor the pause from the AWS control plane so a SQL health check does not wake the writer. If an operation has an uncertain result, verify its state before repeating a write.
#### Article catalog

Use Node 24 and the authorized operator role in account 719535286359. Set `AUDIENCE_SCHEMA_VERSION=5`, `STATS_BUCKET` to the website bucket, `STATS_OUTPUT_KEY=content-stats/v1/current.json`, `AUDIENCE_TARGET=production`, `AUDIENCE_CATALOG_DATABASE=audience_production`, `AUDIENCE_ROLE_ARN` to the expected IAM role ARN and `AUDIENCE_CATALOG_CLUSTER_ARN` and `AUDIENCE_CATALOG_SECRET_ARN` to the cluster and operator secret ARNs. The restricted hosted rehearsal uses `AUDIENCE_TARGET=test`, a separate `audience_catalog_test_<16 hex digits>` database, a role-specific `guilleojeda-audience/rehearsal/<same digits>/<role>` secret and only `audience/rehearsal/<same digits>/current.json` in the private audience bucket. The legacy candidate CLI uses `audience_candidate`. Keep the production and candidate buckets and roles distinct. For discovery use the approved Beehiiv secret ARN and public Caylent selector.

Create the database and run the `migrate` command with the migration credential. The operator SQL login needs `CONNECT` on this database, `USAGE` on the catalog schema, and the table privileges required by the catalog commands. Keep schema creation, alteration and deletion with the migration owner. Use a fresh `audience_catalog_test_...` database for each opt-in operational file. Each file runs its own migration and seeds synthetic data.

Generate the reference artifact with `node scripts/build-audience-catalog-cut.mjs --revision <deployed-sha> --output <file>`. For a later load, pass the active catalog SHA as `--previous-revision`. Use the exact protected input and owner-document identities from the verified cut when producing the publication import.

Submit one JSON command through stdin and read its JSON result. `config` loads the reviewed Git artifact and its expected prior revision. `import` loads publications and exclusions from a verified cut. `get` resolves the private ID, provider ID, URL or path. Retained secondary URL and path keys resolve the same stable publication; a proven transfer updates the key owner. Use `sourceId` when the same selector belongs to multiple sources. Imports preserve known keys, including when an aliases array is empty. Use `list` and `search` to find an existing publication before correcting it. `edit` compares the publication revision. A null correction to language or date means unknown. Use `clear` to remove a correction and expose the original value. `discover` refreshes the specified source. `status` reports the active revision and source coverage. `export` emits the public article records and their language totals for comparison.

```sh
printf '%s\n' '{"action":"status"}' | node scripts/audience-catalog.mjs
node scripts/audience-catalog.mjs < request.json
```

Give each mutation an operation ID. After an uncertain result, repeat the exact request with that same ID to recover the receipt. For a changed intent or a new acquisition after a revision conflict, use a new ID. Reconcile the candidate export and private publication identities against the captured cut before using it as migration evidence. The production collector, writer schedule and application routing have no dependency on the candidate.

A reused URL requires the private publication ID or a consistent stable provider identity before metadata can be refreshed. The old publication remains addressable by its permanent identity. Automatic listings can refresh that historical metadata without recreating its retired undated association. Use an ID or provider reference when a path claim would otherwise identify multiple pieces by the same URL. Provider references are scoped to the path surface; a permanent publication ID takes precedence. A dated historical correction does not by itself move the current lookup. A proven succession or an explicit correction of the current pending association changes its lookup and history together; repeating the same operation ID returns the original receipt.

Both imports accept `publicationPaths` with surface, normalized path, publication ID, provenance and local `validStart`/exclusive `validEnd`. A path without both dates remains pending. Changing an existing interval's owner requires `pathCorrections`, with its `from` identity, `expectedRevision`, and evidenced `to` identity; the transaction retains the previous interval in history. Read the publication again before preparing a new correction.

#### Audience measurements

Use the same database and scoped operator session. Run `node scripts/audience-measurements.mjs < request.json` with one JSON action. Run `migrate` using the migration credential. Use `import` for the normalized cut, `replace-report` for a complete delegated report or an identified subinterval, and `acquire` for a provider report. `correct` retains the source value and accepts `clear` to remove its correction. `retire` keeps the observation's reference and withdraws it from current results. `select` changes which observations contribute. `status`, `get-report` and `get-observation` read back revisions, coverage and the retained evidence.

For GA4 daily traffic, sessions, arrivals and clicks, update the existing monthly report unit when correcting or extending its data. Distinct units of the same semantic series cannot overlap. `report_interval_overlap` rejects the entire operation, including an extension whose retained exterior would enclose another unit. The interval includes uncovered days: fill a gap through the original unit rather than creating a second overlapping report. Same-unit subinterval replacement preserves exterior facts and coverage; repeating its operation ID recovers the receipt.

Daily-series comparison uses the complete event selector and canonical timezone, independently of captured scope IDs. The selector's bookkeeping `id` and acquisition dates (`recordedSince`, `historyRecordedSince`, `backfillSince`, `activationDate`, `historical`) do not create another event population. Their acquisition and coverage rules still apply, and stored scope IDs remain unchanged. Other selector fields remain significant. History and forecast admit only the configured provider, population and supported definition. Raw publication-history CLI evidence retains independent scopes for inspection.

Build the candidate configuration with `node scripts/build-audience-catalog-cut.mjs --include-measurements --revision <git-sha> --previous-revision <active-revision> --output config.json` and apply it with the catalog `config` action. Omit `--previous-revision` for a fresh database. Use `node scripts/build-audience-measurement-cut.mjs --manifest <capture-manifest> --catalog <candidate-catalog-list> --output cut.json` to verify the captured objects and normalize the report and owner data. Store the manifest, captured objects and commands in protected files. Use `buildMeasurementImportPlan` from that module to generate bounded `import` commands. Keep the owner command and its selections together and keep command IDs stable across retries.

An acquired report carries the revision of its destination at the start of the fetch. After a revision conflict, fetch again. After an uncertain write, repeat the same operation ID and intent. Replay returns the confirmed receipt. A failed provider request retains the last compatible report and its original measurement date. `acquire-batch` takes `reports` containing individual scope, slice key and operation ID, and returns each result independently.

Daily facts retain their measured path grain: `/article/` and `/article` can hold separate counts even when they resolve to the same publication. Exact duplicate storage grains in one report are rejected atomically. Provider warnings coexist with saved instrumentation evidence and its explicit corrections. Instrumentation claims and optional exception bounds use calendar dates and nonempty half-open intervals. Invalid dates reject the whole operation before mutation; omitted exception bounds inherit the claim.

Traffic and click facts store a derived `lookup_path`; arrivals store `landing_lookup_path`. They use the catalog's native URL pathname rule while retaining the original path and fact key. After applying the additive migration, regenerate existing missing lookups with `backfillPathLookups` from `infra/audience-measurement-store.mjs`, passing the scoped operator Data API client from `createCatalogDataApi`. Complete and verify this step before enabling the matching SQL reader. The operation processes bounded path mappings, leaves original rows and data revisions unchanged, and can be repeated after an uncertain response. It does not reacquire providers or reimport reports. Verify that every non-null original path has a lookup, null-path parity holds, and original identities, quantities, receipts and report fingerprints remain unchanged. Keep candidate readers inactive until this pre-activation derivation is complete.

`get-publication-history` accepts a `publicationId` or a `surfaceId` and `path`, plus `start` and exclusive `end` dates. Supply the returned `next` key as `after` and `dataRevision` as `expectedDataRevision` for another page. It reports known dated associations separately from uncertain path history.

For an isolated rehearsal only, use `publish` with `AUDIENCE_MEASUREMENTS_PUBLISH_BUCKET` set to the private audience data bucket. The command writes `audience/candidate/v1/public/current.json` and confirms the effective bytes by reading them back. This key is outside the public distribution. Run the command again after a failed publication to read and project the latest committed measurements.

Build both clients with `SITE_URL=https://guilleojeda.com npm run build`. With the read-only SQL login and permission to read the candidate object, run `node scripts/preview-audience-measurements.mjs`. Open `/dashboard/` for history, forecast and comparison, or `/`, `/es/` and their article catalogs for the candidate public statistics. The server listens only on `127.0.0.1` and serves private, uncached responses. For an isolated `audience_catalog_test_*` database, set `AUDIENCE_PREVIEW_PUBLIC_FIXTURE` to its own public JSON fixture. Stop the process when verification ends.

For article operator acceptance, use Node 24 and a fresh disposable `audience_catalog_test_*` database for each operational file. For example:

```sh
RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE=1 node --test --test-concurrency=1 \
  tests/operational/audience-article-attribution.test.mjs
```

Repeat with separate databases for `audience-catalog-identity-transition.test.mjs`, `audience-publication-path-identity.test.mjs`, `audience-instrumentation-correction.test.mjs`, `audience-measurement-fact-grain.test.mjs`, `audience-sql-history.test.mjs` and `audience-sql-forecast.test.mjs` under `tests/operational/`. The HTTP evidence tests under `tests/` also run in the normal verification command.

### Reconcile Simple AWS editions

Use the catalog CLI to look up the Beehiiv web and email posts by source and provider ID. A post on both channels already represents an edition. For a separate send, check the archived message and its main article link. A matching title or date alone is insufficient. Keep unverified email-only sends in the private history with policy `automatic`. For a complete original article published only by email, use `edit` with `changes.policy` set to `include` and archive evidence. An active promotion relationship always excludes the send from the article catalog. A catalog import can link existing records without reimporting their metadata.

```json
{
  "action": "import",
  "operationId": "edition-verified-01",
  "expectedConfigRevision": "<current configuration revision>",
  "publications": [],
  "newsletterPromotions": [{
    "publicationId": "<web catalog ID>",
    "promotionId": "<email catalog ID>",
    "expectedRevision": 0,
    "provenance": {"type": "edition-archive", "reference": "<archive reference and primary link>"}
  }]
}
```

Use zero only for a new relationship. For reassignment, use the current link revision and the new web ID. To withdraw a link, send a null publicationId with evidence and the current revision. Retry an uncertain commit with the identical operation ID and body. Check the receipt, then read the affected records independently and reload History and Forecast. Preserve URL-less sends. Do not assign an old unidentified counter to a new provider ID based on title.

Before upgrading an existing candidate, preserve a recoverable copy and compare the source reports, observation identities, selections, corrections, coverage and operation receipts. Run catalog migration before measurement migration. Reconcile daily activity, signup breakdowns and dated observations against the original rows before enabling the new reader. If the migration fails, check the persisted schema and receipts before retrying. Keep the old reader paired with the previous schema during recovery. The hosted dashboard still uses S3.

### Inspect SQL history

The operator preview starts on guilleojeda.com. Choose the inclusive local dates and content language, then select a surface to see its series and follow a connection. Open a measurement for source records. The first response contains direct flows and aggregates. It does not fetch every evidence table. Follow the returned cursor unchanged with the same dates and language. All preview processes sharing a database must use the same private cursor key. Export AUDIENCE_CURSOR_KEY as a base64url-encoded 32-byte random value in the operator environment. Keep it out of client files and Git. After key rotation, reload History to discard old cursors.

The history API accepts `panel=surface`, `connection`, `paths`, `report` or `article` on the same GET route. Send the source, applicable destination, report or `publicationId`, absolute range, language and the returned `configRevision`, `dataRevision` and `calculationVersion`. The read-only dashboard opens `panel=report&report=articles` from a selected History surface, shows the complete catalog including articles with zero or no traffic, and follows each row to `panel=article`; article detail keeps views, independently measured daily clicks and publication observations separate, with route validity, coverage, dates and provenance. Both the inventory and evidence rows use the opaque continuation unchanged. The SQL candidate uses calculation version 7. A valid cursor from an earlier calculation receives 409 even when the data revision has not changed. The client requires a reload for an unknown calculation version. A connection contains its endpoints and ordered observations, each with its own unit, quantity status, coverage, basis and dates. A click observation never inherits the arrival's sessions unit or status. The separate `publication` panel takes only the three revision fields. It compares the projected public groups with the object in the candidate bucket. Refresh checks that object again even if SQL is unchanged. HTTP 409 means the cut changed. Reload the whole selection. For HTTP 503 with Retry-After, allow bounded retries while the writer resumes. A persistent warm timeout requires inspecting query work and transport timing.

Read the quantity's status alongside capture coverage and its basis. Seven known events plus a relevant null are a partial subtotal of seven. Zero plus a relevant null is unknown. An empty result establishes zero only with accredited absence. The [quantity rules](docs/intent/website.md#audience-database) apply before display filtering and pagination, across totals, daily values, article samples and indirect paths. The shared server calculation receives sufficient evidence from SQL. The client formats the returned measurements.

Daily refresh and personal-site backfills collect GA4 `visitors` with the personal analytics selector and its local month as the slice key. Check `get-report` from a separate read session. Verify the actual start and exclusive end, coverage, host, activation exclusions and property time zone against GA4. Preserve unclassified users. A partial activation period or missing tracking cannot establish a zero. Unique users in overlapping windows and new versus returning groups cannot be added to obtain distinct people.

Publication forecasts require dated route attribution and complete coverage for the same age window, or a compatible observation tied to the publication. The site-wide history can still show views from a route whose historical owner is unknown. Destination sessions identify the referring surface. They appear as context when a referring article cannot be identified. The candidate-only read-only forecast selector uses `articleBasis=strict` by default; `estimated` is an explicit private historical what-if for eligible web article views and never changes clicks or another surface's evidence. The response keeps the sample IDs, dates, sum, mean, median, confirmed zeros, exclusions and basis visible. Comparison sends the same basis as Forecast. A compact summary includes `forecastEvidenceCursor` for the selected activity. The first detail request sends that signed cursor, and every later request sends only the continuation cursor returned by the previous detail page. Each cursor binds activity ID, basis, horizon, language, metric, sort, surface, destination, the forecast cut time and `configRevision`, `dataRevision` and `calculationVersion`. **Retry article evidence** retries a failed detail page on the same cut and retains the pages already loaded. A 409 means the forecast cut changed; reload the whole forecast instead of retrying an old cursor.

Destination arrival evidence has its own quantity certainty, capture coverage, observation date, landing-content language, source and destination, and measurement time zone. Its exact intervals retain gaps between article-age windows; the source window time zone is shown separately. A referring surface does not identify an article or its language. The selected detail loads this context from the signed evidence response; the compact summary does not duplicate it. An unknown quantity without an observation keeps a null observation date.

In the SQL preview, use `view=choices` to load the action list, `view=forecast&activityId=...` for a single action and `view=comparison` for one horizon and article basis. Use the returned evidence cursor to open a comparison detail with its original filters and cut time. The client can filter and reorder the same result set locally. If the revision changes, reload the set before opening more detail.

Talk preparation uses `talkPreparationMinutes` once per new talk. For a future talk, pass `talkActionId`, `talkCount`, `deliveryMinutes` and `travelMinutes` per delivery. The optional `sampleIds` JSON array selects historical comparables independently of the number of future deliveries. Offline travel and delivery time remain unknown unless supplied. Online travel takes zero minutes.

Manual scenarios, assumptions and effort live in `src/content/audience-forecast.json`. The Git export adds each standalone YouTube activity from the same revision of `videos.json`. Refer to its generated ID for assumptions and effort without copying the activity. Build the catalog configuration from the exact Git revision and apply it with the catalog `config` action. Forecast responses identify the active configuration and data revisions. A forecast can return `database-resuming` while Aurora wakes, or `database-busy` if Data API limits requests. The dashboard retries the same request and **Refresh** can retry after the automatic attempts end.

### Private audience dashboard

The owner dashboard is a separate CloudFront distribution backed by private S3 assets and an IAM Lambda Function URL. The site deployment role does not publish its assets. The operator uses the `guilleojeda-audience-dashboard` stack in `us-east-1`. Find the sign-in URL in its `DistributionDomainName` output. Use username `audience` with the operator-managed password. The dashboard opens in Spanish and offers an English link. The interface language is independent of the content-language filter.

Build the site and use the matching `audience-dashboard-<commit>` artifact. Render with `node scripts/render-infra.mjs --audience --output <file>`. Pass the public snapshot bucket as `SiteBucketName`, the cluster ARN as `AudienceClusterArn`, and the read-only credential ARN as `AudienceReaderSecretArn`. The public stack uses `AudienceCollectorSecretArn`. Store the dashboard cursor signing key as a base64url string of 32 random bytes in the operator-managed secret `guilleojeda-audience/cursor`. Supply only the lowercase SHA-256 digest of the UTF-8 string `audience:<password>` as `AudienceBasicSha256Verifier`. Keep credentials outside Git and build artifacts.

Use the normal operator CloudFormation change-set procedure. Publish `audience-dashboard.js` and `dashboard.css` before `index.html` in the `AssetsBucketName` output, all with `Cache-Control: private,no-store`, and invalidate the private distribution. Verify anonymous and incorrect credentials return 401 before a valid request reaches either origin. Confirm the direct S3 and Lambda URL do not serve the dashboard anonymously. Roll back to the previous verified private artifact and template through this procedure while keeping the active verifier.

The API accepts reads only. An old tab cannot save or publish. Reload it to use History, Forecast and Comparison. Use the operator commands above for corrections. Check the confirmed revision and the published snapshot separately. A publication error does not undo a committed correction.

The dashboard calculates totals and relationships across the full selected range. Large history tables load in pages. If the underlying month changes during pagination, reload the date range to use the new version.

Beehiiv article and email performance stay separate. A history of subscription creations represents the records Beehiiv can still return, with coverage limits for removed subscriptions. The worker retains normalized aggregates and discards subscriber IDs, contact details and token-bearing URLs. It uses no subscription records for public view totals. The private editor also accepts backed article, post and commercial observations. Only selected article views for included destinations are eligible for the public reach summary. Native LinkedIn article views can include email. Post impressions, members reached, clicks, sales and learners retain their own units.

Rotate the Robot Runner monitor key through the [game repository's monitoring release procedure](https://github.com/guilleojeda/prompt-runner-game/blob/main/docs/architecture/acceso-y-entrega.md#monitor-administrativo). Store the plaintext key only in the operator's protected store and the site's Secrets Manager secret as `{"apiKey":"<key>"}`. The `RobotMetricsSecretArn` stack parameter grants the collector read access to that secret. GitHub Actions for the game needs only the key's digest. Once the new monitor key responds, run `refresh` and confirm the newest private Robot Runner snapshot. The 24-, 72- and 168-hour values use overlapping windows ending at the observation time. Account counts and Bedrock costs are private.

## Publish and recover

Pull requests verify and build. A push to `main` verifies, packages the exact build artifact, and deploys it through the main-only AWS role. Deployment uploads assets before HTML, retains old hashed assets, invalidates CloudFront, and compares the live English and Spanish home, calculator and terms pages and a missing-page response with the exact packaged HTML. A superseded push does not overwrite a newer commit. Missing variables and failed checks fail explicitly.

Before merging a new public route, coordinate other releases to main. In the website operator session, obtain the deployed original template, as in the collector bootstrap instructions above. Replace only `Resources.SiteRouteFunction.Properties.FunctionCode` with the reviewed `infra/cloudfront-routing.js`. Compare every other property with the deployed template and reuse all parameter values. Upload the candidate under the private template prefix, inspect the CloudFormation change set and execute only the intended in-place routing update. Wait for stack completion and compare the LIVE function with the reviewed source. Verify slashless redirects, query strings, both localized paths and an unknown path after publication. If interrupted, check the stack, live code, Actions run and served artifacts before retrying. On rollback restore the matching routing configuration with the same operator procedure.

Infrastructure updates use the versioned CloudFormation template under the operator session. Collector code-only updates use the guarded CloudFormation change set in the main-branch CI job. Normal site updates use CI; do not manually upload `dist/` to bypass the workflow.

If a deployment fails, inspect the failing Actions step and its error before retrying. After repairing an upload or invalidation failure, rerun the workflow for the current intended commit. The operations are repeatable, but multi-object uploads are not atomic, so a failed run may leave mixed files until the successful retry.

To roll back a published content/code change, revert its commit on `main` and let the same workflow publish the revert. Old hashed assets are retained for cached pages and rollback. Do not delete them merely because they are absent from the latest build.

## Domain operations and recovery

The existing `guilleojeda-website` stack in `us-east-1` owns the Route 53 zone, DNS records, ACM certificate, and CloudFront configuration. Apply infrastructure updates with the render/validate/deploy commands above, preserving the stack's OIDC parameters. The production zone is `Z08987431TLTN2P7IRTQJ`; registration remains at GoDaddy. Edit DNS records in `infra/template.json` and apply the stack so the repository stays authoritative. The content-deployment role cannot change DNS.

The certificate covers `guilleojeda.com` and `www.guilleojeda.com`. ACM creates its validation CNAMEs in the zone; keep those records for automatic renewal. Wait for a completed stack update and CloudFront deployment before treating a certificate or routing change as live.

If recreating the zone, first inventory the currently authoritative DNS and check DNSSEC/parent DS state. The current template can wait for certificate validation until the new zone is delegated. While it is pending, retrieve the zone ID with `aws cloudformation describe-stack-resource --stack-name guilleojeda-website --logical-resource-id SiteHostedZone --region us-east-1`, then inspect its nameservers and records with `aws route53 get-hosted-zone` and `aws route53 list-resource-record-sets`. Compare every unrelated record before changing only the nameserver delegation at GoDaddy. Public certificate validation and dependent website aliases can then complete. Do not create a second live zone or change registration during an ordinary update.

For a web-only infrastructure rollback, apply the reviewed previous CloudFormation configuration. Content rollbacks use the Git revert workflow above. A DNS-provider rollback requires the previous provider's complete zone to still exist and serve correct records; verify it before restoring its delegation. The prelaunch nameservers were `ns03.domaincontrol.com` and `ns04.domaincontrol.com`. Keep the Route 53 zone, bucket, and old hashed assets during recovery.

Blog, mail, verification, and other unrelated records remain under the same names. Normal content deployments use `SITE_URL=https://guilleojeda.com` and do not change DNS or infrastructure.
