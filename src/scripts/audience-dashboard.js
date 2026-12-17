(function audienceDashboardClient() {
  'use strict';

  if (typeof document === 'undefined') return;

  var root = document.querySelector('[data-audience-dashboard]');
  if (!root) return;

  // The candidate is marked by its server-rendered HTML.  This is a transport
  // mode, not persisted application state, and it never changes the private
  // dashboard's editor or write paths.
  var readOnly = Boolean((root.hasAttribute && root.hasAttribute('data-audience-read-only')) ||
    (root.getAttribute && root.getAttribute('data-audience-read-only') !== null));
  // Keep the phase-3 loopback's history-only marker readable for old preview
  // pages while the candidate transitions to the read-only forecast UI.
  var historyOnly = Boolean((root.hasAttribute && root.hasAttribute('data-audience-history-only')) ||
    (root.getAttribute && root.getAttribute('data-audience-history-only') !== null));

  var languageControl = document.querySelector('[data-audience-language]');
  var modeControl = document.querySelector('[data-audience-mode]');
  var dashboardTitle = document.querySelector('[data-audience-dashboard-title]');
  var dashboardEyebrow = document.querySelector('[data-audience-header-eyebrow]');
  var graphHeading = document.querySelector('[data-audience-graph-heading]');
  var graphEyebrow = document.querySelector('[data-audience-graph-eyebrow]');
  var focusHeading = document.querySelector('[data-audience-focus]');
  var searchControl = document.querySelector('[data-audience-search]');
  var mapControl = document.querySelector('[data-audience-map]');
  var startControl = document.querySelector('[data-audience-start]');
  var endControl = document.querySelector('[data-audience-end]');
  var graphContainer = document.querySelector('[data-audience-graph]');
  var edgeListContainer = document.querySelector('[data-audience-edge-list]');
  var edgeDetail = document.querySelector('[data-audience-edge-detail]');
  var nodeDetail = document.querySelector('[data-audience-node-detail]');
  var status = document.querySelector('[data-audience-status]');
  var seriesContainer = document.querySelector('[data-audience-series]');
  var sourceHistoryContainer = document.querySelector('[data-audience-source-history]');
  var measurementsContainer = document.querySelector('[data-audience-measurements]');
  var nodeList = document.querySelector('[data-audience-nodes]');
  var totalsContainer = document.querySelector('[data-audience-totals]');
  var coverageContainer = document.querySelector('[data-audience-coverage]');
  var comparisonContainer = document.querySelector('[data-audience-comparison]');
  var indirectContainer = document.querySelector('[data-audience-indirect]');
  var refreshControl = document.querySelector('[data-audience-refresh]');
  var inputEditor = document.querySelector('[data-audience-inputs]');
  var inputTitle = document.querySelector('[data-audience-editor-title]');
  var inputIntro = document.querySelector('[data-audience-editor-intro]');
  var inputObservationsTitle = document.querySelector('[data-audience-editor-observations-title]');
  var inputSelectionTitle = document.querySelector('[data-audience-editor-selection-title]');
  var inputEffortTitle = document.querySelector('[data-audience-editor-effort-title]');
  var inputImportTitle = document.querySelector('[data-audience-editor-import-title]');
  var inputStatus = document.querySelector('[data-audience-input-status]');
  var inputSaveControl = document.querySelector('[data-audience-input-save]');
  var inputCancelControl = document.querySelector('[data-audience-input-cancel]');
  var inputReloadControl = document.querySelector('[data-audience-input-reload]');
  var inputPublishControl = document.querySelector('[data-audience-input-publish]');
  var inputImportControl = document.querySelector('[data-audience-input-import]');
  var inputPreviewControl = document.querySelector('[data-audience-input-preview]');
  var inputApplyControl = document.querySelector('[data-audience-input-apply]');
  var inputPreviewSummary = document.querySelector('[data-audience-input-preview-summary]');
  var inputObservationsContainer = document.querySelector('[data-audience-observations]');
  var inputSelectionContainer = document.querySelector('[data-audience-selection]');
  var inputEffortContainer = document.querySelector('[data-audience-effort]');
  var inputAddObservationControl = document.querySelector('[data-audience-add-observation]');
  var inputAddEffortControl = document.querySelector('[data-audience-add-effort]');
  var inputSavedState = document.querySelector('[data-audience-input-saved]');
  var inputPublicationState = document.querySelector('[data-audience-input-publication]');
  var inputVerificationState = document.querySelector('[data-audience-input-verification]');
  var inputCurrentState = document.querySelector('[data-audience-input-current]');
  var inputStateLabels = document.querySelectorAll ? document.querySelectorAll('[data-audience-editor-state-label]') : [];
  var lastResponse = null;
  var selectedEdge = null;
  var generatedGraphElements = [];
  var generatedListElements = [];
  var retainedGraphEdges = [];
  var requestSequence = 0;
  var inputDraft = null;
  var savedInput = null;
  var inputEtag = null;
  var inputCatalog = {};
  var inputPreview = null;
  var inputSaveState = 'unverified';
  var inputPublicationStateValue = 'unverified';
  var inputStatusMode = 'loading';
  var inputChoiceSequence = 0;
  var inputHashCacheBody = null;
  var inputHashCachePromise = null;
  var inputSaveInFlight = false;
  var inputReadSequence = 0;
  var inputSyncInFlight = false;
  var inputDraftRowSequence = 0;
  var inputDraftRowKeys = typeof WeakMap === 'function' ? new WeakMap() : null;
  var forecastContainer = document.querySelector('[data-audience-forecast]');
  var forecastStatus = document.querySelector('[data-audience-forecast-status]');
  var forecastSurfaceControl = document.querySelector('[data-audience-forecast-surface]');
  var forecastHorizonControl = document.querySelector('[data-audience-forecast-horizon]');
  var forecastLanguageControl = document.querySelector('[data-audience-forecast-language]');
  var forecastArticleBasisControl = document.querySelector('[data-audience-article-basis]');
  var forecastArticleBasisWrap = document.querySelector('[data-audience-article-basis-wrap]');
  var forecastMetricControl = document.querySelector('[data-audience-forecast-metric]');
  var forecastDestinationControl = document.querySelector('[data-audience-forecast-destination]');
  var forecastSortControl = document.querySelector('[data-audience-forecast-sort]');
  var forecastRowsContainer = document.querySelector('[data-audience-forecast-rows]');
  var forecastSelectionContainer = document.querySelector('[data-audience-forecast-selection]');
  var forecastResponse = null;
  var forecastEvidenceState = null;
  var forecastEvidenceRequestSequence = 0;
  var forecastEvidenceAbortController = null;
  var selectedForecastActivityId = null;
  var selectedNodeId = null;
  var selectedNodeFocus = null;
  var selectedNodeFocusId = null;
  var surfaceSearchValue = '';
  var forecastRequestSequence = 0;
  var forecastRetryTimer = null;
  var forecastAbortController = null;
  var forecastAttempt = 0;
  var forecastMaxAttempts = 6;
  var forecastGraphResponse = null;
  // A comparison row identifies both the activity and the canonical result
  // that the server ranked.  Keeping the result id with the selection avoids
  // accidentally showing a different unit when a response contains several
  // outcomes for one activity.
  var selectedForecastResultId = null;
  // Candidate reads are tied to the calculation contract that produced their
  // numbers.  The operative S3 reader is intentionally not subject to this
  // check: old public objects do not carry a calculation version.
  var candidateCalculationVersion = 7;
  var semanticV5 = false;
  var forecastSemanticV5 = false;
  var historicalResponse = null;
  var activeGraphResponse = null;
  // Candidate-only reads are deliberately kept separate from the initial
  // History response.  A publication comparison or a selected panel must
  // never replace the usable graph when it is slow, stale, or unavailable.
  var publicationResponse = null;
  var publicationCut = null;
  var publicationRequestSequence = 0;
  var publicationRetryTimer = null;
  var publicationAbortController = null;
  var publicationAttempt = 0;
  var publicationMaxAttempts = 6;
  var publicationStatusMessage = null;
  var historyLoadMessage = null;
  var historyRetryTimer = null;
  var historyAbortController = null;
  var historyAttempt = 0;
  var historyMaxAttempts = 6;
  var historyNeedsReloadOnReturn = false;
  var pendingDetail = null;
  var pendingSourcePage = null;
  var resumeHistory = null;
  var detailRequestSequence = 0;
  var detailRetryTimer = null;
  var detailAbortController = null;
  var detailPanelInFlight = null;
  var activeHistoryRenderIdentity = null;
  var dashboardMode = null;
  var savedComparison = null;
  var pathPanelRows = [];
  var pathPanelPage = null;
  var sourcePageSequence = 0;
  var sourcePageRetryTimer = null;
  var sourcePageAbortController = null;
  var sourcePageAttempt = 0;
  var historySelectionId = null;
  var articleDetailState = null;
  var activeArticleInventoryReport = 'articles';
  var forecastEditorActivities = document.querySelector('[data-audience-forecast-activities]');
  var forecastEditorAssumptions = document.querySelector('[data-audience-forecast-assumptions]');
  var forecastEditorEffort = document.querySelector('[data-audience-forecast-effort]');
  var addForecastActivityControl = document.querySelector('[data-audience-add-forecast-activity]');
  var addForecastAssumptionControl = document.querySelector('[data-audience-add-forecast-assumption]');
  var addForecastEffortControl = document.querySelector('[data-audience-add-forecast-effort]');
  var addForecastTalkEffortControl = document.querySelector('[data-audience-add-forecast-talk-effort]');

  var nodeOrder = [
    'personal-site', 'simple-aws', 'cloudy-things', 'donde-aprendo-aws',
    'robot-runner', 'builder-center', 'linkedin-articles', 'caylent', 'talks', 'books', 'course'
  ];

  var nodePositions = {
    'personal-site': { left: 50, top: 50 },
    'simple-aws': { left: 10, top: 16 },
    'cloudy-things': { left: 10, top: 34 },
    'donde-aprendo-aws': { left: 10, top: 52 },
    robot: { left: 10, top: 70 },
    'robot-runner': { left: 10, top: 70 },
    'builder-center': { left: 88, top: 16 },
    linkedin: { left: 88, top: 34 },
    'linkedin-articles': { left: 88, top: 34 },
    caylent: { left: 88, top: 52 },
    talks: { left: 88, top: 70 },
    books: { left: 88, top: 86 },
    'aws-for-engineers': { left: 26, top: 86 },
    'dev-community': { left: 42, top: 86 },
    spainclouds: { left: 58, top: 86 },
    hackernoon: { left: 74, top: 86 },
    search: { left: 25, top: 6 },
    direct: { left: 50, top: 6 },
    'unknown-referral': { left: 75, top: 6 },
    'other-external': { left: 75, top: 96 }
  };
  var fallbackPositions = {};

  var copy = {
    en: {
      loading: 'Loading observed history…',
      ready: 'Observed history loaded.',
      error: 'The private history could not be loaded. Try again.',
      calculationVersionError: 'This dashboard version cannot safely read the response. Reload the page to continue.',
      measurementIncomplete: 'This measurement is incomplete; its own unit, status, coverage, basis, period, language, time zone, population, or context is missing.',
      unknown: 'Unknown',
      noData: 'No data in this range',
      observed: 'Observed',
      estimated: 'Estimated',
      partial: 'Partial', partialRecorded: 'Recorded partial', recordedSubtotal: 'Recorded subtotal',
      complete: 'Complete',
      unavailable: 'Unavailable',
      incoming: 'Incoming',
      outgoing: 'Outgoing',
      indirect: 'Indirect influence',
      noEdges: 'No directed relationships in this range.',
      noSeries: 'No daily measurements in this range.',
      noSourceHistory: 'No source history in this range.',
      sourceHistory: 'Measured source history',
      measurements: 'Measurements by family',
      edition: 'Edition', promotion: 'Promotion', providerId: 'Provider ID', publicationId: 'Publication ID',
      promotionId: 'Promotion ID', editionDate: 'Edition date', measurement: 'Measurement',
      emailOpens: 'Opens', emailUniqueOpens: 'Unique opens', emailClicks: 'Verified clicks', emailUniqueClicks: 'Unique verified clicks',
      webViews: 'Web views', valueBasis: 'Value basis',
      searchSurface: 'Search surface',
      searchPlaceholder: 'Search by surface',
      showCompleteMap: 'Show complete map',
      focus: 'Focus',
      noMatchingSurface: 'No matching surface.',
      observedAtLabel: 'Last evidence',
      measurementLanguage: 'Content language', measurementLanguageRole: 'Language role', measurementLanguageBasis: 'Language basis', measurementPopulation: 'Population', measurementPopulationKind: 'Population kind', measurementReferringArticle: 'Referring article', measurementWindowTimeZone: 'Window time zone', measurementDestinationTimeZone: 'Destination time zone', measurementObservedAt: 'Last observation (UTC)', measurementAttribution: 'Attribution', unknownReferringArticle: 'Unknown referring article', measurementIntervalConnector: 'to', measurementExclusiveEnd: '(exclusive)', landingContent: 'Landing content', languageBasisMixed: 'Combined evidence', languageBasisSelection: 'Selected evidence', languageBasisLegacy: 'Language origin not recorded', languageSourceNative: 'native language signal', languageSourcePath: 'publication path', languageSourceLegacy: 'language origin not recorded', populationDestinationReferralSessions: 'Destination referral sessions',
      discrepancy: 'Discrepancy',
      noFamilyData: 'No compatible records in this range.',
      followDestination: 'Follow destination',
      followSource: 'Follow source',
      moreHistory: 'Load more records',
      historyLoading: 'Loading records…',
      historyError: 'Could not load more records. Try again.',
      historyChanged: 'The source history changed. Reload this date range to continue.',
      historyReload: 'Reload date range',
      context: 'Context',
      date: 'Date',
      postDate: 'Publication date',
      postPeriod: 'Publication dates', capturePeriod: 'Capture dates',
      lifetimePostCounters: 'Lifetime counters for these posts',
      lifetimePostViews: 'Lifetime views of these posts',
      views: 'Views',
      sessions: 'Sessions',
      clicks: 'Clicks',
      traffic: 'Traffic',
      inbound: 'Incoming',
      outbound: 'Outgoing',
      period: 'Period',
      coverage: 'Coverage',
      current: 'Current state',
      published: 'Latest published summary',
      upToDate: 'Up to date',
      pending: 'Pending publication',
      unverified: 'Comparison not verified',
      metrics: 'Metrics',
      noSelection: 'Select a relationship to keep its evidence here.',
      selectedNode: 'Selected surface',
      allLanguages: 'All languages',
      english: 'English',
      spanish: 'Spanish',
      unassigned: 'Unassigned',
      category: { exposure: 'Exposure', consumption: 'Consumption', traffic: 'Traffic', growth: 'Growth' },
      metricNames: { books: 'Books', courses: 'Courses', deliveries: 'Deliveries', recordings: 'Recordings', 'ga4-new': 'New users', 'ga4-returning': 'Returning users', 'ga4-unassigned': 'Unassigned users', 'active-subscriptions': 'Active subscriptions', 'subscription-change': 'Subscription change', 'article-counters': 'Article counters',
        'verified-account-stock': 'Current verified accounts, including disabled, admin and test accounts',
        'robot-account-stock': 'Verified account stock (current accounts)',
        'robot-account-creations-24h': 'Current verified accounts created (24h)',
        'robot-account-creations-72h': 'Current verified accounts created (72h)',
        'robot-account-creations-168h': 'Current verified accounts created (168h)',
        'robot-account-activity-24h': 'Account activity by latest login (24h)',
        'robot-account-activity-72h': 'Account activity by latest login (72h)',
        'robot-account-activity-168h': 'Account activity by latest login (168h)',
        'robot-bedrock-cost-24h': 'Amazon Bedrock cost (24h)',
        'robot-bedrock-cost-72h': 'Amazon Bedrock cost (72h)',
        'robot-bedrock-cost-168h': 'Amazon Bedrock cost (168h)' },
      observation: 'Evidence',
      medium: 'medium',
      campaign: 'campaign',
      publicReach: 'Published reach',
      confirmedReach: 'Confirmed reach',
      publicLink: 'Open public statistics',
      periodNames: {
        total: 'Recorded total', '7d': 'Last 7 days', '30d': 'Last 30 days',
        '90d': 'Last 90 days', '12m': 'Last 12 months', ytd: 'Year to date'
      },
      formatNames: { articles: 'Articles', talks: 'Talks', recordings: 'Recordings', attendance: 'Attendance', all: 'Combined', books: 'Books', newsletter: 'Newsletter' },
      modeHistory: 'What happened', modeForecast: 'Forecast', modeComparison: 'What is worth doing',
      graphForecastEyebrow: 'Forecast routes', graphForecastHeading: 'Expected traffic and destination growth', graphHistoryEyebrow: 'Directed relationships', graphHistoryHeading: 'Inbound and outbound traffic', editForecast: 'Edit this activity\'s assumptions',
      combinedGuidance: 'Known language contributions remain visible; the combined union is partial when overlap is unknown.',
      forecastTitle: 'Forecast and effort comparison', forecastIntro: 'Estimate each activity over its first 30 days or first year. Measured inputs and assumptions remain visible.',
      forecastLoading: 'Loading forecast…', forecastReady: 'Forecast loaded.', forecastError: 'The forecast could not be loaded. Try again.', forecastResuming: 'The database is starting. Retrying…', forecastBusy: 'The database is busy. Retrying…',
      horizon: 'Content age', first30: 'First 30 days', first365: 'First year', outcome: 'Outcome', reachOutcome: 'Estimated reach', newPeopleOutcome: 'Estimated new people', growthOutcome: 'Destination growth', destination: 'Destination', sort: 'Order', sortTotal: 'Total impact', sortPerHour: 'Impact per hour', surface: 'Publishing surface', allSurfaces: 'All surfaces', articleBasis: 'Article evidence', articleBasisStrict: 'Strict measured sample', articleBasisEstimated: 'Historical estimate', articleInventory: 'Articles', articleInventoryIntro: 'Choose an article from the complete catalog for this surface. Articles without traffic remain available.', articleDetail: 'Article evidence', articleBack: 'Back to article catalog', articleId: 'Publication ID', articleUrl: 'Public URL', articleDates: 'Publication date', articleStats: 'Sample statistics', articlePaths: 'Publication paths', articleInbound: 'Incoming sessions', articleClicks: 'Daily clicks', articleObservations: 'Publication observations', articleObservationPeriod: 'Measured period', articleObservationDate: 'Observation date', articleProvenance: 'Evidence', articleLanguageIndependence: 'Performance is shown by source and content language. Original and translation status is not inferred, and performance is not transferred between them.', articleSum: 'Sum', articleMean: 'Mean', articleMedian: 'Median', articleZeros: 'Confirmed zeros', articleExclusions: 'Excluded evidence', articleNoTraffic: 'No confirmed traffic in this range.', articleNoInbound: 'No independently measured incoming sessions in this range.', articleNoClicks: 'No independently measured clicks in this range.', articleNoObservations: 'No publication observations in this range.', articleNoRoutes: 'No confirmed publication path.', articleNoInventory: 'No article catalog is available for this surface.',
      total: 'Total', hours: 'Hours', perHour: 'Per hour', sample: 'Sample', basis: 'Basis', provenance: 'Provenance', branches: 'Forecast branches', selectedActivity: 'Selected activity', noForecastRows: 'No activities match these filters.', unknownForecast: 'Unknown or partial result', noDestination: 'Choose a destination for growth.', manualAssumption: 'Manual assumption', automaticRate: 'Automatic rate', rateStatus: 'Rate status', matchedSample: 'Matched samples', matchedDenominator: 'Matched denominator', missingReason: 'Reason', orderedContext: 'Ordered context', moveUp: 'Move up', moveDown: 'Move down',
      forecastInputs: 'Forecast inputs', forecastInputsIntro: 'Private assumptions and effort affect forecasts only. Saving does not publish them.', forecastActivities: 'Activities', forecastAssumptions: 'Assumptions', forecastEffort: 'Forecast effort (minutes)', addForecastActivity: 'Add activity', addForecastAssumption: 'Add assumption', addForecastEffort: 'Add forecast effort', addForecastTalkEffort: 'Add talk effort', noForecastActivities: 'No custom activities.', noForecastAssumptions: 'No assumptions.', noForecastEffort: 'No forecast effort rows.', activityType: 'Type', surfaceId: 'Surface ID', title: 'Title', sourceLanguage: 'Source language', targetLanguage: 'Target language', assumptionKind: 'Assumption kind', assumptionValue: 'Value', unit: 'Unit', inputUnit: 'Input unit', outputUnit: 'Output unit', assumptionSource: 'Source', assumptionDestination: 'Destination', activityId: 'Activity ID', minutes: 'Minutes',
      noPublicReach: 'No published reach for this language.',
      periodBreakdown: 'Other periods', articleUnassignedQuantity: 'Some measured quantities have no confirmed language; this selected language total excludes them.',
      indirectContext: 'Indirect',
      missingMetric: 'Metric unavailable',
      lastData: 'Last data',
      reportStatus: 'Status',
      reportInterval: 'Report interval',
      qualification: 'Qualification',
      partialDays: 'partial days',
      noReport: 'No compatible report',
      observedLowerBound: 'Observed minimum',
      controlledSignupNote: 'Includes two test signups on December 7, 2026.',
      robotFirstDay: 'Views from December 7, 2026 may include duplicates between 11:27 and 12:00 Córdoba time.',
      reportNames: { traffic: 'Traffic', sessions: 'Sessions', inbound: 'Incoming sessions', outbound: 'Outbound clicks', visitors: 'Visitors', books: 'Books', courses: 'Courses', deliveries: 'Deliveries', recordings: 'Recordings', 'verified-signups': 'Verified signups', postStats: 'Post performance', emailActivity: 'Email activity', subscriptionSignups: 'Subscription signups', subscriptionStock: 'Active subscriptions', counterSnapshot: 'Article counters', editions: 'Newsletter editions', promotions: 'Newsletter promotions', 'robot-product': 'Robot Runner product' },
      qualificationNames: { sampled: 'sampled', thresholding: 'thresholding', 'other-row': 'other rows' },
      assumptionNames: { 'site-average-clicks-per-session': 'Average site clicks per session', 'missing-compatible-cohort': 'Compatible cohort is missing' },
      forecastReasons: { 'repeated-source-contribution': 'Repeated contributions from one surface cannot be deduplicated.', 'incremental-before-union': 'The incremental contribution appears before its source union.', 'missing-overlap': 'The source overlap is missing.', 'pairwise-overlap-underdetermined': 'Pairwise overlaps do not define this union.', 'missing-contribution': 'A contribution is missing.' },
      arrivalReasons: { 'arrival-lacks-article-attribution': 'The referring article is unknown.', 'arrival-coverage-partial-and-lacks-article-attribution': 'The referring article is unknown and capture is partial.', 'arrival-coverage-missing': 'Capture coverage is unavailable and the referring article is unknown.' },
      cohortReasons: { 'newsletter-edition-unverified': 'This record does not establish a verified edition', 'partial': 'Part of the window has confirmed coverage', 'coverage-partial': 'Part of the window has confirmed coverage', 'before-history': 'The window starts before available history', 'immature-window': 'The window has yet to close', 'publication-date-invalid': 'The publication date is missing or invalid', 'missing-dated-cohort': 'No measurements match the publication window', 'cumulative-counter-not-age-aligned': 'The cumulative count does not have a matching age window', 'undated-native-counter': 'The count has no reporting window', 'age-window-mismatch': 'The reporting window has a different start or end', 'observation-partial': 'The observation has partial coverage', 'value-invalid': 'A measured value is unavailable', 'content-path-invalid': 'The publication has no valid path', 'unresolved-language-quantity': 'A measured quantity has no confirmed language', 'null-quantity': 'Some source rows have no confirmed quantity' },
      cohortSamples: 'Measured samples', cohortExclusions: 'Excluded evidence', arrivalEvidence: 'Destination sessions',
      loadMoreEvidence: 'Load more evidence', evidenceLoading: 'Loading evidence...', evidenceError: 'Evidence could not be loaded.', evidenceRetry: 'Retry evidence',
      outboundEvidence: 'Outbound clicks', missingRateDenominator: 'Missing a comparable view count',
      clicksPerView: 'clicks per view',
      pathAttributionMissing: 'Some dates lack a verified path for this publication',
      attendanceModeMissing: 'Delivery mode could not be verified',
      arrivalScope: 'These sessions identify the source site. The referring article is unknown.',
      matchedCohort: 'Matched cohort',
      siteCohort: 'complete site sessions',
      denominator: 'Denominator',
      rate: 'Average rate',
      editorTitle: 'Private observations and effort',
      editorIntro: 'New observations stay private until you select them and request publication.',
      inputLoading: 'Loading private inputs…',
      inputLoaded: 'Private inputs loaded.',
      inputLoadError: 'Private inputs could not be loaded. Try again.',
      inputSaved: 'Saved privately.',
      inputSaving: 'Saving private draft…',
      inputUnsaved: 'Unsaved draft',
      inputRecovered: 'Save confirmed after reconnect.',
      inputUnconfirmed: 'Save could not be confirmed. The draft is preserved; reload the saved version to rebase.',
      inputReloaded: 'Latest saved inputs loaded; current draft preserved.',
      inputSaveError: 'The private draft was not saved.',
      inputConflict: 'Conflict: reload the saved inputs and reapply this draft.',
      inputPending: 'Saved; publication pending.',
      inputCurrent: 'Current publication matches the saved selection.',
      inputUnverified: 'Publication could not be verified; the saved state is preserved.',
      inputPublish: 'Publication requested.',
      checking: 'checking…',
      replacements: 'replacements',
      scopes: 'scopes',
      languages: 'languages',
      unitsLabel: 'units',
      datesLabel: 'dates',
      horizonsLabel: 'horizons',
      forecastActivitiesCount: 'forecast activities',
      forecastAssumptionsCount: 'forecast assumptions',
      forecastEffortCount: 'forecast effort rows',
      previewObservationsCount: 'observations',
      previewEffortCount: 'effort rows',
      inputPublishError: 'Publication request failed. Try again.',
      inputPreviewReady: 'Preview ready.',
      inputPreviewError: 'Import is invalid and was not applied.',
      inputDuplicate: 'Import has duplicate identities.',
      inputApply: 'Import applied to the draft.',
      privateOnly: 'Private by default',
      save: 'Save',
      cancel: 'Cancel',
      reload: 'Reload saved version',
      remove: 'Remove',
      publish: 'Request publication',
      verification: 'Verification',
      preview: 'Preview import',
      apply: 'Apply import',
      importLabel: 'Import JSON',
      observations: 'Measured observations',
      selection: 'Public selection',
      effort: 'Effort (minutes)',
      addObservation: 'Add observation',
      addEffort: 'Add effort row',
      noObservations: 'No observations in this draft.',
      noEffort: 'No effort rows in this draft.',
      selected: 'Selected for publication',
      notSelected: 'Private only',
      metric: 'Metric',
      observationMetrics: { 'builder-article-views': 'Builder article views', 'talk-attendance': 'Talk attendance', 'recording-views': 'Recording views', 'content-performance': 'Content performance' },
      scopeId: 'Scope ID',
      identity: 'ID',
      source: 'Source',
      observedAt: 'Observed at (UTC)',
      startDate: 'Start date',
      endDate: 'End date',
      viewsEnglish: 'Views EN',
      viewsSpanish: 'Views ES',
      count: 'Count',
      videoId: 'Video ID',
      deliveryIds: 'Delivery IDs',
      evidence: 'Evidence',
      coverageLabel: 'Coverage',
      contentId: 'Content identity',
      evidenceSource: 'Report source',
      measure: 'Measure',
      language: 'Language',
      value: 'Value',
      timeZone: 'Time zone',
      contentMeasures: { 'article-views': 'Article views', 'post-impressions': 'Post impressions', 'members-reached': 'Members reached', clicks: 'Clicks', followers: 'Followers', sales: 'Sales', learners: 'Learners' },
      talk: 'Talk ID',
      delivery: 'Delivery ID',
      mode: 'Delivery mode',
      prepared: 'Preparation status',
      ready: 'Prepared',
      newActivity: 'New activity',
      preparation: 'Preparation',
      deliveryMinutes: 'Delivery',
      travel: 'Travel',
      unitsMinutes: 'minutes',
      previewSummary: 'Preview',
      units: { opens: 'opens', delivered: 'deliveries', subscribers: 'subscribers', views: 'views', 'article-views': 'article views', sessions: 'sessions', inbound: 'incoming sessions', outbound: 'outbound clicks', clicks: 'clicks', impressions: 'impressions', members: 'members reached', followers: 'followers', sales: 'sales', learners: 'learners', subscriptions: 'subscriptions', events: 'events', attendances: 'attendances', people: 'people', visits: 'visits', accounts: 'accounts', signups: 'signups', items: 'items', hours: 'hours', 'verified-signups': 'verified signups', users: 'users', usd: 'USD', 'views-and-attendances': 'views and attendances' },
      surfaces: {
        'personal-site': 'guilleojeda.com', 'simple-aws': 'Simple AWS', 'cloudy-things': 'Cloudy Things',
        'donde-aprendo-aws': 'Dónde Aprendo AWS', robot: 'Robot Runner', 'builder-center': 'AWS Builder Center',
        linkedin: 'LinkedIn', 'linkedin-articles': 'LinkedIn', caylent: 'Caylent', talks: 'Talks and recordings', books: 'Books and course', course: 'Course',
        'aws-for-engineers': 'AWS for Engineers', 'dev-community': 'DEV Community', spainclouds: 'SpainClouds', hackernoon: 'HackerNoon',
        search: 'Search', direct: 'Direct traffic', 'unknown-referral': 'Other sources', 'other-external': 'Other sites'
      }
    },
    es: {
      loading: 'Cargando historia observada…',
      ready: 'Historia observada cargada.',
      error: 'No se pudo cargar la historia privada. Intenta de nuevo.',
      calculationVersionError: 'Esta versión del dashboard no puede leer la respuesta con seguridad. Recarga la página para continuar.',
      measurementIncomplete: 'Esta medición está incompleta: falta su unidad, estado, cobertura, base, período, idioma, zona horaria, población o contexto.',
      unknown: 'Desconocido',
      noData: 'Sin datos en este período',
      observed: 'Observado',
      estimated: 'Estimado',
      partial: 'Parcial', partialRecorded: 'Registro parcial', recordedSubtotal: 'Subtotal registrado',
      complete: 'Completa',
      unavailable: 'No disponible',
      incoming: 'Entrada',
      outgoing: 'Salida',
      indirect: 'Influencia indirecta',
      noEdges: 'No hay relaciones dirigidas en este período.',
      noSeries: 'No hay mediciones diarias en este período.',
      noSourceHistory: 'No hay historia de fuentes en este período.',
      sourceHistory: 'Historia medida por fuente',
      measurements: 'Mediciones por familia',
      edition: 'Edición', promotion: 'Promoción', providerId: 'ID del proveedor', publicationId: 'ID de publicación',
      promotionId: 'ID de promoción', editionDate: 'Fecha de edición', measurement: 'Medición',
      emailOpens: 'Aperturas', emailUniqueOpens: 'Aperturas únicas', emailClicks: 'Clics verificados', emailUniqueClicks: 'Clics verificados únicos',
      webViews: 'Vistas web', valueBasis: 'Base del valor',
      searchSurface: 'Buscar superficie',
      searchPlaceholder: 'Buscar por superficie',
      showCompleteMap: 'Mapa completo',
      focus: 'Foco',
      noMatchingSurface: 'No hay una superficie coincidente.',
      observedAtLabel: 'Última evidencia',
      measurementLanguage: 'Idioma del contenido', measurementLanguageRole: 'Rol del idioma', measurementLanguageBasis: 'Base del idioma', measurementPopulation: 'Población', measurementPopulationKind: 'Tipo de población', measurementReferringArticle: 'Artículo de procedencia', measurementWindowTimeZone: 'Zona de las ventanas', measurementDestinationTimeZone: 'Zona del destino', measurementObservedAt: 'Última observación (UTC)', measurementAttribution: 'Atribución', unknownReferringArticle: 'Artículo de procedencia desconocido', measurementIntervalConnector: 'a', measurementExclusiveEnd: '(exclusivo)', landingContent: 'Contenido de llegada', languageBasisMixed: 'Evidencia combinada', languageBasisSelection: 'Evidencia seleccionada', languageBasisLegacy: 'Origen del idioma no registrado', languageSourceNative: 'señal del idioma nativo', languageSourcePath: 'ruta de publicación', languageSourceLegacy: 'origen del idioma no registrado', populationDestinationReferralSessions: 'Sesiones de referencia del destino',
      discrepancy: 'Diferencia',
      noFamilyData: 'No hay registros compatibles en este período.',
      followDestination: 'Seguir destino',
      followSource: 'Seguir origen',
      moreHistory: 'Cargar más registros',
      historyLoading: 'Cargando registros…',
      historyError: 'No se pudieron cargar más registros. Intentá de nuevo.',
      historyChanged: 'Cambió el historial de la fuente. Volvé a cargar este período para continuar.',
      historyReload: 'Volver a cargar el período',
      context: 'Contexto',
      date: 'Fecha',
      postDate: 'Fecha de publicación',
      postPeriod: 'Fechas de publicación', capturePeriod: 'Fechas de captura',
      lifetimePostCounters: 'Contadores acumulados de estos posts',
      lifetimePostViews: 'Vistas acumuladas de estos posts',
      views: 'Vistas',
      sessions: 'Sesiones',
      clicks: 'Clics',
      traffic: 'Tráfico',
      inbound: 'Entradas',
      outbound: 'Salidas',
      period: 'Período',
      coverage: 'Cobertura',
      current: 'Estado actual',
      published: 'Último resumen publicado',
      upToDate: 'Actualizado',
      pending: 'Publicación pendiente',
      unverified: 'Comparación no comprobada',
      metrics: 'Métricas',
      noSelection: 'Selecciona una relación para conservar aquí su evidencia.',
      selectedNode: 'Superficie seleccionada',
      allLanguages: 'Ambos',
      english: 'Inglés',
      spanish: 'Español',
      unassigned: 'Sin asignar',
      category: { exposure: 'Exposición', consumption: 'Consumo', traffic: 'Tráfico', growth: 'Crecimiento' },
      metricNames: { books: 'Libros', courses: 'Cursos', deliveries: 'Entregas', recordings: 'Grabaciones', 'ga4-new': 'Usuarios nuevos', 'ga4-returning': 'Usuarios recurrentes', 'ga4-unassigned': 'Usuarios sin asignar', 'active-subscriptions': 'Suscripciones activas', 'subscription-change': 'Cambio de suscripciones', 'article-counters': 'Contadores de artículos',
        'verified-account-stock': 'Cuentas verificadas actuales, incluidas las deshabilitadas, administrativas y de prueba',
        'robot-account-stock': 'Stock de cuentas verificadas (cuentas actuales)',
        'robot-account-creations-24h': 'Cuentas verificadas vigentes creadas (24 h)',
        'robot-account-creations-72h': 'Cuentas verificadas vigentes creadas (72 h)',
        'robot-account-creations-168h': 'Cuentas verificadas vigentes creadas (168 h)',
        'robot-account-activity-24h': 'Actividad de cuentas por último acceso (24 h)',
        'robot-account-activity-72h': 'Actividad de cuentas por último acceso (72 h)',
        'robot-account-activity-168h': 'Actividad de cuentas por último acceso (168 h)',
        'robot-bedrock-cost-24h': 'Costo de Amazon Bedrock (24 h)',
        'robot-bedrock-cost-72h': 'Costo de Amazon Bedrock (72 h)',
        'robot-bedrock-cost-168h': 'Costo de Amazon Bedrock (168 h)' },
      observation: 'Evidencia',
      medium: 'medio',
      campaign: 'campaña',
      publicReach: 'Alcance publicado',
      confirmedReach: 'Alcance confirmado',
      publicLink: 'Abrir estadísticas públicas',
      periodNames: {
        total: 'Total registrado', '7d': 'Últimos 7 días', '30d': 'Últimos 30 días',
        '90d': 'Últimos 90 días', '12m': 'Últimos 12 meses', ytd: 'Año hasta la fecha'
      },
      formatNames: { articles: 'Artículos', talks: 'Charlas', recordings: 'Grabaciones', attendance: 'Asistencia', all: 'Combinado', books: 'Libros', newsletter: 'Boletín' },
      modeHistory: 'Qué pasó', modeForecast: 'Pronóstico', modeComparison: 'Qué conviene hacer',
      graphForecastEyebrow: 'Rutas del pronóstico', graphForecastHeading: 'Tráfico esperado y crecimiento del destino', graphHistoryEyebrow: 'Relaciones dirigidas', graphHistoryHeading: 'Tráfico de entrada y salida', editForecast: 'Editar los supuestos de esta actividad',
      combinedGuidance: 'Los aportes conocidos por idioma siguen visibles; la unión combinada es parcial cuando falta el solapamiento.',
      forecastTitle: 'Pronóstico y comparación por esfuerzo', forecastIntro: 'Estima cada actividad durante sus primeros 30 días o su primer año. Conserva visibles los datos y supuestos.',
      forecastLoading: 'Cargando pronóstico…', forecastReady: 'Pronóstico cargado.', forecastError: 'No se pudo cargar el pronóstico. Intenta de nuevo.', forecastResuming: 'Iniciando la base de datos… Reintentando…', forecastBusy: 'La base de datos está ocupada. Reintentando…',
      horizon: 'Edad del contenido', first30: 'Primeros 30 días', first365: 'Primer año', outcome: 'Resultado', reachOutcome: 'Alcance estimado', newPeopleOutcome: 'Personas nuevas estimadas', growthOutcome: 'Crecimiento del destino', destination: 'Destino', sort: 'Orden', sortTotal: 'Impacto total', sortPerHour: 'Impacto por hora', surface: 'Superficie de publicación', allSurfaces: 'Todas las superficies', articleBasis: 'Evidencia del artículo', articleBasisStrict: 'Muestra medida estricta', articleBasisEstimated: 'Estimación histórica', articleInventory: 'Artículos', articleInventoryIntro: 'Elegí un artículo del catálogo completo de esta superficie. Los artículos sin tráfico siguen disponibles.', articleDetail: 'Evidencia del artículo', articleBack: 'Volver al catálogo de artículos', articleId: 'ID de publicación', articleUrl: 'URL pública', articleDates: 'Fecha de publicación', articleStats: 'Estadísticas de la muestra', articlePaths: 'Rutas de publicación', articleInbound: 'Sesiones de entrada', articleClicks: 'Clics diarios', articleObservations: 'Observaciones de la publicación', articleObservationPeriod: 'Período medido', articleObservationDate: 'Fecha de observación', articleProvenance: 'Evidencia', articleLanguageIndependence: 'El rendimiento se muestra por fuente e idioma del contenido. No se infiere si es original o traducción ni se transfiere rendimiento entre ambos.', articleSum: 'Suma', articleMean: 'Media', articleMedian: 'Mediana', articleZeros: 'Ceros confirmados', articleExclusions: 'Evidencia excluida', articleNoTraffic: 'No hay tráfico confirmado en este período.', articleNoInbound: 'No hay sesiones de entrada medidas independientemente en este período.', articleNoClicks: 'No hay clics medidos independientemente en este período.', articleNoObservations: 'No hay observaciones de la publicación en este período.', articleNoRoutes: 'No hay una ruta de publicación acreditada.', articleNoInventory: 'No hay un catálogo de artículos para esta superficie.',
      total: 'Total', hours: 'Horas', perHour: 'Por hora', sample: 'Muestra', basis: 'Base', provenance: 'Procedencia', branches: 'Ramas del pronóstico', selectedActivity: 'Actividad seleccionada', noForecastRows: 'Ninguna actividad coincide con estos filtros.', unknownForecast: 'Resultado desconocido o parcial', noDestination: 'Elegí un destino para crecimiento.', manualAssumption: 'Supuesto manual', automaticRate: 'Tasa automática', rateStatus: 'Estado de la tasa', matchedSample: 'Muestras coincidentes', matchedDenominator: 'Denominador coincidente', missingReason: 'Motivo', orderedContext: 'Contexto ordenado', moveUp: 'Subir', moveDown: 'Bajar',
      forecastInputs: 'Entradas del pronóstico', forecastInputsIntro: 'Los supuestos y esfuerzos privados afectan sólo los pronósticos. Guardar no publica.', forecastActivities: 'Actividades', forecastAssumptions: 'Supuestos', forecastEffort: 'Esfuerzo del pronóstico (minutos)', addForecastActivity: 'Agregar actividad', addForecastAssumption: 'Agregar supuesto', addForecastEffort: 'Agregar esfuerzo del pronóstico', addForecastTalkEffort: 'Agregar esfuerzo de charla', noForecastActivities: 'No hay actividades personalizadas.', noForecastAssumptions: 'No hay supuestos.', noForecastEffort: 'No hay filas de esfuerzo del pronóstico.', activityType: 'Tipo', surfaceId: 'ID de superficie', title: 'Título', sourceLanguage: 'Idioma de origen', targetLanguage: 'Idioma de destino', assumptionKind: 'Tipo de supuesto', assumptionValue: 'Valor', unit: 'Unidad', inputUnit: 'Unidad de entrada', outputUnit: 'Unidad de salida', assumptionSource: 'Fuente', assumptionDestination: 'Destino', activityId: 'ID de actividad', minutes: 'Minutos',
      noPublicReach: 'No hay alcance publicado para este idioma.',
      periodBreakdown: 'Desglose por períodos', articleUnassignedQuantity: 'Algunas cantidades medidas no tienen idioma confirmado; este total del idioma seleccionado las excluye.',
      indirectContext: 'Indirecta',
      missingMetric: 'Métrica no disponible',
      lastData: 'Último dato',
      reportStatus: 'Estado',
      reportInterval: 'Intervalo del reporte',
      qualification: 'Calificación',
      partialDays: 'días parciales',
      noReport: 'Sin reporte compatible',
      observedLowerBound: 'Mínimo observado',
      controlledSignupNote: 'Incluye dos altas de prueba del 7 de diciembre de 2026.',
      robotFirstDay: 'Las vistas del 7 de diciembre de 2026 pueden incluir duplicados entre las 11:27 y las 12:00, hora de Córdoba.',
      reportNames: { traffic: 'Tráfico', sessions: 'Sesiones', inbound: 'Sesiones de entrada', outbound: 'Clics de salida', visitors: 'Visitantes', books: 'Libros', courses: 'Cursos', deliveries: 'Entregas', recordings: 'Grabaciones', 'verified-signups': 'Altas verificadas', postStats: 'Rendimiento de posts', emailActivity: 'Actividad de email', subscriptionSignups: 'Altas de suscriptores', subscriptionStock: 'Suscripciones activas', counterSnapshot: 'Contadores de artículos', editions: 'Ediciones del boletín', promotions: 'Promociones del boletín', 'robot-product': 'Producto de Robot Runner' },
      qualificationNames: { sampled: 'muestreo', thresholding: 'umbral', 'other-row': 'otras filas' },
      assumptionNames: { 'site-average-clicks-per-session': 'Promedio de clics por sesión del sitio', 'missing-compatible-cohort': 'Falta la cohorte compatible' },
      forecastReasons: { 'repeated-source-contribution': 'No se pueden deduplicar aportes repetidos de una misma superficie.', 'incremental-before-union': 'El aporte incremental aparece antes de su unión de origen.', 'missing-overlap': 'Falta el solapamiento entre las fuentes.', 'pairwise-overlap-underdetermined': 'Los solapamientos por pares no definen esta unión.', 'missing-contribution': 'Falta un aporte.' },
      arrivalReasons: { 'arrival-lacks-article-attribution': 'Se desconoce el artículo de procedencia.', 'arrival-coverage-partial-and-lacks-article-attribution': 'Se desconoce el artículo de procedencia y la captura es parcial.', 'arrival-coverage-missing': 'La cobertura de captura no está disponible y se desconoce el artículo de procedencia.' },
      cohortReasons: { 'newsletter-edition-unverified': 'Este registro no acredita una edición verificada', 'partial': 'Sólo parte del período tiene cobertura confirmada', 'coverage-partial': 'Sólo parte del período tiene cobertura confirmada', 'before-history': 'El período empieza antes del historial disponible', 'immature-window': 'El período sigue abierto', 'publication-date-invalid': 'Falta una fecha de publicación válida', 'missing-dated-cohort': 'No hay mediciones para ese período desde la publicación', 'cumulative-counter-not-age-aligned': 'El acumulado carece de un período compatible', 'undated-native-counter': 'El contador carece de un período', 'age-window-mismatch': 'Las fechas de la medición difieren de las del período', 'observation-partial': 'La observación tiene cobertura parcial', 'missing-attendance': 'Falta el dato de asistencia de esta ocurrencia', 'value-invalid': 'Falta un valor medido', 'content-path-invalid': 'Falta una ruta válida de la publicación', 'unresolved-language-quantity': 'Una cantidad medida no tiene idioma confirmado', 'null-quantity': 'Algunas filas de origen no tienen una cantidad confirmada' },
      cohortSamples: 'Muestras medidas', cohortExclusions: 'Mediciones excluidas', arrivalEvidence: 'Sesiones en destino',
      loadMoreEvidence: 'Cargar más evidencia', evidenceLoading: 'Cargando evidencia...', evidenceError: 'No se pudo cargar la evidencia.', evidenceRetry: 'Reintentar evidencia',
      outboundEvidence: 'Clics de salida', missingRateDenominator: 'Falta un conteo comparable de vistas',
      clicksPerView: 'clics por vista',
      pathAttributionMissing: 'Hay fechas sin una ruta verificada para esta publicación',
      attendanceModeMissing: 'No se pudo verificar la modalidad de la charla',
      arrivalScope: 'Estas sesiones identifican el sitio de origen. Se desconoce el artículo de procedencia.',
      matchedCohort: 'Cohorte coincidente',
      siteCohort: 'sesiones completas del sitio',
      denominator: 'Denominador',
      rate: 'Tasa promedio',
      editorTitle: 'Observaciones y esfuerzo privados',
      editorIntro: 'Las observaciones nuevas son privadas hasta seleccionarlas y solicitar publicación.',
      inputLoading: 'Cargando entradas privadas…',
      inputLoaded: 'Entradas privadas cargadas.',
      inputLoadError: 'No se pudieron cargar las entradas privadas. Intenta de nuevo.',
      inputSaved: 'Guardado privado.',
      inputSaving: 'Guardando borrador privado…',
      inputUnsaved: 'Borrador sin guardar',
      inputRecovered: 'Guardado confirmado tras reconectar.',
      inputUnconfirmed: 'No se pudo confirmar el guardado. Se conserva el borrador; recarga lo guardado para reaplicar.',
      inputReloaded: 'Últimas entradas guardadas cargadas; se conserva el borrador actual.',
      inputSaveError: 'No se guardó el borrador privado.',
      inputConflict: 'Conflicto: recarga las entradas guardadas y reaplica este borrador.',
      inputPending: 'Guardado; publicación pendiente.',
      inputCurrent: 'La publicación actual coincide con la selección guardada.',
      inputUnverified: 'No se pudo comprobar la publicación; se conserva lo guardado.',
      inputPublish: 'Publicación solicitada.',
      checking: 'comprobando…',
      replacements: 'reemplazos',
      scopes: 'ámbitos',
      languages: 'idiomas',
      unitsLabel: 'unidades',
      datesLabel: 'fechas',
      horizonsLabel: 'horizontes',
      forecastActivitiesCount: 'actividades del pronóstico',
      forecastAssumptionsCount: 'supuestos del pronóstico',
      forecastEffortCount: 'filas de esfuerzo del pronóstico',
      previewObservationsCount: 'observaciones',
      previewEffortCount: 'filas de esfuerzo',
      inputPublishError: 'No se pudo solicitar la publicación. Intenta de nuevo.',
      inputPreviewReady: 'Vista previa lista.',
      inputPreviewError: 'La importación no es válida y no se aplicó.',
      inputDuplicate: 'La importación tiene identidades duplicadas.',
      inputApply: 'Importación aplicada al borrador.',
      privateOnly: 'Privado por defecto',
      save: 'Guardar',
      cancel: 'Cancelar',
      reload: 'Recargar versión guardada',
      remove: 'Quitar',
      publish: 'Solicitar publicación',
      verification: 'Comprobación',
      preview: 'Vista previa',
      apply: 'Aplicar importación',
      importLabel: 'Importar JSON',
      observations: 'Observaciones medidas',
      selection: 'Selección pública',
      effort: 'Esfuerzo (minutos)',
      addObservation: 'Agregar observación',
      addEffort: 'Agregar fila de esfuerzo',
      noObservations: 'No hay observaciones en este borrador.',
      noEffort: 'No hay filas de esfuerzo en este borrador.',
      selected: 'Seleccionada para publicar',
      notSelected: 'Sólo privada',
      metric: 'Métrica',
      observationMetrics: { 'builder-article-views': 'Vistas de artículos en Builder', 'talk-attendance': 'Asistencia a charlas', 'recording-views': 'Vistas de grabaciones', 'content-performance': 'Rendimiento de contenido' },
      scopeId: 'ID de ámbito',
      identity: 'ID',
      source: 'Fuente',
      observedAt: 'Fecha de observación (UTC)',
      startDate: 'Fecha inicial',
      endDate: 'Fecha final',
      viewsEnglish: 'Vistas EN',
      viewsSpanish: 'Vistas ES',
      count: 'Cantidad',
      videoId: 'ID de video',
      deliveryIds: 'IDs de entrega',
      evidence: 'Evidencia',
      coverageLabel: 'Cobertura',
      contentId: 'Identidad del contenido',
      evidenceSource: 'Fuente del informe',
      measure: 'Métrica',
      language: 'Idioma',
      value: 'Valor',
      timeZone: 'Zona horaria',
      contentMeasures: { 'article-views': 'Vistas del artículo', 'post-impressions': 'Impresiones del post', 'members-reached': 'Miembros alcanzados', clicks: 'Clics', followers: 'Seguidores', sales: 'Ventas', learners: 'Personas que aprendieron' },
      talk: 'ID de charla',
      delivery: 'ID de entrega',
      mode: 'Modalidad de entrega',
      prepared: 'Estado de preparación',
      ready: 'Preparada',
      newActivity: 'Actividad nueva',
      preparation: 'Preparación',
      deliveryMinutes: 'Entrega',
      travel: 'Viaje',
      unitsMinutes: 'minutos',
      previewSummary: 'Vista previa',
      units: { opens: 'aperturas', delivered: 'entregas', subscribers: 'suscriptores', views: 'vistas', 'article-views': 'vistas del artículo', sessions: 'sesiones', inbound: 'entradas', outbound: 'clics de salida', clicks: 'clics', impressions: 'impresiones', members: 'miembros alcanzados', followers: 'seguidores', sales: 'ventas', learners: 'personas que aprendieron', subscriptions: 'suscripciones', events: 'eventos', attendances: 'asistencias', people: 'personas', visits: 'visitas', accounts: 'cuentas', signups: 'altas', items: 'elementos', hours: 'horas', 'verified-signups': 'altas verificadas', users: 'personas', usd: 'USD', 'views-and-attendances': 'vistas y asistencias' },
      surfaces: {
        'personal-site': 'guilleojeda.com', 'simple-aws': 'Simple AWS', 'cloudy-things': 'Cloudy Things',
        'donde-aprendo-aws': 'Dónde Aprendo AWS', robot: 'Robot Runner', 'builder-center': 'AWS Builder Center',
        linkedin: 'LinkedIn', 'linkedin-articles': 'LinkedIn', caylent: 'Caylent', talks: 'Charlas y grabaciones', books: 'Libros y curso', course: 'Curso',
        'aws-for-engineers': 'AWS for Engineers', 'dev-community': 'DEV Community', spainclouds: 'SpainClouds', hackernoon: 'HackerNoon',
        search: 'Buscadores', direct: 'Tráfico directo', 'unknown-referral': 'Otros orígenes', 'other-external': 'Otros sitios'
      }
    }
  };

  function localeCopy() {
    return copy[root.dataset?.audienceLocale === 'es' ? 'es' : 'en'];
  }

  function localizeDashboard() {
    var selected = new URLSearchParams(window.location.search || '').get('locale');
    if (selected === 'en' || selected === 'es') root.dataset.audienceLocale = selected;
    var locale = root.dataset.audienceLocale === 'en' ? 'en' : 'es';
    if (document.documentElement) document.documentElement.lang = locale;
    document.querySelectorAll('[data-audience-ui-language]').forEach(function (link) {
      if (link.getAttribute('data-audience-ui-language') === locale) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    if (locale === 'en') {
      document.querySelectorAll('[data-audience-en]').forEach(function (element) {
        element.textContent = element.getAttribute('data-audience-en');
      });
      document.querySelectorAll('[data-audience-en-label]').forEach(function (element) {
        element.setAttribute('aria-label', element.getAttribute('data-audience-en-label'));
      });
    }
    if (searchControl) {
      searchControl.setAttribute('placeholder', localeCopy().searchPlaceholder);
      searchControl.setAttribute('aria-label', localeCopy().searchSurface);
    }
    if (mapControl) setText(mapControl, localeCopy().showCompleteMap);
  }

  function text(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback || '';
    return String(value);
  }

  function own(value, key) {
    return Boolean(value && typeof value === 'object' && Object.hasOwn(value, key));
  }

  function versionValue(data) {
    var versions = data && data.versions && typeof data.versions === 'object' ? data.versions : data;
    return versions && versions.calculationVersion;
  }

  function candidateVersionIsCurrent(data) {
    if (!readOnly) return true;
    return String(versionValue(data)) === String(candidateCalculationVersion);
  }

  function semanticVersionForEdge(edge) {
    // v6 direct edges have no parent measurement.  An older S3 edge has a
    // copied value/unit on the edge and remains readable by the operative
    // client when the response has no candidate calculation version.  Once a
    // v6 response is selected, any observation-bearing edge is strict, even
    // if a malformed server response also copied parent fields.
    return semanticV5 && edge && Array.isArray(edge.observations);
  }

  function measurementPeriod(row) {
    if (!row || typeof row !== 'object') return null;
    var period = row.period;
    if (period && typeof period === 'object') {
      if (Array.isArray(period.intervals)) {
        return { intervals: period.intervals.map(function (interval) {
          if (!interval || typeof interval !== 'object') return null;
          return { start: interval.start, endExclusive: interval.endExclusive };
        }) };
      }
      var periodStart = period.start || period.startDate || period.from;
      if (period.endExclusive) return { start: periodStart, endExclusive: period.endExclusive };
      var periodEnd = period.end || period.endDate || period.to;
      if (periodStart || periodEnd) return { start: periodStart, end: periodEnd };
    }
    if (typeof period === 'string' && period) return { label: period };
    var start = row.start || row.startDate || row.periodStart;
    var end = row.end || row.endDate || row.periodEnd;
    if (start || end) return { start: start, end: end };
    return null;
  }

  function measurementPeriodComplete(period, intervalsOnly) {
    if (!period) return false;
    if (Array.isArray(period.intervals)) {
      return period.intervals.length > 0 && period.intervals.every(function (interval) {
        return interval && typeof interval.start === 'string' && interval.start &&
          typeof interval.endExclusive === 'string' && interval.endExclusive;
      });
    }
    if (period.endExclusive) return !intervalsOnly && Boolean(period.start && period.endExclusive);
    return !intervalsOnly && Boolean(period.label || period.start || period.end);
  }

  function measurementObservedAtValue(value) {
    if (typeof value !== 'string' || !value) return null;
    var normalized = null;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/u.test(value)) normalized = value;
    else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/u.test(value)) normalized = value.replace(' ', 'T') + 'Z';
    if (!normalized || !Number.isFinite(Date.parse(normalized))) return null;
    return normalized;
  }

  function measurementOwnFields(row, strict, options) {
    options = options || {};
    if (!strict) return true;
    var period = measurementPeriod(row);
    var complete = own(row, 'value') && own(row, 'unit') && row.unit !== null && row.unit !== '' &&
      own(row, 'status') && row.status !== null && row.status !== '' &&
      own(row, 'coverage') && row.coverage !== null && row.coverage !== '' &&
      own(row, 'basis') && row.basis !== null && row.basis !== '' &&
      measurementPeriodComplete(period, Boolean(options.arrival)) && own(row, 'language') && row.language !== null && row.language !== '' &&
      own(row, 'timeZone') && row.timeZone !== null && row.timeZone !== '' &&
      own(row, 'population') && row.population !== null && row.population !== '';
    if (!complete || !options.arrival) return complete;
    var population = row.population;
    return own(row, 'quantityStatus') && row.quantityStatus !== null && row.quantityStatus !== '' &&
      own(row, 'windowTimeZone') && row.windowTimeZone !== null && row.windowTimeZone !== '' &&
      own(row, 'languageRole') && row.languageRole !== null && row.languageRole !== '' &&
      own(row, 'languageBasis') && row.languageBasis !== null && row.languageBasis !== '' &&
      Array.isArray(row.languageBases) &&
      own(row, 'observedAt') && (row.observedAt === null
        ? (row.value === null && (['unknown', 'unavailable'].includes(row.status) || ['unknown', 'unavailable'].includes(row.quantityStatus)))
        : Boolean(measurementObservedAtValue(row.observedAt))) &&
      own(row, 'reason') && row.reason !== null && row.reason !== '' &&
      population && typeof population === 'object' && !Array.isArray(population) &&
      own(population, 'kind') && population.kind !== null && population.kind !== '' &&
      own(population, 'source') && population.source !== null && population.source !== '' &&
      own(population, 'destination') && population.destination !== null && population.destination !== '' &&
      own(population, 'referringArticle') && population.referringArticle !== null && population.referringArticle !== '';
  }

  function measurementError() {
    return localeCopy().measurementIncomplete;
  }

  function measurementStatusText(row, strict, options) {
    options = options || {};
    if (strict && (!own(row, 'status') || !own(row, 'coverage'))) return measurementError();
    var status = own(row, 'status') ? row.status : row.coverage;
    var coverage = own(row, 'coverage') ? row.coverage : row.status;
    var parts = [];
    if (status !== undefined && status !== null && status !== '') parts.push((options.statusLabel ? options.statusLabel + ': ' : '') + coverageText(status));
    if (coverage !== undefined && coverage !== null && coverage !== '' && (options.alwaysCoverage || coverage !== status)) {
      parts.push((options.coverageLabel || localeCopy().coverage) + ': ' + coverageText(coverage));
    }
    return parts.join(', ');
  }

  function arrivalLanguageRoleText(value) {
    return value === 'landing-content' ? localeCopy().landingContent : text(value, localeCopy().unknown);
  }

  function arrivalLanguageBasisText(value) {
    if (value === 'mixed') return localeCopy().languageBasisMixed;
    if (value === 'selection') return localeCopy().languageBasisSelection;
    if (value === 'legacy') return localeCopy().languageBasisLegacy;
    if (value === 'native') return localeCopy().languageSourceNative;
    if (value === 'path') return localeCopy().languageSourcePath;
    return text(value, localeCopy().unknown);
  }

  function arrivalLanguageSourceText(value) {
    if (value === 'native') return localeCopy().languageSourceNative;
    if (value === 'path') return localeCopy().languageSourcePath;
    if (value === 'legacy') return localeCopy().languageSourceLegacy;
    return text(value, localeCopy().unknown);
  }

  function arrivalPopulationKindText(value) {
    if (value === 'destination-referral-sessions') return localeCopy().populationDestinationReferralSessions;
    return text(value, localeCopy().unknown);
  }

  function measurementPeriodText(row, strict) {
    var period = measurementPeriod(row);
    if (!period) return strict ? measurementError() : '';
    if (period.label) return period.label;
    if (Array.isArray(period.intervals)) {
      var intervals = period.intervals.map(function (interval) {
        return interval && interval.start && interval.endExclusive ? interval.start + ' ' + localeCopy().measurementIntervalConnector + ' ' + interval.endExclusive + ' ' + localeCopy().measurementExclusiveEnd : null;
      }).filter(Boolean);
      return intervals.length === period.intervals.length && intervals.length
        ? intervals.join('; ')
        : strict ? measurementError() : '';
    }
    if (period.endExclusive) {
      if (!period.start) return strict ? measurementError() : '';
      return period.start + ' ' + localeCopy().measurementIntervalConnector + ' ' + period.endExclusive + ' ' + localeCopy().measurementExclusiveEnd;
    }
    return [period.start, period.end].filter(Boolean).join(strict ? ' - ' : '–') || (strict ? measurementError() : '');
  }

  function formatMeasurement(row, options) {
    options = options || {};
    var strict = Boolean(options.strict);
    if (!row || typeof row !== 'object' || !measurementOwnFields(row, strict, options)) return measurementError();
    var unit = own(row, 'unit') ? row.unit : options.fallbackUnit;
    var parts = [valueText(own(row, 'value') ? row.value : null, unit)];
    var statusRow = options.statusField && own(row, options.statusField)
      ? Object.assign({}, row, { status: row[options.statusField] }) : row;
    var status = measurementStatusText(statusRow, strict, options.statusOptions);
    if (status) parts.push(status);
    var period = measurementPeriodText(row, strict);
    if (period) parts.push(period);
    if (options.arrival) {
      parts.push(localeCopy().basis + ': ' + basisText(row.basis));
      parts.push(localeCopy().measurementLanguage + ': ' + languageText(row.language));
      parts.push(localeCopy().measurementLanguageRole + ': ' + arrivalLanguageRoleText(row.languageRole));
      var languageBases = Array.isArray(row.languageBases) ? row.languageBases.filter(Boolean).map(arrivalLanguageSourceText).join(', ') : '';
      parts.push(localeCopy().measurementLanguageBasis + ': ' + arrivalLanguageBasisText(row.languageBasis) + (languageBases ? ' (' + languageBases + ')' : ''));
      var population = row.population;
      var referringArticle = population && population.referringArticle === 'unidentified'
        ? localeCopy().unknownReferringArticle : text(population && population.referringArticle, localeCopy().unknownReferringArticle);
      parts.push(localeCopy().measurementPopulation + ': ' + surfaceText(population.source) + ' -> ' + surfaceText(population.destination) + ', ' + localeCopy().measurementReferringArticle + ': ' + referringArticle);
      if (population.kind) parts.push(localeCopy().measurementPopulationKind + ': ' + arrivalPopulationKindText(population.kind));
      parts.push(localeCopy().measurementDestinationTimeZone + ': ' + text(row.timeZone));
      parts.push(localeCopy().measurementWindowTimeZone + ': ' + text(row.windowTimeZone));
      parts.push(localeCopy().measurementObservedAt + ': ' + text(measurementObservedAtValue(row.observedAt), localeCopy().unknown));
      var reasons = Array.isArray(row.reasons) ? row.reasons.map(function (reason) {
        return (localeCopy().cohortReasons || {})[reason] || forecastReasonText(reason);
      }).filter(Boolean) : [];
      if (reasons.length) parts.push(localeCopy().missingReason + ': ' + reasons.join(', '));
      if (row.reason) parts.push(localeCopy().measurementAttribution + ': ' + ((localeCopy().arrivalReasons || {})[row.reason] || forecastReasonText(row.reason)));
    } else {
      if (own(row, 'basis') && row.basis !== undefined && row.basis !== null && row.basis !== '') parts.push(basisText(row.basis));
      if (own(row, 'language') && row.language !== undefined && row.language !== null && row.language !== '') parts.push(languageText(row.language));
      if (own(row, 'timeZone') && row.timeZone) parts.push(row.timeZone);
    }
    if (!options.arrival && own(row, 'population') && row.population) {
      var population = typeof row.population === 'object' && row.population.label ? row.population.label : null;
      if (population) parts.push(text(population));
    }
    return parts.filter(Boolean).join(', ');
  }

  function displayMeasurement(value, fallbackUnit, strict) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return formatMeasurement(value, { strict: strict });
    }
    if (strict && value !== null && value !== undefined) return measurementError();
    return valueText(value, fallbackUnit);
  }

  function metricLatestText(metric, latest) {
    if (semanticV5 && measurementOwnFields(latest, true)) return formatMeasurement(latest, { strict: true });
    var parts = [];
    var period = measurementPeriod(latest);
    if (period) parts.push(period.label || [period.start, period.end].filter(Boolean).join(' - '));
    parts.push(valueText(latest && latest.value, latest && latest.unit || metric && metric.unit));
    if (latest && (latest.status || latest.coverage)) parts.push(coverageText(latest.status || latest.coverage));
    if (latest && (latest.observedAt || latest.asOf)) parts.push(latest.observedAt || latest.asOf);
    if (latest && latest.timeZone) parts.push(latest.timeZone);
    return parts.filter(Boolean).join(', ');
  }

  function primaryMeasurement(edge) {
    if (edge && Array.isArray(edge.observations) && edge.observations.length) return edge.observations[0];
    return edge || null;
  }

  function observationList(edge) {
    return edge && Array.isArray(edge.observations) ? edge.observations.filter(function (row) {
      return row && typeof row === 'object';
    }) : [];
  }

  function formatObservationBreakdown(row, strict) {
    if (!row || !row.breakdown || typeof row.breakdown !== 'object') return '';
    var entries = Array.isArray(row.breakdown) ? row.breakdown : Object.keys(row.breakdown).sort().map(function (key) {
      var value = row.breakdown[key];
      return value && typeof value === 'object' ? Object.assign({ language: key }, value) : { language: key, value: value };
    });
    return entries.map(function (entry) {
      if (!entry || typeof entry !== 'object') return measurementError();
      if (!own(entry, 'language') && own(entry, 'key')) entry.language = entry.key;
      if (!strict) return languageText(entry.language) + ': ' + valueText(entry.value, entry.unit || row.unit);
      return formatMeasurement(entry, { strict: true });
    }).join(', ');
  }

  function formatObservationOrigins(row, strict) {
    if (!row || !Array.isArray(row.origins) || !row.origins.length) return '';
    return row.origins.map(function (origin) {
      if (!origin || typeof origin !== 'object') return measurementError();
      if (!strict) return surfaceText(origin.peer || origin.source || origin.id) + ': ' + valueText(origin.value, origin.unit || row.unit);
      return surfaceText(origin.peer || origin.source || origin.id) + ': ' + formatMeasurement(origin, { strict: true });
    }).join(', ');
  }

  function valueText(value, unit) {
    if (value === null || value === undefined || value === 'unknown') return localeCopy().unknown;
    if (typeof value === 'number' && Number.isFinite(value)) {
      if (unit === 'usd' || unit === 'USD') {
        return new Intl.NumberFormat(root.dataset?.audienceLocale || undefined, {
          style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6
        }).format(value);
      }
      var label = localeCopy().units[unit] || unit;
      if (value === 1 && readOnly) {
        var singular = root.dataset.audienceLocale === 'en'
          ? { views: 'view', 'article-views': 'article view', sessions: 'session', inbound: 'arrival', clicks: 'click', users: 'user' }
          : { views: 'vista', 'article-views': 'vista del artículo', sessions: 'sesión', inbound: 'entrada', clicks: 'clic', users: 'usuario' };
        label = singular[unit] || label;
      }
      return new Intl.NumberFormat(root.dataset?.audienceLocale).format(value) + (label ? ' ' + label : '');
    }
    return text(value, localeCopy().unknown);
  }

  function languageText(value) {
    var labels = localeCopy();
    if (value === 'en') return labels.english;
    if (value === 'es') return labels.spanish;
    if (value === 'all') return labels.allLanguages;
    if (value === 'unassigned' || value === 'unknown') return labels.unassigned;
    return text(value, labels.unassigned);
  }

  function categoryText(value) {
    return localeCopy().category[value] || text(value, localeCopy().metrics);
  }

  function qualificationText(value) {
    var labels = localeCopy().qualificationNames;
    return labels[value] || text(value, localeCopy().qualification);
  }

  function qualificationList(value) {
    if (Array.isArray(value)) return value.map(qualificationText);
    if (typeof value === 'string') return [qualificationText(value)];
    if (value && typeof value === 'object') {
      var result = [];
      var labels = localeCopy().qualificationNames || {};
      var keyText = function (key) { return labels[key] || key; };
      var add = function (item, key) {
        if (Array.isArray(item)) {
          item.forEach(function (child) { add(child, key); });
          return;
        }
        if (item && typeof item === 'object') {
          Object.keys(item).forEach(function (childKey) { add(item[childKey], childKey); });
          return;
        }
        if (key === 'partialDays' || !item) return;
        if (typeof item === 'string') {
          result.push(key === 'provider' ? qualificationText(item) : keyText(key) + ': ' + item);
          return;
        }
        result.push(keyText(key));
      };
      Object.keys(value).forEach(function (key) { add(value[key], key); });
      return result.filter(function (item, index) { return result.indexOf(item) === index; });
    }
    return [];
  }

  function assumptionText(value) {
    return localeCopy().assumptionNames[value] || localeCopy().unknown;
  }

  function forecastReasonText(value) {
    return localeCopy().forecastReasons && localeCopy().forecastReasons[value]
      ? localeCopy().forecastReasons[value] : text(value, localeCopy().unknown);
  }

  function rateText(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return localeCopy().unknown;
    return new Intl.NumberFormat(root.dataset?.audienceLocale, { maximumFractionDigits: 3 }).format(value);
  }

  function indirectCohortText(edge) {
    if (edge.assumption === 'site-average-clicks-per-session') {
      var range = edge.start && edge.end ? ' · ' + edge.start + '–' + edge.end : '';
      return localeCopy().siteCohort + ' · ' + languageText(edge.language) + range;
    }
    return localeCopy().unknown;
  }

  function metricText(value) {
    var labels = localeCopy();
    return labels[value] || text(value, value);
  }

  function metricLabel(metric) {
    var labels = localeCopy();
    if (metric?.period === 'publication-cohort' && metric.counter === 'lifetime') return labels.lifetimePostViews;
    return labels.metricNames[metric && metric.label] || labels.reportNames[metric && metric.label] ||
      labels.contentMeasures[metric && metric.label] || text(metric && metric.label, labels.metrics);
  }

  function periodText(value) {
    return localeCopy().periodNames[value] || text(value, localeCopy().period);
  }

  function formatText(value) {
    return localeCopy().formatNames[value] || text(value, value);
  }

  function basisText(value) {
    if (value === 'strict') return localeCopy().articleBasisStrict;
    if (value === 'estimated') return localeCopy().estimated;
    if (value === 'conditional') return localeCopy().estimated;
    if (value === 'owner-assumption') return localeCopy().manualAssumption;
    if (value === 'observed-ga4') return localeCopy().automaticRate;
    if (value === 'observed' || value === 'manual') return localeCopy().observed;
    return text(value, localeCopy().unknown);
  }

  function rateStatusText(value) {
    return coverageText(value);
  }

  function coverageText(value) {
    if (value === 'complete') return localeCopy().complete;
    if (value === 'estimated' || value === 'manual') return localeCopy().estimated;
    if (value === 'partial') return localeCopy().partial;
    if (value === 'unknown' || value === 'unavailable' || value === 'missing') return localeCopy().unavailable;
    return text(value, localeCopy().unknown);
  }

  function setText(element, value) {
    if (element) element.textContent = text(value);
  }

  function makeElement(tag, className, content) {
    var element = document.createElement(tag);
    if (className) element.setAttribute('class', className);
    if (content !== undefined) element.textContent = text(content);
    return element;
  }

  function append(parent, child) {
    if (parent && child) parent.appendChild(child);
    return child;
  }

  function safeData(payload) {
    if (!payload || typeof payload !== 'object') return {};
    return payload.data && typeof payload.data === 'object' ? payload.data : payload;
  }

  function cloneValue(value) {
    if (value === null || value === undefined) return value;
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function inputCopy() {
    return localeCopy();
  }

  function localizeEditorChrome() {
    var labels = inputCopy();
    setText(inputTitle, labels.editorTitle);
    setText(inputIntro, labels.editorIntro);
    setText(inputObservationsTitle, labels.observations);
    setText(inputSelectionTitle, labels.selection);
    setText(inputEffortTitle, labels.effort);
    setText(inputImportTitle, labels.importLabel);
    setText(inputSaveControl, labels.save);
    setText(inputCancelControl, labels.cancel);
    setText(inputReloadControl, labels.reload);
    setText(inputPublishControl, labels.publish);
    setText(inputPreviewControl, labels.preview);
    setText(inputApplyControl, labels.apply);
    setText(inputAddObservationControl, labels.addObservation);
    setText(inputAddEffortControl, labels.addEffort);
    Array.prototype.forEach.call(inputStateLabels || [], function (label, index) {
      setText(label, [labels.inputSaved, labels.publish, labels.verification, labels.current][index] || '');
    });
  }

  function inputEndpoint() {
    return '/api/audience/inputs';
  }

  function publishEndpoint() {
    return '/api/audience/publish';
  }

  function responseHeader(response, name) {
    if (!response) return null;
    if (response.headers && typeof response.headers.get === 'function') return response.headers.get(name);
    if (response.headers) return response.headers[name] || response.headers[name.toLowerCase()] || null;
    return null;
  }

  function defaultSelection() {
    return { builderArticleViews: null, talkAttendance: [], recordingViews: [], contentPerformance: [] };
  }

  function emptyInputDocument() {
    return { schemaVersion: 1, observations: [], publicSelection: defaultSelection(), effort: [] };
  }

  function inputObservationIdentity(row, rawZone = false) {
    if (!row || typeof row !== 'object') return '';
    var metric = text(row.metric);
    if (metric === 'builder-article-views') {
      return [metric, row.sourceId, row.scopeId, row.startDate, row.observedAt].join('|');
    }
    if (metric === 'talk-attendance') {
      return [metric, Array.isArray(row.deliveryIds) ? row.deliveryIds.slice().sort().join(',') : ''].join('|');
    }
    if (metric === 'recording-views') {
      return [metric, row.videoId].join('|');
    }
    if (metric === 'content-performance') {
      var timeZone = rawZone === true ? row.timeZone : canonicalInputTimeZone(row.timeZone) || row.timeZone;
      var snapshotInstant = row.startDate === null && row.endDate === null ? row.observedAt : null;
      return JSON.stringify([metric, row.sourceId, row.contentId, row.measure, row.language, row.startDate, row.endDate,
        timeZone, row.source, snapshotInstant]);
    }
    return [metric, row.id].join('|');
  }

  function inputObservationRawIdentity(row) {
    return inputObservationIdentity(row, true);
  }

  function inputLegacyContentCollisionAllowed(row, priorRows, options, identity) {
    if (!row || row.metric !== 'content-performance' || !Array.isArray(priorRows) || priorRows.length === 0) return false;
    var raw = inputObservationRawIdentity(row);
    if (priorRows.some(function (prior) { return inputObservationRawIdentity(prior) === raw; })) return false;
    if (!options.strictCatalog) return true;
    var legacyRows = options.legacyInput && Array.isArray(options.legacyInput.observations)
      ? options.legacyInput.observations.filter(function (legacy) {
        return legacy && legacy.metric === 'content-performance' && identity(legacy) === identity(row);
      }) : [];
    var currentRows = priorRows.concat(row);
    return legacyRows.length >= currentRows.length && currentRows.every(function (current) {
      return legacyRows.some(function (legacy) { return sameInput(legacy, current); });
    });
  }

  function inputNaturalIdentityUsable(row, identity, label) {
    if (!row || typeof row !== 'object' || !identity) return false;
    if (label === 'observation') {
      if (row.metric === 'builder-article-views') return Boolean(row.sourceId && row.scopeId && row.startDate && row.observedAt && row.views && Number.isSafeInteger(row.views.en) && Number.isSafeInteger(row.views.es));
      if (row.metric === 'talk-attendance') return Array.isArray(row.deliveryIds) && row.deliveryIds.length > 0 && Number.isSafeInteger(row.count) && row.observedAt && row.source && row.evidence && row.coverage;
      if (row.metric === 'recording-views') return Boolean(row.videoId && Number.isSafeInteger(row.views) && row.observedAt && row.source && row.evidence);
      if (row.metric === 'content-performance') return Boolean(row.sourceId && row.contentId && row.measure && row.language && row.timeZone &&
        Number.isSafeInteger(row.value) && row.observedAt && row.source && row.evidence && row.coverage);
    }
    if (label === 'forecast-assumption') {
      if (!row.activityId || !row.horizon || !row.kind || !Object.hasOwn(row, 'value') || row.value === undefined || row.value === null) return false;
      if (row.kind === 'traffic-rate' || row.kind === 'overlap') return Boolean(row.source && row.destination);
      if (['reach-people', 'incremental-people'].includes(row.kind)) return Boolean(row.source);
      if (['eligible-people', 'conversion-rate'].includes(row.kind)) return Boolean(row.destination);
    }
    if (label === 'effort') return Boolean(row.talkId && (row.deliveryId === null
      ? Number.isSafeInteger(row.preparationMinutes)
      : row.deliveryId && Number.isSafeInteger(row.deliveryMinutes) && Number.isSafeInteger(row.travelMinutes)));
    return Boolean(identity(row));
  }

  function inputDraftRowKey(row, label) {
    if (!row || typeof row !== 'object') return label + ':missing';
    if (inputDraftRowKeys) {
      var existing = inputDraftRowKeys.get(row);
      if (existing) return existing;
      var generated = label + ':draft-' + (++inputDraftRowSequence);
      inputDraftRowKeys.set(row, generated);
      return generated;
    }
    return label + ':draft-' + (row.id || (++inputDraftRowSequence));
  }

  function inputMergeIdentity(row, identity, label) {
    var natural = identity(row);
    if (inputNaturalIdentityUsable(row, identity, label)) return 'natural:' + natural;
    if (row && row.id) return 'id:' + row.id;
    return 'draft:' + inputDraftRowKey(row, label);
  }

  function newInputRowId(prefix, rows) {
    var candidate;
    var list = Array.isArray(rows) ? rows : [];
    do {
      var suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID() : Date.now() + '-' + (++inputDraftRowSequence);
      candidate = prefix + '-' + suffix;
    } while (list.some(function (row) { return row && row.id === candidate; }));
    return candidate;
  }

  function exactInputKeys(value, expected) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    var actual = Object.keys(value).sort();
    var required = expected.slice().sort();
    return actual.length === required.length && actual.every(function (key, index) { return key === required[index]; });
  }

  function nonEmptyInputString(value, max = 512) {
    return typeof value === 'string' && value.length > 0 && value.length <= max;
  }

  function forecastInputString(value, max) {
    return nonEmptyInputString(value, max) && !/[\u0000-\u001f\u007f]/u.test(value);
  }

  function forecastSurfaceToken(value) {
    return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value) &&
      !['constructor', 'prototype'].includes(value);
  }

  function canonicalInputDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function canonicalInputTimestamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
    var parsed = Date.parse(value);
    return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
  }

  function validInputTimeZone(value) {
    return canonicalInputTimeZone(value) !== null;
  }

  function canonicalInputTimeZone(value) {
    if (typeof value !== 'string' || value.length === 0) return null;
    try {
      var resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
      return /^[+-]/.test(resolved) ? null : resolved;
    } catch (error) {
      return null;
    }
  }

  function inputCalendarDateInTimeZone(value, timeZone) {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date(value));
  }

  function legacyInputDateCompatible(observation, options) {
    if (!observation || observation.endDate === null || typeof observation.observedAt !== 'string' ||
        observation.observedAt.slice(0, 10) < observation.endDate) return false;
    if (!options.strictCatalog) return true;
    var legacyInput = options.legacyInput;
    var previous = legacyInput && Array.isArray(legacyInput.observations)
      ? legacyInput.observations.find(function (row) { return row && row.id === observation.id; }) : null;
    return Boolean(previous && stableInputSerialize(previous) === stableInputSerialize(observation));
  }

  function inputCatalogTalks() {
    return inputCatalog && Array.isArray(inputCatalog.talks) ? inputCatalog.talks : [];
  }

  function inputCatalogRecordings() {
    return inputCatalog && Array.isArray(inputCatalog.recordings) ? inputCatalog.recordings : [];
  }

  function inputCatalogArticles() {
    return inputCatalog && Array.isArray(inputCatalog.articles) ? inputCatalog.articles : [];
  }

  function inputCatalogItems(key) {
    return inputCatalog && Array.isArray(inputCatalog[key]) ? inputCatalog[key] : [];
  }

  function inputCatalogForecastActivity(id) {
    if (!nonEmptyInputString(id)) return null;
    return inputCatalogItems('forecastActivities').find(function (activity) {
      return activity && activity.id === id;
    }) || null;
  }

  function inputCatalogRecording(videoId) {
    if (!nonEmptyInputString(videoId)) return null;
    return inputCatalogRecordings().find(function (recording) {
      return recording && recording.videoId === videoId;
    }) || null;
  }

  function inputCatalogHas(key) {
    return Boolean(inputCatalog && Object.hasOwn(inputCatalog, key));
  }

  function inputCatalogDelivery(id) {
    if (!nonEmptyInputString(id)) return null;
    return inputCatalogTalks().find(function (talk) { return talk && talk.id === id; }) || null;
  }

  function inputCatalogTalk(id) {
    if (!nonEmptyInputString(id)) return null;
    return inputCatalogTalks().find(function (talk) { return talk && String(talk.id || '').split('/')[0] === id; }) || null;
  }

  function inputAttendanceEligible(talk, observedAt) {
    if (!talk || talk.status !== 'delivered' || !['talk', 'workshop', 'training', 'panel', 'session'].includes(talk.kind)) return false;
    var latest = talk.delivery && talk.delivery.latest;
    if (!latest) return true;
    var day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Cordoba' }).format(new Date(observedAt));
    return canonicalInputDate(latest) && day >= latest;
  }

  function inputDraftError(value, options) {
    options = options || {};
    var hasForecast = value && typeof value === 'object' && Object.hasOwn(value, 'forecast');
    if ((!exactInputKeys(value, hasForecast ? ['schemaVersion', 'observations', 'publicSelection', 'effort', 'forecast'] : ['schemaVersion', 'observations', 'publicSelection', 'effort'])) || value.schemaVersion !== 1 ||
        !Array.isArray(value.observations) || value.observations.length > 500 || !Array.isArray(value.effort) || value.effort.length > 500) return 'shape';
    if (hasForecast) {
      var forecast = value.forecast;
      if (!forecast || typeof forecast !== 'object' || Array.isArray(forecast) ||
          !exactInputKeys(forecast, ['activities', 'assumptions', 'effort']) ||
          !Array.isArray(forecast.activities) || forecast.activities.length > 500 ||
          !Array.isArray(forecast.assumptions) || forecast.assumptions.length > 4000 ||
          !Array.isArray(forecast.effort) || forecast.effort.length > 1000) return 'forecast';
      var activityIds = new Set();
      var activityById = new Map();
      var activityTypes = ['article', 'newsletter', 'translation', 'talk', 'linkedin-post', 'tool', 'tool-improvement', 'custom'];
      var activityKeys = ['id', 'type', 'surface', 'language', 'title', 'scope', 'description', 'talkId', 'deliveryId', 'mode', 'sourceLanguage', 'targetLanguage', 'prepared', 'deliveryIds'];
      for (var forecastIndex = 0; forecastIndex < forecast.activities.length; forecastIndex += 1) {
        var activity = forecast.activities[forecastIndex];
        if (!activity || typeof activity !== 'object' || Array.isArray(activity) ||
            Object.keys(activity).some(function (key) { return !activityKeys.includes(key); }) ||
            typeof activity.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(activity.id) || activityIds.has(activity.id) || !activityTypes.includes(activity.type) ||
            !forecastSurfaceToken(activity.surface) || activity.surface === 'all' || !['en', 'es', 'unassigned'].includes(activity.language) ||
            !forecastInputString(activity.title) || (activity.scope !== undefined && !forecastInputString(activity.scope)) ||
            ['description', 'talkId', 'deliveryId'].some(function (key) { return activity[key] != null && !forecastInputString(activity[key]); }) ||
            (activity.mode !== undefined && !['online', 'in-person'].includes(activity.mode)) ||
            (activity.prepared !== undefined && typeof activity.prepared !== 'boolean') ||
            (activity.deliveryIds !== undefined && (!Array.isArray(activity.deliveryIds) || activity.deliveryIds.length === 0 || activity.deliveryIds.length > 20 || activity.deliveryIds.some(function (deliveryId, deliveryIndex) { return !forecastInputString(deliveryId, 256) || activity.deliveryIds.indexOf(deliveryId) !== deliveryIndex; }))) ||
            (activity.sourceLanguage !== undefined && !['en', 'es', 'unassigned'].includes(activity.sourceLanguage)) ||
            (activity.targetLanguage !== undefined && !['en', 'es', 'unassigned'].includes(activity.targetLanguage)) ||
            (activity.type === 'translation' && (!activity.sourceLanguage || !activity.targetLanguage || activity.sourceLanguage === activity.targetLanguage))) return activityIds.has(activity && activity.id) ? 'duplicate' : 'forecast';
        if (options.strictCatalog) {
          var catalogActivity = inputCatalogForecastActivity(activity.id);
          if (catalogActivity && (activity.type !== catalogActivity.type || activity.surface !== catalogActivity.surface || activity.language !== catalogActivity.language)) return 'forecast';
        }
        activityIds.add(activity.id);
        activityById.set(activity.id, activity);
      }
      if (options.strictCatalog && inputCatalogHas('forecastActivities')) {
        inputCatalogItems('forecastActivities').forEach(function (activity) {
          if (activity && activity.id && !activityById.has(activity.id)) activityById.set(activity.id, activity);
        });
      }
      var knownActivityIds = options.knownForecastActivityIds instanceof Set
        ? options.knownForecastActivityIds : new Set();
      activityById.forEach(function (_activity, id) { knownActivityIds.add(id); });
      var assumptionKeys = new Set();
      var assumptionKinds = ['baseline', 'reach-people', 'new-fraction', 'traffic-rate', 'eligible-people', 'conversion-rate', 'overlap', 'incremental-people', 'incremental-reach', 'combined-people'];
      var assumptionUnits = ['views', 'visits', 'impressions', 'people', 'signups', 'accounts', 'clicks', 'attendances'];
      var assumptionFields = ['activityId', 'horizon', 'kind', 'value', 'unit', 'source', 'destination', 'inputUnit', 'outputUnit', 'evidence', 'basis'];
      for (var assumptionIndex = 0; assumptionIndex < forecast.assumptions.length; assumptionIndex += 1) {
        var assumption = forecast.assumptions[assumptionIndex];
        if (!assumption || typeof assumption !== 'object' || Array.isArray(assumption) ||
            Object.keys(assumption).some(function (key) { return !assumptionFields.includes(key); }) ||
            typeof assumption.activityId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(assumption.activityId) || ![30, 365].includes(assumption.horizon) ||
            !assumptionKinds.includes(assumption.kind) ||
            (assumption.value !== undefined && assumption.value !== null && (typeof assumption.value !== 'number' || !Number.isFinite(assumption.value) || assumption.value < 0)) ||
            ['unit', 'inputUnit', 'outputUnit'].some(function (key) { return assumption[key] !== undefined && !assumptionUnits.includes(assumption[key]); }) ||
            ['source', 'destination', 'evidence', 'basis'].some(function (key) { return assumption[key] !== undefined && !forecastInputString(assumption[key]); }) ||
            ['observed', 'measured'].includes(assumption.basis) ||
            (['new-fraction', 'conversion-rate'].includes(assumption.kind) && assumption.value !== undefined && assumption.value !== null && assumption.value > 1) ||
            (['reach-people', 'eligible-people', 'overlap', 'incremental-people', 'combined-people'].includes(assumption.kind) && assumption.unit !== 'people') ||
            (['baseline', 'incremental-reach'].includes(assumption.kind) && !assumptionUnits.includes(assumption.unit)) ||
            (assumption.kind === 'new-fraction' && assumption.unit !== undefined) ||
            (assumption.kind === 'traffic-rate' && (!assumptionUnits.includes(assumption.inputUnit) || !assumptionUnits.includes(assumption.outputUnit) ||
              !forecastSurfaceToken(assumption.source) || !forecastSurfaceToken(assumption.destination))) ||
            (assumption.kind === 'conversion-rate' && (assumption.inputUnit !== 'people' || !['signups', 'accounts'].includes(assumption.outputUnit))) ||
            (['eligible-people', 'conversion-rate'].includes(assumption.kind) && !forecastSurfaceToken(assumption.destination)) ||
            (['reach-people', 'incremental-people'].includes(assumption.kind) && !forecastSurfaceToken(assumption.source)) ||
            (assumption.kind === 'new-fraction' && assumption.source !== undefined && !forecastSurfaceToken(assumption.source)) ||
            (options.strictCatalog && inputCatalogHas('forecastActivities') && !knownActivityIds.has(assumption.activityId)) ||
            (['incremental-reach', 'combined-people'].includes(assumption.kind) && (assumption.source !== undefined || assumption.destination !== undefined)) ||
            (assumption.kind === 'incremental-reach' && activityById.has(assumption.activityId) && activityById.get(assumption.activityId).type !== 'tool-improvement') ||
            (assumption.kind === 'overlap' && (!forecastSurfaceToken(assumption.source) || !forecastSurfaceToken(assumption.destination))) ||
            (assumption.kind === 'baseline' && assumption.source !== undefined)) return 'forecast';
        // Keep the old persisted-document validator tolerant of traffic-rate
        // variants that differ only by the optional generic unit.  The merge
        // identity below collapses those variants so reads and imports remain
        // editable without calculating both branches.
        var assumptionKey = forecastAssumptionOrderIdentity(assumption);
        if (assumptionKeys.has(assumptionKey)) return 'duplicate';
        assumptionKeys.add(assumptionKey);
      }
      var peopleByScope = new Map();
      var peopleScope = function (row, source) { return [row.activityId, row.horizon, source].join('\u0000'); };
      forecast.assumptions.forEach(function (row) {
        if (row.kind !== 'reach-people') return;
        var scope = peopleScope(row, row.source);
        if (Number.isFinite(row.value) || !peopleByScope.has(scope)) peopleByScope.set(scope, row.value);
      });
      if (forecast.assumptions.some(function (row) {
        if (row.kind === 'incremental-people') return peopleByScope.has(peopleScope(row, row.source));
        if (row.kind !== 'overlap' || !Number.isFinite(row.value)) return false;
        var left = peopleByScope.get(peopleScope(row, row.source));
        var right = peopleByScope.get(peopleScope(row, row.destination));
        return row.source === row.destination || (Number.isFinite(left) && Number.isFinite(right) && row.value > Math.min(left, right));
      })) return 'forecast';
      var forecastEffortKeys = new Set();
      for (var forecastEffortIndex = 0; forecastEffortIndex < forecast.effort.length; forecastEffortIndex += 1) {
        var forecastEffort = forecast.effort[forecastEffortIndex];
        var effortFields = ['activityId', 'minutes', 'talkId', 'deliveryId', 'preparationMinutes', 'deliveryMinutes', 'travelMinutes', 'mode'];
        var hasMinutes = forecastEffort && Object.hasOwn(forecastEffort, 'minutes');
        var hasTalkFields = forecastEffort && ['talkId', 'deliveryId', 'preparationMinutes', 'deliveryMinutes', 'travelMinutes'].some(function (key) { return Object.hasOwn(forecastEffort, key); });
        var forecastEffortInvalid = !forecastEffort || typeof forecastEffort !== 'object' || Array.isArray(forecastEffort);
        if (!forecastEffortInvalid) forecastEffortInvalid = Object.keys(forecastEffort).some(function (key) { return !effortFields.includes(key); }) ||
          typeof forecastEffort.activityId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(forecastEffort.activityId);
        if (!forecastEffortInvalid) forecastEffortInvalid = hasMinutes === hasTalkFields ||
          (hasMinutes && (!Number.isSafeInteger(forecastEffort.minutes) || forecastEffort.minutes < 0)) ||
          (forecastEffort.mode !== undefined && !['online', 'in-person'].includes(forecastEffort.mode));
        if (!forecastEffortInvalid && hasTalkFields) forecastEffortInvalid = !forecastInputString(forecastEffort.talkId, 256) ||
          !(forecastEffort.deliveryId === null || forecastInputString(forecastEffort.deliveryId, 256)) ||
          [forecastEffort.preparationMinutes, forecastEffort.deliveryMinutes, forecastEffort.travelMinutes].some(function (minutes) { return minutes !== null && (!Number.isSafeInteger(minutes) || minutes < 0); }) ||
          (forecastEffort.deliveryId === null && (forecastEffort.preparationMinutes === null || forecastEffort.deliveryMinutes !== null || forecastEffort.travelMinutes !== null)) ||
          (forecastEffort.deliveryId !== null && (forecastEffort.preparationMinutes !== null || !Number.isSafeInteger(forecastEffort.deliveryMinutes) || !Number.isSafeInteger(forecastEffort.travelMinutes))) ||
          (forecastEffort.mode === 'online' && forecastEffort.travelMinutes !== null && forecastEffort.travelMinutes !== 0);
        var effortActivity = !forecastEffortInvalid ? activityById.get(forecastEffort.activityId) : null;
        if (!forecastEffortInvalid && effortActivity && hasTalkFields) {
          var allowedDeliveryIds = effortActivity.deliveryIds || (effortActivity.deliveryId ? [effortActivity.deliveryId] : null);
          forecastEffortInvalid = effortActivity.type !== 'talk' ||
            (effortActivity.talkId != null && effortActivity.talkId !== forecastEffort.talkId) ||
            (forecastEffort.deliveryId !== null && allowedDeliveryIds && !allowedDeliveryIds.includes(forecastEffort.deliveryId)) ||
            (effortActivity.mode === 'online' && forecastEffort.deliveryId !== null && forecastEffort.travelMinutes !== 0) ||
            (effortActivity.mode !== undefined && forecastEffort.mode !== undefined && effortActivity.mode !== forecastEffort.mode);
        }
        if (!forecastEffortInvalid && options.strictCatalog && inputCatalogHas('forecastActivities') && !knownActivityIds.has(forecastEffort.activityId)) forecastEffortInvalid = true;
        if (forecastEffortInvalid) return 'forecast';
        var forecastEffortKey = hasMinutes ? forecastEffort.activityId + '\u0000generic'
          : forecastEffort.activityId + '\u0000' + forecastEffort.talkId + '\u0000' + (forecastEffort.deliveryId === null ? 'preparation' : forecastEffort.deliveryId);
        if (forecastEffortKeys.has(forecastEffortKey)) return 'duplicate';
        forecastEffortKeys.add(forecastEffortKey);
      }
    }
    if (options.strictCatalog && new TextEncoder().encode(JSON.stringify(value)).length > 1024 * 1024) return 'shape';
    var ids = new Set();
    var natural = new Set();
    var naturalRows = new Map();
    for (var i = 0; i < value.observations.length; i += 1) {
      var observation = value.observations[i];
      if (!nonEmptyInputString(observation && observation.id) || ids.has(observation.id) ||
          !['builder-article-views', 'talk-attendance', 'recording-views', 'content-performance'].includes(observation.metric)) return ids.has(observation && observation.id) ? 'duplicate' : 'observation';
      ids.add(observation.id);
      var identity = inputObservationIdentity(observation);
      var priorRows = naturalRows.get(identity) || [];
      if (priorRows.length && !inputLegacyContentCollisionAllowed(observation, priorRows, options, inputObservationIdentity)) return 'duplicate';
      natural.add(identity);
      naturalRows.set(identity, priorRows.concat(observation));
      if (observation.metric === 'builder-article-views') {
        if (!exactInputKeys(observation, ['id', 'metric', 'sourceId', 'scopeId', 'observedAt', 'startDate', 'views', 'provenance']) ||
            observation.sourceId !== 'builder-center' || !/^[a-f0-9]{64}$/.test(observation.scopeId) ||
            !canonicalInputTimestamp(observation.observedAt) || (options.strictCatalog && Date.parse(observation.observedAt) > Date.now()) ||
            !canonicalInputDate(observation.startDate) || observation.observedAt.slice(0, 10) < observation.startDate || observation.provenance !== 'manual' ||
            !exactInputKeys(observation.views, ['en', 'es']) || !Number.isSafeInteger(observation.views.en) || observation.views.en < 0 ||
            !Number.isSafeInteger(observation.views.es) || observation.views.es < 0 ||
            !Number.isSafeInteger(observation.views.en + observation.views.es)) return 'observation';
      } else if (observation.metric === 'talk-attendance') {
        if (!exactInputKeys(observation, ['id', 'metric', 'deliveryIds', 'count', 'observedAt', 'source', 'evidence', 'coverage']) ||
            !Array.isArray(observation.deliveryIds) || observation.deliveryIds.length === 0 ||
            observation.deliveryIds.some(function (id, index) { return !nonEmptyInputString(id) || observation.deliveryIds.indexOf(id) !== index; }) ||
            !Number.isSafeInteger(observation.count) || observation.count < 0 || !canonicalInputTimestamp(observation.observedAt) ||
            (options.strictCatalog && Date.parse(observation.observedAt) > Date.now()) ||
            !nonEmptyInputString(observation.source) || !nonEmptyInputString(observation.evidence) || !['complete', 'partial'].includes(observation.coverage)) return 'observation';
        if (options.strictCatalog && inputCatalogHas('talks') && observation.deliveryIds.some(function (id) {
          return !inputAttendanceEligible(inputCatalogDelivery(id), observation.observedAt);
        })) return 'observation';
      } else if (observation.metric === 'content-performance') {
        var contentMeasures = ['article-views', 'post-impressions', 'members-reached', 'clicks', 'followers', 'sales', 'learners'];
        var articleSources = ['caylent', 'builder-center', 'simple-aws', 'cloudy-things', 'donde-aprendo-aws', 'aws-for-engineers', 'dev-community', 'linkedin-articles', 'spainclouds', 'hackernoon'];
        var sourceMeasures = {
          books: ['sales'], course: ['learners'], 'linkedin-articles': ['article-views', 'post-impressions', 'members-reached', 'clicks', 'followers']
        };
        articleSources.forEach(function (sourceId) {
          if (!Object.hasOwn(sourceMeasures, sourceId)) sourceMeasures[sourceId] = ['article-views'];
        });
        var allowedSourceMeasure = contentMeasures.includes(observation.measure) &&
          Array.isArray(sourceMeasures[observation.sourceId]) && sourceMeasures[observation.sourceId].includes(observation.measure);
        var identityAllowed = false;
        if (observation.measure === 'article-views') {
          identityAllowed = articleSources.includes(observation.sourceId) && (!options.strictCatalog || !inputCatalogHas('articles') ||
            inputCatalogArticles().some(function (article) { return article.sourceId === observation.sourceId && article.url === observation.contentId && article.language === observation.language; }));
        } else if (observation.sourceId === 'books' && observation.measure === 'sales') {
          identityAllowed = !options.strictCatalog || !inputCatalogHas('books') || inputCatalogItems('books').some(function (book) { return book.id === observation.contentId; });
        } else if (observation.sourceId === 'course' && observation.measure === 'learners') {
          identityAllowed = !options.strictCatalog || !inputCatalogHas('courses') || inputCatalogItems('courses').some(function (course) { return course.id === observation.contentId; });
        } else if (observation.sourceId === 'linkedin-articles') {
          identityAllowed = observation.measure === 'followers' ? /^profile:linkedin:[A-Za-z0-9._:-]{1,480}$/.test(observation.contentId)
            : /^(?:urn:li:(?:share|activity):|linkedin-post:)[A-Za-z0-9._:-]{1,480}$/.test(observation.contentId);
        }
        var hasContentStart = observation.startDate !== null;
        var hasContentEnd = observation.endDate !== null;
        var hasContentInterval = hasContentStart || hasContentEnd;
        if (!exactInputKeys(observation, ['id', 'metric', 'sourceId', 'contentId', 'measure', 'language', 'value', 'startDate', 'endDate', 'timeZone', 'observedAt', 'source', 'evidence', 'coverage']) ||
            !nonEmptyInputString(observation.sourceId) || !nonEmptyInputString(observation.contentId) || !['en', 'es', 'unassigned'].includes(observation.language) ||
            !allowedSourceMeasure || !identityAllowed || !Number.isSafeInteger(observation.value) || observation.value < 0 ||
            (hasContentInterval && (!hasContentStart || !hasContentEnd || !canonicalInputDate(observation.startDate) || !canonicalInputDate(observation.endDate) || observation.startDate > observation.endDate)) ||
            (!hasContentInterval && (hasContentStart || hasContentEnd)) ||
            !canonicalInputTimestamp(observation.observedAt) || (options.strictCatalog && Date.parse(observation.observedAt) > Date.now()) ||
            !validInputTimeZone(observation.timeZone) ||
            (hasContentEnd && inputCalendarDateInTimeZone(observation.observedAt, observation.timeZone) < observation.endDate &&
              !legacyInputDateCompatible(observation, options)) ||
            !nonEmptyInputString(observation.source) || !nonEmptyInputString(observation.evidence) || !['complete', 'partial'].includes(observation.coverage)) return 'observation';
      } else if (!exactInputKeys(observation, ['id', 'metric', 'videoId', 'views', 'observedAt', 'source', 'evidence']) ||
          !/^[A-Za-z0-9_-]{11}$/.test(observation.videoId) || !Number.isSafeInteger(observation.views) || observation.views < 0 ||
          !canonicalInputTimestamp(observation.observedAt) || (options.strictCatalog && Date.parse(observation.observedAt) > Date.now()) ||
          !nonEmptyInputString(observation.source) || !nonEmptyInputString(observation.evidence) ||
          (options.strictCatalog && inputCatalogHas('recordings') && !inputCatalogRecordings().some(function (recording) { return recording.videoId === observation.videoId; }))) return 'observation';
    }
    var effortIds = new Set();
    var effortNatural = new Set();
    for (var j = 0; j < value.effort.length; j += 1) {
      var effort = value.effort[j];
      if (!exactInputKeys(effort, ['id', 'talkId', 'deliveryId', 'preparationMinutes', 'deliveryMinutes', 'travelMinutes']) ||
          !nonEmptyInputString(effort.id) || effortIds.has(effort.id) || !nonEmptyInputString(effort.talkId) ||
          !(effort.deliveryId === null || nonEmptyInputString(effort.deliveryId)) || !isFiniteMinutes(effort.preparationMinutes) ||
          !isFiniteMinutes(effort.deliveryMinutes) || !isFiniteMinutes(effort.travelMinutes)) return effortIds.has(effort && effort.id) ? 'duplicate' : 'effort';
      effortIds.add(effort.id);
      var effortIdentity = [effort.talkId, effort.deliveryId === null ? '' : effort.deliveryId].join('|');
      if (effortNatural.has(effortIdentity)) return 'duplicate';
      effortNatural.add(effortIdentity);
      if (effort.deliveryId === null) {
        if (effort.preparationMinutes === null || effort.deliveryMinutes !== null || effort.travelMinutes !== null) return 'effort';
      } else if (effort.preparationMinutes !== null || effort.deliveryMinutes === null || effort.travelMinutes === null) return 'effort';
      if (options.strictCatalog && inputCatalogHas('talks')) {
        var talk = inputCatalogTalk(effort.talkId);
        var deliveryTalk = inputCatalogDelivery(effort.deliveryId);
        if (!talk || (effort.deliveryId !== null && (!deliveryTalk || String(deliveryTalk.id).split('/')[0] !== effort.talkId))) return 'effort';
        if (effort.deliveryId !== null && deliveryTalk.delivery && deliveryTalk.delivery.mode === 'online' && effort.travelMinutes !== 0) return 'effort';
      }
    }
    var selection = value.publicSelection;
    var hasContentSelection = selection && Object.hasOwn(selection, 'contentPerformance');
    if ((!exactInputKeys(selection, ['builderArticleViews', 'talkAttendance', 'recordingViews']) &&
        !(hasContentSelection && exactInputKeys(selection, ['builderArticleViews', 'talkAttendance', 'recordingViews', 'contentPerformance']))) ||
        !(selection.builderArticleViews === null || nonEmptyInputString(selection.builderArticleViews)) ||
        !Array.isArray(selection.talkAttendance) || !Array.isArray(selection.recordingViews) ||
        selection.talkAttendance.some(function (id, index) { return !nonEmptyInputString(id) || selection.talkAttendance.indexOf(id) !== index; }) ||
        selection.recordingViews.some(function (id, index) { return !nonEmptyInputString(id) || selection.recordingViews.indexOf(id) !== index; }) ||
        (hasContentSelection && (!Array.isArray(selection.contentPerformance) || selection.contentPerformance.some(function (id, index) {
          return !nonEmptyInputString(id) || selection.contentPerformance.indexOf(id) !== index;
        })))) return 'selection';
    var byId = new Map(value.observations.map(function (observation) { return [observation.id, observation]; }));
    if (selection.builderArticleViews !== null && byId.get(selection.builderArticleViews) && byId.get(selection.builderArticleViews).metric !== 'builder-article-views') return 'selection';
    if (selection.builderArticleViews !== null && !byId.has(selection.builderArticleViews)) return 'selection';
    if (selection.talkAttendance.some(function (id) { return !byId.has(id) || byId.get(id).metric !== 'talk-attendance'; }) ||
        selection.recordingViews.some(function (id) { return !byId.has(id) || byId.get(id).metric !== 'recording-views'; })) return 'selection';
    if ((hasContentSelection ? selection.contentPerformance : []).some(function (id) {
      return !byId.has(id) || byId.get(id).metric !== 'content-performance' || byId.get(id).measure !== 'article-views';
    })) return 'selection';
    return null;
  }

  function isFiniteMinutes(value) {
    return value === null || value === undefined || (Number.isSafeInteger(value) && value >= 0);
  }

  function parseEditorNumber(value) {
    if (value === '' || value === null || value === undefined) return null;
    var parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }

  function editorTimestampValue(value) {
    if (!value) return '';
    var parsed = new Date(value + 'Z');
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : value;
  }

  function editorTimestampDisplay(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      ? value.slice(0, -1) : value;
  }

  function setEditorStatus(message, kind) {
    if (inputStatus) {
      setText(inputStatus, message);
      if (kind) inputStatus.setAttribute('data-state', kind);
    }
  }

  function stateBadge(element, message, state) {
    if (!element) return;
    setText(element, message);
    if (state) element.setAttribute('data-state', state);
  }

  function updateEditorStates() {
    var labels = inputCopy();
    var saveLabel = {
      saved: labels.inputSaved,
      saving: labels.inputSaving,
      draft: labels.inputUnsaved,
      conflict: labels.inputConflict,
      unverified: labels.unverified
    };
    stateBadge(inputSavedState, saveLabel[inputSaveState], inputSaveState);
    var publication = inputPublicationStateValue === 'current' ? labels.inputCurrent
      : inputPublicationStateValue === 'pending' ? labels.inputPending : labels.inputUnverified;
    stateBadge(inputPublicationState, publication, inputPublicationStateValue);
    stateBadge(inputVerificationState,
      inputPublicationStateValue === 'current' ? labels.upToDate : inputPublicationStateValue === 'pending' ? labels.pending : labels.unverified,
      inputPublicationStateValue);
    stateBadge(inputCurrentState,
      inputPublicationStateValue === 'current' ? labels.inputCurrent
        : inputPublicationStateValue === 'pending' ? labels.inputPending : labels.inputUnverified,
      inputPublicationStateValue);
  }

  function catalogRows(key) {
    var catalog = inputCatalog && typeof inputCatalog === 'object' ? inputCatalog : {};
    var value = catalog[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return Object.keys(value).map(function (id) {
      return typeof value[id] === 'object' ? { id: id, ...value[id] } : { id: id, label: value[id] };
    });
    return [];
  }

  function catalogLabel(row) {
    if (!row || typeof row !== 'object') return '';
    return text(row.label || row.title || row.name || row.id);
  }

  function catalogDelivery(deliveryId) {
    if (typeof deliveryId !== 'string' || !deliveryId) return null;
    var deliveries = catalogRows('deliveries');
    for (var i = 0; i < deliveries.length; i += 1) {
      if (deliveries[i] && (deliveries[i].id === deliveryId || deliveries[i].deliveryId === deliveryId)) return deliveries[i];
    }
    var talks = catalogRows('talks');
    for (var j = 0; j < talks.length; j += 1) {
      var talk = talks[j];
      if (!talk || !talk.delivery) continue;
      if (talk.id === deliveryId || (typeof talk.id === 'string' && deliveryId.startsWith(talk.id + '/')) || talk.delivery.id === deliveryId || talk.delivery.deliveryId === deliveryId) {
        return { ...talk.delivery, id: deliveryId };
      }
    }
    return null;
  }

  function forecastCatalogActivities(activities) {
    var rows = [];
    var catalog = inputCatalog && Array.isArray(inputCatalog.forecastActivities) ? inputCatalog.forecastActivities : [];
    (Array.isArray(activities) ? activities : []).concat(catalog).forEach(function (row) {
      if (!row || !row.id || rows.some(function (candidate) { return candidate.id === row.id; })) return;
      rows.push(row);
    });
    return rows;
  }

  function forecastActivityLabel(activity) {
    var title = text(activity.title, activity.id);
    if (readOnly && activity.id) {
      const es = root.dataset.audienceLocale === 'es';
      const surface = localeCopy().surfaces[activity.surface] || activity.surface;
      if (activity.id === 'article:' + activity.surface + ':' + activity.language) return (es ? 'Artículo en ' : 'Article on ') + surface;
      if (activity.id === 'newsletter:' + activity.surface + ':' + activity.language) return (es ? 'Edición de ' : 'Issue of ') + surface;
      if (activity.id === 'linkedin-post:' + activity.language) return es ? 'Publicación en LinkedIn' : 'LinkedIn post';
      if (activity.id === 'translation:' + activity.surface + ':' + activity.sourceLanguage + '-' + activity.targetLanguage) {
        return (es ? 'Traducción de ' : 'Translation from ') + languageText(activity.sourceLanguage) +
          (es ? ' a ' : ' to ') + languageText(activity.targetLanguage);
      }
    }
    if (activity.type !== 'talk' || typeof activity.prepared !== 'boolean' || !activity.mode) return title;
    var spanish = root.dataset?.audienceLocale === 'es';
    if (spanish && activity.id.startsWith('talk:generic:')) title = 'Charla';
    var preparation = activity.prepared ? (spanish ? 'Preparada' : 'Prepared') : (spanish ? 'Nueva' : 'New');
    var mode = activity.mode === 'online' ? (spanish ? 'en línea' : 'online') : (spanish ? 'presencial' : 'in person');
    return title + ' · ' + preparation + ', ' + mode;
  }

  function forecastActivityChoices(activities, current) {
    var choices = [{ value: '', label: root.dataset?.audienceLocale === 'es' ? 'Elegí una actividad' : 'Choose an activity' }];
    forecastCatalogActivities(activities).forEach(function (row) {
      if (!row || !row.id || choices.some(function (choice) { return choice.value === row.id; })) return;
      choices.push({ value: row.id, label: forecastActivityLabel(row) + (row.surface ? ' · ' + surfaceText(row.surface) : '') });
    });
    if (current && !choices.some(function (choice) { return choice.value === current; })) choices.push({ value: current, label: current });
    return choices;
  }

  function forecastSurfaceChoices(activities) {
    var ids = [];
    var add = function (value) {
      if (value === 'robot') value = 'robot-runner';
      if (value === 'linkedin') value = 'linkedin-articles';
      if (typeof value === 'string' && value && !ids.includes(value)) ids.push(value);
    };
    // The existing surface label catalog is the dashboard's supported native
    // set (including AWS for Engineers, DEV, SpainClouds, HackerNoon and the
    // traffic/activity nodes). The forecast catalog then contributes any
    // configured/custom surface without inventing another source of truth.
    Object.keys(localeCopy().surfaces || {}).forEach(add);
    nodeOrder.forEach(add);
    forecastCatalogActivities(activities).forEach(function (row) { add(row && row.surface); });
    var response = graphResponse();
    var nodes = response && response.graph && Array.isArray(response.graph.nodes) ? response.graph.nodes : [];
    nodes.forEach(function (node) { add(node && node.id); });
    return ids.map(function (value) { return { value: value, label: surfaceText(value) }; });
  }

  function refreshForecastAssumptionSurfaces() {
    var choices = forecastSurfaceChoices(forecastDraft().activities);
    if (!document.querySelectorAll) return;
    var controls = [];
    ['[data-audience-forecast-assumption-source]', '[data-audience-forecast-assumption-destination]'].forEach(function (selector) {
      Array.prototype.forEach.call(document.querySelectorAll(selector), function (control) {
        if (!controls.includes(control)) controls.push(control);
      });
    });
    controls.forEach(function (control) {
      var current = control.value;
      var blank = control.children && Array.prototype.find.call(control.children, function (option) {
        return option.getAttribute('value') === '';
      });
      var next = blank ? [{ value: '', label: blank.textContent }].concat(choices) : choices.slice();
      if (current && !next.some(function (choice) { return choice.value === current; })) next.push({ value: current, label: current });
      populateInputSelect(control, current, next);
    });
  }

  function forecastTalkChoices(current) {
    var choices = [{ value: '', label: root.dataset?.audienceLocale === 'es' ? 'Elegí una charla' : 'Choose a talk' }];
    catalogRows('talks').concat(catalogRows('deliveries')).concat(forecastCatalogActivities([]).filter(function (row) { return row.type === 'talk' || row.talkId; })).forEach(function (row) {
      if (!row) return;
      var rawId = row.talkId || row.id;
      var talkId = rawId ? String(rawId).split('/')[0] : '';
      if (!talkId || choices.some(function (choice) { return choice.value === talkId; })) return;
      choices.push({ value: talkId, label: catalogLabel(row) || talkId });
    });
    if (current && !choices.some(function (choice) { return choice.value === current; })) choices.push({ value: current, label: current });
    return choices;
  }

  function forecastDeliveryChoices(talkId, current) {
    var preparation = root.dataset?.audienceLocale === 'es' ? 'Preparación (sin entrega)' : 'Preparation (no delivery)';
    var choices = [{ value: '', label: preparation }];
    catalogRows('talks').concat(catalogRows('deliveries')).concat(forecastCatalogActivities([]).filter(function (row) { return row.deliveryId !== undefined && row.deliveryId !== null; })).forEach(function (row) {
      if (!row) return;
      var rawId = row.deliveryId || row.id;
      var value = rawId ? String(rawId) : '';
      var rowTalkId = row.talkId || (value ? value.split('/')[0] : '');
      if (!value || (talkId && rowTalkId !== talkId) || choices.some(function (choice) { return choice.value === value; })) return;
      var mode = row.mode || row.delivery && row.delivery.mode;
      choices.push({ value: value, label: (catalogLabel(row) || value) + (mode ? ' · ' + mode : '') });
    });
    if (current && !choices.some(function (choice) { return choice.value === current; })) choices.push({ value: current, label: current });
    return choices;
  }

  function inputField(parent, label, value, options) {
    options = options || {};
    var wrapper = append(parent, makeElement('label', 'audience-editor-field'));
    append(wrapper, makeElement('span', 'audience-editor-label', label));
    var control = makeElement(options.tagName || 'input', 'audience-editor-control');
    control.setAttribute('type', options.type || 'text');
    if (options.name) control.setAttribute('name', options.name);
    if (options.required) control.setAttribute('required', '');
    if (options.min !== undefined) control.setAttribute('min', String(options.min));
    if (options.max !== undefined) control.setAttribute('max', String(options.max));
    if (options.step !== undefined) control.setAttribute('step', String(options.step));
    if (options.placeholder) control.setAttribute('placeholder', options.placeholder);
    if (Array.isArray(options.choices) && options.choices.length) {
      var listId = 'audience-editor-choices-' + (++inputChoiceSequence);
      control.setAttribute('list', listId);
      var list = makeElement('datalist', 'audience-editor-choice-list');
      list.setAttribute('id', listId);
      options.choices.forEach(function (choice) {
        var option = makeElement('option', '', choice.label || choice.value);
        option.setAttribute('value', choice.value);
        append(list, option);
      });
      append(wrapper, list);
    }
    if (options.disabled) {
      control.disabled = true;
      control.setAttribute('aria-disabled', 'true');
    }
    if (options.readOnly) {
      control.readOnly = true;
      control.setAttribute('aria-readonly', 'true');
    }
    control.value = value === null || value === undefined ? '' : String(value);
    append(wrapper, control);
    if (options.onInput) control.addEventListener('input', options.onInput);
    if (options.onChange) control.addEventListener('change', options.onChange);
    return control;
  }

  function inputSelect(parent, label, value, choices, onChange) {
    var wrapper = append(parent, makeElement('label', 'audience-editor-field'));
    append(wrapper, makeElement('span', 'audience-editor-label', label));
    var control = makeElement('select', 'audience-editor-control');
    populateInputSelect(control, value, choices);
    append(wrapper, control);
    control.addEventListener('change', onChange);
    return control;
  }

  function populateInputSelect(control, value, choices) {
    if (!control) return control;
    if (control.replaceChildren) control.replaceChildren();
    var selectedValue = value === null || value === undefined ? '' : String(value);
    choices.forEach(function (choice) {
      var option = makeElement('option', '', choice.label);
      option.setAttribute('value', choice.value);
      if (String(choice.value) === selectedValue) option.setAttribute('selected', '');
      append(control, option);
    });
    control.value = selectedValue;
    return control;
  }

  function inputMultiSelect(parent, label, values, choices, onChange) {
    var wrapper = append(parent, makeElement('label', 'audience-editor-field'));
    append(wrapper, makeElement('span', 'audience-editor-label', label));
    var control = makeElement('select', 'audience-editor-control');
    control.setAttribute('multiple', '');
    var selected = new Set(Array.isArray(values) ? values : []);
    choices.forEach(function (choice) {
      var option = makeElement('option', '', choice.label);
      option.setAttribute('value', choice.value);
      if (selected.has(choice.value)) {
        option.setAttribute('selected', '');
        option.selected = true;
      }
      append(control, option);
    });
    append(wrapper, control);
    control.addEventListener('change', function () {
      var optionList = control.options || control.children || [];
      var next = Array.prototype.filter.call(optionList, function (option) { return option.selected; }).map(function (option) { return option.value; });
      onChange(next);
    });
    return control;
  }

  function selectedObservation(id, metric) {
    var selection = inputDraft && inputDraft.publicSelection || defaultSelection();
    if (metric === 'builder-article-views') return selection.builderArticleViews === id;
    var key = metric === 'talk-attendance' ? 'talkAttendance' : metric === 'recording-views' ? 'recordingViews' : 'contentPerformance';
    var list = selection[key];
    return Array.isArray(list) && list.includes(id);
  }

  function toggleObservationSelection(observation, checked) {
    if (!inputDraft.publicSelection) inputDraft.publicSelection = defaultSelection();
    var metric = observation.metric;
    if (metric === 'builder-article-views') {
      if (checked) inputDraft.publicSelection.builderArticleViews = observation.id;
      else if (inputDraft.publicSelection.builderArticleViews === observation.id) inputDraft.publicSelection.builderArticleViews = null;
      return;
    }
    var key = metric === 'talk-attendance' ? 'talkAttendance' : metric === 'recording-views' ? 'recordingViews' : 'contentPerformance';
    var selected = Array.isArray(inputDraft.publicSelection[key]) ? inputDraft.publicSelection[key].filter(function (id) {
      return id !== observation.id;
    }) : [];
    if (checked) selected.push(observation.id);
    inputDraft.publicSelection[key] = selected;
  }

  function clearObservationSelection(id, metric) {
    var selection = inputDraft.publicSelection || defaultSelection();
    if (metric === 'builder-article-views') {
      if (selection.builderArticleViews === id) selection.builderArticleViews = null;
      return;
    }
    var key = metric === 'talk-attendance' ? 'talkAttendance' : metric === 'recording-views' ? 'recordingViews' : 'contentPerformance';
    selection[key] = (selection[key] || []).filter(function (selectedId) { return selectedId !== id; });
  }

  function builderDefaults() {
    var existing = (inputDraft.observations || []).find(function (row) { return row.metric === 'builder-article-views'; });
    return {
      sourceId: 'builder-center',
      scopeId: existing && existing.scopeId || '',
      startDate: existing && existing.startDate || '',
      provenance: 'manual'
    };
  }

  function renderObservationFields(row, item) {
    inputField(item, inputCopy().identity, row.id, { required: true, readOnly: true });
    var metrics = Object.entries(inputCopy().observationMetrics).map(function (entry) {
      return { value: entry[0], label: entry[1] };
    });
    inputSelect(item, inputCopy().metric, row.metric, metrics, function (event) {
      var index = inputDraft.observations.indexOf(row);
      var id = row.id;
      var observedAt = row.observedAt || '';
      clearObservationSelection(id, row.metric);
      if (event.target.value === 'builder-article-views') {
        var defaults = builderDefaults();
        row = { id: id, metric: 'builder-article-views', sourceId: defaults.sourceId, scopeId: defaults.scopeId,
          observedAt: observedAt, startDate: defaults.startDate, views: { en: null, es: null }, provenance: defaults.provenance };
      } else if (event.target.value === 'talk-attendance') {
        row = { id: id, metric: 'talk-attendance', deliveryIds: [], count: null, observedAt: observedAt,
          source: 'manual', evidence: '', coverage: 'complete' };
      } else if (event.target.value === 'content-performance') {
        row = { id: id, metric: 'content-performance', sourceId: '', contentId: '', measure: 'article-views',
          language: 'en', value: null, startDate: null, endDate: null, timeZone: 'UTC', observedAt: observedAt,
          source: 'manual', evidence: '', coverage: 'partial' };
      } else {
        row = { id: id, metric: 'recording-views', videoId: '', views: null, observedAt: observedAt,
          source: 'manual', evidence: '' };
      }
      if (index >= 0) inputDraft.observations[index] = row;
      renderInputEditor();
    });
    var sourceValue = row.sourceId || row.source || '';
    inputField(item, inputCopy().source, sourceValue, { disabled: row.metric === 'builder-article-views', onInput: function (event) {
      if (row.metric === 'builder-article-views' || row.metric === 'content-performance') row.sourceId = event.target.value;
      else row.source = event.target.value;
      if (row.metric === 'content-performance') syncContentSelection(item, row);
    } });
    inputField(item, inputCopy().observedAt, editorTimestampDisplay(row.observedAt), { type: 'datetime-local', step: '0.001', onInput: function (event) {
      row.observedAt = editorTimestampValue(event.target.value);
    } });
    if (row.metric === 'builder-article-views') {
      inputField(item, inputCopy().scopeId, row.scopeId, { onInput: function (event) {
        row.scopeId = event.target.value;
      } });
      inputField(item, inputCopy().startDate, row.startDate, { type: 'date', onInput: function (event) {
        row.startDate = event.target.value;
      } });
      row.views = row.views && typeof row.views === 'object' ? row.views : { en: null, es: null };
      inputField(item, inputCopy().viewsEnglish, row.views.en, { type: 'number', min: 0, step: 1, onInput: function (event) {
        row.views.en = parseEditorNumber(event.target.value);
      } });
      inputField(item, inputCopy().viewsSpanish, row.views.es, { type: 'number', min: 0, step: 1, onInput: function (event) {
        row.views.es = parseEditorNumber(event.target.value);
      } });
    } else if (row.metric === 'talk-attendance') {
      inputField(item, inputCopy().deliveryIds, Array.isArray(row.deliveryIds) ? row.deliveryIds.join(', ') : '', { onInput: function (event) {
        row.deliveryIds = event.target.value.split(',').map(function (value) { return value.trim(); }).filter(Boolean);
      } });
      inputField(item, inputCopy().count, row.count, { type: 'number', min: 0, step: 1, onInput: function (event) {
        row.count = parseEditorNumber(event.target.value);
      } });
      inputField(item, inputCopy().evidence, row.evidence, { onInput: function (event) {
        row.evidence = event.target.value;
      } });
      inputField(item, inputCopy().coverageLabel, row.coverage || 'complete', { onInput: function (event) {
        row.coverage = event.target.value;
      } });
    } else if (row.metric === 'content-performance') {
      inputField(item, inputCopy().contentId, row.contentId, { onInput: function (event) {
        row.contentId = event.target.value;
      } });
      var contentMeasures = Object.entries(inputCopy().contentMeasures || {}).map(function (entry) {
        return { value: entry[0], label: entry[1] };
      });
      inputSelect(item, inputCopy().measure, row.measure, contentMeasures, function (event) {
        row.measure = event.target.value;
        syncContentSelection(item, row);
      });
      inputSelect(item, inputCopy().language, row.language, [
        { value: 'en', label: inputCopy().english },
        { value: 'es', label: inputCopy().spanish },
        { value: 'unassigned', label: inputCopy().unassigned }
      ], function (event) { row.language = event.target.value; });
      inputField(item, inputCopy().value, row.value, { type: 'number', min: 0, step: 1, onInput: function (event) {
        row.value = parseEditorNumber(event.target.value);
      } });
      inputField(item, inputCopy().startDate, row.startDate, { type: 'date', onInput: function (event) {
        row.startDate = event.target.value || null;
        syncContentSelection(item, row);
      } });
      inputField(item, inputCopy().endDate || inputCopy().startDate, row.endDate, { type: 'date', onInput: function (event) {
        row.endDate = event.target.value || null;
        syncContentSelection(item, row);
      } });
      inputField(item, inputCopy().timeZone, row.timeZone, { onInput: function (event) {
        row.timeZone = event.target.value;
      } });
      inputField(item, inputCopy().evidence, row.evidence, { onInput: function (event) {
        row.evidence = event.target.value;
      } });
      inputField(item, inputCopy().evidenceSource, row.source, { onInput: function (event) {
        row.source = event.target.value;
      } });
      inputField(item, inputCopy().coverageLabel, row.coverage || 'complete', { onInput: function (event) {
        row.coverage = event.target.value;
      } });
    } else {
      inputField(item, inputCopy().videoId, row.videoId, { onInput: function (event) {
        row.videoId = event.target.value;
      } });
      inputField(item, inputCopy().count, row.views, { type: 'number', min: 0, step: 1, onInput: function (event) {
        row.views = parseEditorNumber(event.target.value);
      } });
      inputField(item, inputCopy().evidence, row.evidence, { onInput: function (event) {
        row.evidence = event.target.value;
      } });
    }
  }

  function contentMayPublish(row) {
    return row.measure === 'article-views' && row.sourceId !== 'builder-center' &&
      canonicalInputDate(row.startDate) && canonicalInputDate(row.endDate);
  }

  function syncContentSelection(item, row) {
    var checkbox = item.querySelector('[data-content-public-selection]');
    if (!checkbox) return;
    checkbox.disabled = !contentMayPublish(row);
    if (checkbox.disabled && checkbox.checked) {
      checkbox.checked = false;
      clearObservationSelection(row.id, row.metric);
      markInputDraft();
      renderSelectionSummary();
    }
    var selectionLabel = checkbox.parentNode && checkbox.parentNode.querySelector
      ? checkbox.parentNode.querySelector('[data-audience-selection-label]') : null;
    if (selectionLabel) {
      setText(selectionLabel,
        checkbox.checked && !checkbox.disabled ? inputCopy().selected : inputCopy().notSelected);
    }
  }

  function forecastDraft(create) {
    if (!inputDraft) return { activities: [], assumptions: [], effort: [] };
    if (!inputDraft.forecast || typeof inputDraft.forecast !== 'object') {
      if (!create) return { activities: [], assumptions: [], effort: [] };
      inputDraft.forecast = { activities: [], assumptions: [], effort: [] };
    }
    if (!Array.isArray(inputDraft.forecast.activities)) inputDraft.forecast.activities = [];
    if (!Array.isArray(inputDraft.forecast.assumptions)) inputDraft.forecast.assumptions = [];
    if (!Array.isArray(inputDraft.forecast.effort)) inputDraft.forecast.effort = [];
    return inputDraft.forecast;
  }

  function normalizeForecastAssumption(row) {
    if (!row || typeof row !== 'object') return row;
    var kind = row.kind;
    var peopleKinds = ['reach-people', 'eligible-people', 'overlap', 'incremental-people', 'combined-people'];
    var validUnits = ['views', 'visits', 'impressions', 'people', 'signups', 'accounts', 'clicks', 'attendances'];
    if (kind === 'new-fraction') delete row.unit;
    else if (peopleKinds.includes(kind)) row.unit = 'people';
    else if (!validUnits.includes(row.unit)) {
      if (kind === 'conversion-rate' || kind === 'traffic-rate') delete row.unit;
      else row.unit = 'views';
    }
    if (kind === 'conversion-rate') {
      delete row.unit;
      row.inputUnit = 'people';
      row.outputUnit = ['signups', 'accounts'].includes(row.outputUnit) ? row.outputUnit : 'signups';
    } else if (kind === 'traffic-rate') {
      row.inputUnit = validUnits.includes(row.inputUnit) ? row.inputUnit : 'visits';
      row.outputUnit = validUnits.includes(row.outputUnit) ? row.outputUnit : 'visits';
    } else {
      delete row.inputUnit;
      delete row.outputUnit;
    }
    if (['baseline', 'combined-people', 'incremental-reach'].includes(kind)) delete row.source;
    if (['reach-people', 'incremental-people', 'combined-people', 'incremental-reach'].includes(kind)) delete row.destination;
    return row;
  }

  function forecastEditorRow(parent, className, title, onRemove, onMoveUp, onMoveDown) {
    var item = append(parent, makeElement('fieldset', className));
    append(item, makeElement('legend', 'audience-editor-row-title', title));
    if (onMoveUp) {
      var moveUp = makeElement('button', 'audience-editor-move-up', '↑');
      moveUp.setAttribute('type', 'button');
      moveUp.setAttribute('aria-label', inputCopy().moveUp + ': ' + title);
      moveUp.addEventListener('click', function () { onMoveUp(); });
      append(item, moveUp);
    }
    if (onMoveDown) {
      var moveDown = makeElement('button', 'audience-editor-move-down', '↓');
      moveDown.setAttribute('type', 'button');
      moveDown.setAttribute('aria-label', inputCopy().moveDown + ': ' + title);
      moveDown.addEventListener('click', function () { onMoveDown(); });
      append(item, moveDown);
    }
    var remove = makeElement('button', 'audience-editor-remove', inputCopy().remove);
    remove.setAttribute('type', 'button');
    remove.setAttribute('aria-label', inputCopy().remove + ': ' + title);
    remove.addEventListener('click', function () { onRemove(); markInputDraft(); renderInputEditor(); });
    append(item, remove);
    return item;
  }

  function renderForecastInputs() {
    if (!forecastEditorActivities && !forecastEditorAssumptions && !forecastEditorEffort) return;
    var forecast = forecastDraft();
    if (forecastEditorActivities && forecastEditorActivities.replaceChildren) forecastEditorActivities.replaceChildren();
    if (forecastEditorAssumptions && forecastEditorAssumptions.replaceChildren) forecastEditorAssumptions.replaceChildren();
    if (forecastEditorEffort && forecastEditorEffort.replaceChildren) forecastEditorEffort.replaceChildren();
    var activityTypeChoices = [
      { value: 'article', label: 'article' }, { value: 'newsletter', label: 'newsletter' }, { value: 'translation', label: 'translation' },
      { value: 'talk', label: 'talk' }, { value: 'linkedin-post', label: 'linkedin-post' }, { value: 'tool', label: 'tool' },
      { value: 'tool-improvement', label: 'tool-improvement' }, { value: 'custom', label: 'custom' }
    ];
    var surfaceChoices = forecastSurfaceChoices(forecast.activities);
    var forecastUnitChoices = ['views', 'visits', 'impressions', 'people', 'signups', 'accounts', 'clicks', 'attendances'].map(function (value) {
      return { value: value, label: localeCopy().units[value] || value };
    });
    if (forecastEditorActivities) {
      if (!forecast.activities.length) append(forecastEditorActivities, makeElement('p', 'audience-empty', inputCopy().noForecastActivities));
      forecast.activities.forEach(function (row) {
        var item = forecastEditorRow(forecastEditorActivities, 'audience-forecast-activity-row', row.id, function () {
          forecast.activities = forecast.activities.filter(function (candidate) { return candidate !== row; });
        });
        inputField(item, inputCopy().activityId, row.id, { onInput: function (event) { row.id = event.target.value; markInputDraft(); } });
        inputSelect(item, inputCopy().activityType, row.type, activityTypeChoices, function (event) {
          row.type = event.target.value;
          if (row.type === 'translation') {
            var targetLanguage = ['en', 'es'].includes(row.language) ? row.language : ['en', 'es'].includes(row.targetLanguage) ? row.targetLanguage : 'es';
            row.targetLanguage = targetLanguage;
            row.sourceLanguage = targetLanguage === 'en' ? 'es' : 'en';
          }
          markInputDraft();
          renderInputEditor();
        });
        var rowSurfaceChoices = surfaceChoices.some(function (choice) { return choice.value === row.surface; }) ? surfaceChoices : surfaceChoices.concat([{ value: row.surface, label: row.surface }]);
        inputField(item, inputCopy().surfaceId, row.surface, { choices: rowSurfaceChoices,
          onInput: function (event) { row.surface = event.target.value; markInputDraft(); },
          onChange: function () { refreshForecastAssumptionSurfaces(); } });
        inputSelect(item, inputCopy().language, row.language, [{ value: 'en', label: inputCopy().english }, { value: 'es', label: inputCopy().spanish }, { value: 'unassigned', label: inputCopy().unassigned }], function (event) {
          row.language = event.target.value;
          if (row.type === 'translation' && ['en', 'es'].includes(row.language)) {
            row.targetLanguage = row.language;
            row.sourceLanguage = row.language === 'en' ? 'es' : 'en';
          }
          markInputDraft();
          renderInputEditor();
        });
        inputField(item, inputCopy().title, row.title, { onInput: function (event) { row.title = event.target.value; markInputDraft(); } });
        if (row.type === 'translation') {
          inputSelect(item, inputCopy().sourceLanguage, row.sourceLanguage, [{ value: 'en', label: inputCopy().english }, { value: 'es', label: inputCopy().spanish }], function (event) {
            row.sourceLanguage = event.target.value;
            if (row.sourceLanguage === row.targetLanguage) row.targetLanguage = row.sourceLanguage === 'en' ? 'es' : 'en';
            row.language = row.targetLanguage;
            markInputDraft();
            renderInputEditor();
          });
          inputSelect(item, inputCopy().targetLanguage, row.targetLanguage, [{ value: 'en', label: inputCopy().english }, { value: 'es', label: inputCopy().spanish }], function (event) {
            row.targetLanguage = event.target.value;
            if (row.sourceLanguage === row.targetLanguage) row.sourceLanguage = row.targetLanguage === 'en' ? 'es' : 'en';
            row.language = row.targetLanguage;
            markInputDraft();
            renderInputEditor();
          });
        }
        if (row.type === 'talk') {
          inputSelect(item, inputCopy().talk, row.talkId, forecastTalkChoices(row.talkId), function (event) {
            row.talkId = event.target.value || undefined;
            var deliveryChoices = forecastDeliveryChoices(row.talkId, null).filter(function (choice) { return choice.value; });
            if (row.deliveryId && !deliveryChoices.some(function (choice) { return choice.value === row.deliveryId; })) delete row.deliveryId;
            if (Array.isArray(row.deliveryIds)) {
              row.deliveryIds = row.deliveryIds.filter(function (id) { return deliveryChoices.some(function (choice) { return choice.value === id; }); });
              if (!row.deliveryIds.length) delete row.deliveryIds;
            }
            markInputDraft();
            renderInputEditor();
          });
          var activityDeliveryChoices = [{ value: '', label: root.dataset?.audienceLocale === 'es' ? 'Sin entrega' : 'No delivery' }].concat(forecastDeliveryChoices(row.talkId, row.deliveryId).filter(function (choice) { return choice.value; }));
          inputSelect(item, inputCopy().delivery, row.deliveryId, activityDeliveryChoices, function (event) {
            if (event.target.value) {
              row.deliveryId = event.target.value;
              delete row.deliveryIds;
            } else delete row.deliveryId;
            markInputDraft();
            renderInputEditor();
          });
          inputSelect(item, inputCopy().mode, row.mode, [
            { value: '', label: root.dataset?.audienceLocale === 'es' ? 'Sin modalidad' : 'No mode' },
            { value: 'online', label: 'online' }, { value: 'in-person', label: root.dataset?.audienceLocale === 'es' ? 'presencial' : 'in-person' }
          ], function (event) { if (event.target.value) row.mode = event.target.value; else delete row.mode; markInputDraft(); });
          inputSelect(item, inputCopy().prepared, row.prepared === undefined ? '' : String(row.prepared), [
            { value: '', label: root.dataset?.audienceLocale === 'es' ? 'Sin definir' : 'Not set' },
            { value: 'true', label: inputCopy().ready }, { value: 'false', label: inputCopy().newActivity }
          ], function (event) { if (event.target.value === '') delete row.prepared; else row.prepared = event.target.value === 'true'; markInputDraft(); });
          var combinedDeliveryChoices = forecastDeliveryChoices(row.talkId, null).filter(function (choice) { return choice.value; });
          if (combinedDeliveryChoices.length) inputMultiSelect(item, inputCopy().deliveryIds, row.deliveryIds, combinedDeliveryChoices, function (values) {
            if (values.length) {
              row.deliveryIds = values;
              delete row.deliveryId;
            } else delete row.deliveryIds;
            markInputDraft();
          });
        }
      });
    }
    if (forecastEditorAssumptions) {
      if (!forecast.assumptions.length) append(forecastEditorAssumptions, makeElement('p', 'audience-empty', inputCopy().noForecastAssumptions));
      forecast.assumptions.forEach(function (row, rowIndex) {
        var rowTitle = (rowIndex + 1) + '. ' + (row.kind || inputCopy().unknown);
        var moveForecastAssumption = function (offset) {
          var currentIndex = forecast.assumptions.indexOf(row);
          var nextIndex = currentIndex + offset;
          if (currentIndex < 0 || nextIndex < 0 || nextIndex >= forecast.assumptions.length) return;
          var displaced = forecast.assumptions[nextIndex];
          forecast.assumptions[nextIndex] = row;
          forecast.assumptions[currentIndex] = displaced;
          markInputDraft();
          renderInputEditor();
        };
        var item = forecastEditorRow(forecastEditorAssumptions, 'audience-forecast-assumption-row', rowTitle, function () {
          forecast.assumptions = forecast.assumptions.filter(function (candidate) { return candidate !== row; });
        }, function () { moveForecastAssumption(-1); }, function () { moveForecastAssumption(1); });
        inputSelect(item, inputCopy().activityId, row.activityId, forecastActivityChoices(forecast.activities, row.activityId), function (event) { row.activityId = event.target.value; markInputDraft(); });
        inputSelect(item, inputCopy().horizon, Number(row.horizon || 30), [{ value: 30, label: inputCopy().first30 }, { value: 365, label: inputCopy().first365 }], function (event) { row.horizon = Number(event.target.value); markInputDraft(); });
        var assumptionKindChoices = [
          { value: 'baseline', label: 'baseline' }, { value: 'reach-people', label: 'reach-people' }, { value: 'new-fraction', label: 'new-fraction' },
          { value: 'traffic-rate', label: 'traffic-rate' }, { value: 'eligible-people', label: 'eligible-people' }, { value: 'conversion-rate', label: 'conversion-rate' },
          { value: 'overlap', label: 'overlap' }, { value: 'incremental-people', label: 'incremental-people' }, { value: 'combined-people', label: 'combined-people' },
          { value: 'incremental-reach', label: root.dataset?.audienceLocale === 'es' ? 'Impacto incremental' : 'Incremental impact' }
        ];
        inputSelect(item, inputCopy().assumptionKind, row.kind, assumptionKindChoices, function (event) {
          row.kind = event.target.value;
          normalizeForecastAssumption(row);
          markInputDraft();
          renderInputEditor();
        });
        var rateKind = ['new-fraction', 'conversion-rate'].includes(row.kind);
        inputField(item, inputCopy().assumptionValue, row.value, {
          type: 'number', step: 'any', min: 0, max: rateKind ? 1 : undefined,
          onInput: function (event) { if (event.target.value === '') delete row.value; else row.value = Number(event.target.value); markInputDraft(); }
        });
        var peopleKind = ['reach-people', 'eligible-people', 'overlap', 'incremental-people', 'combined-people'].includes(row.kind);
        var showUnit = !['new-fraction', 'traffic-rate'].includes(row.kind) && (row.kind !== 'conversion-rate' || row.unit !== undefined);
        if (showUnit) {
          var unitChoices = peopleKind ? [{ value: 'people', label: inputCopy().units.people || 'people' }]
            : forecastUnitChoices.slice();
          if (row.unit && !unitChoices.some(function (choice) { return choice.value === row.unit; })) unitChoices.push({ value: row.unit, label: row.unit });
          inputSelect(item, inputCopy().unit, row.unit, unitChoices, function (event) { if (event.target.value) row.unit = event.target.value; else delete row.unit; markInputDraft(); });
        }
        var showRateUnits = ['traffic-rate', 'conversion-rate'].includes(row.kind) || row.inputUnit !== undefined || row.outputUnit !== undefined;
        if (showRateUnits) {
          var inputUnitChoices = row.kind === 'conversion-rate' ? [{ value: 'people', label: inputCopy().units.people || 'people' }] : forecastUnitChoices.slice();
          var outputUnitChoices = row.kind === 'conversion-rate' ? [{ value: 'signups', label: inputCopy().units.signups || 'signups' }, { value: 'accounts', label: inputCopy().units.accounts || 'accounts' }] : forecastUnitChoices.slice();
          if (row.inputUnit && !inputUnitChoices.some(function (choice) { return choice.value === row.inputUnit; })) inputUnitChoices.push({ value: row.inputUnit, label: row.inputUnit });
          if (row.outputUnit && !outputUnitChoices.some(function (choice) { return choice.value === row.outputUnit; })) outputUnitChoices.push({ value: row.outputUnit, label: row.outputUnit });
          inputSelect(item, inputCopy().inputUnit, row.inputUnit, inputUnitChoices, function (event) { if (event.target.value) row.inputUnit = event.target.value; else delete row.inputUnit; markInputDraft(); });
          inputSelect(item, inputCopy().outputUnit, row.outputUnit, outputUnitChoices, function (event) { if (event.target.value) row.outputUnit = event.target.value; else delete row.outputUnit; markInputDraft(); });
        }
        var sourceRequired = ['traffic-rate', 'reach-people', 'overlap', 'incremental-people'].includes(row.kind);
        var sourceAllowed = row.kind !== 'baseline' && row.kind !== 'combined-people' && row.kind !== 'incremental-reach';
        var destinationRequired = ['traffic-rate', 'eligible-people', 'conversion-rate', 'overlap'].includes(row.kind);
        var destinationAllowed = !['reach-people', 'incremental-people', 'combined-people', 'incremental-reach'].includes(row.kind);
        var assumptionSurfaceChoices = surfaceChoices.slice();
        if (row.source && !assumptionSurfaceChoices.some(function (choice) { return choice.value === row.source; })) assumptionSurfaceChoices.push({ value: row.source, label: row.source });
        if (row.destination && !assumptionSurfaceChoices.some(function (choice) { return choice.value === row.destination; })) assumptionSurfaceChoices.push({ value: row.destination, label: row.destination });
        if (sourceAllowed) {
          var sourceControl = inputSelect(item, inputCopy().assumptionSource, row.source, [{ value: '', label: sourceRequired ? (root.dataset?.audienceLocale === 'es' ? 'Elegí un origen' : 'Choose a source') : (root.dataset?.audienceLocale === 'es' ? 'Sin origen' : 'No source') }].concat(assumptionSurfaceChoices), function (event) { if (event.target.value) row.source = event.target.value; else delete row.source; markInputDraft(); });
          sourceControl.setAttribute('data-audience-forecast-assumption-source', '');
        }
        if (destinationAllowed) {
          var destinationControl = inputSelect(item, inputCopy().assumptionDestination, row.destination, [{ value: '', label: destinationRequired ? (root.dataset?.audienceLocale === 'es' ? 'Elegí un destino' : 'Choose a destination') : (root.dataset?.audienceLocale === 'es' ? 'Sin destino' : 'No destination') }].concat(assumptionSurfaceChoices), function (event) { if (event.target.value) row.destination = event.target.value; else delete row.destination; markInputDraft(); });
          destinationControl.setAttribute('data-audience-forecast-assumption-destination', '');
        }
      });
    }
    if (forecastEditorEffort) {
      if (!forecast.effort.length) append(forecastEditorEffort, makeElement('p', 'audience-empty', inputCopy().noForecastEffort));
      forecast.effort.forEach(function (row) {
        var item = forecastEditorRow(forecastEditorEffort, 'audience-forecast-effort-row', row.activityId || inputCopy().unknown, function () {
          forecast.effort = forecast.effort.filter(function (candidate) { return candidate !== row; });
        });
        inputSelect(item, inputCopy().activityId, row.activityId, forecastActivityChoices(forecast.activities, row.activityId), function (event) { row.activityId = event.target.value; markInputDraft(); });
        if (Object.hasOwn(row, 'minutes')) {
          inputField(item, inputCopy().minutes, row.minutes, { type: 'number', min: 0, step: 1, onInput: function (event) { row.minutes = parseEditorNumber(event.target.value); markInputDraft(); } });
        } else {
          inputSelect(item, inputCopy().talk, row.talkId, forecastTalkChoices(row.talkId), function (event) {
            row.talkId = event.target.value;
            if (row.deliveryId !== null && row.deliveryId !== undefined && !forecastDeliveryChoices(row.talkId, null).some(function (choice) { return choice.value === row.deliveryId; })) row.deliveryId = null;
            markInputDraft();
            renderInputEditor();
          });
          inputSelect(item, inputCopy().delivery, row.deliveryId === null ? '' : row.deliveryId, forecastDeliveryChoices(row.talkId, row.deliveryId), function (event) {
            row.deliveryId = event.target.value || null;
            if (row.deliveryId === null) {
              if (row.preparationMinutes === null || row.preparationMinutes === undefined) row.preparationMinutes = 0;
              row.deliveryMinutes = null;
              row.travelMinutes = null;
            } else {
              row.preparationMinutes = null;
              if (row.deliveryMinutes === null || row.deliveryMinutes === undefined) row.deliveryMinutes = 0;
              var selectedDelivery = catalogDelivery(row.deliveryId);
              if (selectedDelivery && selectedDelivery.mode) row.mode = selectedDelivery.mode;
              if (selectedDelivery && selectedDelivery.mode === 'online') row.travelMinutes = 0;
              else if (row.travelMinutes === null || row.travelMinutes === undefined) row.travelMinutes = 0;
            }
            markInputDraft();
            renderInputEditor();
          });
          inputField(item, inputCopy().preparation, row.preparationMinutes, { type: 'number', min: 0, step: 1, onInput: function (event) { row.preparationMinutes = parseEditorNumber(event.target.value); markInputDraft(); } });
          inputField(item, inputCopy().deliveryMinutes, row.deliveryMinutes, { type: 'number', min: 0, step: 1, onInput: function (event) { row.deliveryMinutes = parseEditorNumber(event.target.value); markInputDraft(); } });
          inputField(item, inputCopy().travel, row.travelMinutes, { type: 'number', min: 0, step: 1, onInput: function (event) { row.travelMinutes = parseEditorNumber(event.target.value); markInputDraft(); } });
        }
      });
    }
  }

  function addForecastActivity() {
    var forecast = forecastDraft(true);
    forecast.activities.push({ id: newInputRowId('activity', forecast.activities), type: 'article', surface: 'personal-site', language: 'en', title: inputCopy().modeForecast });
    markInputDraft();
    renderInputEditor();
  }

  function addForecastAssumption() {
    var forecast = forecastDraft(true);
    forecast.assumptions.push({ activityId: '', horizon: 30, kind: 'baseline', unit: 'views' });
    markInputDraft();
    renderInputEditor();
  }

  function addForecastEffort() {
    var forecast = forecastDraft(true);
    forecast.effort.push({ activityId: '', minutes: 0 });
    markInputDraft();
    renderInputEditor();
  }

  function addForecastTalkEffort() {
    var forecast = forecastDraft(true);
    forecast.effort.push({ activityId: '', talkId: '', deliveryId: null, preparationMinutes: 0, deliveryMinutes: null, travelMinutes: null });
    markInputDraft();
    renderInputEditor();
  }

  function renderInputEditor() {
    if (!inputDraft) return;
    if (!inputDraft.publicSelection) inputDraft.publicSelection = defaultSelection();
    if (!Array.isArray(inputDraft.observations)) inputDraft.observations = [];
    if (!Array.isArray(inputDraft.effort)) inputDraft.effort = [];
    if (inputObservationsContainer && inputObservationsContainer.replaceChildren) inputObservationsContainer.replaceChildren();
    if (inputSelectionContainer && inputSelectionContainer.replaceChildren) inputSelectionContainer.replaceChildren();
    if (inputEffortContainer && inputEffortContainer.replaceChildren) inputEffortContainer.replaceChildren();
    if (inputObservationsContainer) {
      if (!inputDraft.observations.length) append(inputObservationsContainer, makeElement('p', 'audience-empty', inputCopy().noObservations));
      inputDraft.observations.forEach(function (row) {
        var item = append(inputObservationsContainer, makeElement('fieldset', 'audience-observation-row'));
        append(item, makeElement('legend', 'audience-editor-row-title', row.id));
        var removeObservation = makeElement('button', 'audience-editor-remove', inputCopy().remove);
        removeObservation.setAttribute('type', 'button');
        removeObservation.setAttribute('aria-label', inputCopy().remove + ': ' + row.id);
        removeObservation.addEventListener('click', function () {
          clearObservationSelection(row.id, row.metric);
          inputDraft.observations = inputDraft.observations.filter(function (candidate) { return candidate !== row; });
          markInputDraft();
          renderInputEditor();
          if (inputSaveState !== 'conflict') setEditorStatus(inputCopy().privateOnly + '.', 'draft');
        });
        append(item, removeObservation);
        renderObservationFields(row, item);
        var selectionLabel = append(item, makeElement('label', 'audience-editor-selection'));
        var checkbox = makeElement('input');
        checkbox.setAttribute('type', 'checkbox');
        checkbox.checked = selectedObservation(row.id, row.metric);
        if (row.metric === 'content-performance') {
          checkbox.setAttribute('data-content-public-selection', '');
          checkbox.disabled = !contentMayPublish(row);
        }
        append(selectionLabel, checkbox);
        var selectionText = append(selectionLabel, makeElement('span', '', checkbox.checked && !checkbox.disabled ? inputCopy().selected : inputCopy().notSelected));
        selectionText.setAttribute('data-audience-selection-label', '');
        checkbox.addEventListener('change', function (event) {
          toggleObservationSelection(row, event.target.checked);
          markInputDraft();
          setText(selectionText, event.target.checked && !event.target.disabled ? inputCopy().selected : inputCopy().notSelected);
          if (row.metric === 'builder-article-views') renderInputEditor();
          else renderSelectionSummary();
        });
        if (row.metric === 'content-performance') syncContentSelection(item, row);
      });
    }
    renderSelectionSummary();
    if (inputEffortContainer) {
      if (!inputDraft.effort.length) append(inputEffortContainer, makeElement('p', 'audience-empty', inputCopy().noEffort));
      inputDraft.effort.forEach(function (row) {
        var item = append(inputEffortContainer, makeElement('fieldset', 'audience-effort-row'));
        append(item, makeElement('legend', 'audience-editor-row-title', row.id));
        var removeEffort = makeElement('button', 'audience-editor-remove', inputCopy().remove);
        removeEffort.setAttribute('type', 'button');
        removeEffort.setAttribute('aria-label', inputCopy().remove + ': ' + row.id);
        removeEffort.addEventListener('click', function () {
          inputDraft.effort = inputDraft.effort.filter(function (candidate) { return candidate !== row; });
          markInputDraft();
          renderInputEditor();
          if (inputSaveState !== 'conflict') setEditorStatus(inputCopy().privateOnly + '.', 'draft');
        });
        append(item, removeEffort);
        inputField(item, inputCopy().identity, row.id, { required: true, onInput: function (event) { row.id = event.target.value; } });
        inputField(item, inputCopy().talk, row.talkId, { required: true, onInput: function (event) { row.talkId = event.target.value; } });
        var deliveryId = row.deliveryId === null ? '' : row.deliveryId;
        inputField(item, inputCopy().delivery, deliveryId, { onInput: function (event) {
          var nextDelivery = event.target.value || null;
          row.deliveryId = nextDelivery;
          if (nextDelivery === null) {
            row.deliveryMinutes = null;
            row.travelMinutes = null;
          } else {
            row.preparationMinutes = null;
            if (catalogDelivery(nextDelivery) && catalogDelivery(nextDelivery).mode === 'online') row.travelMinutes = 0;
            else if (row.travelMinutes === null || row.travelMinutes === undefined) row.travelMinutes = 0;
          }
        }, onChange: function () { renderInputEditor(); } });
        var preparationMode = row.deliveryId === null;
        inputField(item, inputCopy().preparation, row.preparationMinutes, { type: 'number', min: 0, step: 1,
          disabled: !preparationMode, onInput: function (event) {
          row.preparationMinutes = parseEditorNumber(event.target.value);
        } });
        inputField(item, inputCopy().deliveryMinutes, row.deliveryMinutes, { type: 'number', min: 0, step: 1,
          disabled: preparationMode, onInput: function (event) {
          row.deliveryMinutes = parseEditorNumber(event.target.value);
        } });
        var deliveryCatalogEntry = catalogDelivery(row.deliveryId);
        var online = row.mode === 'online' || deliveryCatalogEntry && deliveryCatalogEntry.mode === 'online';
        inputField(item, inputCopy().travel, online ? 0 : row.travelMinutes, { type: 'number', min: 0, step: 1,
          disabled: preparationMode || online, onInput: function (event) { row.travelMinutes = parseEditorNumber(event.target.value); } });
      });
    }
    renderForecastInputs();
    if (inputImportControl && inputImportControl.__audienceSetImport) {
      inputImportControl.value = JSON.stringify(inputDraft, null, 2);
    }
  }

  function renderSelectionSummary() {
    if (!inputSelectionContainer || !inputSelectionContainer.replaceChildren || !inputDraft) return;
    inputSelectionContainer.replaceChildren();
    var selection = inputDraft.publicSelection || defaultSelection();
    var items = [];
    if (selection.builderArticleViews) items.push(selection.builderArticleViews);
    (selection.talkAttendance || []).forEach(function (id) { items.push(id); });
    (selection.recordingViews || []).forEach(function (id) { items.push(id); });
    (selection.contentPerformance || []).forEach(function (id) { items.push(id); });
    if (!items.length) append(inputSelectionContainer, makeElement('p', 'audience-empty', inputCopy().notSelected));
    else items.forEach(function (id) { append(inputSelectionContainer, makeElement('span', 'audience-selection-chip', id)); });
    var catalogTalks = catalogRows('talks').concat(catalogRows('deliveries'));
    if (catalogTalks.length) {
      append(inputSelectionContainer, makeElement('small', 'audience-editor-catalog', catalogTalks.map(catalogLabel).slice(0, 20).join(' · ')));
    }
  }

  function setImportValue(value) {
    if (!inputImportControl) return;
    inputImportControl.value = JSON.stringify(value, null, 2);
    inputImportControl.__audienceSetImport = true;
  }

  function parseImportDraft() {
    if (!inputImportControl) return null;
    var value;
    try { value = JSON.parse(inputImportControl.value || ''); } catch (error) {
      setEditorStatus(inputCopy().inputPreviewError, 'error');
      inputPreview = null;
      return null;
    }
    var knownForecastActivityIds = new Set();
    var existingForecast = inputDraft && inputDraft.forecast && typeof inputDraft.forecast === 'object' ? inputDraft.forecast : null;
    (existingForecast && Array.isArray(existingForecast.activities) ? existingForecast.activities : []).forEach(function (activity) {
      if (activity && activity.id) knownForecastActivityIds.add(activity.id);
    });
    inputCatalogItems('forecastActivities').forEach(function (activity) {
      if (activity && activity.id) knownForecastActivityIds.add(activity.id);
    });
    var error = inputDraftError(value, { strictCatalog: true, legacyInput: savedInput,
      knownForecastActivityIds: knownForecastActivityIds });
    if (error) {
      setEditorStatus(error === 'duplicate' ? inputCopy().inputDuplicate : inputCopy().inputPreviewError, 'error');
      inputPreview = null;
      return null;
    }
    var previewMerge = mergeInputDraft(inputDraft, value);
    if (previewMerge.error) {
      setEditorStatus(inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError, 'conflict');
      inputPreview = null;
      return null;
    }
    var mergedValidationError = inputDraftError(previewMerge.document, { strictCatalog: true, legacyInput: savedInput });
    if (mergedValidationError) {
      setEditorStatus(mergedValidationError === 'duplicate' ? inputCopy().inputDuplicate : inputCopy().inputPreviewError, 'error');
      inputPreview = null;
      return null;
    }
    inputPreview = {
      merged: previewMerge.document,
      draftSignature: stableInputSerialize(inputDraft),
      savedEtag: inputEtag,
      catalogSignature: stableInputSerialize(inputCatalog)
    };
    var observationCount = value.observations.length;
    var effortCount = value.effort.length;
    var forecast = value.forecast && typeof value.forecast === 'object' ? value.forecast : null;
    var forecastActivityCount = forecast && Array.isArray(forecast.activities) ? forecast.activities.length : 0;
    var forecastAssumptionCount = forecast && Array.isArray(forecast.assumptions) ? forecast.assumptions.length : 0;
    var forecastEffortCount = forecast && Array.isArray(forecast.effort) ? forecast.effort.length : 0;
    var metricValues = new Set();
    var languageValues = new Set();
    var unitValues = new Set();
    var periodDates = [];
    var addLanguage = function (language) {
      if (typeof language === 'string' && language) languageValues.add(language);
    };
    var addUnit = function (unit) {
      if (unit === 'minutes') unitValues.add(inputCopy().unitsMinutes);
      else if (typeof unit === 'string' && unit) unitValues.add(localeCopy().units[unit] || unit);
    };
    var contentMeasureUnits = {
      'article-views': 'views', 'post-impressions': 'impressions', 'members-reached': 'members',
      clicks: 'clicks', followers: 'followers', sales: 'sales', learners: 'learners'
    };
    var addPeriodDate = function (date) {
      if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) periodDates.push(date);
    };
    var scopeValues = value.observations.map(function (row) {
      return row.scopeId || (Array.isArray(row.deliveryIds) ? row.deliveryIds.join(',') : row.videoId) || row.sourceId;
    }).filter(Boolean);
    var forecastActivitiesById = new Map();
    if (forecast) {
      inputCatalogItems('forecastActivities').forEach(function (activity) {
        if (activity && activity.id) forecastActivitiesById.set(activity.id, activity);
      });
      var mergedForecast = previewMerge.document && previewMerge.document.forecast && typeof previewMerge.document.forecast === 'object'
        ? previewMerge.document.forecast : {};
      (Array.isArray(mergedForecast.activities) ? mergedForecast.activities : []).forEach(function (activity) {
        if (activity && activity.id && !forecastActivitiesById.has(activity.id)) forecastActivitiesById.set(activity.id, activity);
      });
    }
    value.observations.forEach(function (row) {
      metricValues.add(inputCopy().observationMetrics[row.metric] || row.metric);
      if (row.metric === 'content-performance') metricValues.add(inputCopy().contentMeasures[row.measure] || row.measure);
      addLanguage(row.language);
      if (row.views && typeof row.views === 'object') Object.keys(row.views).forEach(addLanguage);
      if (row.metric === 'talk-attendance' && Array.isArray(row.deliveryIds)) {
        row.deliveryIds.forEach(function (deliveryId) {
          var delivery = inputCatalogDelivery(deliveryId);
          addLanguage(delivery && delivery.language);
        });
      }
      if (row.metric === 'recording-views') {
        var recording = inputCatalogRecording(row.videoId);
        addLanguage(recording && recording.language);
        if (recording && recording.scope) scopeValues.push(recording.scope);
      }
      if (row.metric === 'builder-article-views' || row.metric === 'recording-views') addUnit('views');
      else if (row.metric === 'talk-attendance') addUnit('attendances');
      else if (row.metric === 'content-performance') addUnit(contentMeasureUnits[row.measure] || row.measure);
      addPeriodDate(row.startDate);
      addPeriodDate(row.endDate);
    });
    if (effortCount) addUnit('minutes');
    var horizons = new Set();
    if (forecast) {
      (forecast.activities || []).forEach(function (activity) {
        metricValues.add(activity.type);
        addLanguage(activity.language);
        addLanguage(activity.sourceLanguage);
        addLanguage(activity.targetLanguage);
        if (activity.surface) scopeValues.push(activity.surface);
      });
      (forecast.assumptions || []).forEach(function (assumption) {
        metricValues.add(assumption.kind);
        horizons.add(assumption.horizon);
        addUnit(assumption.unit);
        addUnit(assumption.inputUnit);
        addUnit(assumption.outputUnit);
        var assumptionActivity = forecastActivitiesById.get(assumption.activityId);
        if (assumptionActivity) {
          metricValues.add(assumptionActivity.type);
          addLanguage(assumptionActivity.language);
          addLanguage(assumptionActivity.sourceLanguage);
          addLanguage(assumptionActivity.targetLanguage);
          if (assumptionActivity.surface) scopeValues.push(assumptionActivity.surface);
        }
      });
      (forecast.effort || []).forEach(function (effort) {
        var effortActivity = forecastActivitiesById.get(effort.activityId);
        if (!effortActivity) return;
        metricValues.add(effortActivity.type);
        addLanguage(effortActivity.language);
        addLanguage(effortActivity.sourceLanguage);
        addLanguage(effortActivity.targetLanguage);
        if (effortActivity.surface) scopeValues.push(effortActivity.surface);
      });
      if (forecastEffortCount) addUnit('minutes');
    }
    var metrics = Array.from(metricValues).filter(Boolean).join(', ') || inputCopy().unknown;
    var languages = Array.from(languageValues).join(', ') || inputCopy().unknown;
    var dates = periodDates.sort();
    var range = dates.length ? ' · ' + inputCopy().datesLabel + ': ' + dates[0] + '–' + dates[dates.length - 1] : '';
    var units = Array.from(unitValues).join(', ') || inputCopy().unknown;
    var scopes = Array.from(new Set(scopeValues)).slice(0, 4);
    var observed = value.observations.map(function (row) { return row.observedAt; }).filter(Boolean);
    observed = Array.from(new Set(observed)).sort().slice(0, 4);
    var counts = observationCount + ' ' + inputCopy().previewObservationsCount + ' · ' + effortCount + ' ' + inputCopy().previewEffortCount;
    if (forecast) counts += ' · ' + forecastActivityCount + ' ' + inputCopy().forecastActivitiesCount
      + ' · ' + forecastAssumptionCount + ' ' + inputCopy().forecastAssumptionsCount
      + ' · ' + forecastEffortCount + ' ' + inputCopy().forecastEffortCount;
    var summary = inputCopy().inputPreviewReady + ' · ' + counts + ' · ' + metrics + ' · '
      + inputCopy().languages + ': ' + languages + ' · ' + inputCopy().unitsLabel + ': ' + units
      + ' · ' + inputCopy().replacements + ': ' + previewMerge.replacements
      + (scopes.length ? ' · ' + inputCopy().scopes + ': ' + scopes.join(', ') : '')
      + (observed.length ? ' · ' + inputCopy().observedAt + ': ' + observed.join(', ') : '') + range
      + (horizons.size ? ' · ' + inputCopy().horizonsLabel + ': ' + Array.from(horizons).sort(function (a, b) { return a - b; }).join(', ') : '');
    if (inputPreviewSummary) setText(inputPreviewSummary, summary);
    setEditorStatus(summary, 'preview');
    return inputPreview;
  }

  function forecastEffortIdentity(row) {
    if (!row || typeof row !== 'object') return '';
    if (Object.hasOwn(row, 'minutes')) return [row.activityId, 'generic'].join('\u0000');
    return [row.activityId, row.talkId, row.deliveryId === null ? 'preparation' : row.deliveryId].join('\u0000');
  }

  function forecastAssumptionIdentity(row) {
    if (!row || typeof row !== 'object') return '';
    var genericUnit = row.kind === 'traffic-rate' ? '' : (row.unit || '');
    return [row.activityId, row.horizon, row.kind, row.source || '', row.destination || '', genericUnit, row.inputUnit || '', row.outputUnit || ''].join('\u0000');
  }

  function forecastAssumptionOrderIdentity(row) {
    if (!row || typeof row !== 'object') return '';
    return forecastAssumptionIdentity(row) + '\u0000' + (row.kind === 'traffic-rate' ? (row.unit || '') : '');
  }

  function mergeInputDraft(base, imported) {
    var result = cloneValue(base || emptyInputDocument());
    result.schemaVersion = imported.schemaVersion;
    var observationRemap = new Map();
    var replacements = 0;
    var identityConflict = false;
    var mergeRows = function (existing, incoming, identity, remap, label) {
      var byId = new Map(existing.map(function (row) { return [row.id, row]; }));
      var byIdentity = new Map();
      var naturalKeyFor = function (row) {
        return inputNaturalIdentityUsable(row, identity, label) ? identity(row) : null;
      };
      var indexRow = function (row) {
        var naturalKey = naturalKeyFor(row);
        if (naturalKey === null) return;
        var matchingIds = byIdentity.get(naturalKey) || [];
        matchingIds.push(row.id);
        byIdentity.set(naturalKey, matchingIds);
      };
      existing.forEach(indexRow);
      incoming.forEach(function (row) {
        if (identityConflict) return;
        var matchingIds = byIdentity.get(naturalKeyFor(row)) || [];
        var existingId = byId.has(row.id) ? row.id : undefined;
        if ((existingId !== undefined && !matchingIds.includes(existingId)) ||
            (existingId === undefined && matchingIds.length > 1)) {
          identityConflict = true;
          return;
        }
        var retainedId = existingId ?? matchingIds[0] ?? row.id;
        var replacement = cloneValue(row);
        replacement.id = retainedId;
        if (byId.has(retainedId)) replacements += 1;
        else indexRow(replacement);
        byId.set(retainedId, replacement);
        if (remap) remap.set(row.id, retainedId);
      });
      return Array.from(byId.values());
    };
    result.observations = mergeRows(Array.isArray(result.observations) ? result.observations : [], imported.observations,
      inputObservationIdentity, observationRemap, 'observation');
    result.effort = mergeRows(Array.isArray(result.effort) ? result.effort : [], imported.effort, function (row) {
      return [row.talkId, row.deliveryId === null ? '' : row.deliveryId].join('|');
    }, null, 'effort');
    if (identityConflict) return { error: 'identity-conflict', replacements: replacements };
    if (imported.forecast) {
      var currentForecast = result.forecast && typeof result.forecast === 'object' ? result.forecast : { activities: [], assumptions: [], effort: [] };
      var incomingForecast = imported.forecast;
      var forecastRows = function (key, identity) {
        var currentRows = Array.isArray(currentForecast[key]) ? currentForecast[key] : [];
        var incomingRows = Array.isArray(incomingForecast[key]) ? incomingForecast[key] : [];
        if (key === 'assumptions') {
          var incomingCounts = new Map();
          incomingRows.forEach(function (row) {
            var semantic = forecastAssumptionIdentity(row);
            incomingCounts.set(semantic, (incomingCounts.get(semantic) || 0) + 1);
          });
          var usedCurrent = new Set();
          incomingRows.forEach(function (row) {
            var semantic = forecastAssumptionIdentity(row);
            var currentIndexes = [];
            currentRows.forEach(function (candidate, index) {
              if (forecastAssumptionIdentity(candidate) === semantic) currentIndexes.push(index);
            });
            var index;
            var incomingCount = incomingCounts.get(semantic) || 0;
            var preserveAliases = currentIndexes.length >= incomingCount;
            // A one-row partial import edits the effective last row.  A full
            // batch preserves aliases only when the saved document already
            // has enough semantic rows to represent that batch.  A new
            // optional-unit alias against a single row still collapses to the
            // effective last row for backward compatibility.
            if (!preserveAliases && currentIndexes.length) {
              index = currentIndexes[currentIndexes.length - 1];
            } else if (incomingCount > 1) {
              index = currentIndexes.find(function (candidateIndex) {
                return !usedCurrent.has(candidateIndex) &&
                  forecastAssumptionOrderIdentity(currentRows[candidateIndex]) === forecastAssumptionOrderIdentity(row);
              });
            } else if (currentIndexes.length) {
              index = currentIndexes[currentIndexes.length - 1];
            }
            if (index === undefined && currentIndexes.length && incomingCount > 1 && preserveAliases) {
              index = currentIndexes.find(function (candidateIndex) { return !usedCurrent.has(candidateIndex); });
            }
            if (index === undefined) {
              currentRows.push(cloneValue(row));
              return;
            }
            currentRows[index] = cloneValue(row);
            usedCurrent.add(index);
            replacements += 1;
          });
        } else {
          var byIdentity = new Map(currentRows.map(function (row, index) { return [identity(row), index]; }));
          incomingRows.forEach(function (row) {
            var keyValue = identity(row);
            var index = byIdentity.get(keyValue);
            if (index === undefined) { byIdentity.set(keyValue, currentRows.length); currentRows.push(cloneValue(row)); }
            else { currentRows[index] = cloneValue(row); replacements += 1; }
          });
        }
        // Assumption order is part of the forecast meaning: imports that carry
        // the complete current list may intentionally reorder it.  A partial
        // import keeps existing order and only appends new rows.
        if (key === 'assumptions') {
          var importedKeys = incomingRows.map(forecastAssumptionOrderIdentity);
          var currentKeys = currentRows.map(forecastAssumptionOrderIdentity);
          var includesAllCurrent = currentKeys.every(function (value) { return importedKeys.includes(value); });
          if (includesAllCurrent) {
            var byKey = new Map();
            currentRows.forEach(function (row) {
              var keyValue = forecastAssumptionOrderIdentity(row);
              if (!byKey.has(keyValue)) byKey.set(keyValue, []);
              byKey.get(keyValue).push(row);
            });
            currentRows = importedKeys.map(function (value) {
              var rows = byKey.get(value) || [];
              return rows.shift();
            }).filter(Boolean).concat(currentRows.filter(function (row) {
              return !importedKeys.includes(forecastAssumptionOrderIdentity(row));
            }));
          }
        }
        return currentRows;
      };
      result.forecast = {
        activities: forecastRows('activities', function (row) { return row.id; }),
        assumptions: forecastRows('assumptions', forecastAssumptionIdentity),
        effort: forecastRows('effort', forecastEffortIdentity)
      };
    }
    var mapSelection = function (value) {
      return value === null || value === undefined ? value : observationRemap.get(value) || value;
    };
    result.publicSelection = cloneValue(imported.publicSelection);
    result.publicSelection.builderArticleViews = mapSelection(result.publicSelection.builderArticleViews);
    result.publicSelection.talkAttendance = result.publicSelection.talkAttendance.map(mapSelection);
    result.publicSelection.recordingViews = result.publicSelection.recordingViews.map(mapSelection);
    if (Array.isArray(result.publicSelection.contentPerformance)) {
      result.publicSelection.contentPerformance = result.publicSelection.contentPerformance.map(mapSelection);
    }
    return { document: result, replacements: replacements };
  }

  function applyImportDraft() {
    if (!inputPreview) return;
    var preview = inputPreview;
    if (preview.draftSignature !== stableInputSerialize(inputDraft) || preview.savedEtag !== inputEtag ||
        preview.catalogSignature !== stableInputSerialize(inputCatalog)) {
      inputPreview = null;
      setImportValue(inputDraft);
      setText(inputPreviewSummary, inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError);
      setEditorStatus(inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError, 'conflict');
      return;
    }
    var mergedDocument = cloneValue(preview.merged);
    if (inputDraftError(mergedDocument, { strictCatalog: true, legacyInput: savedInput })) {
      inputPreview = null;
      setText(inputPreviewSummary, inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError);
      setEditorStatus(inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError, 'conflict');
      return;
    }
    inputDraft = mergedDocument;
    inputPreview = null;
    markInputDraft();
    renderInputEditor();
    setImportValue(inputDraft);
    prepareInputBodyHash(JSON.stringify(inputDraft));
    if (inputPreviewSummary) setText(inputPreviewSummary, inputCopy().inputApply);
    setEditorStatus(inputCopy().inputApply, 'draft');
  }

  function compareInputPublication(data) {
    var comparison = data && (data.publicComparison || data.comparison);
    if (!comparison) return;
    var state = ownerComparisonStatus(data);
    inputPublicationStateValue = state === 'up-to-date' ? 'current' : state === 'pending' ? 'pending' : 'unverified';
    updateEditorStates();
    if (inputEditor && inputSaveState !== 'conflict' && inputStatusMode === 'pending') {
      setEditorStatus(inputPublicationStateValue === 'current' ? inputCopy().inputCurrent
        : inputPublicationStateValue === 'pending' ? inputCopy().inputPending : inputCopy().inputUnverified,
      inputPublicationStateValue);
    }
  }

  function ownerComparisonStatus(data) {
    var ownerVersion = data.versions?.ownerInputs;
    if (inputSyncInFlight || (inputEditor && ownerVersion && (!inputEtag || ownerVersion.etag !== inputEtag))) {
      return 'unverified';
    }
    var comparison = data.publicComparison || data.comparison;
    return comparison?.status || comparison?.state || 'unverified';
  }

  function markDependentReadUnverified() {
    inputPublicationStateValue = 'unverified';
    updateEditorStates();
    var retained = historicalResponse || lastResponse;
    if (!retained || typeof retained !== 'object') return;
    var comparisonKey = Object.hasOwn(retained, 'publicComparison') ? 'publicComparison' : 'comparison';
    var comparison = retained[comparisonKey];
    if (!comparison || typeof comparison !== 'object') return;
    var fallback = { ...retained };
    fallback[comparisonKey] = { ...comparison, status: 'unverified', state: 'unverified' };
    renderComparison(fallback);
    compareInputPublication(fallback);
  }

  function beginInputSync() {
    var sequence = ++inputReadSequence;
    inputSyncInFlight = true;
    // A public overview or forecast response that began before the owner
    // document read is not evidence for the draft that is now being checked.
    requestSequence += 1;
    forecastRequestSequence += 1;
    if (modeControl && modeControl.value !== 'history' && forecastContainer) {
      setForecastStatus(localeCopy().forecastLoading, 'loading');
      clearForecastEvidence(true);
    }
    inputPublicationStateValue = 'unverified';
    markDependentReadUnverified();
    updateEditorStates();
    return sequence;
  }

  function failInputSyncForecast() {
    if (modeControl && modeControl.value !== 'history' && forecastContainer) {
      setForecastStatus(localeCopy().forecastError, 'error');
    }
  }

  function inputBodyHash(body) {
    var encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
    if (!encoder || typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
      return Promise.reject(new Error('WebCrypto unavailable'));
    }
    return crypto.subtle.digest('SHA-256', encoder.encode(body)).then(function (digest) {
      return Array.prototype.map.call(new Uint8Array(digest), function (byte) {
        return byte.toString(16).padStart(2, '0');
      }).join('');
    });
  }

  function prepareInputBodyHash(body) {
    inputHashCacheBody = body;
    inputHashCachePromise = inputBodyHash(body).catch(function () { return null; });
    return inputHashCachePromise;
  }

  function editorHeaders(body, etag) {
    var headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: window.location && window.location.origin ? window.location.origin : '',
      'x-amz-content-sha256': ''
    };
    if (etag) headers['If-Match'] = etag;
    else headers['If-None-Match'] = '*';
    var hashPromise = inputHashCacheBody === body && inputHashCachePromise
      ? inputHashCachePromise : inputBodyHash(body);
    return hashPromise.then(function (hash) {
      if (!hash) throw new Error('WebCrypto unavailable');
      headers['x-amz-content-sha256'] = hash;
      return headers;
    });
  }

  function stableInputSerialize(value) {
    if (Array.isArray(value)) return '[' + value.map(stableInputSerialize).join(',') + ']';
    if (!value || typeof value !== 'object') return JSON.stringify(value);
    return '{' + Object.keys(value).sort().map(function (key) {
      return JSON.stringify(key) + ':' + stableInputSerialize(value[key]);
    }).join(',') + '}';
  }

  function sameInput(left, right) {
    return stableInputSerialize(left) === stableInputSerialize(right);
  }

  function validInputEtag(etag) {
    return typeof etag === 'string' && /^"[^"\r\n]+"$/.test(etag) && !etag.startsWith('W/');
  }

  function readInputs() {
    return fetch(inputEndpoint(), {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }
    }).then(function (response) {
      if (!response || !response.ok) {
        var error = new Error('inputs request failed');
        error.status = response && response.status;
        throw error;
      }
      return response.json().then(function (payload) {
        var data = safeData(payload);
        var input = data.input || data.document || data;
        var etag = responseHeader(response, 'etag') || data.etag || null;
        var validationError = inputDraftError(input);
        if (validationError || !validInputEtag(etag)) throw new Error('inputs response invalid');
        return { input: input, etag: etag, catalog: data.catalog && typeof data.catalog === 'object' ? data.catalog : {} };
      });
    });
  }

  function applyReadInputs(result) {
    savedInput = cloneValue(result.input);
    inputEtag = result.etag;
    inputCatalog = result.catalog;
    inputPreview = null;
  }

  function commitSentInput(sent, etag, message) {
    applyReadInputs({ input: sent.draft, etag: etag, catalog: inputCatalog });
    var hasNewerDraft = !sameInput(inputDraft, sent.draft);
    inputSaveState = hasNewerDraft ? 'draft' : 'saved';
    inputStatusMode = hasNewerDraft ? 'draft' : 'pending';
    inputPublicationStateValue = 'pending';
    updateEditorStates();
    setEditorStatus(hasNewerDraft ? inputCopy().inputSaved + ' ' + inputCopy().privateOnly + '.' : message, hasNewerDraft ? 'draft' : 'pending');
    refreshDashboard();
  }

  function markInputDraft() {
    if (inputSaveState === 'conflict') return;
    inputSaveState = 'draft';
    inputStatusMode = 'draft';
    if (inputPublicationStateValue === 'current') markDependentReadUnverified();
    updateEditorStates();
  }

  function recoverUncertainSave(sent) {
    var readSequence = beginInputSync();
    return readInputs().then(function (result) {
      if (sameInput(result.input, sent.draft)) {
        if (readSequence !== inputReadSequence) return false;
        inputSyncInFlight = false;
        commitSentInput(sent, result.etag, inputCopy().inputRecovered);
        return true;
      }
      if (readSequence !== inputReadSequence) return false;
      inputSyncInFlight = false;
      applyReadInputs(result);
      inputSaveState = 'conflict';
      inputStatusMode = 'conflict';
      failInputSyncForecast();
      setEditorStatus(inputCopy().inputConflict + ' ' + inputCopy().inputUnconfirmed, 'conflict');
      updateEditorStates();
      return false;
    }).catch(function () {
      if (readSequence !== inputReadSequence) return false;
      inputSyncInFlight = false;
      failInputSyncForecast();
      setEditorStatus(inputCopy().inputUnconfirmed, 'error');
      inputStatusMode = 'error';
      updateEditorStates();
      return false;
    });
  }

  function threeWayReapply(base, local, winner) {
    var conflicts = [];
    var result = cloneValue(winner);
    var mergeRows = function (baseRows, localRows, winnerRows, identity, label) {
      var entries = (baseRows || []).map(function (row) {
        return { base: row, local: undefined, winner: undefined, natural: identity(row), label: inputMergeIdentity(row, identity, label), localOrder: -1, winnerOrder: -1 };
      });
      var assignRows = function (rows, side) {
        var used = new Set();
        (rows || []).forEach(function (row, rowIndex) {
          var natural = inputNaturalIdentityUsable(row, identity, label) ? identity(row) : null;
          var candidate = -1;
          if (row && row.id) candidate = entries.findIndex(function (entry, index) {
            return !used.has(index) && entry.base && entry.base.id === row.id;
          });
          var alias = label === 'forecast-assumption' ? forecastAssumptionOrderIdentity(row) : null;
          if (candidate < 0 && alias !== null) candidate = entries.findIndex(function (entry, index) {
            return !used.has(index) && entry.base && forecastAssumptionOrderIdentity(entry.base) === alias;
          });
          if (candidate < 0 && natural !== null) candidate = entries.findIndex(function (entry, index) {
            return !used.has(index) && entry.natural === natural;
          });
          if (candidate < 0) {
            candidate = entries.length;
            entries.push({ base: undefined, local: undefined, winner: undefined, natural: natural,
              label: inputMergeIdentity(row, identity, label), localOrder: -1, winnerOrder: -1 });
          }
          entries[candidate][side] = row;
          entries[candidate][side + 'Order'] = rowIndex;
          used.add(candidate);
        });
      };
      assignRows(localRows, 'local');
      assignRows(winnerRows, 'winner');
      return entries.sort(function (left, right) {
        var leftOrder = left.winnerOrder >= 0 ? left.winnerOrder : left.localOrder >= 0 ? left.localOrder : Number.MAX_SAFE_INTEGER;
        var rightOrder = right.winnerOrder >= 0 ? right.winnerOrder : right.localOrder >= 0 ? right.localOrder : Number.MAX_SAFE_INTEGER;
        return leftOrder - rightOrder;
      }).map(function (entry) {
        var baseRow = entry.base;
        var localRow = entry.local;
        var winnerRow = entry.winner;
        var localChanged = !sameInput(localRow, baseRow);
        var winnerChanged = !sameInput(winnerRow, baseRow);
        if (localChanged && winnerChanged && !sameInput(localRow, winnerRow)) {
          conflicts.push(label + ':' + entry.label);
          return localRow === undefined ? winnerRow : localRow;
        }
        return localChanged ? localRow : winnerRow;
      }).filter(function (row) { return row !== undefined; });
    };
    var sameRowOrder = function (leftRows, rightRows, identity) {
      var left = (leftRows || []).map(identity);
      var right = (rightRows || []).map(identity);
      return left.length === right.length && left.every(function (key, index) { return key === right[index]; });
    };
    var mergeForecastAssumptions = function (baseRows, localRows, winnerRows) {
      var merged = mergeRows(baseRows, localRows, winnerRows, forecastAssumptionIdentity, 'forecast-assumption');
      var orderIdentity = forecastAssumptionOrderIdentity;
      var hasDuplicateIdentity = function (rows) {
        var keys = (rows || []).map(orderIdentity);
        return new Set(keys).size !== keys.length;
      };
      var localChangedOrder = !sameRowOrder(baseRows, localRows, orderIdentity);
      var winnerChangedOrder = !sameRowOrder(baseRows, winnerRows, orderIdentity);
      if (localChangedOrder && winnerChangedOrder && !sameRowOrder(localRows, winnerRows, orderIdentity)) {
        conflicts.push('forecast-assumption:order');
      }
      if (hasDuplicateIdentity(baseRows) || hasDuplicateIdentity(localRows) || hasDuplicateIdentity(winnerRows)) {
        var preferredDuplicateRows = localChangedOrder && !winnerChangedOrder ? localRows : winnerRows;
        var remainingDuplicateRows = merged.slice();
        var orderedDuplicates = [];
        (preferredDuplicateRows || []).forEach(function (preferredRow) {
          var key = orderIdentity(preferredRow);
          var index = remainingDuplicateRows.findIndex(function (row) { return orderIdentity(row) === key; });
          if (index < 0) return;
          orderedDuplicates.push(remainingDuplicateRows[index]);
          remainingDuplicateRows.splice(index, 1);
        });
        return orderedDuplicates.concat(remainingDuplicateRows);
      }
      var preferred = localChangedOrder ? localRows : winnerRows;
      var mergedByKey = new Map(merged.map(function (row) { return [orderIdentity(row), row]; }));
      var preferredKeys = (preferred || []).map(orderIdentity);
      return preferredKeys.map(function (key) { return mergedByKey.get(key); }).filter(Boolean)
        .concat(merged.filter(function (row) { return !preferredKeys.includes(orderIdentity(row)); }));
    };
    var identity = inputObservationIdentity;
    result.observations = mergeRows(base.observations, local.observations, winner.observations, identity, 'observation');
    result.effort = mergeRows(base.effort, local.effort, winner.effort, function (row) {
      return [row.talkId, row.deliveryId === null ? '' : row.deliveryId].join('|');
    }, 'effort');
    var baseForecast = base.forecast && typeof base.forecast === 'object' ? base.forecast : { activities: [], assumptions: [], effort: [] };
    var localForecast = local.forecast && typeof local.forecast === 'object' ? local.forecast : { activities: [], assumptions: [], effort: [] };
    var winnerForecast = winner.forecast && typeof winner.forecast === 'object' ? winner.forecast : { activities: [], assumptions: [], effort: [] };
    var forecastIdentity = {
      activities: function (row) { return row.id; },
      assumptions: forecastAssumptionIdentity,
      effort: forecastEffortIdentity
    };
    result.forecast = {
      activities: mergeRows(baseForecast.activities, localForecast.activities, winnerForecast.activities, forecastIdentity.activities, 'forecast-activity'),
      assumptions: mergeForecastAssumptions(baseForecast.assumptions, localForecast.assumptions, winnerForecast.assumptions),
      effort: mergeRows(baseForecast.effort, localForecast.effort, winnerForecast.effort, forecastIdentity.effort, 'forecast-effort')
    };
    if (!Object.hasOwn(base, 'forecast') && !Object.hasOwn(local, 'forecast') && !Object.hasOwn(winner, 'forecast')) delete result.forecast;
    var selectionIdentity = function (row) {
      return row && row.id ? 'id:' + row.id : inputMergeIdentity(row, identity, 'observation');
    };
    var selectedKeys = function (document, metric) {
      var rows = Array.isArray(document.observations) ? document.observations : [];
      var byId = new Map(rows.map(function (row) { return [row.id, selectionIdentity(row)]; }));
      var selection = document.publicSelection || defaultSelection();
      if (metric === 'builder-article-views') {
        return selection.builderArticleViews === null ? [] : [byId.get(selection.builderArticleViews)].filter(Boolean);
      }
      var ids = metric === 'talk-attendance' ? selection.talkAttendance
        : metric === 'recording-views' ? selection.recordingViews : selection.contentPerformance;
      return (ids || []).map(function (id) { return byId.get(id); }).filter(Boolean);
    };
    var sameKeySet = function (left, right) {
      return left.length === right.length && left.every(function (key) { return right.includes(key); });
    };
    var resolveSelection = function (metric, label) {
      var baseKeys = selectedKeys(base, metric);
      var localKeys = selectedKeys(local, metric);
      var winnerKeys = selectedKeys(winner, metric);
      var selectedIds = function (document) {
        var selection = document.publicSelection || defaultSelection();
        if (metric === 'builder-article-views') return selection.builderArticleViews === null ? [] : [selection.builderArticleViews];
        return (metric === 'talk-attendance' ? selection.talkAttendance
          : metric === 'recording-views' ? selection.recordingViews : selection.contentPerformance) || [];
      };
      var baseRowsById = new Map((base.observations || []).map(function (row) { return [row.id, row]; }));
      var localRowsById = new Map((local.observations || []).map(function (row) { return [row.id, row]; }));
      var selectedWinnerScopeChangedLocally = selectedIds(winner).some(function (id) {
        var baseRow = baseRowsById.get(id);
        var localRow = localRowsById.get(id);
        return baseRow && localRow && inputNaturalIdentityUsable(baseRow, identity, 'observation') &&
          inputNaturalIdentityUsable(localRow, identity, 'observation') && identity(baseRow) !== identity(localRow);
      });
      var localChanged = !sameKeySet(localKeys, baseKeys);
      var winnerChanged = !sameKeySet(winnerKeys, baseKeys);
      if (selectedWinnerScopeChangedLocally) {
        conflicts.push('selection:' + label + ':scope');
        return localKeys;
      }
      if (localChanged && winnerChanged && !sameKeySet(localKeys, winnerKeys)) {
        conflicts.push('selection:' + label);
        return localKeys;
      }
      return localChanged ? localKeys : winnerKeys;
    };
    var resultByKey = new Map(result.observations.map(function (row) {
      return [selectionIdentity(row), row.id];
    }));
    var builder = resolveSelection('builder-article-views', 'builderArticleViews');
    var attendance = resolveSelection('talk-attendance', 'talkAttendance');
    var recordings = resolveSelection('recording-views', 'recordingViews');
    var contentPerformance = resolveSelection('content-performance', 'contentPerformance');
    result.publicSelection = {
      builderArticleViews: builder.length ? resultByKey.get(builder[0]) || null : null,
      talkAttendance: attendance.map(function (key) { return resultByKey.get(key); }).filter(Boolean),
      recordingViews: recordings.map(function (key) { return resultByKey.get(key); }).filter(Boolean),
      contentPerformance: contentPerformance.map(function (key) { return resultByKey.get(key); }).filter(Boolean)
    };
    return { document: result, conflicts: conflicts };
  }

  function reloadSavedInputs() {
    if (inputSaveInFlight || typeof fetch !== 'function') return;
    var readSequence = beginInputSync();
    setEditorStatus(inputCopy().inputLoading, 'loading');
    readInputs().then(function (result) {
      if (readSequence !== inputReadSequence) return;
      inputSyncInFlight = false;
      var base = savedInput || emptyInputDocument();
      var local = inputDraft || base;
      // Preserve an exact no-op document byte-for-byte.  This matters for
      // accepted legacy aliases whose semantic identity is intentionally
      // shared but whose document-order precedence remains meaningful.
      var reapplied = sameInput(local, result.input)
        ? { document: cloneValue(result.input), conflicts: [] }
        : threeWayReapply(base, local, result.input);
      var incompleteLocalDraft = Boolean(inputDraft && inputDraftError(reapplied.document));
      inputDraft = cloneValue(reapplied.document);
      applyReadInputs(result);
      inputPreview = null;
      renderInputEditor();
      setImportValue(inputDraft);
      if (incompleteLocalDraft) {
        inputSaveState = 'conflict';
        inputStatusMode = 'conflict';
        updateEditorStates();
        setEditorStatus(inputCopy().inputConflict + ' ' + inputCopy().inputPreviewError, 'conflict');
        return refreshDashboard();
      }
      inputSaveState = sameInput(inputDraft, result.input) ? 'saved' : reapplied.conflicts.length ? 'conflict' : 'draft';
      inputStatusMode = reapplied.conflicts.length ? 'conflict' : sameInput(inputDraft, result.input) ? 'loaded' : 'draft';
      updateEditorStates();
      setEditorStatus(reapplied.conflicts.length ? inputCopy().inputConflict + ' ' + inputCopy().inputReloaded : inputCopy().inputReloaded,
        reapplied.conflicts.length ? 'conflict' : 'saved');
      return refreshDashboard();
    }).catch(function () {
      if (readSequence !== inputReadSequence) return;
      inputSyncInFlight = false;
      failInputSyncForecast();
      setEditorStatus(inputCopy().inputLoadError, 'error');
      inputStatusMode = 'error';
      markDependentReadUnverified();
    });
  }

  function loadInputs() {
    if (!inputEditor || typeof fetch !== 'function') return;
    var readSequence = beginInputSync();
    setEditorStatus(inputCopy().inputLoading, 'loading');
    readInputs().then(function (result) {
        if (readSequence !== inputReadSequence) return;
        inputSyncInFlight = false;
        var reapplied = inputDraft ? threeWayReapply(emptyInputDocument(), inputDraft, result.input)
          : { document: result.input, conflicts: [] };
        inputDraft = cloneValue(reapplied.document);
        applyReadInputs(result);
        inputSaveState = reapplied.conflicts.length ? 'conflict' : sameInput(inputDraft, savedInput) ? 'saved' : 'draft';
        inputStatusMode = inputSaveState === 'saved' ? 'loaded' : inputSaveState;
        renderInputEditor();
        setImportValue(inputDraft);
        prepareInputBodyHash(JSON.stringify(inputDraft));
        updateEditorStates();
        setEditorStatus(inputSaveState === 'conflict' ? inputCopy().inputConflict : inputCopy().inputLoaded, inputSaveState);
        if (historicalResponse) {
          renderComparison(historicalResponse);
          compareInputPublication(historicalResponse);
          var ownerVersion = historicalResponse.versions?.ownerInputs;
          if (ownerVersion && ownerVersion.etag !== inputEtag) load();
        }
      })
      .catch(function () {
        if (readSequence !== inputReadSequence) return;
        inputSyncInFlight = false;
        setEditorStatus(inputCopy().inputLoadError, 'error');
        inputStatusMode = 'error';
        inputSaveState = 'unverified';
        inputPublicationStateValue = 'unverified';
        failInputSyncForecast();
        updateEditorStates();
      });
  }

  function saveInputs() {
    if (!inputDraft || typeof fetch !== 'function') return;
    if (inputSaveInFlight) {
      setEditorStatus(inputCopy().inputSaving, 'saving');
      return;
    }
    var error = inputDraftError(inputDraft, { strictCatalog: true, legacyInput: savedInput });
    if (error) {
      setEditorStatus(error === 'duplicate' ? inputCopy().inputDuplicate : inputCopy().inputSaveError, 'error');
      return;
    }
    var sent = { draft: cloneValue(inputDraft), etag: inputEtag, body: JSON.stringify(inputDraft) };
    beginInputSync();
    var requestStarted = false;
    inputSaveInFlight = true;
    inputPublicationStateValue = 'unverified';
    updateEditorStates();
    inputSaveState = 'saving';
    updateEditorStates();
    setEditorStatus(inputCopy().inputSaving, 'saving');
    editorHeaders(sent.body, sent.etag).then(function (headers) {
      requestStarted = true;
      return fetch(inputEndpoint(), { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: headers, body: sent.body });
    }).then(function (response) {
      if (!response || !response.ok) {
        setEditorStatus((response && (response.status === 409 || response.status === 412))
          ? inputCopy().inputConflict : inputCopy().inputUnconfirmed,
        response && (response.status === 409 || response.status === 412) ? 'conflict' : 'error');
        if (response && (response.status === 409 || response.status === 412)) {
          inputSaveState = 'conflict';
          inputStatusMode = 'conflict';
          updateEditorStates();
        }
        return recoverUncertainSave(sent);
      }
      var bodyReadFailed = false;
      return response.json().catch(function () { bodyReadFailed = true; return {}; }).then(function (payload) {
        var data = safeData(payload);
        var etag = responseHeader(response, 'etag') || data.etag || null;
        var returnedInput = data.input || data.document;
        if (bodyReadFailed || !validInputEtag(etag) || !returnedInput || !sameInput(returnedInput, sent.draft)) {
          return recoverUncertainSave(sent);
        }
        commitSentInput(sent, etag, inputCopy().inputSaved);
        return true;
      });
    }).catch(function () {
      if (requestStarted) {
        setEditorStatus(inputCopy().inputUnconfirmed, 'error');
        return recoverUncertainSave(sent);
      }
      setEditorStatus(inputCopy().inputSaveError, 'error');
      inputStatusMode = 'error';
      failInputSyncForecast();
      updateEditorStates();
      return false;
    }).finally(function () {
      inputSaveInFlight = false;
      inputSyncInFlight = false;
      if (inputSaveState === 'saving') {
        inputSaveState = 'unverified';
        updateEditorStates();
      }
    });
  }

  function cancelInputs() {
    if (!savedInput) return;
    inputDraft = cloneValue(savedInput);
    inputPreview = null;
    renderInputEditor();
    setImportValue(inputDraft);
    inputSaveState = 'saved';
    inputStatusMode = 'loaded';
    setEditorStatus(inputCopy().inputLoaded, 'saved');
    updateEditorStates();
  }

  function publishInputs() {
    if (typeof fetch !== 'function') return;
    var body = '{}';
    prepareInputBodyHash(body);
    editorHeaders(body, null).then(function (headers) {
      return fetch(publishEndpoint(), { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: headers, body: body });
    }).then(function (response) {
      if (!response || !response.ok) {
        var error = new Error('publish request failed');
        error.status = response && response.status;
        throw error;
      }
      inputPublicationStateValue = 'pending';
      inputStatusMode = 'pending';
      updateEditorStates();
      setEditorStatus(inputCopy().inputPublish + ' ' + inputCopy().inputPending + ' · '
        + inputCopy().current + ': ' + inputCopy().checking, 'pending');
      load();
    }).catch(function () {
      setEditorStatus(inputCopy().inputPublishError, 'error');
      inputStatusMode = 'error';
    });
  }

  function addObservation() {
    if (!inputDraft) inputDraft = emptyInputDocument();
    inputDraft.observations.push({ id: newInputRowId('observation', inputDraft.observations), metric: 'recording-views', videoId: '', views: null,
      observedAt: '', source: 'manual', evidence: '' });
    markInputDraft();
    renderInputEditor();
    if (inputSaveState !== 'conflict') setEditorStatus(inputCopy().privateOnly + '.', 'draft');
  }

  function addEffort() {
    if (!inputDraft) inputDraft = emptyInputDocument();
    inputDraft.effort.push({ id: newInputRowId('effort', inputDraft.effort), talkId: '', deliveryId: null,
      preparationMinutes: null, deliveryMinutes: null, travelMinutes: null });
    markInputDraft();
    renderInputEditor();
    if (inputSaveState !== 'conflict') setEditorStatus(inputCopy().privateOnly + '.', 'draft');
  }

  function bindInputEditor() {
    if (!inputEditor) return;
    if (inputPreviewControl) inputPreviewControl.addEventListener('click', parseImportDraft);
    if (inputApplyControl) inputApplyControl.addEventListener('click', applyImportDraft);
    if (inputSaveControl) inputSaveControl.addEventListener('click', saveInputs);
    if (inputCancelControl) inputCancelControl.addEventListener('click', cancelInputs);
    if (inputReloadControl) inputReloadControl.addEventListener('click', reloadSavedInputs);
    if (inputPublishControl) inputPublishControl.addEventListener('click', publishInputs);
    if (inputAddObservationControl) inputAddObservationControl.addEventListener('click', addObservation);
    if (inputAddEffortControl) inputAddEffortControl.addEventListener('click', addEffort);
    if (addForecastActivityControl) addForecastActivityControl.addEventListener('click', addForecastActivity);
    if (addForecastAssumptionControl) addForecastAssumptionControl.addEventListener('click', addForecastAssumption);
    if (addForecastEffortControl) addForecastEffortControl.addEventListener('click', addForecastEffort);
    if (addForecastTalkEffortControl) addForecastTalkEffortControl.addEventListener('click', addForecastTalkEffort);
    if (inputImportControl) inputImportControl.addEventListener('input', function () {
      inputPreview = null;
      setText(inputPreviewSummary, '');
    });
    [inputObservationsContainer, inputEffortContainer].forEach(function (container) {
      if (!container) return;
      container.addEventListener('input', markInputDraft);
      container.addEventListener('change', markInputDraft);
    });
  }

  function queryUrl() {
    var params = new URLSearchParams();
    var start = startControl && startControl.value;
    var end = endControl && endControl.value;
    var language = languageControl && languageControl.value;
    if (start) params.set('start', start);
    if (end) params.set('end', end);
    if (language) params.set('language', language);
    return '/api/audience?' + params.toString();
  }

  function candidateVersions(data) {
    var versions = data && data.versions && typeof data.versions === 'object' ? data.versions : {};
    var result = {};
    ['configRevision', 'dataRevision', 'calculationVersion'].forEach(function (key) {
      if (versions[key] !== undefined && versions[key] !== null) result[key] = versions[key];
    });
    return result;
  }

  function sameCandidateVersions(left, right) {
    var a = candidateVersions({ versions: left });
    var b = candidateVersions({ versions: right });
    var keys = ['configRevision', 'dataRevision', 'calculationVersion'];
    return keys.every(function (key) {
      return a[key] !== undefined && b[key] !== undefined && String(a[key]) === String(b[key]);
    });
  }

  function currentCandidateRange() {
    var range = historicalResponse && historicalResponse.range;
    if (range && typeof range === 'object') return {
      start: range.start, end: range.end, language: range.language
    };
    return {
      start: startControl && startControl.value,
      end: endControl && endControl.value,
      language: languageControl && languageControl.value
    };
  }

  function candidatePanelUrl(panel, fields) {
    var params = new URLSearchParams();
    if (panel !== 'publication') {
      var range = currentCandidateRange();
      if (range.start) params.set('start', range.start);
      if (range.end) params.set('end', range.end);
      if (range.language) params.set('language', range.language);
    }
    params.set('panel', panel);
    Object.keys(fields || {}).forEach(function (key) {
      var value = fields[key];
      if (value !== undefined && value !== null && value !== '') params.set(key, value);
    });
    Object.keys(candidateVersions(historicalResponse)).forEach(function (key) {
      params.set(key, candidateVersions(historicalResponse)[key]);
    });
    return '/api/audience?' + params.toString();
  }

  function panelErrorText(error) {
    if (error === 'history-changed' || error === 'cut-changed') return localeCopy().historyChanged;
    if (error === 'database-resuming') return localeCopy().forecastResuming;
    if (error === 'database-busy') return localeCopy().forecastBusy;
    return localeCopy().historyError;
  }

  function setPanelMessage(message, kind) {
    if ((kind === 'error' || kind === 'conflict') && pendingDetail?.panel === 'surface') setText(seriesContainer, message);
    if (!sourceHistoryContainer) return;
    var old = sourceHistoryContainer.querySelector && sourceHistoryContainer.querySelector('[data-audience-panel-status]');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var item = makeElement('p', 'audience-panel-status', message);
    item.setAttribute('data-audience-panel-status', '');
    item.setAttribute('role', 'status');
    item.setAttribute('data-state', kind || 'error');
    if (sourceHistoryContainer.children && sourceHistoryContainer.children.length) {
      if (Array.isArray(sourceHistoryContainer.children)) {
        sourceHistoryContainer.children.unshift(item);
        item.parentNode = sourceHistoryContainer;
      } else if (sourceHistoryContainer.insertBefore) {
        sourceHistoryContainer.insertBefore(item, sourceHistoryContainer.children[0]);
      } else append(sourceHistoryContainer, item);
    } else append(sourceHistoryContainer, item);
  }

  function clearPanelRetry() {
    if (detailRetryTimer !== null) {
      clearTimeout(detailRetryTimer);
      detailRetryTimer = null;
    }
    if (detailAbortController && typeof detailAbortController.abort === 'function') detailAbortController.abort();
    detailAbortController = null;
    detailPanelInFlight = null;
    pendingDetail = null;
  }

  function cancelSourcePageRequest() {
    if (pendingSourcePage) pendingSourcePage.moreButton.disabled = false;
    pendingSourcePage = null;
    sourcePageSequence += 1;
    if (sourcePageRetryTimer !== null) {
      clearTimeout(sourcePageRetryTimer);
      sourcePageRetryTimer = null;
    }
    if (sourcePageAbortController && typeof sourcePageAbortController.abort === 'function') {
      sourcePageAbortController.abort();
    }
    sourcePageAbortController = null;
    sourcePageAttempt = 0;
  }

  function cancelCandidateDetails() {
    detailRequestSequence += 1;
    clearPanelRetry();
    cancelSourcePageRequest();
    articleDetailState = null;
  }

  function cancelHistoryRequest() {
    requestSequence += 1;
    if (historyRetryTimer !== null) {
      clearTimeout(historyRetryTimer);
      historyRetryTimer = null;
    }
    if (historyAbortController && typeof historyAbortController.abort === 'function') {
      historyAbortController.abort();
    }
    historyAbortController = null;
    historyAttempt = 0;
  }

  function invalidatePublication() {
    publicationRequestSequence += 1;
    if (publicationRetryTimer !== null) {
      clearTimeout(publicationRetryTimer);
      publicationRetryTimer = null;
    }
    if (publicationAbortController && typeof publicationAbortController.abort === 'function') publicationAbortController.abort();
    publicationAbortController = null;
    publicationAttempt = 0;
    publicationStatusMessage = null;
  }

  function publicationStateFor(data) {
    if (!publicationResponse || !sameCandidateVersions(publicationCut, data && data.versions)) return null;
    return publicationResponse;
  }

  function renderCandidateComparison(data) {
    var publication = publicationStateFor(data);
    renderComparison(publication ? Object.assign({}, data, publication) : data);
  }

  function publicationRetryDelay(response) {
    var value = response && response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('Retry-After') : null;
    var seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 1;
    return Math.min(Math.max(seconds * 1000, 1000), 5000);
  }

  function markPublicationUnverified(data) {
    publicationStatusMessage = null;
    var previous = publicationStateFor(data);
    var comparison = previous && (previous.publicComparison || previous.comparison);
    publicationResponse = comparison ? {
      versions: candidateVersions(data),
      publicComparison: Object.assign({}, comparison, { status: 'unverified', state: 'unverified' }),
      publicSummary: null
    } : null;
    publicationCut = candidateVersions(data);
    renderCandidateComparison(data);
  }

  function schedulePublicationRetry(sequence, url, response, status, data) {
    if (sequence !== publicationRequestSequence || publicationAttempt >= publicationMaxAttempts) {
      if (sequence === publicationRequestSequence) markPublicationUnverified(data);
      return;
    }
    publicationStatusMessage = status;
    setPanelMessage(status, 'resuming');
    renderCandidateComparison(data);
    publicationRetryTimer = setTimeout(function () {
      publicationRetryTimer = null;
      if (sequence === publicationRequestSequence) requestPublication(sequence, url, data);
    }, publicationRetryDelay(response));
  }

  function requestPublication(sequence, url, data) {
    if (sequence !== publicationRequestSequence) return Promise.resolve();
    publicationAttempt += 1;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    publicationAbortController = controller;
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch(url, options).then(function (response) {
      return (response && typeof response.json === 'function' ? response.json().catch(function () { return null; }) : Promise.resolve(null))
        .then(function (body) {
          if (sequence !== publicationRequestSequence) return null;
          if (response && response.status === 503 && ['database-resuming', 'database-busy'].includes(body?.error)) {
            schedulePublicationRetry(sequence, url, response,
              body.error === 'database-resuming' ? localeCopy().forecastResuming : localeCopy().forecastBusy, data);
            return null;
          }
          if (response && response.status === 409) {
            publicationStatusMessage = localeCopy().historyChanged || localeCopy().historyError;
            markPublicationUnverified(data);
            publicationStatusMessage = localeCopy().historyChanged || localeCopy().historyError;
            renderCandidateComparison(data);
            return null;
          }
          if (!response || !response.ok || !body || !sameCandidateVersions(body.versions, data.versions)) {
            markPublicationUnverified(data);
            return null;
          }
          publicationResponse = body;
          publicationCut = candidateVersions(body);
          publicationStatusMessage = null;
          renderCandidateComparison(data);
          return body;
        });
    }).catch(function () {
      if (sequence === publicationRequestSequence) markPublicationUnverified(data);
      return null;
    }).finally(function () {
      if (sequence === publicationRequestSequence) publicationAbortController = null;
    });
  }

  function loadPublication(data) {
    if (!readOnly || typeof fetch !== 'function' || !sameCandidateVersions(data && data.versions, data && data.versions)) return;
    invalidatePublication();
    var sequence = publicationRequestSequence;
    var previous = publicationStateFor(data);
    if (previous) {
      var oldComparison = previous.publicComparison || previous.comparison;
      publicationResponse = oldComparison ? { versions: candidateVersions(data),
        publicComparison: Object.assign({}, oldComparison, { status: 'unverified', state: 'unverified' }), publicSummary: null } : null;
    } else publicationResponse = null;
    publicationCut = candidateVersions(data);
    publicationStatusMessage = localeCopy().checking;
    renderCandidateComparison(data);
    var url = candidatePanelUrl('publication');
    return requestPublication(sequence, url, data);
  }

  function panelResponseMatches(data) {
    if (!data || !historicalResponse) return false;
    if (!sameCandidateVersions(data.versions, historicalResponse.versions)) return false;
    var expected = currentCandidateRange();
    var actual = data.range;
    return !actual || (actual.start === expected.start && actual.end === expected.end && actual.language === expected.language);
  }

  function articleInventoryReport(reportName) {
    return reportName === 'articles' || reportName === 'articleInventory';
  }

  function articlePublicationId(row) {
    return row && (row.publicationId || row.id || row.contentId);
  }

  function articlePublicationLabel(row) {
    return text(row && (row.title || row.name), localeCopy().unknown);
  }

  function articleEvidenceKind(row) {
    if (!row || typeof row !== 'object') return 'unknown';
    if (Object.hasOwn(row, 'inbound')) return 'inbound';
    if (Object.hasOwn(row, 'clicks') && (row.views === null || !Object.hasOwn(row, 'views'))) return 'click';
    if (Object.hasOwn(row, 'views')) return 'traffic';
    return 'unknown';
  }

  function articleEvidenceKey(row) {
    var kind = articleEvidenceKind(row);
    if (row && row.reportId != null && row.rowId != null) {
      return JSON.stringify(['fact', kind, row.reportId, row.rowId]);
    }
    return JSON.stringify([kind, row && row.date, row && row.language, row && row.path,
      row && row.sourceId, row && row.source, row && row.medium, row && row.campaign,
      row && row.destinationId, row && row.destination, row && row.reportId,
      row && row.languageBasis, row && row.basis, row && row.metric, row && row.unit,
      row && row.periodStart, row && row.periodEnd, row && row.id,
      row && row.pathValidity && row.pathValidity.start, row && row.pathValidity && row.pathValidity.end].map(function (value) {
      return value === undefined ? null : value;
    }));
  }

  function mergeArticleEvidence(previous, incoming) {
    var merged = [];
    var seen = new Set();
    (Array.isArray(previous) ? previous : []).concat(Array.isArray(incoming) ? incoming : []).forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var key = articleEvidenceKey(row);
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(row);
    });
    return merged;
  }

  function mergeArticleObservations(previous, incoming) {
    var merged = [];
    var seen = new Set();
    (Array.isArray(previous) ? previous : []).concat(Array.isArray(incoming) ? incoming : []).forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var key = row.id || row.observationId || [row.date, row.language, row.metric, row.periodStart, row.periodEnd].join('|');
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(row);
    });
    return merged;
  }

  function articleInventoryRow(parent, row, source, reportName) {
    var tr = append(parent, makeElement('tr', 'audience-article-row'));
    var publicationId = articlePublicationId(row);
    var titleCell = append(tr, makeElement('th', '', ''));
    var button = append(titleCell, makeElement('button', 'audience-article-select', articlePublicationLabel(row)));
    button.setAttribute('type', 'button');
    button.setAttribute('data-audience-article-id', text(publicationId));
    button.setAttribute('data-publication-id', text(publicationId));
    button.setAttribute('data-source-id', text(source));
    button.setAttribute('aria-label', localeCopy().articleDetail + ': ' + articlePublicationLabel(row));
    button.addEventListener('click', function () {
      activeArticleInventoryReport = reportName || 'articles';
      cancelCandidateDetails();
      requestHistoryPanel('article', { source: source, publicationId: publicationId }, detailRequestSequence);
    });
    append(tr, makeElement('td', '', languageText(row && row.language)));
    append(tr, makeElement('td', '', text(row && (row.publishedAt || row.date || row.startDate), localeCopy().unknown)));
    append(tr, makeElement('td', '', text(publicationId, localeCopy().unknown)));
    append(tr, makeElement('td', '', row && row.url ? row.url : localeCopy().articleNoTraffic));
    return tr;
  }

  function renderArticleDetail(data, source, publicationId) {
    if (!sourceHistoryContainer) return;
    if (sourceHistoryContainer.replaceChildren) sourceHistoryContainer.replaceChildren();
    var publication = data && data.publication && typeof data.publication === 'object' ? data.publication : {};
    var heading = append(sourceHistoryContainer, makeElement('h3', 'audience-subheading',
      text(publication.title, localeCopy().articleDetail)));
    heading.setAttribute('data-audience-article-detail', 'true');
    var back = append(sourceHistoryContainer, makeElement('button', 'audience-article-back', localeCopy().articleBack));
    back.setAttribute('type', 'button');
    back.setAttribute('data-audience-article-back', '');
    back.addEventListener('click', function () {
      cancelCandidateDetails();
      requestHistoryPanel('report', { source: source, report: activeArticleInventoryReport }, detailRequestSequence);
    });
    var metadata = [localeCopy().articleId + ': ' + text(publicationId, localeCopy().unknown),
      localeCopy().surface + ': ' + surfaceText(source),
      languageText(publication.language),
      localeCopy().articleDates + ': ' + text(publication.publishedAt || publication.date, localeCopy().unknown)];
    if (publication.url) metadata.push(localeCopy().articleUrl + ': ' + publication.url);
    append(sourceHistoryContainer, makeElement('p', 'audience-source-history-meta', metadata.join(', ')));
    var totals = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
    var totalsList = append(sourceHistoryContainer, makeElement('dl', 'audience-article-totals'));
    [['views', 'views'], ['sessions', 'sessions'], ['inbound', 'inbound'], ['clicks', 'clicks']].forEach(function (entry) {
      if (!Object.hasOwn(totals, entry[0])) return;
      var total = append(totalsList, makeElement('div', 'audience-total'));
      append(total, makeElement('dt', '', metricText(entry[0])));
      append(total, makeElement('dd', '', displayMeasurement(totals[entry[0]], entry[1], semanticV5 && totals[entry[0]] && typeof totals[entry[0]] === 'object')));
      var quantityStatus = data && data.status && data.status[entry[0]];
      if (quantityStatus && quantityStatus !== 'complete') {
        append(total, makeElement('small', 'audience-total-status', localeCopy().reportStatus + ': ' + coverageText(quantityStatus)));
      }
    });
    if (totals.byLanguage && typeof totals.byLanguage === 'object') {
      var byLanguage = Object.keys(totals.byLanguage).sort().map(function (language) {
        return languageText(language) + ': ' + displayMeasurement(totals.byLanguage[language], 'views', semanticV5 && totals.byLanguage[language] && typeof totals.byLanguage[language] === 'object');
      });
      if (byLanguage.length) append(sourceHistoryContainer, makeElement('p', 'audience-source-history-meta', byLanguage.join(', ')));
      var selectedLanguage = data && data.filters && data.filters.language;
      var unassignedMeasurement = totals.byLanguage.unassigned;
      var unassignedViews = unassignedMeasurement && typeof unassignedMeasurement === 'object'
        ? unassignedMeasurement.value : unassignedMeasurement;
      if (selectedLanguage && selectedLanguage !== 'all' && Object.hasOwn(totals.byLanguage, 'unassigned') &&
          (unassignedViews === null || unassignedViews !== 0)) {
        var quantityNote = append(sourceHistoryContainer, makeElement('p', 'audience-source-history-meta', localeCopy().articleUnassignedQuantity));
        quantityNote.setAttribute('data-state', 'unknown');
      }
    }
    if (data && data.coverage) {
      var coverage = typeof data.coverage === 'object' ? data.coverage.status || data.coverage.coverage : data.coverage;
      append(sourceHistoryContainer, makeElement('p', 'audience-source-history-meta', localeCopy().coverage + ': ' + coverageText(coverage)));
    }
    var observationMeta = [data && data.observedAt ? localeCopy().observedAtLabel + ': ' + data.observedAt : null,
      data && data.timeZone ? data.timeZone : null].filter(Boolean);
    if (observationMeta.length) append(sourceHistoryContainer, makeElement('p', 'audience-source-history-meta', observationMeta.join(', ')));
    var routes = Array.isArray(data && data.routes) ? data.routes : [];
    append(sourceHistoryContainer, makeElement('h4', 'audience-subheading', localeCopy().articlePaths));
    if (!routes.length) {
      append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().articleNoRoutes));
    } else {
      var routeList = append(sourceHistoryContainer, makeElement('ul', 'audience-article-paths'));
      routes.forEach(function (route) {
        var validity = [route.validStart || route.start, route.validEnd || route.end].filter(Boolean).join(' to ');
        var provenance = route.provenance && (typeof route.provenance === 'string' ? route.provenance
          : route.provenance.reference || route.provenance.type || route.provenance.source);
        append(routeList, makeElement('li', '', [route.path || route.url || localeCopy().unknown,
          validity, provenance, route.revision ? 'rev ' + route.revision : null].filter(Boolean).join(', ')));
      });
    }
    var rawRows = Array.isArray(data && data.series) ? data.series : Array.isArray(data && data.rows) ? data.rows : [];
    var clickOnlyRows = rawRows.filter(function (row) { return articleEvidenceKind(row) === 'click'; });
    var seriesInboundRows = rawRows.filter(function (row) { return articleEvidenceKind(row) === 'inbound'; });
    var inboundPayload = data && data.inbound;
    var inboundRows = Array.isArray(inboundPayload) ? inboundPayload
      : Array.isArray(inboundPayload && inboundPayload.series) ? inboundPayload.series
        : Array.isArray(inboundPayload && inboundPayload.rows) ? inboundPayload.rows : seriesInboundRows;
    var rows = rawRows.filter(function (row) { return articleEvidenceKind(row) !== 'click' && articleEvidenceKind(row) !== 'inbound'; });
    if (!rows.length && totals.views === 0) {
      append(sourceHistoryContainer, makeElement('p', 'audience-source-history-zero', valueText(0, 'views')));
    } else if (!rows.length) {
      append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().articleNoTraffic));
    } else {
      var tableScroll = append(sourceHistoryContainer, makeElement('div', 'table-scroll'));
      var table = append(tableScroll, makeElement('table', 'audience-source-history-table audience-article-detail-table'));
      var head = append(table, makeElement('thead'));
      var headRow = append(head, makeElement('tr'));
      [localeCopy().date, localeCopy().language, localeCopy().views, localeCopy().clicks, localeCopy().coverage, localeCopy().context].forEach(function (label) {
        append(headRow, makeElement('th', '', label));
      });
      var body = append(table, makeElement('tbody'));
      rows.forEach(function (row) {
        var tr = append(body, makeElement('tr'));
        append(tr, makeElement('th', '', text(row.date || row.startDate, localeCopy().unknown)));
        append(tr, makeElement('td', '', languageText(row.language)));
        append(tr, makeElement('td', '', displayMeasurement(row.views, 'views', semanticV5 && row.views && typeof row.views === 'object')));
        append(tr, makeElement('td', '', displayMeasurement(row.clicks, 'clicks', semanticV5 && row.clicks && typeof row.clicks === 'object')));
        append(tr, makeElement('td', '', coverageText(row.coverage || row.status)));
        var validity = row.pathValidity && [row.pathValidity.start, row.pathValidity.end].filter(Boolean).join(' - ');
        var pathEvidence = row.pathProvenance && (typeof row.pathProvenance === 'string' ? row.pathProvenance :
          row.pathProvenance.reference || row.pathProvenance.type);
        var context = [row.languageBasis, row.path, validity, pathEvidence, row.observedAt, row.collectedAt, row.provenance &&
          (typeof row.provenance === 'string' ? row.provenance : row.provenance.reference)].filter(Boolean).join(', ');
        append(tr, makeElement('td', '', context || localeCopy().unknown));
      });
    }
    var hasInboundPayload = Array.isArray(inboundPayload) || inboundPayload && typeof inboundPayload === 'object' || seriesInboundRows.length > 0;
    if (hasInboundPayload) {
      append(sourceHistoryContainer, makeElement('h4', 'audience-subheading', localeCopy().articleInbound));
      var inboundCoverage = data && data.inboundCoverage;
      if (inboundCoverage && typeof inboundCoverage === 'object') inboundCoverage = inboundCoverage.status || inboundCoverage.coverage;
      if (!inboundCoverage && data && data.coverage && typeof data.coverage === 'object') {
        inboundCoverage = data.coverage.inbound && typeof data.coverage.inbound === 'object'
          ? data.coverage.inbound.status || data.coverage.inbound.coverage : data.coverage.inbound;
      }
      if (!inboundRows.length && totals.inbound === 0 && inboundCoverage === 'complete') {
        append(sourceHistoryContainer, makeElement('p', 'audience-source-history-zero', valueText(0, 'sessions')));
      } else if (!inboundRows.length) {
        var noInbound = append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().articleNoInbound));
        noInbound.setAttribute('data-state', inboundCoverage === 'unknown' || inboundCoverage === 'partial' ? 'unknown' : 'unavailable');
      } else {
        var inboundScroll = append(sourceHistoryContainer, makeElement('div', 'table-scroll'));
        var inboundTable = append(inboundScroll, makeElement('table', 'audience-source-history-table audience-article-detail-table'));
        var inboundHead = append(inboundTable, makeElement('thead'));
        var inboundHeadRow = append(inboundHead, makeElement('tr'));
        [localeCopy().date, localeCopy().language, localeCopy().sessions, localeCopy().coverage, localeCopy().context].forEach(function (label) {
          append(inboundHeadRow, makeElement('th', '', label));
        });
        var inboundBody = append(inboundTable, makeElement('tbody'));
        inboundRows.forEach(function (row) {
          var tr = append(inboundBody, makeElement('tr'));
          append(tr, makeElement('th', '', text(row.date || row.startDate, localeCopy().unknown)));
          append(tr, makeElement('td', '', languageText(row.language)));
          var inboundValue = row.inbound ?? row.sessions ?? row.value;
          append(tr, makeElement('td', '', displayMeasurement(inboundValue, 'sessions', semanticV5 && inboundValue && typeof inboundValue === 'object')));
          append(tr, makeElement('td', '', coverageText(row.coverage || row.status || inboundCoverage)));
          var inboundValidity = row.pathValidity && [row.pathValidity.start, row.pathValidity.end].filter(Boolean).join(' to ');
          var inboundProvenance = row.pathProvenance && (typeof row.pathProvenance === 'string' ? row.pathProvenance
            : row.pathProvenance.reference || row.pathProvenance.type);
          append(tr, makeElement('td', '', [row.path, row.sourceId || row.source, row.medium, row.campaign,
            inboundValidity, inboundProvenance, row.observedAt, row.collectedAt].filter(Boolean).join(', ') || localeCopy().unknown));
        });
      }
    }
    var clickPayload = data && data.clicks;
    var clickRows = Array.isArray(clickPayload) ? clickPayload
      : Array.isArray(clickPayload && clickPayload.series) ? clickPayload.series
        : Array.isArray(clickPayload && clickPayload.rows) ? clickPayload.rows
          : Array.isArray(data && data.clickSeries) ? data.clickSeries
            : Array.isArray(data && data.dailyClicks) ? data.dailyClicks : clickOnlyRows;
    var hasClickPayload = Array.isArray(clickPayload) || clickPayload && typeof clickPayload === 'object' ||
      Array.isArray(data && data.clickSeries) || Array.isArray(data && data.dailyClicks) || clickOnlyRows.length > 0;
    if (hasClickPayload) {
      append(sourceHistoryContainer, makeElement('h4', 'audience-subheading', localeCopy().articleClicks));
      var clickTotal = clickPayload && typeof clickPayload === 'object' && !Array.isArray(clickPayload)
        ? (clickPayload.total ?? clickPayload.value) : totals.clicks;
      if (clickTotal === undefined) clickTotal = totals.clicks;
      var clickCoverage = clickPayload && typeof clickPayload === 'object' && !Array.isArray(clickPayload)
        ? clickPayload.coverage : data && data.clickCoverage;
      if (clickCoverage && typeof clickCoverage === 'object') clickCoverage = clickCoverage.status || clickCoverage.coverage;
      if (!clickCoverage && data && data.coverage) clickCoverage = typeof data.coverage === 'object'
        ? data.coverage.clicks || data.coverage.status || data.coverage.coverage : data.coverage;
      if (!clickRows.length && clickTotal === 0 && clickCoverage === 'complete') {
        append(sourceHistoryContainer, makeElement('p', 'audience-source-history-zero', valueText(0, 'clicks')));
      } else if (!clickRows.length) {
        var noClicks = append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().articleNoClicks));
        noClicks.setAttribute('data-state', clickCoverage === 'unknown' || clickCoverage === 'partial' ? 'unknown' : 'unavailable');
      } else {
        var clicksScroll = append(sourceHistoryContainer, makeElement('div', 'table-scroll'));
        var clicksTable = append(clicksScroll, makeElement('table', 'audience-source-history-table audience-article-detail-table'));
        var clicksHead = append(clicksTable, makeElement('thead'));
        var clicksHeadRow = append(clicksHead, makeElement('tr'));
        [localeCopy().date, localeCopy().language, localeCopy().clicks, localeCopy().coverage, localeCopy().context].forEach(function (label) {
          append(clicksHeadRow, makeElement('th', '', label));
        });
        var clicksBody = append(clicksTable, makeElement('tbody'));
        clickRows.forEach(function (row) {
          var tr = append(clicksBody, makeElement('tr'));
          append(tr, makeElement('th', '', text(row.date || row.startDate, localeCopy().unknown)));
          append(tr, makeElement('td', '', languageText(row.language)));
          var clickValue = row.clicks ?? row.value;
          append(tr, makeElement('td', '', displayMeasurement(clickValue, 'clicks', semanticV5 && clickValue && typeof clickValue === 'object')));
          append(tr, makeElement('td', '', coverageText(row.coverage || row.status || clickCoverage)));
          var clickValidity = row.pathValidity && [row.pathValidity.start, row.pathValidity.end].filter(Boolean).join(' to ');
          var clickProvenance = row.pathProvenance && (typeof row.pathProvenance === 'string' ? row.pathProvenance
            : row.pathProvenance.reference || row.pathProvenance.type);
          append(tr, makeElement('td', '', [row.path, clickValidity, clickProvenance, row.observedAt, row.collectedAt].filter(Boolean).join(', ') || localeCopy().unknown));
        });
      }
    }
    var observationPayload = data && data.observations;
    var observationRows = Array.isArray(observationPayload) ? observationPayload
      : Array.isArray(observationPayload && observationPayload.rows) ? observationPayload.rows
        : Array.isArray(data && data.publicationObservations) ? data.publicationObservations : [];
    var hasObservationPayload = Array.isArray(observationPayload) || observationPayload && typeof observationPayload === 'object' ||
      Array.isArray(data && data.publicationObservations);
    if (hasObservationPayload) {
      append(sourceHistoryContainer, makeElement('h4', 'audience-subheading', localeCopy().articleObservations));
      if (!observationRows.length) {
        append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().articleNoObservations));
      } else {
        var observationsScroll = append(sourceHistoryContainer, makeElement('div', 'table-scroll'));
        var observationsTable = append(observationsScroll, makeElement('table', 'audience-source-history-table audience-article-detail-table'));
        var observationsHead = append(observationsTable, makeElement('thead'));
        var observationsHeadRow = append(observationsHead, makeElement('tr'));
        [localeCopy().activityId, localeCopy().language, localeCopy().value, localeCopy().unit, localeCopy().articleObservationPeriod,
          localeCopy().articleObservationDate, localeCopy().coverage, localeCopy().articleProvenance].forEach(function (label) {
          append(observationsHeadRow, makeElement('th', '', label));
        });
        var observationsBody = append(observationsTable, makeElement('tbody'));
        observationRows.forEach(function (row) {
          var tr = append(observationsBody, makeElement('tr'));
          var subject = row.promotionId ? localeCopy().promotion + ' ' + row.promotionId : row.publicationId;
          append(tr, makeElement('th', '', subject || text(row.id || row.observationId, localeCopy().unknown)));
          append(tr, makeElement('td', '', languageText(row.language)));
          var observationValue = Object.hasOwn(row, 'value') ? row.value : row.originalValue;
          var observationLabel = observationValue && typeof observationValue === 'object'
            ? displayMeasurement(observationValue, row.unit, semanticV5)
            : semanticV5 && (!Object.hasOwn(row, 'unit') || row.unit === null || row.unit === '')
              ? measurementError() : valueText(observationValue, row.unit);
          append(tr, makeElement('td', '', observationLabel));
          append(tr, makeElement('td', '', text(row.unit, localeCopy().unknown)));
          var periodLabel = ['snapshot', 'cumulative'].includes(row.basis) ? row.asOf || row.observedAt
            : [row.periodStart, row.periodEnd].filter(Boolean).join(' to ');
          append(tr, makeElement('td', '', periodLabel || localeCopy().unknown));
          append(tr, makeElement('td', '', text(row.observedAt || row.asOf || row.date, localeCopy().unknown)));
          append(tr, makeElement('td', '', coverageText(row.coverage || row.status)));
          var observationProvenance = row.provenance && (typeof row.provenance === 'string' ? row.provenance
            : row.provenance.reference || row.provenance.source || row.provenance.type);
          append(tr, makeElement('td', '', [observationProvenance, row.metric, row.basis].filter(Boolean).join(', ') || localeCopy().unknown));
        });
      }
    }
    var nextPage = data && (data.page || data.seriesPage);
    var nextCursor = nextPage && (nextPage.nextCursor || nextPage.next);
    if (nextCursor) {
      var more = append(sourceHistoryContainer, makeElement('button', 'audience-article-more', localeCopy().moreHistory));
      more.setAttribute('type', 'button');
      more.setAttribute('data-audience-article-more', '');
      more.addEventListener('click', function () {
        if (more.disabled) return;
        more.disabled = true;
        requestHistoryPanel('article', { source: source, publicationId: publicationId, history: nextCursor }, detailRequestSequence)
          .finally(function () { more.disabled = false; });
      });
    }
  }

  function applyArticlePanel(data, fields, token) {
    if (token !== detailRequestSequence || !panelResponseMatches(data)) return;
    var id = fields && fields.publicationId;
    var prior = articleDetailState && articleDetailState.source === fields.source && articleDetailState.publicationId === id;
    var trafficPayload = data && data.traffic && typeof data.traffic === 'object' ? data.traffic : null;
    var incoming = Array.isArray(data.series) ? data.series : Array.isArray(data.rows) ? data.rows
      : Array.isArray(trafficPayload && trafficPayload.series) ? trafficPayload.series
        : Array.isArray(trafficPayload && trafficPayload.rows) ? trafficPayload.rows : [];
    var incomingInbound = Array.isArray(data.inbound) ? data.inbound
      : Array.isArray(data.inbound && data.inbound.series) ? data.inbound.series
        : Array.isArray(data.inbound && data.inbound.rows) ? data.inbound.rows
          : incoming.filter(function (row) { return articleEvidenceKind(row) === 'inbound'; });
    var incomingClicks = Array.isArray(data.clicks) ? data.clicks
      : Array.isArray(data.clicks && data.clicks.series) ? data.clicks.series
        : Array.isArray(data.clicks && data.clicks.rows) ? data.clicks.rows
          : incoming.filter(function (row) { return articleEvidenceKind(row) === 'click'; });
    var incomingObservations = Array.isArray(data.observations) ? data.observations
      : Array.isArray(data.observations && data.observations.rows) ? data.observations.rows
        : Array.isArray(data.publicationObservations) ? data.publicationObservations : [];
    var rows = prior && fields.history ? mergeArticleEvidence(articleDetailState.rows, incoming) : mergeArticleEvidence([], incoming);
    var detailData = Object.assign({}, data, { series: rows, inbound: incomingInbound, clicks: incomingClicks, observations: incomingObservations });
    if (prior && fields.history) {
      var previousData = articleDetailState.data || {};
      var previousInbound = Array.isArray(previousData.inbound) ? previousData.inbound
        : articleDetailState.rows.filter(function (row) { return articleEvidenceKind(row) === 'inbound'; });
      var previousClicks = Array.isArray(previousData.clicks) ? previousData.clicks
        : articleDetailState.rows.filter(function (row) { return articleEvidenceKind(row) === 'click'; });
      detailData.inbound = mergeArticleEvidence(previousInbound, incomingInbound);
      detailData.clicks = mergeArticleEvidence(previousClicks, incomingClicks);
      detailData.observations = mergeArticleObservations(previousData.observations, incomingObservations);
      ['clickSeries', 'dailyClicks'].forEach(function (key) {
        if (Array.isArray(previousData[key]) && Array.isArray(data[key])) detailData[key] = previousData[key].concat(data[key]);
      });
    }
    articleDetailState = { source: fields.source, publicationId: id, rows: rows, page: data.page || data.seriesPage,
      data: detailData };
    renderArticleDetail(articleDetailState.data, fields.source, id);
    setPanelMessage('', 'ready');
  }

  function reportPanelData(data, source, report) {
    var wrapped = { range: currentCandidateRange(), versions: data.versions || candidateVersions(historicalResponse), sourceHistory: {} };
    wrapped.sourceHistory[source] = {};
    wrapped.sourceHistory[source][report] = data;
    activeHistoryRenderIdentity = wrapped;
    renderSourceHistory(wrapped);
    setPanelMessage('', 'ready');
  }

  function applySurfacePanel(data, source, token) {
    if (token !== detailRequestSequence || !panelResponseMatches(data)) return;
    renderSeries(data);
    renderTotals(data);
    renderCoverage(data);
    renderSourceHistory(data);
    if (selectedNodeId === source) {
      updateFocusHeading(data, data.focus || source);
      renderSelectedNodeDetail();
    }
    setPanelMessage('', 'ready');
    requestHistoryPanel('paths', { source: source }, token);
  }

  function applyConnectionPanel(data, edge, token) {
    if (token !== detailRequestSequence || !panelResponseMatches(data)) return;
    var rows = Array.isArray(data.rows) ? data.rows : Array.isArray(data.edges) ? data.edges : [];
    if (rows.length) renderIndirect(rows);
    if (edgeDetail && data.detail) setText(edgeDetail, text(data.detail));
    if (edgeDetail && data.observations?.length && selectedEdge) {
      setText(edgeDetail, data.observations.map(function (observation) {
        return edgeDescription({ source: edge.source, destination: edge.destination, observations: [observation] }, data.range);
      }).join(' | '));
    }
  }

  function applyPathsPanel(data, fields, token) {
    if (token !== detailRequestSequence || !panelResponseMatches(data)) return;
    var rows = Array.isArray(data.rows) ? data.rows : [];
    pathPanelPage = data.page;
    var paths = rows.map(function (row) {
      var path = Object.assign({}, row, {
        source: row.source || row.from,
        destination: row.destination || row.to
      });
      if (!semanticV5) {
        if (!own(path, 'basis')) path.basis = 'estimated';
        if (!own(path, 'unit')) path.unit = 'clicks';
      }
      return path;
    });
    pathPanelRows = fields && fields.history ? pathPanelRows.concat(paths) : paths;
    renderIndirect(pathPanelRows, data.page, fields && fields.source, token);
  }

  function requestHistoryPanel(panel, fields, token, attempt) {
    if (!readOnly || typeof fetch !== 'function' || token !== detailRequestSequence) return Promise.resolve();
    var key = panel + ':' + Object.keys(fields || {}).sort().map(function (name) { return name + '=' + fields[name]; }).join('&');
    if (!attempt && detailPanelInFlight === key) return Promise.resolve();
    if (!attempt) {
      detailPanelInFlight = key;
      pendingDetail = { panel: panel, fields: fields };
    }
    var url = candidatePanelUrl(panel, fields);
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    detailAbortController = controller;
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch(url, options).then(function (response) {
      return (response && typeof response.json === 'function' ? response.json().catch(function () { return null; }) : Promise.resolve(null))
        .then(function (body) {
          if (token !== detailRequestSequence) return null;
          if (response && response.status === 503 && ['database-resuming', 'database-busy'].includes(body?.error)) {
            if ((attempt || 1) < 6) {
              setPanelMessage(panelErrorText(body.error), 'resuming');
              detailRetryTimer = setTimeout(function () {
                detailRetryTimer = null;
                requestHistoryPanel(panel, fields, token, (attempt || 1) + 1);
              }, publicationRetryDelay(response));
            } else setPanelMessage(localeCopy().historyError, 'error');
            return null;
          }
          if (response && response.status === 409) {
            setPanelMessage(localeCopy().historyChanged, 'conflict');
            return null;
          }
          // Error responses (including signed-page retries) are allowed to
          // omit the candidate version.  Validate the v6 cut only after an
          // otherwise successful evidence payload is available.
          if (readOnly && response && response.ok && !candidateVersionIsCurrent(body)) {
            setPanelMessage(localeCopy().calculationVersionError, 'conflict');
            return null;
          }
          if (!response || !response.ok || !body || !panelResponseMatches(body)) {
            setPanelMessage(localeCopy().historyError, 'error');
            return null;
          }
          detailPanelInFlight = null;
          if (panel === 'surface') applySurfacePanel(body, fields.source, token);
          else if (panel === 'paths') applyPathsPanel(body, fields, token);
          else if (panel === 'connection') applyConnectionPanel(body, fields, token);
          else if (panel === 'article') applyArticlePanel(body, fields, token);
          else if (panel === 'report') reportPanelData(body, fields.source, fields.report);
          return body;
        });
    }).catch(function () {
      if (token === detailRequestSequence) setPanelMessage(localeCopy().historyError, 'error');
      return null;
    }).finally(function () {
      if (token === detailRequestSequence && detailAbortController === controller && detailRetryTimer === null) {
        detailAbortController = null;
        detailPanelInFlight = null;
        pendingDetail = null;
      }
    });
  }

  function forecastFilterParams(query) {
    if (readOnly && query?.view === 'forecast' && !query.horizon) {
      query = Object.assign({ horizon: forecastHorizonControl?.value || '30',
        language: 'all', metric: 'reach', sort: 'total', articleBasis: forecastArticleBasisControl?.value || 'strict' }, query);
    }
    var explicit = query && typeof query === 'object';
    var horizon = explicit ? query.horizon : forecastHorizonControl && forecastHorizonControl.value || '30';
    var language = explicit ? query.language : forecastLanguageControl && forecastLanguageControl.value || 'all';
    var metric = explicit ? query.metric : forecastMetricControl && forecastMetricControl.value || 'reach';
    var sort = explicit ? query.sort : forecastSortControl && forecastSortControl.value || 'total';
    var destination = explicit ? query.destination : forecastDestinationControl && forecastDestinationControl.value;
    var surface = explicit ? query.surface : forecastSurfaceControl && forecastSurfaceControl.value;
    // A new summary must retain every surface and language even if a local
    // filter was active when the horizon or evidence basis changed.
    if (readOnly && !explicit) {
      language = 'all';
      surface = 'all';
    }
    var params = new URLSearchParams();
    params.set('horizon', horizon || '30');
    params.set('language', language || 'all');
    params.set('metric', metric || 'reach');
    params.set('sort', sort || 'total');
    if (metric === 'growth' && destination) params.set('destination', destination);
    if (surface && surface !== 'all') params.set('surface', surface);
    var articleBasis = explicit ? query.articleBasis : forecastArticleBasisControl && forecastArticleBasisControl.value;
    // Article evidence is a candidate-only what-if. Keep the selector out of
    // the editable/legacy forecast path, while making the read-only default
    // explicit for the SQL reader.
    if (readOnly) params.set('articleBasis', ['strict', 'estimated'].includes(articleBasis) ? articleBasis : 'strict');
    var view = explicit && own(query, 'view') ? query.view : (modeControl && modeControl.value === 'forecast' ? 'choices' : 'comparison');
    // Candidate SQL owns the three view contracts.  The editable/operative
    // reader remains the S3 contract and must not receive a candidate-only
    // parameter.
    if (readOnly && view) params.set('view', view);
    if (explicit && query.activityId) params.set('activityId', query.activityId);
    var expected = explicit && query.expected || (explicit && query.activityId && forecastResponse && forecastResponse.versions);
    if (expected && typeof expected === 'object' && expected.configRevision !== undefined &&
        expected.dataRevision !== undefined && expected.calculationVersion !== undefined) {
      params.set('configRevision', String(expected.configRevision));
      params.set('dataRevision', String(expected.dataRevision));
      params.set('calculationVersion', String(expected.calculationVersion));
    }
    addTalkOptions(params);
    return params;
  }

  function forecastQueryUrl(query) {
    var params = forecastFilterParams(query);
    return '/api/audience/forecast?' + params.toString();
  }

  function forecastEvidenceUrl(activityId, page, initialCursor) {
    // Evidence is an action detail read, even when the selected activity came
    // from a comparison cut.  A comparison response cannot be reused with an
    // activityId under the route contract, so switch explicitly to Forecast
    // while preserving the same horizon, scenario, and version identity.
    var detailQuery = Object.assign({}, forecastResponse && forecastResponse.query || {});
    // Older compact cuts signed their cursor before candidate views existed.
    // Preserve that cursor's filter identity; new comparison cuts have an
    // explicit view and switch to the action-detail contract below.
    if (detailQuery.view === 'comparison') detailQuery.view = 'forecast';
    else if (!detailQuery.view) detailQuery.view = null;
    delete detailQuery.activityId;
    delete detailQuery.expected;
    var url = forecastQueryUrl(detailQuery);
    var params = new URLSearchParams();
    params.set('activityId', activityId);
    var versions = candidateVersions(forecastResponse);
    Object.keys(versions).forEach(function (key) { params.set(key, String(versions[key])); });
    // Continuations are signed server cursors bound to this activity, basis,
    // range filters, and the three-version forecast cut.
    if (typeof page === 'string') params.set('evidenceCursor', page);
    else if (page === 1 && typeof initialCursor === 'string' && initialCursor) params.set('evidenceCursor', initialCursor);
    else params.set('evidencePage', String(page));
    params.set('evidenceLimit', '100');
    return url + '&' + params.toString();
  }

  function forecastEvidenceRowKey(row, kind) {
    // Within one forecast cut, only an identical row is a page retry. Keep
    // every observation and destination without maintaining a second schema.
    return kind + ':' + stableInputSerialize(row);
  }

  function mergeForecastEvidenceRows(previous, incoming, kind) {
    var result = [];
    var seen = new Set();
    (Array.isArray(previous) ? previous : []).concat(Array.isArray(incoming) ? incoming : []).forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var key = forecastEvidenceRowKey(row, kind);
      if (seen.has(key)) return;
      seen.add(key);
      result.push(row);
    });
    return result;
  }

  function cancelForecastEvidence() {
    forecastEvidenceRequestSequence += 1;
    if (forecastEvidenceAbortController && typeof forecastEvidenceAbortController.abort === 'function') {
      forecastEvidenceAbortController.abort();
    }
    forecastEvidenceAbortController = null;
    forecastEvidenceState = null;
  }

  function forecastMeasuredEvidence(evidence) {
    var measured = evidence && evidence.measured;
    return measured && typeof measured === 'object' && measured.evidence && typeof measured.evidence === 'object'
      ? measured.evidence : evidence && typeof evidence === 'object' ? evidence : {};
  }

  function forecastEvidenceStateFor(activity, evidence) {
    if (!activity) return null;
    var measuredEvidence = forecastMeasuredEvidence(evidence);
    if (forecastResponse?.query?.view !== 'comparison' &&
        !articleActivity(activity) && !measuredEvidence?.evidencePage && !evidence?.evidencePage) return null;
    var current = forecastEvidenceState;
    if (!current || current.response !== forecastResponse || current.activityId !== activity.id) {
      current = {
        response: forecastResponse,
        activityId: activity.id,
        samples: Array.isArray(measuredEvidence?.samples) ? measuredEvidence.samples.slice() : [],
        exclusions: Array.isArray(measuredEvidence?.exclusions) ? measuredEvidence.exclusions.slice() : [],
        detailEvidence: null,
        evidencePage: measuredEvidence?.evidencePage || evidence?.evidencePage || { page: 1, limit: 100, samples: {}, exclusions: {} },
        initialCursor: forecastResponse?.forecastEvidenceCursor || evidence?.evidencePage?.initialCursor || evidence?.initialCursor || evidence?.evidenceCursor || null,
        initialRequested: false,
        failedPage: null,
        retryFocus: false,
        error: null,
        conflict: false
      };
      forecastEvidenceState = current;
    }
    return current;
  }

  function requestForecastEvidence(activity, page, button) {
    if (!readOnly || !activity || !forecastResponse ||
        selectedForecastActivityId !== activity.id || typeof fetch !== 'function') return Promise.resolve();
    var state = forecastEvidenceStateFor(activity, activity.baseline?.evidence || {});
    if (!state) return Promise.resolve();
    var sequence = ++forecastEvidenceRequestSequence;
    if (forecastEvidenceAbortController && typeof forecastEvidenceAbortController.abort === 'function') {
      forecastEvidenceAbortController.abort();
    }
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    forecastEvidenceAbortController = controller;
    if (button) {
      button.disabled = true;
      button.textContent = localeCopy().evidenceLoading;
    }
    var responseRef = forecastResponse;
    state.failedPage = page;
    var url = forecastEvidenceUrl(activity.id, page, page === 1 ? state.initialCursor : null);
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch(url, options).then(function (response) {
      return (response && typeof response.json === 'function' ? response.json().catch(function () { return null; }) : Promise.resolve(null))
        .then(function (body) {
          if (sequence !== forecastEvidenceRequestSequence || responseRef !== forecastResponse ||
              selectedForecastActivityId !== activity.id) return null;
          var selected = Array.isArray(body?.activities) ? body.activities.find(function (item) { return item && item.id === activity.id; }) : null;
          var restoreEvidenceFocus = Boolean(button && document.activeElement === button);
          if (response && response.status === 409) {
            savedComparison = null;
            state.error = localeCopy().historyChanged;
            state.conflict = true;
            state.failedPage = null;
            state.retryFocus = false;
            renderForecastSelection();
            if (restoreEvidenceFocus) focusForecastEvidenceResult();
            return null;
          }
          if (readOnly && response && response.ok && !candidateVersionIsCurrent(body)) {
            state.error = localeCopy().calculationVersionError;
            state.conflict = true;
            state.failedPage = null;
            renderForecastSelection();
            if (restoreEvidenceFocus) focusForecastEvidenceResult();
            return null;
          }
          if (!response || !response.ok || !body || !selected || !sameCandidateVersions(body.versions, responseRef.versions)) {
            throw new Error('forecast evidence request failed');
          }
          if (page === 1 && responseRef.query?.view === 'comparison' && selected.forecast) {
            activity.forecast.edges = selected.forecast.edges || [];
            renderForecastGraph(responseRef);
          }
          var incomingEvidence = selected.baseline && selected.baseline.evidence && typeof selected.baseline.evidence === 'object'
            ? selected.baseline.evidence : {};
          var incomingMeasuredEvidence = forecastMeasuredEvidence(incomingEvidence);
          state.samples = mergeForecastEvidenceRows(state.samples, incomingMeasuredEvidence.samples, 'sample');
          state.exclusions = mergeForecastEvidenceRows(state.exclusions, incomingMeasuredEvidence.exclusions, 'exclusion');
          state.evidencePage = incomingMeasuredEvidence.evidencePage || incomingEvidence.evidencePage || state.evidencePage;
          state.detailEvidence = Object.assign({}, state.detailEvidence || {}, incomingMeasuredEvidence, {
            samples: state.samples,
            exclusions: state.exclusions,
            evidencePage: state.evidencePage
          });
          state.initialRequested = true;
          state.failedPage = null;
          state.retryFocus = false;
          state.error = null;
          state.conflict = false;
          renderForecastSelection();
          if (restoreEvidenceFocus) focusForecastEvidenceResult();
          return body;
        });
    }).catch(function () {
      if (sequence !== forecastEvidenceRequestSequence || responseRef !== forecastResponse || selectedForecastActivityId !== activity.id) return null;
      state.retryFocus = Boolean(button && document.activeElement === button);
      state.error = localeCopy().evidenceError;
      state.conflict = false;
      if (button) {
        button.disabled = false;
        button.textContent = localeCopy().evidenceError;
        button.setAttribute('data-state', 'error');
      }
      renderForecastSelection();
      return null;
    }).finally(function () {
      if (sequence === forecastEvidenceRequestSequence && forecastEvidenceAbortController === controller) forecastEvidenceAbortController = null;
    });
  }

  function focusForecastEvidenceResult() {
    if (!forecastSelectionContainer) return;
    var next = forecastSelectionContainer.querySelector && (forecastSelectionContainer.querySelector('[data-audience-forecast-evidence-retry]')
      || forecastSelectionContainer.querySelector('[data-audience-forecast-evidence-refresh]')
      || forecastSelectionContainer.querySelector('[data-audience-forecast-evidence-more]'));
    if (next && next.focus) {
      next.focus({ preventScroll: true });
      return;
    }
    if (forecastSelectionContainer.setAttribute) forecastSelectionContainer.setAttribute('tabindex', '-1');
    if (forecastSelectionContainer.focus) forecastSelectionContainer.focus({ preventScroll: true });
  }

  function articleBasisFor(activity, row) {
    var baseline = activity && activity.baseline;
    var evidence = baseline && baseline.evidence && typeof baseline.evidence === 'object' ? baseline.evidence : {};
    var measuredEvidence = forecastMeasuredEvidence(evidence);
    if (articleActivity(activity) && evidence.assumption && typeof evidence.assumption === 'object') return 'manual';
    if (forecastSemanticV5) {
      var candidateBasis = row && row.articleBasis || activity && activity.articleBasis ||
        measuredEvidence.articleBasis || evidence.articleBasis || forecastResponse && forecastResponse.query && forecastResponse.query.articleBasis;
      return candidateBasis === 'estimated' || candidateBasis === 'strict' ? candidateBasis : null;
    }
    var value = row && (row.articleBasis || row.basis) || activity && activity.articleBasis ||
      baseline && baseline.articleBasis || measuredEvidence.articleBasis || evidence.articleBasis || measuredEvidence.basis || evidence.basis;
    if (value === 'estimated' || value === 'strict') return value;
    var requestedBasis = forecastResponse && forecastResponse.query && forecastResponse.query.articleBasis;
    if (articleActivity(activity) && (requestedBasis === 'estimated' || requestedBasis === 'strict')) return requestedBasis;
    if (articleActivity(activity) && baseline && baseline.status === 'estimated') return 'estimated';
    if (articleActivity(activity) && baseline && baseline.status === 'complete') return 'strict';
    return null;
  }

  function articleActivity(activity) {
    return Boolean(activity && (activity.type === 'article' || String(activity.id || '').startsWith('article:')));
  }

  function articleEffectiveBasisFor(activity, row) {
    if (!articleActivity(activity)) return null;
    var baseline = activity && activity.baseline && typeof activity.baseline === 'object' ? activity.baseline : {};
    var evidence = baseline.evidence && typeof baseline.evidence === 'object' ? baseline.evidence : {};
    var measuredEvidence = forecastMeasuredEvidence(evidence);
    if (forecastSemanticV5) {
      var candidateBasis = row && row.articleBasis || measuredEvidence.basis || measuredEvidence.articleBasis ||
        evidence.basis || evidence.articleBasis || activity && activity.articleBasis ||
        forecastResponse && forecastResponse.query && forecastResponse.query.articleBasis;
      return candidateBasis === 'strict' ? 'strict' : candidateBasis === 'conditional' || candidateBasis === 'estimated' ? 'estimated' : null;
    }
    var basis = row && (row.articleBasis || row.basis) || activity && activity.articleBasis ||
      measuredEvidence.basis || measuredEvidence.articleBasis || evidence.basis || evidence.articleBasis;
    if (basis === 'strict') return 'strict';
    if (basis === 'conditional' || basis === 'estimated') return 'estimated';
    if (baseline.status === 'estimated') return 'estimated';
    if (baseline.status === 'complete') return 'strict';
    return null;
  }

  function articleEvidence(activity, row) {
    if (!articleActivity(activity)) return null;
    var baseline = activity.baseline && typeof activity.baseline === 'object' ? activity.baseline : {};
    var evidence = baseline.evidence && typeof baseline.evidence === 'object' ? baseline.evidence : {};
    var measuredEvidence = forecastMeasuredEvidence(evidence);
    var manualBaseline = Boolean(evidence.assumption && typeof evidence.assumption === 'object');
    return {
      basis: manualBaseline ? 'manual' : articleEffectiveBasisFor(activity, row),
      sum: measuredEvidence.sum ?? baseline.sum,
      mean: measuredEvidence.mean ?? baseline.mean,
      median: measuredEvidence.median ?? baseline.median,
      zeros: measuredEvidence.zeros ?? baseline.zeros,
      sampleSize: manualBaseline
        ? measuredEvidence.sampleSize ?? measuredEvidence.sampleTotal ?? baseline.sampleSize ?? evidence.sampleSize
        : baseline.sampleSize ?? measuredEvidence.sampleSize ?? measuredEvidence.sampleTotal ?? evidence.sampleSize,
      exclusions: Array.isArray(measuredEvidence.exclusions) ? measuredEvidence.exclusions : [],
      samples: Array.isArray(measuredEvidence.samples) ? measuredEvidence.samples : []
    };
  }

  function articleEvidenceText(activity, row) {
    var stats = articleEvidence(activity, row);
    if (!stats) return '';
    var parts = [];
    if (stats.sum !== undefined && stats.sum !== null) parts.push(localeCopy().articleSum + ': ' + valueText(stats.sum, 'views'));
    if (stats.mean !== undefined && stats.mean !== null) parts.push(localeCopy().articleMean + ': ' + valueText(stats.mean, 'views'));
    if (stats.median !== undefined && stats.median !== null) parts.push(localeCopy().articleMedian + ': ' + valueText(stats.median, 'views'));
    if (stats.sampleSize !== undefined && stats.sampleSize !== null) parts.push(localeCopy().sample + ': ' + text(stats.sampleSize));
    if (stats.zeros !== undefined && stats.zeros !== null) parts.push(localeCopy().articleZeros + ': ' + text(stats.zeros));
    if (stats.basis === 'estimated') parts.push(localeCopy().articleBasisEstimated);
    else if (stats.basis === 'strict') parts.push(localeCopy().articleBasisStrict);
    return parts.join(', ');
  }

  function forecastResultMap(data) {
    var map = new Map();
    if (forecastSemanticV5) {
      (data && Array.isArray(data.results) ? data.results : []).forEach(function (result) {
        if (result && typeof result === 'object' && typeof result.resultId === 'string') map.set(result.resultId, result);
      });
      return map;
    }
    return map;
  }

  function canonicalForecastResultForRef(activity, metric, resultRef, destination) {
    if (!forecastSemanticV5 || !resultRef || typeof resultRef !== 'object') return null;
    var resultId = resultRef.resultRef && resultRef.resultRef.resultId;
    var resultMap = forecastResultMap(forecastResponse);
    var canonical = typeof resultId === 'string' ? resultMap.get(resultId) : null;
    if (!canonicalForecastResultValid(canonical, activity.id, metric, resultId, destination)) return null;
    return canonical;
  }

  function canonicalForecastResultValid(result, activityId, metric, resultId, destination) {
    if (!result || typeof result !== 'object' || result.activityId !== activityId || result.metric !== metric ||
        result.resultId !== resultId || (destination !== undefined && result.destination !== destination)) return false;
    var required = ['value', 'status', 'unit', 'quantityStatus', 'coverage', 'basis', 'scenario', 'horizon',
      'language', 'effortHours', 'perHour'];
    if (!required.every(function (key) { return own(result, key); })) return false;
    var definition = result.definition;
    return Boolean(definition && typeof definition === 'object' &&
      ['metric', 'unit', 'destination', 'horizon', 'scenario'].every(function (key) { return own(definition, key); }));
  }

  function forecastResultFor(activity, metric, resultId) {
    if (!activity || typeof activity !== 'object') return null;
    if (forecastSemanticV5) {
      if (typeof resultId === 'string' && resultId) {
        var selectedResult = forecastResultMap(forecastResponse).get(resultId);
        if (canonicalForecastResultValid(selectedResult, activity.id, metric, resultId,
          metric === 'growth' ? forecastDestinationControl && forecastDestinationControl.value : undefined)) return selectedResult;
      }
      var forecast = activity.forecast && typeof activity.forecast === 'object' ? activity.forecast : {};
      var resultRef = metric === 'new-people' ? forecast.newPeople
        : metric === 'growth' ? (forecast.growth && forecastDestinationControl && forecast.growth[forecastDestinationControl.value])
          : forecast.reach;
      var destination = metric === 'growth' ? forecastDestinationControl && forecastDestinationControl.value : undefined;
      return canonicalForecastResultForRef(activity, metric, resultRef, destination);
    }
    if (!activity.forecast || typeof activity.forecast !== 'object') return null;
    if (metric === 'new-people') return activity.forecast.newPeople || null;
    if (metric === 'growth') {
      var destination = forecastDestinationControl && forecastDestinationControl.value;
      return activity.forecast.growth && destination ? activity.forecast.growth[destination] || null : null;
    }
    return activity.forecast.reach || null;
  }

  function forecastGrowthResults(activity) {
    if (!activity || !activity.forecast || typeof activity.forecast !== 'object') return [];
    var growth = activity.forecast.growth;
    if (!growth || typeof growth !== 'object') return [];
    return Object.keys(growth).sort().map(function (destination) {
      var result = forecastSemanticV5
        ? canonicalForecastResultForRef(activity, 'growth', growth[destination], destination)
        : growth[destination];
      return result ? { destination: destination, result: result } : null;
    }).filter(Boolean);
  }

  function forecastMetricValue(activity) {
    var metric = forecastMetricControl && forecastMetricControl.value || 'reach';
    return forecastResultFor(activity, metric);
  }

  function forecastMetricLabel() {
    var metric = forecastMetricControl && forecastMetricControl.value || 'reach';
    return metric === 'new-people' ? localeCopy().newPeopleOutcome : metric === 'growth' ? localeCopy().growthOutcome : localeCopy().reachOutcome;
  }

  function forecastRanking(data, options) {
    options = options || {};
    var sort = options.sort || forecastSortControl && forecastSortControl.value || 'total';
    if (forecastSemanticV5) {
      var references = data && data.rankings && Array.isArray(data.rankings[sort]) ? data.rankings[sort] : [];
      var canonicalResults = forecastResultMap(data);
      var requestedMetric = options.metric || forecastMetricControl && forecastMetricControl.value || data && data.query && data.query.metric || 'reach';
      var requestedDestination = requestedMetric === 'growth'
        ? options.destination || forecastDestinationControl && forecastDestinationControl.value || data && data.query && data.query.destination
        : undefined;
      return references.map(function (reference) {
        if (!reference || typeof reference !== 'object' || typeof reference.activityId !== 'string' ||
            typeof reference.resultId !== 'string' || !own(reference, 'rank')) {
          return { id: reference && reference.activityId, __invalid: true };
        }
        var result = canonicalResults.get(reference.resultId);
        if (!canonicalForecastResultValid(result, reference.activityId, requestedMetric, reference.resultId, requestedDestination)) {
          return { id: reference.activityId, activityId: reference.activityId, resultId: reference.resultId,
            rank: null, __invalid: true };
        }
        return Object.assign({}, result, { id: reference.activityId, activityId: reference.activityId,
          resultId: reference.resultId, rank: reference.rank });
      });
    }
    var rankings = data && data.rankings && typeof data.rankings === 'object' ? data.rankings : null;
    if (rankings && Array.isArray(rankings[sort])) return rankings[sort];
    return data && Array.isArray(data.ranking) ? data.ranking : [];
  }

  function forecastCurrentMetric() {
    return forecastMetricControl && forecastMetricControl.value || 'reach';
  }

  function forecastCurrentDestination() {
    return forecastDestinationControl && forecastDestinationControl.value || '';
  }

  function forecastVisibleActivities(data) {
    var activities = data && Array.isArray(data.activities) ? data.activities : [];
    var surface = forecastSurfaceControl && forecastSurfaceControl.value || 'all';
    var language = forecastLanguageControl && forecastLanguageControl.value || 'all';
    return activities.filter(function (activity) {
      if (!activity || typeof activity !== 'object') return false;
      if (surface !== 'all' && activity.surface !== surface) return false;
      if (language !== 'all' && activity.language !== language) return false;
      return true;
    });
  }

  function forecastHasLocalOutcome(data, metric, destination) {
    if (!forecastSemanticV5 || !data || !Array.isArray(data.results)) return false;
    return data.results.some(function (result) {
      return result && result.metric === metric && (metric !== 'growth' || result.destination === destination);
    });
  }

  function forecastCanFilterLocally(control) {
    if (!forecastResponse || !forecastSemanticV5 || !modeControl || modeControl.value !== 'comparison') return false;
    if (control === forecastHorizonControl || control === forecastArticleBasisControl) return false;
    if (control === forecastSortControl) return Boolean(forecastResponse.rankings &&
      Array.isArray(forecastResponse.rankings[forecastSortControl.value]));
    return forecastHasLocalOutcome(forecastResponse, forecastCurrentMetric(), forecastCurrentDestination());
  }

  function forecastDecisionRanking(data, activities) {
    var metric = forecastCurrentMetric();
    var destination = metric === 'growth' ? forecastCurrentDestination() : undefined;
    var ranking = forecastRanking(data, { metric: metric, destination: destination });
    var visible = new Map(activities.map(function (activity) { return [activity.id, activity]; }));
    var rows = [];
    var seen = new Set();
    ranking.forEach(function (row) {
      if (!row || row.__invalid) return;
      var activityId = row.activityId || row.id;
      if (!visible.has(activityId) || !row.resultId || seen.has(row.resultId)) return;
      seen.add(row.resultId);
      rows.push(Object.assign({}, row, { id: activityId, activityId: activityId }));
    });
    // A server may return a canonical result without putting it in a rank
    // group (for example, a partial or a second reach unit).  Keep it visible
    // with no position rather than dropping an identified outcome.
    (Array.isArray(data && data.results) ? data.results : []).forEach(function (result) {
      if (!result || result.metric !== metric || metric === 'growth' && result.destination !== destination ||
          !visible.has(result.activityId) || !result.resultId || seen.has(result.resultId)) return;
      seen.add(result.resultId);
      if (!canonicalForecastResultValid(result, result.activityId, metric, result.resultId, destination)) {
        rows.push({ id: result.activityId, activityId: result.activityId, resultId: result.resultId, rank: null, __invalid: true });
        return;
      }
      rows.push(Object.assign({}, result, { id: result.activityId, rank: null }));
    });
    // Legacy-compatible fallback for a compact response that carries the
    // selected result only on its activity.
    activities.forEach(function (activity) {
      if (rows.some(function (row) { return row.activityId === activity.id; })) return;
      var result = forecastResultFor(activity, metric);
      rows.push(result && typeof result === 'object'
        ? Object.assign({}, result, { id: activity.id, activityId: activity.id, rank: null })
        : { id: activity.id, activityId: activity.id, resultId: null, rank: null,
          definition: null, status: 'unknown', unit: null, value: null,
          effortHours: activity.effortHours, perHour: null, basis: 'unknown' });
    });
    return rows;
  }

  function forecastHours(value) {
    if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return localeCopy().unknown;
    return new Intl.NumberFormat(root.dataset?.audienceLocale || undefined, { maximumFractionDigits: 2 }).format(Number(value)) + ' h';
  }

  function forecastStatusText(value) {
    if (!value || typeof value !== 'object') return localeCopy().unknownForecast;
    if (value.status) return coverageText(value.status);
    return forecastSemanticV5 ? localeCopy().unknownForecast : coverageText('complete');
  }

  function forecastValueText(value, fallbackUnit) {
    if (!value || typeof value !== 'object') return forecastSemanticV5 ? measurementError() : valueText(null, fallbackUnit);
    if (forecastSemanticV5 && (!own(value, 'value') || !own(value, 'unit'))) return measurementError();
    return valueText(value.value, own(value, 'unit') ? value.unit : fallbackUnit);
  }

  function forecastMeasurementText(value, fallbackUnit) {
    if (!forecastSemanticV5) return forecastValueText(value, fallbackUnit);
    return formatMeasurement(value, { strict: true, fallbackUnit: fallbackUnit, arrival: true, statusField: 'quantityStatus',
      statusOptions: { statusLabel: localeCopy().reportStatus, coverageLabel: localeCopy().coverage, alwaysCoverage: true } });
  }

  function forecastProvenanceText(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      var preview = value.slice(0, 3).map(forecastProvenanceText).filter(Boolean).join(' · ');
      return preview + (value.length > 3 ? ' · +' + (value.length - 3) + ' ' + (root.dataset?.audienceLocale === 'es' ? 'muestras' : 'samples') : '');
    }
    if (!value || typeof value !== 'object') return localeCopy().unknown;
    var parts = [];
    ['kind', 'source', 'basis', 'evidence', 'path', 'observedAt', 'startDate', 'endDate', 'reason'].forEach(function (key) {
      if (value[key] === undefined || value[key] === null || value[key] === '') return;
      var label = key;
      var detail = value[key];
      if (key === 'kind') {
        detail = value[key] === 'automatic' ? (root.dataset?.audienceLocale === 'es' ? 'Automática' : 'Automatic')
          : value[key] === 'configured' ? (root.dataset?.audienceLocale === 'es' ? 'Configurada' : 'Configured')
            : value[key] === 'manual' ? localeCopy().manualAssumption : text(value[key]);
      } else if (key === 'basis') detail = basisText(value[key]);
      parts.push(label + ': ' + detail);
    });
    if (Array.isArray(value.exclusions) && value.exclusions.length) parts.push(value.exclusions.length + ' ' + localeCopy().unknownForecast.toLowerCase());
    return parts.join(' · ') || localeCopy().unknown;
  }

  function appendCohortEvidence(evidence, activity) {
    var state = forecastEvidenceStateFor(activity, evidence);
    var measured = forecastMeasuredEvidence(evidence);
    var hasSampleArray = Array.isArray(measured.samples);
    var hasExclusionArray = Array.isArray(measured.exclusions);
    if (state) measured = Object.assign({}, measured, state.detailEvidence || {}, {
      samples: state.samples,
      exclusions: state.exclusions,
      evidencePage: state.evidencePage
    });
    const appendList = (items, title, describe) => {
      if (!Array.isArray(items) || items.length === 0) return;
      const details = append(forecastSelectionContainer, makeElement('details', 'forecast-selection-meta'));
      append(details, makeElement('summary', '', title));
      const list = append(details, makeElement('ul', ''));
      items.forEach((item) => {
        if (item) append(list, makeElement('li', '', describe(item)));
      });
    };
    const cohortLanguageBasisText = (item) => {
      var unresolvedMeasurement = item && item.unresolvedMeasurement && typeof item.unresolvedMeasurement === 'object'
        ? item.unresolvedMeasurement : null;
      if (!item || (item.languageBasis === undefined && !Array.isArray(item.languageBases) &&
        (!unresolvedMeasurement || (unresolvedMeasurement.languageBasis === undefined && !Array.isArray(unresolvedMeasurement.languageBases))))) return null;
      const bases = Array.isArray(item.languageBases) ? item.languageBases.filter(Boolean).map(arrivalLanguageSourceText).join(', ') : '';
      const basis = item.languageBasis === undefined ? (bases || null) : arrivalLanguageBasisText(item.languageBasis);
      const selected = basis ? localeCopy().measurementLanguageBasis + ': ' + basis + (bases && basis !== bases ? ' (' + bases + ')' : '') : null;
      const unresolvedBases = unresolvedMeasurement && Array.isArray(unresolvedMeasurement.languageBases)
        ? unresolvedMeasurement.languageBases.filter(Boolean).map(arrivalLanguageSourceText).join(', ') : '';
      const unresolvedBasis = !unresolvedMeasurement || unresolvedMeasurement.languageBasis === undefined
        ? unresolvedBases : arrivalLanguageBasisText(unresolvedMeasurement.languageBasis);
      const unresolvedLabel = root.dataset?.audienceLocale === 'es' ? 'sin resolver' : 'unresolved';
      const unresolved = unresolvedMeasurement && (unresolvedMeasurement.languageBasis !== undefined || unresolvedBases)
        ? localeCopy().measurementLanguageBasis + ' (' + unresolvedLabel + '): ' + unresolvedBasis + (unresolvedBases && unresolvedBasis !== unresolvedBases ? ' (' + unresolvedBases + ')' : '') : null;
      return [selected, unresolved].filter(Boolean).join('; ');
    };
    const recordedSubtotalText = (measurement) => measurement && measurementOwnFields(measurement, true) &&
      Object.hasOwn(measurement, 'knownValue') && measurement.value === null
      ? ' · ' + localeCopy().recordedSubtotal + ': ' + valueText(measurement.knownValue, measurement.unit) : '';
    const describe = (item) => [item.contentId || item.publicationId || item.id,
      item.providerId || item.providerPostId,
      item.title,
      item.platform,
      item.channel,
      Array.isArray(item.newsletterPromotions) && item.newsletterPromotions.length
        ? (localeCopy().promotion + ': ' + item.newsletterPromotions.map(function (promotion) {
          return promotion && (promotion.promotionId || promotion.id || promotion.providerId);
        }).filter(Boolean).join(', ')) : null,
      item.language ? languageText(item.language) : (forecastSemanticV5 ? null : languageText(activity.language)),
      [item.startDate || item.actualStartDate || item.period?.start,
        item.endDate || item.actualEndExclusive || item.period?.endExclusive || item.period?.end].filter(Boolean).join(' – '),
      item.timeZone, cohortLanguageBasisText(item)].filter(Boolean);
    appendList(measured.samples, localeCopy().cohortSamples, (item) =>
      [...describe(item), valueText(item.value, item.unit || activity.baseline?.unit || 'views'), item.source].filter(Boolean).join(' · '));
    appendList(measured.exclusions, localeCopy().cohortExclusions, (item) => {
      var registeredValue = Object.hasOwn(item, 'knownValue') ? item.knownValue : item.value;
      var c5Quantity = forecastSemanticV5 && (Object.hasOwn(item, 'value') || Object.hasOwn(item, 'knownValue'));
      var measurementReady = measurementOwnFields(item, true);
      var ownMeasurement = c5Quantity ? formatMeasurement(item, { strict: true }) : measurementReady ? formatMeasurement(item, { strict: true }) : null;
      var unresolvedData = item.unresolvedMeasurement && typeof item.unresolvedMeasurement === 'object'
        ? item.unresolvedMeasurement : null;
      var unresolvedMeasurement = unresolvedData ? formatMeasurement(unresolvedData, { strict: true }) : null;
      var recordedSubtotal = recordedSubtotalText(item);
      var unresolvedSubtotal = recordedSubtotalText(unresolvedData);
      var unresolvedText = unresolvedMeasurement ? ' · ' + localeCopy().unassigned + ': ' + unresolvedMeasurement + unresolvedSubtotal : '';
      var registered = c5Quantity ? ownMeasurement + recordedSubtotal
        : ownMeasurement ? ownMeasurement
          : registeredValue === null || registeredValue === undefined ? localeCopy().unknown
            : item.quantityStatus === 'complete' ? valueText(registeredValue, item.unit || activity.baseline?.unit || 'views')
              : item.quantityStatus === 'unknown' ? localeCopy().unknown + ': ' + valueText(registeredValue, item.unit || activity.baseline?.unit || 'views')
                : localeCopy().partialRecorded + ': ' + valueText(registeredValue, item.unit || activity.baseline?.unit || 'views');
      registered += unresolvedText;
      var reason = ['attribution-unverified', 'path-attribution-unverified'].includes(item.reason) ? localeCopy().pathAttributionMissing
        : item.reason === 'delivery-mode-unverified' ? localeCopy().attendanceModeMissing
          : localeCopy().cohortReasons[item.reason] || forecastReasonText(item.reason);
      var exclusionDimensions = [item.destination || item.destinationId, item.evidenceKind].filter(Boolean);
      return [...describe(item), ...exclusionDimensions, registered, reason].filter(Boolean).join(', ');
    });
    appendList(measured.outboundRates, localeCopy().outboundEvidence, (item) =>
      [surfaceText(item.destination), valueText(item.numerator, 'clicks'),
        item.denominator == null ? null : valueText(item.denominator, 'views'),
        item.value == null ? localeCopy().missingRateDenominator : valueText(item.value, localeCopy().clicksPerView),
        item.status ? localeCopy().rateStatus + ': ' + rateStatusText(item.status) : null,
        item.basis ? localeCopy().basis + ': ' + basisText(item.basis) : null,
        cohortLanguageBasisText(item),
        item.provenance ? localeCopy().provenance + ': ' + forecastProvenanceText(item.provenance)
          : item.source ? localeCopy().provenance + ': ' + text(item.source) : null]
        .filter(Boolean).join(' · '));
    if (Array.isArray(measured.arrivals) && measured.arrivals.length) {
      append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', localeCopy().arrivalScope));
      appendList(measured.arrivals, localeCopy().arrivalEvidence, (item) => {
        if (!forecastSemanticV5) return [surfaceText(item.destination), valueText(item.value, 'sessions'), coverageText(item.coverage)].join(' · ');
        return forecastMeasurementText(item, 'sessions');
      });
    }
    if (state && state.error) {
      var evidenceError = append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', state.error));
      evidenceError.setAttribute('data-state', state.conflict ? 'conflict' : 'error');
      if (state.conflict) {
        var refreshEvidence = append(forecastSelectionContainer, makeElement('button', 'forecast-evidence-more', localeCopy().historyReload));
        refreshEvidence.setAttribute('type', 'button');
        refreshEvidence.setAttribute('data-audience-forecast-evidence-refresh', '');
        refreshEvidence.addEventListener('click', loadForecast);
      } else if (state.failedPage !== null && state.failedPage !== undefined) {
        var retryEvidence = append(forecastSelectionContainer, makeElement('button', 'forecast-evidence-more', localeCopy().evidenceRetry));
        retryEvidence.setAttribute('type', 'button');
        retryEvidence.setAttribute('data-audience-forecast-evidence-retry', '');
        retryEvidence.addEventListener('click', function () {
          requestForecastEvidence(activity, state.failedPage, retryEvidence);
        });
        if (state.retryFocus && retryEvidence.focus) {
          retryEvidence.focus({ preventScroll: true });
          state.retryFocus = false;
        }
      }
    }
    var pages = measured.evidencePage;
    var nextSamplePage = pages && pages.samples && (pages.samples.nextCursor || pages.samples.nextPage);
    var nextExclusionPage = pages && pages.exclusions && (pages.exclusions.nextCursor || pages.exclusions.nextPage);
    var nextPages = [nextSamplePage, nextExclusionPage].filter(Boolean);
    var nextPage = nextPages[0];
    if (nextPage && state && !state.error) {
      var more = append(forecastSelectionContainer, makeElement('button', 'forecast-evidence-more', localeCopy().loadMoreEvidence));
      more.setAttribute('type', 'button');
      more.setAttribute('data-audience-forecast-evidence-more', '');
      more.setAttribute('data-evidence-page', String(nextPage));
      more.addEventListener('click', function () {
        requestForecastEvidence(activity, nextPage, more);
      });
    }
    var sampleTotal = pages && pages.samples && Number(pages.samples.total);
    var exclusionTotal = pages && pages.exclusions && Number(pages.exclusions.total);
    var samplesLoaded = hasSampleArray && (measured.samples.length > 0 || sampleTotal === 0);
    var exclusionsLoaded = hasExclusionArray && (measured.exclusions.length > 0 || exclusionTotal === 0);
    var needsInitialPage = state && !state.initialRequested && !state.error &&
      !samplesLoaded && !exclusionsLoaded && (sampleTotal > 0 || exclusionTotal > 0 || nextPage === 1 || state.initialCursor);
    if (needsInitialPage) {
      state.initialRequested = true;
      append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', localeCopy().evidenceLoading));
      requestForecastEvidence(activity, 1, null);
    }
  }

  function setForecastStatus(message, kind) {
    if (!forecastStatus) return;
    setText(forecastStatus, message);
    if (kind) forecastStatus.setAttribute('data-state', kind);
  }

  function syncForecastSurfaceOptions(data) {
    if (!forecastSurfaceControl || !forecastSurfaceControl.replaceChildren) return;
    var current = forecastSurfaceControl.value || 'all';
    var ids = readOnly && Array.isArray(data?.surfaces) ? data.surfaces.filter(forecastSurfaceToken) : [];
    var activities = data && Array.isArray(data.activities) ? data.activities : [];
    activities.forEach(function (activity) {
      if (activity && activity.surface && !ids.includes(activity.surface)) ids.push(activity.surface);
      var activityEdges = activity && activity.forecast && Array.isArray(activity.forecast.edges) ? activity.forecast.edges : [];
      activityEdges.forEach(function (edge) {
        [edge && (edge.source || edge.from), edge && (edge.destination || edge.to)].forEach(function (id) {
          if (id && !ids.includes(id)) ids.push(id);
        });
      });
      var growth = activity && activity.forecast && activity.forecast.growth && typeof activity.forecast.growth === 'object'
        ? activity.forecast.growth : {};
      Object.keys(growth).forEach(function (id) {
        if (id && !ids.includes(id)) ids.push(id);
      });
    });
    if (graphResponse().graph && Array.isArray(graphResponse().graph.nodes)) {
      graphResponse().graph.nodes.forEach(function (node) {
        if (node && node.id && !ids.includes(node.id)) ids.push(node.id);
      });
    }
    if (current && current !== 'all' && !ids.includes(current)) ids.push(current);
    ids.sort();
    forecastSurfaceControl.replaceChildren();
    var allOption = makeElement('option', '', localeCopy().allSurfaces);
    allOption.setAttribute('value', 'all');
    append(forecastSurfaceControl, allOption);
    ids.forEach(function (id) {
      var option = makeElement('option', '', surfaceText(id));
      option.setAttribute('value', id);
      append(forecastSurfaceControl, option);
    });
    forecastSurfaceControl.value = ids.includes(current) ? current : 'all';
    if (forecastDestinationControl) {
      var currentDestination = forecastDestinationControl.value;
      var destinationIds = new Set(['robot-runner', 'donde-aprendo-aws', 'simple-aws']);
      activities.forEach(function (activity) {
        var growth = activity && activity.forecast && activity.forecast.growth && typeof activity.forecast.growth === 'object'
          ? activity.forecast.growth : {};
        Object.keys(growth).forEach(function (id) { if (id) destinationIds.add(id); });
      });
      (Array.isArray(data && data.results) ? data.results : []).forEach(function (result) {
        if (result && result.metric === 'growth' && result.destination) destinationIds.add(result.destination);
      });
      if (currentDestination) destinationIds.add(currentDestination);
      var destinationValues = Array.from(destinationIds).filter(function (id) { return id && id !== 'all'; });
      var selectedDestination = currentDestination;
      forecastDestinationControl.replaceChildren();
      destinationValues.sort().forEach(function (id) {
        var option = makeElement('option', '', ({ 'robot-runner': 'Robot Runner', 'donde-aprendo-aws': 'Dónde Aprendo AWS', 'simple-aws': 'Simple AWS' })[id] || surfaceText(id));
        option.setAttribute('value', id);
        append(forecastDestinationControl, option);
      });
      forecastDestinationControl.value = destinationValues.includes(selectedDestination)
        ? selectedDestination : destinationValues[0] || '';
    }
  }

  function forecastActivityById(id) {
    var activities = forecastResponse && Array.isArray(forecastResponse.activities) ? forecastResponse.activities : [];
    return activities.find(function (activity) { return activity && activity.id === id; }) || null;
  }

  function selectForecastActivity(activity, resultId) {
    if (!activity) return;
    if (selectedForecastActivityId !== activity.id) cancelForecastEvidence();
    selectedForecastActivityId = activity.id;
    selectedForecastResultId = resultId || null;
    renderForecast(forecastResponse || {}, activity.id, selectedForecastResultId);
    if (readOnly && modeControl && modeControl.value === 'forecast' && forecastSemanticV5 &&
        !forecastResultFor(activity, forecastCurrentMetric(), selectedForecastResultId)) {
      requestForecastDetail(activity);
    }
  }

  function renderForecastSelection() {
    if (!forecastSelectionContainer) return;
    if (forecastSelectionContainer.replaceChildren) forecastSelectionContainer.replaceChildren();
    var activity = forecastActivityById(selectedForecastActivityId);
    syncTalkOptions(activity);
    if (activity && !activity.forecast && forecastSemanticV5 && modeControl?.value === 'forecast') {
      append(forecastSelectionContainer, makeElement('p', 'muted', forecastActivityLabel(activity)));
      return;
    }
    if (!activity) {
      append(forecastSelectionContainer, makeElement('p', 'muted', localeCopy().noSelection));
      return;
    }
    var horizon = forecastHorizonControl && forecastHorizonControl.value === '365' ? localeCopy().first365 : localeCopy().first30;
    var selectedValue = forecastResultFor(activity, forecastCurrentMetric(), selectedForecastResultId);
    var value = selectedValue || forecastMetricValue(activity);
    var activityRankings = forecastRanking(forecastResponse).filter(row => row && !row.__invalid && row.id === activity.id);
    var ranking = selectedForecastResultId && activityRankings.find(function (row) {
      return row.resultId === selectedForecastResultId;
    }) || (forecastSemanticV5 ? value : activityRankings[0]);
    var parts = [localeCopy().selectedActivity + ': ' + forecastActivityLabel(activity), horizon, outcomeLabel(value) + ': ' + forecastValueText(value, null)];
    if (ranking) parts.push(localeCopy().hours + ': ' + forecastHours(ranking.effortHours !== undefined ? ranking.effortHours : activity.effortHours));
    append(forecastSelectionContainer, makeElement('p', 'forecast-selection-heading', parts.join(' · ')));
    var baseline = activity.baseline;
    if (baseline) {
      var evidence = baseline.evidence && typeof baseline.evidence === 'object' ? baseline.evidence : {};
      var measuredEvidence = forecastMeasuredEvidence(evidence);
      var articleStats = articleEvidence(activity, ranking);
      var sampleCount = articleStats?.sampleSize ?? baseline.sampleSize ?? (Array.isArray(measuredEvidence.samples) ? measuredEvidence.samples.length : null);
      var exclusionCount = measuredEvidence.exclusionCount ?? (Array.isArray(articleStats?.exclusions) ? articleStats.exclusions.length : 0);
      var selectedBasis = articleBasisFor(activity, ranking);
      var effectiveBasis = articleEffectiveBasisFor(activity, ranking);
      var sourceBadge = selectedBasis === 'manual' ? localeCopy().manualAssumption
        : effectiveBasis === 'estimated' ? localeCopy().articleBasisEstimated
          : effectiveBasis === 'strict' ? localeCopy().articleBasisStrict
            : baseline.status === 'estimated' ? localeCopy().manualAssumption
            : baseline.value == null ? localeCopy().unknown
              : (root.dataset?.audienceLocale === 'es' ? 'Dato medido' : 'Measured data');
      var baselineLabel = activity.type === 'tool-improvement'
        ? (root.dataset?.audienceLocale === 'es' ? 'Referencia actual' : 'Current reference')
        : (root.dataset?.audienceLocale === 'es' ? 'Base del pronóstico' : 'Forecast baseline');
      var baselineParts = [baselineLabel + ': ' + (forecastSemanticV5 ? forecastValueText(baseline, null) : valueText(baseline.value, baseline.unit || 'views'))];
      if (selectedBasis !== 'manual') baselineParts.push(localeCopy().sample + ': ' + text(sampleCount, localeCopy().unknown));
      baselineParts.push(localeCopy().basis + ': ' + sourceBadge, forecastStatusText(baseline));
      if (evidence.formatApproximation) baselineParts.push(root.dataset?.audienceLocale === 'es'
        ? 'Promedio del formato; clasificación no verificada'
        : 'Format average; classification unverified');
      if (exclusionCount) baselineParts.push(exclusionCount + ' ' + (root.dataset?.audienceLocale === 'es' ? 'exclusiones' : 'exclusions'));
      var baselineMeta = baselineParts.join(', ');
      append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', baselineMeta));
      if (readOnly) appendCohortEvidence(evidence, activity);
      else if (Array.isArray(evidence.exclusions) && evidence.exclusions.length) {
        var exclusionLabels = evidence.exclusions.slice(0, 4).map(function (item) { return item && (item.reason || item.contentId); }).filter(Boolean);
        if (exclusionLabels.length) append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', exclusionLabels.join(' · ')));
      }
      if (evidence.measured && typeof evidence.measured === 'object') {
        var measured = evidence.measured;
        var measuredText = (root.dataset?.audienceLocale === 'es' ? 'Referencia medida' : 'Measured reference') + ': '
          + (forecastSemanticV5 ? forecastValueText(measured, null) : valueText(measured.value, measured.unit || baseline.unit || 'views')) + ' · ' + forecastStatusText(measured);
        if (measured.sampleSize !== undefined) measuredText += ' · ' + localeCopy().sample + ': ' + text(measured.sampleSize);
        append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', measuredText));
      }
      var articleStatsText = articleEvidenceText(activity, ranking);
      if (articleStatsText) append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta',
        localeCopy().articleStats + ': ' + articleStatsText));
      if (articleActivity(activity)) append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta',
        localeCopy().articleLanguageIndependence));
    }
    var forecastValues = activity.forecast || {};
    var people = forecastResultFor(activity, 'new-people') || (forecastSemanticV5 ? null : forecastValues.newPeople);
    if (people && forecastSemanticV5) {
      const reached = forecastResponse.results?.find(row => row.activityId === activity.id &&
        row.definition?.subject === 'people-reach');
      if (reached && canonicalForecastResultValid(reached, activity.id, 'reach', reached.resultId)) {
        people = Object.assign({}, people, { reached });
      }
    }
    if (people) {
      var peopleParts = [localeCopy().newPeopleOutcome + ': ' + forecastValueText(people, 'people')];
      if (people.reached) peopleParts.push((root.dataset?.audienceLocale === 'es' ? 'Personas alcanzadas' : 'People reached') + ': ' + forecastValueText(people.reached, 'people'));
      if (people.fraction !== undefined) peopleParts.push((root.dataset?.audienceLocale === 'es' ? 'Fracción nueva' : 'New fraction') + ': ' + rateText(people.fraction));
      var contributionRows = people.reached && Array.isArray(people.reached.contributions) ? people.reached.contributions : people.contributions;
      if (Array.isArray(contributionRows) && contributionRows.length) peopleParts.push((root.dataset?.audienceLocale === 'es' ? 'Aportes' : 'Contributions') + ': ' + contributionRows.map(function (item) {
        var label = item.order !== undefined ? '#' + item.order + ' ' : '';
        label += item.source ? surfaceText(item.source) + ' ' : '';
        return label + (forecastSemanticV5 ? valueText(item.value, 'people') : valueText(item.value, item.unit || 'people'));
      }).join(', '));
      var overlapRows = people.reached && Array.isArray(people.reached.overlaps) ? people.reached.overlaps : people.overlap;
      if (Array.isArray(overlapRows) && overlapRows.length) peopleParts.push((root.dataset?.audienceLocale === 'es' ? 'Solapamiento' : 'Overlap') + ': ' + overlapRows.map(function (item) {
        var label = item.order !== undefined ? '#' + item.order + ' ' : '';
        label += item.source && item.destination ? surfaceText(item.source) + ' ↔ ' + surfaceText(item.destination) + ' ' : '';
        return label + (forecastSemanticV5 ? valueText(item.value, 'people') : valueText(item.value, item.unit || 'people'));
      }).join(', '));
      if (people.reached && people.reached.context) {
        var context = people.reached.context;
        peopleParts.push(localeCopy().orderedContext + ': ' + text(context.status, localeCopy().unknown)
          + (context.reason ? ' · ' + localeCopy().missingReason + ': ' + forecastReasonText(context.reason) : ''));
      }
      append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', peopleParts.join(' · ')));
      if (forecastLanguageControl && forecastLanguageControl.value === 'all' && people.status && people.status !== 'complete') append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', localeCopy().combinedGuidance));
    }
    var growthEntries = forecastGrowthResults(activity);
    if (growthEntries.length) {
      append(forecastSelectionContainer, makeElement('p', 'forecast-selection-meta', localeCopy().growthOutcome + ': ' + growthEntries.map(function (entry) {
        var destination = entry.destination;
        var growthValue = entry.result || {};
        var growthDetail = surfaceText(destination) + ' ' + (forecastSemanticV5 ? forecastValueText(growthValue, 'signups') : valueText(growthValue.value, growthValue.unit || 'signups')) + ' · ' + forecastStatusText(growthValue);
        if (growthValue.eligiblePeople !== undefined) growthDetail += ' · ' + (root.dataset?.audienceLocale === 'es' ? 'elegibles' : 'eligible') + ': ' + valueText(growthValue.eligiblePeople, 'people');
        if (growthValue.conversionRate !== undefined) growthDetail += ' · ' + (root.dataset?.audienceLocale === 'es' ? 'conversión' : 'conversion') + ': ' + rateText(growthValue.conversionRate);
        return growthDetail;
      }).join(' · ')));
    }
    if (inputEditor && !readOnly && !historyOnly) {
      var editForecast = makeElement('button', 'forecast-edit-button', localeCopy().editForecast);
      editForecast.setAttribute('type', 'button');
      editForecast.setAttribute('data-audience-forecast-edit', '');
      editForecast.addEventListener('click', function () {
        if (inputEditor.scrollIntoView) inputEditor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (inputEditor.focus) { inputEditor.setAttribute('tabindex', '-1'); inputEditor.focus(); }
      });
      append(forecastSelectionContainer, editForecast);
    }
    var edges = activity.forecast && Array.isArray(activity.forecast.edges) ? activity.forecast.edges : [];
    if (edges.length) {
      append(forecastSelectionContainer, makeElement('h4', 'audience-subheading', localeCopy().branches));
      var list = append(forecastSelectionContainer, makeElement('ul', 'forecast-branch-list'));
      edges.forEach(function (edge) {
        var edgeValueUnit = edge.unit || edge.outputUnit;
        var edgeUnits = edge.inputUnit && edge.outputUnit ? ' (' + (localeCopy().units[edge.inputUnit] || edge.inputUnit) + ' → ' + (localeCopy().units[edge.outputUnit] || edge.outputUnit) + ')' : '';
        var detail = edgeDescription({ ...edge, unit: edgeValueUnit }, { start: 'day 0', end: (forecastHorizonControl && forecastHorizonControl.value === '365') ? 'day 364' : 'day 29' });
        if (edgeUnits && detail.indexOf(edgeUnits) < 0) detail += edgeUnits;
        append(list, makeElement('li', 'forecast-branch', detail));
      });
    }
    if (activity.provenance || activity.sources || baseline && (baseline.sources || baseline.provenance || baseline.evidence)) {
      var provenance = activity.provenance || activity.sources || baseline.sources || baseline.provenance || baseline.evidence && baseline.evidence.samples;
      append(forecastSelectionContainer, makeElement('p', 'forecast-provenance', localeCopy().provenance + ': ' + forecastProvenanceText(provenance)));
    }
  }

  const talkOptions = document.querySelector('[data-talk-options]');
  let talkScenario = null;

  function addTalkOptions(params) {
    if (!readOnly || !talkScenario) return;
    for (const [name, value] of Object.entries(talkScenario)) params.set(name, value);
  }

  function syncTalkOptions(activity) {
    if (!talkOptions) return;
    talkOptions.hidden = !readOnly || !Array.isArray(activity?.comparableDeliveries);
    if (talkOptions.hidden) return;
    const fields = talkOptions.elements;
    const saved = talkScenario?.talkActionId === activity.id ? talkScenario : {};
    fields.talkCount.value = saved.talkCount || '1';
    fields.deliveryMinutes.value = saved.deliveryMinutes ?? '';
    const online = activity.mode === 'online';
    fields.travelMinutes.disabled = online;
    fields.travelMinutes.value = online ? '0' : saved.travelMinutes ?? '';
    const selected = saved.sampleIds ? JSON.parse(saved.sampleIds) : null;
    const samples = talkOptions.querySelector('[data-talk-samples]');
    samples.replaceChildren();
    for (const delivery of activity.comparableDeliveries) {
      const label = append(samples, makeElement('label', 'talk-sample'));
      const box = append(label, makeElement('input'));
      box.type = 'checkbox';
      box.name = 'sample';
      box.value = delivery.id;
      box.checked = !selected || selected.includes(delivery.id);
      const mode = delivery.mode === 'online' ? 'Online' : root.dataset.audienceLocale === 'es' ? 'Presencial' : 'In person';
      append(label, makeElement('span', '', [delivery.title, delivery.date, languageText(delivery.language), mode].filter(Boolean).join(' / ')));
    }
  }

  if (talkOptions && readOnly) {
    talkOptions.addEventListener('submit', function (event) {
      event.preventDefault();
      const fields = talkOptions.elements;
      const boxes = Array.from(talkOptions.querySelectorAll('[name="sample"]'));
      const ids = boxes.filter(box => box.checked).map(box => box.value);
      if (boxes.length && !ids.length) {
        boxes[0].setCustomValidity(root.dataset.audienceLocale === 'es' ? 'Elige al menos una entrega.' : 'Select at least one delivery.');
        boxes[0].reportValidity();
        boxes[0].setCustomValidity('');
        return;
      }
      talkScenario = { talkActionId: selectedForecastActivityId, talkCount: fields.talkCount.value };
      if (ids.length < boxes.length) talkScenario.sampleIds = JSON.stringify(ids);
      for (const name of ['deliveryMinutes', 'travelMinutes']) {
        if (fields[name].value !== '') talkScenario[name] = fields[name].value;
      }
      if (modeControl.value === 'forecast') requestForecastDetail(forecastActivityById(selectedForecastActivityId));
      else loadForecast();
    });
  }

  function outcomeLabel(result) {
    const es = root.dataset.audienceLocale === 'es';
    const labels = {
      'exposure-people': es ? 'Audiencia de origen' : 'Source audience',
      'people-reach': es ? 'Personas distintas entre sitios' : 'Distinct people across sites',
      'attendance-fixed-total': es ? 'Asistencia de las entregas seleccionadas' : 'Attendance of selected deliveries',
      'attendance-planned-total': es ? 'Asistencia prevista total' : 'Total planned attendance',
      'attendance-per-comparable-session': es ? 'Asistencia media por entrega' : 'Mean attendance per delivery',
      'attendance': es ? 'Asistencia' : 'Attendance'
    };
    return labels[result?.definition?.subject] || forecastMetricLabel();
  }

  function renderDecisionBars(activities, ranking, focusActivityId) {
    const es = root.dataset.audienceLocale === 'es';
    const hourly = forecastSortControl.value === 'per-hour';
    const labels = localeCopy();
    const choices = new Map(activities.map(activity => [activity.id, activity]));
    const groups = new Map();
    for (const result of ranking) {
      const activity = choices.get(result.activityId || result.id);
      if (!activity) continue;
      const key = stableInputSerialize(result.definition || [result.metric, result.unit, result.destination]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ activity, result });
    }
    if (!groups.size) append(forecastRowsContainer, makeElement('p', 'audience-empty', labels.noForecastRows));
    let focusTarget;
    const blocks = Array.from(groups.values());
    const hasRanks = rows => rows.some(({ result }) => Number.isInteger(result.rank));
    for (const rows of blocks.sort((left, right) => Number(hasRanks(right)) - Number(hasRanks(left)))) {
      rows.sort((a, b) => (a.result.rank ?? Infinity) - (b.result.rank ?? Infinity));
      const group = append(forecastRowsContainer, makeElement('section', 'decision-group'));
      const first = rows[0].result;
      const unit = labels.units[first.unit] || first.unit || labels.unknown;
      const scale = hourly ? unit + '/h' : unit;
      const heading = [outcomeLabel(first), first.destination && surfaceText(first.destination), scale].filter(Boolean);
      append(group, makeElement('h3', 'decision-title', heading.join(' / ')));
      const ranked = rows.filter(({ result }) => Number.isInteger(result.rank));
      const amount = result => hourly ? result.perHour : result.value;
      const max = Math.max(0, ...ranked.map(({ result }) => amount(result)));
      let position = 0;
      if (ranked.length < 2) {
        append(group, makeElement('p', 'decision-note', es
          ? 'Se necesitan al menos dos resultados comparables para elegir.'
          : 'At least two comparable results are needed to choose.'));
      }
      const pending = rows.length - ranked.length;
      let unranked;
      if (pending > 5) {
        unranked = makeElement('details', 'decision-unranked');
        unranked.open = rows.some(({ activity, result }) => !Number.isInteger(result.rank) &&
          activity.id === selectedForecastActivityId && (!selectedForecastResultId || result.resultId === selectedForecastResultId));
        append(unranked, makeElement('summary', '', pending + (es ? ' sin posición. Ver qué falta' : ' unranked. Show missing inputs')));
      }
      for (const { activity, result } of rows) {
        const rankedHere = Number.isInteger(result.rank);
        const item = append(!rankedHere && unranked ? unranked : group, makeElement('article', 'forecast-row decision-row'));
        item.setAttribute('data-audience-forecast-row', '');
        item.dataset.forecastRow = '';
        item.setAttribute('data-activity-id', activity.id);
        item.setAttribute('data-result-id', result.resultId);
        if (rankedHere) item.setAttribute('data-rank', String(++position));
        const button = append(item, makeElement('button', 'forecast-row-button decision-button'));
        button.setAttribute('type', 'button');
        button.setAttribute('data-activity-id', activity.id);
        if (result.definition?.subject) button.setAttribute('aria-description', outcomeLabel(result));
        const selected = activity.id === selectedForecastActivityId && (!selectedForecastResultId || result.resultId === selectedForecastResultId);
        if (selected) {
          item.setAttribute('data-selected', 'true');
          button.setAttribute('aria-current', 'true');
        }
        button.addEventListener('click', () => selectForecastActivity(activity, result.resultId));
        if (activity.id === focusActivityId && (!focusTarget || selected)) focusTarget = button;
        const title = (rankedHere ? '#' + position + ' ' : '') + forecastActivityLabel(activity);
        append(button, makeElement('span', 'decision-name', title));
        append(button, makeElement('span', 'forecast-row-meta', surfaceText(activity.surface) + ' / ' + languageText(activity.language)));
        if (rankedHere) {
          const track = append(button, makeElement('span', 'decision-track'));
          track.setAttribute('aria-hidden', 'true');
          const bar = append(track, makeElement('span', 'decision-bar'));
          bar.setAttribute('style', 'width:' + (max > 0 ? 100 * amount(result) / max : 0) + '%');
        }
        if (result.__invalid) {
          append(button, makeElement('span', 'forecast-row-status', labels.measurementIncomplete));
          continue;
        }
        const total = valueText(result.value, result.unit);
        const rate = Number.isFinite(result.perHour) ? valueText(result.perHour, result.unit) + '/h' : labels.unknown;
        const stats = [labels.total + ': ' + total, labels.hours + ': ' + forecastHours(result.effortHours), labels.perHour + ': ' + rate];
        append(button, makeElement('span', 'forecast-row-stats', stats.join(' / ')));
        const notes = [forecastStatusText(result)];
        const basis = basisText(result.basis);
        if (basis && result.basis !== 'unknown' && basis !== notes[0]) notes.push(basis);
        const rowBasis = articleBasisFor(activity, result);
        if (rowBasis) item.setAttribute('data-article-basis', rowBasis);
        const articleStats = articleEvidenceText(activity, result);
        if (articleStats && result.metric === 'reach' && result.unit !== 'people') notes.push(articleStats);
        const evidence = activity.baseline?.evidence;
        if (evidence?.formatApproximation && activity.baseline.sampleSize && result.metric === 'reach' && result.unit === 'views') {
          notes.push(es ? 'Referencia del formato' : 'Format average');
        }
        if (hourly && !(result.effortHours > 0)) {
          notes.push(es ? 'Se necesitan horas mayores que cero' : 'Positive effort is required');
        }
        if (result.reason) notes.push(forecastReasonText(result.reason));
        else if (!Number.isFinite(result.value)) {
          if (result.metric === 'growth') notes.push(es ? 'Faltan personas elegibles o conversión' : 'Missing eligible audience or conversion');
          else if (result.metric === 'new-people') notes.push(es ? 'Falta alcance o proporción nueva' : 'Missing audience or new fraction');
          else if (result.unit === 'people') notes.push(es ? 'Falta una audiencia sin duplicados' : 'Missing deduplicated audience');
          else notes.push(es ? 'Sin muestra comparable ni supuesto' : 'No comparable sample or assumption');
        }
        append(button, makeElement('span', 'forecast-row-status', notes.filter(Boolean).join(' / ')));
      }
      if (unranked) append(group, unranked);
    }
    if (focusTarget) focusTarget.focus({ preventScroll: true });
  }

  function renderForecast(data, focusActivityId, focusResultId) {
    if (!forecastRowsContainer) return;
    if (forecastResponse !== data) forecastEvidenceState = null;
    forecastResponse = data || {};
    syncForecastSurfaceOptions(forecastResponse);
    if (forecastRowsContainer.replaceChildren) forecastRowsContainer.replaceChildren();
    var visibleActivities = forecastVisibleActivities(forecastResponse);
    if (selectedForecastActivityId && !visibleActivities.some(activity => activity.id === selectedForecastActivityId)) {
      cancelForecastEvidence();
      selectedForecastActivityId = null;
      selectedNodeId = null;
    }
    if (!selectedForecastActivityId) selectedForecastResultId = null;
    else if (focusResultId) selectedForecastResultId = focusResultId;
    var ranking = forecastRanking(forecastResponse);

    const view = data?.query?.view || data?.view;
    const choosing = forecastSemanticV5 && modeControl?.value === 'forecast' && (view === 'choices' || view === 'forecast');
    forecastRowsContainer.classList?.toggle?.('action-choices', choosing);
    if (choosing) {
      if (!visibleActivities.length) append(forecastRowsContainer, makeElement('p', 'audience-empty', localeCopy().noForecastRows));
      for (const activity of visibleActivities) {
        const item = append(forecastRowsContainer, makeElement('article', 'forecast-row'));
        item.setAttribute('data-audience-forecast-row', '');
        item.setAttribute('data-activity-id', activity.id);
        item.dataset.forecastRow = '';
        item.dataset.activityId = activity.id;
        const button = append(item, makeElement('button', 'forecast-row-button', forecastActivityLabel(activity)));
        button.setAttribute('type', 'button');
        button.addEventListener('click', () => selectForecastActivity(activity));
        append(item, makeElement('p', 'forecast-row-meta', surfaceText(activity.surface) + ' / ' + languageText(activity.language)));
        const outcome = forecastMetricValue(activity);
        if (outcome && activity.forecast) {
          append(item, makeElement('p', 'forecast-row-stats', forecastValueText(outcome, null)));
        }
        if (activity.id === selectedForecastActivityId) {
          item.setAttribute('data-selected', 'true');
          button.setAttribute('aria-current', 'true');
          if (focusActivityId === activity.id) button.focus({ preventScroll: true });
        }
      }
      renderForecastSelection();
      renderForecastGraph(forecastResponse);
      return;
    }

    if (modeControl?.value === 'comparison' && forecastSemanticV5) {
      var decisionRanking = forecastDecisionRanking(forecastResponse, visibleActivities);
      if (!visibleActivities.length) append(forecastRowsContainer, makeElement('p', 'audience-empty', localeCopy().noForecastRows));
      else renderDecisionBars(visibleActivities, decisionRanking, focusActivityId || selectedForecastActivityId);
      renderForecastSelection();
      renderForecastGraph(forecastResponse);
      return;
    }

    var rankingById = new Map(ranking.map(function (row) { return [row.id, row]; }));
    var ordered = visibleActivities.sort(function (left, right) {
      var leftRank = rankingById.get(left.id) && rankingById.get(left.id).rank;
      var rightRank = rankingById.get(right.id) && rankingById.get(right.id).rank;
      var leftKey = Number.isFinite(leftRank) ? leftRank : Number.POSITIVE_INFINITY;
      var rightKey = Number.isFinite(rightRank) ? rightRank : Number.POSITIVE_INFINITY;
      return leftKey - rightKey;
    });
    if (!ordered.length) append(forecastRowsContainer, makeElement('p', 'audience-empty', localeCopy().noForecastRows));
    var focusTarget = null;
    ordered.forEach(function (activity) {
      var item = makeElement('article', 'forecast-row');
      item.dataset.forecastRow = '';
      item.dataset.activityId = text(activity.id);
      item.setAttribute('data-audience-forecast-row', '');
      item.setAttribute('data-activity-id', text(activity.id));
      var row = rankingById.get(activity.id) || {};
      var value = forecastMetricValue(activity) || {};
      var numericValue = row.value !== undefined ? row.value : value.value;
      var unit = value.unit || row.unit || (forecastSemanticV5 ? null : (forecastMetricControl && forecastMetricControl.value === 'growth' ? 'accounts' : forecastMetricControl && forecastMetricControl.value === 'new-people' ? 'people' : 'views'));
      var rowArticleBasis = articleBasisFor(activity, row);
      var rowValueSource = own(value, 'value') ? value : own(row, 'value') ? row : value;
      var rowValueText = forecastSemanticV5 ? forecastValueText(rowValueSource, null) : valueText(numericValue, unit);
      var selected = selectedForecastActivityId === activity.id;
      if (selected) {
        item.setAttribute('data-selected', 'true');
        item.setAttribute('aria-current', 'true');
      }
      if (row.rank !== null && row.rank !== undefined && Number.isFinite(Number(row.rank))) item.setAttribute('data-rank', String(row.rank));
      if (rowArticleBasis) item.setAttribute('data-article-basis', rowArticleBasis);
      var activityLabel = forecastActivityLabel(activity);
      var button = makeElement('button', 'forecast-row-button', activityLabel);
      button.setAttribute('type', 'button');
      button.dataset.activityId = text(activity.id);
      button.setAttribute('data-activity-id', text(activity.id));
      button.setAttribute('aria-label', localeCopy().selectedActivity + ': ' + activityLabel);
      if (selected) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', function () { selectForecastActivity(activity, row.resultId); });
      if (activity.id === focusActivityId) focusTarget = button;
      append(item, button);
      var meta = [surfaceText(activity.surface), languageText(activity.language), forecastMetricLabel() + ': ' + rowValueText];
      append(item, makeElement('p', 'forecast-row-meta', meta.join(' · ')));
      var effort = row.effortHours !== undefined ? row.effortHours : activity.effortHours;
      var perHour = row.perHour !== undefined ? row.perHour : value.perHour;
      var perHourUnit = row.perHourUnit || value.perHourUnit || unit;
      var perHourText = forecastSemanticV5
        ? (perHour === null || perHour === undefined ? localeCopy().unknown : valueText(perHour, perHourUnit))
        : valueText(perHour, perHourUnit);
      append(item, makeElement('p', 'forecast-row-stats', localeCopy().total + ': ' + rowValueText
        + ' · ' + localeCopy().hours + ': ' + forecastHours(effort) + ' · ' + localeCopy().perHour + ': ' + perHourText + '/h'));
      append(item, makeElement('p', 'forecast-row-status', forecastStatusText({ status: row.status || value.status })
        + (row.rank !== null && row.rank !== undefined ? ' · #' + row.rank : '')));
      var articleStats = articleEvidenceText(activity, row);
      if (articleStats) append(item, makeElement('p', 'forecast-row-evidence', articleStats));
      append(forecastRowsContainer, item);
    });
    renderForecastSelection();
    renderForecastGraph(forecastResponse);
    if (focusTarget && focusTarget.focus) focusTarget.focus({ preventScroll: true });
  }

  function forecastGraphActivity(data) {
    var activities = data && Array.isArray(data.activities) ? data.activities : [];
    if (!activities.length) return null;
    if (selectedForecastActivityId) return activities.find(function (activity) { return activity.id === selectedForecastActivityId; }) || null;
    // The candidate comparison starts with choices only.  The editable and
    // legacy forecast path still has the established default graph until its
    // user selects a different activity.
    if (!readOnly) {
      var legacyRanking = forecastRanking(data);
      var legacyRanked = legacyRanking.find(function (row) { return row && row.rank !== null && row.rank !== undefined; });
      return legacyRanked ? activities.find(function (activity) { return activity.id === (legacyRanked.id || legacyRanked.activityId); }) || activities[0] : activities[0];
    }
    // A comparison is a set of choices, not an implicit selection.  Drawing
    // the first ranked action here would make the graph disagree with the
    // detail panel until the user explicitly chooses a row.
    return null;
  }

  function renderForecastGraph(data) {
    if (!graphContainer || !data) return;
    selectedEdge = null;
    graphEdges().filter(function (element) { return !element.__audienceGenerated; }).forEach(function (element) {
      if (element.parentNode && element.parentNode.removeChild) element.parentNode.removeChild(element);
    });
    var activity = forecastGraphActivity(data);
    if (!activity || !activity.forecast) {
      forecastGraphResponse = { range: { start: 'day 0', end: 'day ' + ((forecastHorizonControl && forecastHorizonControl.value === '365') ? '364' : '29') }, graph: { nodes: [], edges: [], indirect: [] } };
      renderGraph(forecastGraphResponse);
      showEdge(null, false);
      renderSelectedNodeDetail();
      return;
    }
    var horizonEnd = (forecastHorizonControl && forecastHorizonControl.value === '365') ? 'day 364' : 'day 29';
    var rawEdges = activity.forecast && Array.isArray(activity.forecast.edges) ? activity.forecast.edges : [];
    var nodeIds = [activity.surface];
    var edges = rawEdges.map(function (edge) {
      var source = edge.source || edge.from;
      var destination = edge.destination || edge.to;
      if (source && !nodeIds.includes(source)) nodeIds.push(source);
      if (destination && !nodeIds.includes(destination)) nodeIds.push(destination);
      var mapped = {
        source: source, destination: destination, activityId: activity.id,
        assumption: edge.assumption, observations: edge.observations,
        rate: edge.rate, rateStatus: edge.rateStatus, provenance: edge.provenance,
        measuredRate: edge.measuredRate, sampleSize: edge.sampleSize, numerator: edge.numerator,
        denominator: edge.denominator, reason: edge.reason
      };
      // A forecast edge's units, status, period and language belong to its
      // own result.  Keep legacy defaults only for the editable/non-candidate
      // graph, where the old API intentionally supplied edge-level fields.
      ['value', 'unit', 'inputUnit', 'outputUnit', 'language', 'basis', 'coverage', 'status', 'start', 'end', 'startDate', 'endDate', 'timeZone', 'population'].forEach(function (key) {
        if (own(edge, key)) mapped[key] = edge[key];
      });
      if (!forecastSemanticV5) {
        if (!own(mapped, 'unit')) mapped.unit = edge.outputUnit || 'visits';
        if (!own(mapped, 'language')) mapped.language = activity.language;
        if (!own(mapped, 'basis')) mapped.basis = 'owner-assumption';
        if (!own(mapped, 'coverage')) mapped.coverage = edge.status || 'unknown';
        if (!own(mapped, 'start')) mapped.start = 'day 0';
        if (!own(mapped, 'end')) mapped.end = horizonEnd;
      }
      return mapped;
    }).filter(function (edge) { return edge.source && edge.destination; });
    var nodes = nodeIds.map(function (id) { return { id: id, label: surfaceText(id), metrics: [] }; });
    if (historicalResponse && historicalResponse.graph && Array.isArray(historicalResponse.graph.nodes)) {
      historicalResponse.graph.nodes.forEach(function (node) {
        if (node && node.id && !nodes.some(function (candidate) { return candidate.id === node.id; })) nodes.push({ id: node.id, label: node.label || surfaceText(node.id), metrics: [] });
      });
    }
    forecastGraphResponse = { range: { start: 'day 0', end: horizonEnd, language: activity.language }, graph: { nodes: nodes, edges: edges, indirect: [] } };
    renderGraph(forecastGraphResponse);
    showEdge(null, false);
    renderSelectedNodeDetail();
  }

  function clearForecastEvidence(preserveSelection) {
    cancelForecastEvidence();
    forecastResponse = null;
    forecastGraphResponse = null;
    selectedEdge = null;
    if (!preserveSelection) selectedForecastActivityId = null;
    selectedForecastResultId = null;
    if (nodeDetail) setText(nodeDetail, '');
    if (forecastRowsContainer && forecastRowsContainer.replaceChildren) {
      forecastRowsContainer.replaceChildren();
    }
    renderForecastSelection();
    var surfaces = historicalResponse?.graph?.nodes || [];
    renderGraph({ graph: { nodes: surfaces.map(function (node) {
      return { id: node.id, label: node.label, metrics: [] };
    }) } });
    showEdge(null, false);
  }

  function cancelForecastRequest() {
    cancelForecastEvidence();
    forecastRequestSequence += 1;
    if (forecastRetryTimer !== null) {
      clearTimeout(forecastRetryTimer);
      forecastRetryTimer = null;
    }
    if (forecastAbortController && typeof forecastAbortController.abort === 'function') {
      forecastAbortController.abort();
    }
    forecastAbortController = null;
    forecastAttempt = 0;
  }

  function forecastRetryDelay(response) {
    var value = response && response.headers && typeof response.headers.get === 'function'
      ? response.headers.get('Retry-After') : null;
    var seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 1;
    // Do not let an operator-provided retry hint spin the browser or keep it
    // asleep indefinitely.  The candidate's response budget is short and the
    // server itself remains the authority on whether the query may be retried.
    return Math.min(Math.max(seconds * 1000, 1000), 5000);
  }

  function scheduleForecastRetry(sequence, url, response, status) {
    if (sequence !== forecastRequestSequence || forecastAttempt >= forecastMaxAttempts) {
      if (sequence === forecastRequestSequence) setForecastStatus(localeCopy().forecastError, 'error');
      return;
    }
    setForecastStatus(status, 'resuming');
    forecastRetryTimer = setTimeout(function () {
      forecastRetryTimer = null;
      if (sequence !== forecastRequestSequence) return;
      requestForecast(sequence, url);
    }, forecastRetryDelay(response));
  }

  function requestForecast(sequence, url) {
    if (sequence !== forecastRequestSequence) return Promise.resolve();
    forecastAttempt += 1;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    forecastAbortController = controller;
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch(url, options)
      .then(function (response) {
        var bodyPromise = response && typeof response.json === 'function'
          ? response.json().catch(function () { return null; }) : Promise.resolve(null);
        return bodyPromise.then(function (body) {
          if (sequence !== forecastRequestSequence) return null;
          if (response && response.status === 503 && ['database-resuming', 'database-busy'].includes(body?.error)) {
            var retryStatus = body.error === 'database-resuming' ? localeCopy().forecastResuming : localeCopy().forecastBusy;
            scheduleForecastRetry(sequence, url, response, retryStatus);
            return null;
          }
          var data = safeData(body);
          if (savedComparison && (response?.status === 409 ||
              (response?.ok && !sameCandidateVersions(savedComparison.data.versions, data.versions)))) {
            savedComparison = null;
          }
          const requestedAction = readOnly && modeControl?.value === 'forecast' &&
            new URLSearchParams(url.split('?')[1]).get('activityId');
          if (readOnly && (response?.status === 409 || (requestedAction && response?.ok &&
              forecastResponse && !sameCandidateVersions(data.versions, forecastResponse.versions)))) {
            clearForecastEvidence(false);
            setForecastStatus(localeCopy().historyChanged, 'conflict');
            return null;
          }
          if (readOnly && response && response.ok && !candidateVersionIsCurrent(data)) {
            forecastSemanticV5 = false;
            forecastResponse = null;
            selectedForecastActivityId = null;
            setForecastStatus(localeCopy().calculationVersionError, 'conflict');
            if (forecastRowsContainer && forecastRowsContainer.replaceChildren) {
              forecastRowsContainer.replaceChildren(makeElement('p', 'audience-panel-status', localeCopy().calculationVersionError));
            }
            if (forecastSelectionContainer && forecastSelectionContainer.replaceChildren) {
              forecastSelectionContainer.replaceChildren(makeElement('p', 'audience-panel-status', localeCopy().calculationVersionError));
            }
            return null;
          }
          var requestedView = modeControl && modeControl.value === 'forecast' ? 'choices' : 'comparison';
          var choicesResponse = requestedView === 'choices' && !Array.isArray(data.results) && !data.rankings;
          var hasRanking = Array.isArray(data.ranking) || data.rankings && Array.isArray(data.rankings.total);
          var validComparison = Array.isArray(data.activities) && hasRanking &&
            (!readOnly || Array.isArray(data.results) && data.rankings &&
              Array.isArray(data.rankings.total) && Array.isArray(data.rankings['per-hour']));
          if (!response || !response.ok || !Array.isArray(data.activities) || (!choicesResponse && !validComparison) ||
              (data.rankings !== undefined && (!Array.isArray(data.rankings?.total) || !Array.isArray(data.rankings?.['per-hour'])))) {
            throw new Error('forecast request failed');
          }
          forecastSemanticV5 = readOnly && String(versionValue(data)) === String(candidateCalculationVersion);
          if (requestedAction) {
            const detail = data.activities.find(row => row.id === requestedAction);
            if (!detail || selectedForecastActivityId !== requestedAction) throw new Error('Missing selected forecast');
            data.activities = forecastResponse.activities.map(row => row.id === requestedAction ? detail : row);
          }
          renderForecast(data);
          if (choicesResponse && selectedForecastActivityId) {
            const selected = forecastActivityById(selectedForecastActivityId);
            if (selected) return requestForecastDetail(selected);
          }
          setForecastStatus(localeCopy().forecastReady, 'ready');
          return body;
        });
      }).catch(function () {
        if (sequence !== forecastRequestSequence) return null;
        setForecastStatus(localeCopy().forecastError, 'error');
        return null;
      }).finally(function () {
        if (sequence === forecastRequestSequence) forecastAbortController = null;
      });
  }

  function requestForecastDetail(activity) {
    cancelForecastRequest();
    const url = forecastQueryUrl({ view: 'forecast', activityId: activity.id });
    // Keep only the choices while calculating. A failed input must not leave
    // any values or graph edges from the previous scenario on screen.
    const { versions, surfaces, activities } = forecastResponse;
    const choices = activities.map(({ forecast, baseline, effortHours, ...choice }) => choice);
    setForecastStatus(localeCopy().forecastLoading, 'loading');
    renderForecast({ versions, surfaces, activities: choices, query: { view: 'choices' } });
    return requestForecast(forecastRequestSequence, url);
  }

  function loadForecast() {
    if (!forecastContainer || typeof fetch !== 'function') return;
    var preserveSelection = Boolean(selectedForecastActivityId);
    cancelForecastRequest();
    var sequence = forecastRequestSequence;
    var url = forecastQueryUrl();
    setForecastStatus(localeCopy().forecastLoading, 'loading');
    clearForecastEvidence(preserveSelection);
    return requestForecast(sequence, url);
  }

  function setDashboardMode() {
    var mode = historyOnly ? 'history' : (modeControl && modeControl.value || 'history');
    var previousMode = dashboardMode;
    dashboardMode = mode;
    var tools = mapControl?.closest?.('.graph-tools');
    if (tools) tools.hidden = !readOnly || mode !== 'history';
    if (focusHeading) focusHeading.hidden = !readOnly || mode !== 'history';
    if (previousMode === 'history' && selectedNodeId) historySelectionId = selectedNodeId;
    if (readOnly && mode !== 'history') {
      if (previousMode === 'history') {
        historyNeedsReloadOnReturn = Boolean(historyRetryTimer !== null || historyAbortController || historyAttempt > 0);
        resumeHistory = { data: historicalResponse, detail: pendingDetail, page: pendingSourcePage,
          publication: Boolean(publicationRetryTimer !== null || publicationAbortController), edge: selectedEdge,
          paths: pathPanelRows, source: historySelectionId };
      }
      cancelHistoryRequest();
      invalidatePublication();
      cancelCandidateDetails();
    }
    if (historyOnly && modeControl) {
      modeControl.value = 'history';
      modeControl.hidden = true;
      modeControl.setAttribute('aria-hidden', 'true');
    }
    if ((historyOnly || readOnly) && inputEditor) inputEditor.hidden = true;
    if (dashboardTitle) setText(dashboardTitle, mode === 'forecast' ? localeCopy().forecastTitle : mode === 'comparison' ? localeCopy().modeComparison : (root.dataset?.audienceLocale === 'es' ? 'Historia de audiencia' : 'Audience history'));
    if (dashboardEyebrow) setText(dashboardEyebrow, (root.dataset?.audienceLocale === 'es' ? 'Privado · ' : 'Private · ') + (mode === 'forecast' ? localeCopy().modeForecast : mode === 'comparison' ? localeCopy().modeComparison : localeCopy().modeHistory));
    if (graphEyebrow) setText(graphEyebrow, mode === 'history' ? localeCopy().graphHistoryEyebrow : localeCopy().graphForecastEyebrow);
    if (graphHeading) setText(graphHeading, mode === 'history' ? localeCopy().graphHistoryHeading : localeCopy().graphForecastHeading);
    if (graphContainer) graphContainer.setAttribute('aria-label', mode === 'history'
      ? (root.dataset?.audienceLocale === 'es' ? 'Grafo de tráfico dirigido' : 'Directed traffic graph')
      : (root.dataset?.audienceLocale === 'es' ? 'Grafo de rutas estimadas' : 'Estimated routes graph'));
    if (forecastContainer) forecastContainer.hidden = mode === 'history';
    if (forecastContainer) forecastContainer.setAttribute('data-mode', mode);
    if (forecastArticleBasisWrap) forecastArticleBasisWrap.hidden = !readOnly || mode === 'history';
    selectedNodeId = mode === 'history' ? historySelectionId : null;
    if (nodeDetail) setText(nodeDetail, '');
    if (document.querySelectorAll) Array.prototype.forEach.call(document.querySelectorAll('[data-audience-history-panel]'), function (panel) {
      panel.hidden = mode !== 'history';
    });
    if (readOnly && previousMode === 'comparison' && mode !== previousMode) {
      savedComparison = forecastResponse && !forecastEvidenceState?.conflict ? {
        data: forecastResponse, activity: selectedForecastActivityId, result: selectedForecastResultId,
        evidence: forecastEvidenceAbortController ? null : forecastEvidenceState,
        scenario: talkScenario, top: window.scrollY, left: window.scrollX,
        controls: [forecastSurfaceControl, forecastLanguageControl, forecastMetricControl, forecastDestinationControl,
          forecastSortControl].map(control => [control, control?.value])
      } : null;
    }
    if (readOnly && mode === 'comparison' && savedComparison) {
      const saved = savedComparison;
      savedComparison = null;
      const query = saved.data.query || {};
      if (sameCandidateVersions(saved.data.versions, historicalResponse?.versions) &&
          String(query.horizon || 30) === String(forecastHorizonControl?.value || '30') &&
          (query.articleBasis || 'strict') === (forecastArticleBasisControl?.value || 'strict') &&
          saved.scenario === talkScenario) {
        cancelForecastRequest();
        forecastResponse = saved.data;
        forecastEvidenceState = saved.evidence;
        selectedForecastActivityId = saved.activity;
        selectedForecastResultId = saved.result;
        for (const [control, value] of saved.controls) if (control) control.value = value;
        forecastSemanticV5 = true;
        renderForecast(saved.data, saved.activity, saved.result);
        setForecastStatus(localeCopy().forecastReady, 'ready');
        if (Number.isFinite(saved.top)) window.scrollTo?.(saved.left, saved.top);
        return;
      }
    }
    if (readOnly && previousMode !== mode) {
      selectedForecastActivityId = null;
      selectedForecastResultId = null;
    }
    if (mode !== 'history') loadForecast();
    else {
      cancelForecastRequest();
      // Resume interrupted reads only for the same completed summary.
      if (readOnly && previousMode !== null && (!historicalResponse || historyNeedsReloadOnReturn)) {
        historyNeedsReloadOnReturn = false;
        load();
      } else if (historicalResponse) {
        lastResponse = historicalResponse;
        selectedEdge = null;
        renderGraph(historicalResponse);
        renderNodes(historicalResponse);
        showEdge(null, false);
        var resume = resumeHistory && resumeHistory.data === historicalResponse ? resumeHistory : null;
        resumeHistory = null;
        if (readOnly && resume?.paths?.length && resume.source) {
          renderIndirect(resume.paths, pathPanelPage, resume.source, detailRequestSequence);
        }
        if (readOnly && resume?.edge) selectEdge(resume.edge);
        else if (readOnly && resume?.detail) requestHistoryPanel(resume.detail.panel, resume.detail.fields, detailRequestSequence);
        else if (readOnly && selectedNodeId) renderSelectedNodeDetail();
        if (readOnly && resume?.page && activeHistoryRenderIdentity === resume.page.data) {
          var resumedPage = Object.assign({}, resume.page, { sequence: sourcePageSequence });
          resumedPage.moreButton.disabled = true;
          requestSourceHistoryPage(resumedPage, 1);
        }
        if (readOnly && (!publicationResponse || resume?.publication)) loadPublication(historicalResponse);
      }
    }
  }

  function markStatus(message, kind) {
    if (!status) return;
    setText(status, message);
    if (kind) status.setAttribute('data-state', kind);
  }

  function edgeIdentity(edge) {
    edge = edge || {};
    var primary = primaryMeasurement(edge) || {};
    return [edge.source || edge.from || '', edge.destination || edge.to || '',
      primary.language || edge.language || '', primary.unit || edge.unit || '', primary.basis || edge.basis || '',
      primary.start || primary.startDate || edge.start || edge.startDate || '',
      primary.end || primary.endDate || edge.end || edge.endDate || ''].join('|');
  }

  function graphResponse() {
    return activeGraphResponse || lastResponse || {};
  }

  function nodePosition(id) {
    if (nodePositions[id]) return nodePositions[id];
    if (!fallbackPositions[id]) {
      var slot = Object.keys(fallbackPositions).length;
      fallbackPositions[id] = { left: 22 + (slot % 4) * 19, top: 8 + Math.floor(slot / 4) * 18 };
    }
    return fallbackPositions[id];
  }

  function edgeStyle(edge, index, pairCount) {
    var source = edge.source || edge.from;
    var destination = edge.destination || edge.to;
    var sourcePosition = nodePosition(source);
    var destinationPosition = nodePosition(destination);
    var left = Math.min(sourcePosition.left, destinationPosition.left);
    var right = Math.max(sourcePosition.left, destinationPosition.left);
    var width = Math.max(18, right - left);
    var top = (sourcePosition.top + destinationPosition.top) / 2;
    var offset = pairCount > 1 ? (index % pairCount - (pairCount - 1) / 2) * 5 : 0;
    return 'left:' + left + '%;width:' + width + '%;top:' + (top + offset) + '%;';
  }

  function surfaceText(value) {
    var id = text(value, localeCopy().unknown);
    var label = localeCopy().surfaces[id];
    if (!label) return id;
    return root.dataset && root.dataset.audienceLocale === 'es' ? label : id + ' (' + label + ')';
  }

  function updateFocusHeading(data, focus) {
    if (!focusHeading) return;
    var range = data && data.range || currentCandidateRange();
    var selected = focus || data && data.focus || 'personal-site';
    var parts = [localeCopy().focus + ': ' + surfaceText(selected)];
    if (range.start && range.end) parts.push(range.start + '–' + range.end);
    if (range.language) parts.push(languageText(range.language));
    if (data && (data.timeZone || range.timeZone)) parts.push(data.timeZone || range.timeZone);
    var observedAt = data && (data.observedAt || data.lastEvidence || data.checkedAt);
    if (!observedAt && data && data.graph && Array.isArray(data.graph.nodes)) {
      var focused = data.graph.nodes.filter(function (node) { return node.id === selected; });
      var zone = focused[0]?.metrics?.find(function (metric) { return metric.label === 'traffic'; })?.timeZone;
      if (zone && !data.timeZone && !range.timeZone) parts.push(zone);
      observedAt = focused.flatMap(function (node) {
        return Array.isArray(node.metrics) ? node.metrics.flatMap(function (metric) {
          return [metric.observedAt, metric.latest && metric.latest.observedAt].filter(Boolean);
        }) : [];
      }).sort().at(-1);
    }
    if (!observedAt && data && data.versions && data.versions.currentAt) observedAt = data.versions.currentAt;
    if (observedAt) parts.push(localeCopy().observedAtLabel + ': ' + observedAt);
    setText(focusHeading, parts.join(' · '));
  }

  function applySurfaceSearch() {
    var query = String(surfaceSearchValue || '').trim().toLocaleLowerCase();
    var matched = 0;
    if (nodeList) {
      var items = nodeList.children ? Array.prototype.slice.call(nodeList.children) : [];
      items.forEach(function (item) {
        var button = item.querySelector && item.querySelector('[data-audience-node]');
        var label = button ? String(button.textContent || '').toLocaleLowerCase() : '';
        var id = button && button.getAttribute('data-node-id') || '';
        var visible = !query || label.includes(query) || id.toLocaleLowerCase().includes(query);
        item.hidden = !visible;
        if (visible && button) matched += 1;
      });
      var statusElement = nodeList.querySelector && nodeList.querySelector('[data-audience-search-status]');
      if (statusElement && statusElement.parentNode) statusElement.parentNode.removeChild(statusElement);
      if (query && matched === 0) {
        statusElement = makeElement('li', 'audience-empty', localeCopy().noMatchingSurface);
        statusElement.setAttribute('data-audience-search-status', '');
        append(nodeList, statusElement);
      }
    }
    if (readOnly && searchControl && historicalResponse?.focus && graphResponse() === historicalResponse) {
      renderFlowMap(historicalResponse);
    } else if (graphContainer) {
      var anchors = graphContainer.querySelectorAll ? Array.prototype.slice.call(graphContainer.querySelectorAll('[data-audience-diagram-node]')) : [];
      anchors.forEach(function (anchor) {
        var label = String(anchor.textContent || '').toLocaleLowerCase();
        var id = anchor.getAttribute('data-node-id') || '';
        anchor.hidden = Boolean(query && !label.includes(query) && !id.toLocaleLowerCase().includes(query));
      });
    }
  }

  function showCompleteMap() {
    surfaceSearchValue = '';
    if (searchControl) searchControl.value = '';
    selectedNodeId = null;
    historySelectionId = null;
    selectedEdge = null;
    cancelCandidateDetails();
    pathPanelRows = [];
    pathPanelPage = null;
    if (historicalResponse) {
      renderSourceHistory(historicalResponse);
      activeGraphResponse = historicalResponse;
      renderGraph(historicalResponse);
      renderNodes(historicalResponse);
      renderSeries(historicalResponse);
      renderTotals(historicalResponse);
      renderCoverage(historicalResponse);
      updateFocusHeading(historicalResponse, historicalResponse.focus || 'personal-site');
      showEdge(null, false);
      if (nodeDetail) setText(nodeDetail, '');
    }
    applySurfaceSearch();
    var target = graphContainer && graphContainer.querySelector && graphContainer.querySelector('[data-audience-diagram-node]');
    if (target && target.focus) target.focus({ preventScroll: true });
  }

  function edgeLabel(edge) {
    var source = surfaceText(edge.source || edge.from);
    var destination = surfaceText(edge.destination || edge.to);
    return source + ' → ' + (edge.via ? surfaceText(edge.via) + ' → ' : '') + destination;
  }

  function edgeValue(edge) {
    var primary = primaryMeasurement(edge);
    if (!primary) return localeCopy().unknown;
    var strict = semanticVersionForEdge(edge);
    if (!strict && own(edge, 'value')) return valueText(edge.value, edge.unit);
    if (strict) return formatMeasurement(primary, { strict: true });
    var value = own(primary, 'value') ? primary.value : primary.views;
    var unit = own(primary, 'unit') ? primary.unit : (strict ? null : edge && edge.unit);
    return valueText(value, unit);
  }

  function observationText(row, unit, strict) {
    var labels = localeCopy();
    if (strict && !measurementOwnFields(row, true)) return measurementError();
    var parts = [];
    if (row.medium) parts.push(labels.medium + ': ' + text(row.medium).slice(0, 80));
    if (row.campaign) parts.push(labels.campaign + ': ' + text(row.campaign).slice(0, 80));
    if (!parts.length) parts.push(labels.observation);
    parts.push(formatMeasurement(row, { strict: strict, fallbackUnit: unit }));
    var origins = formatObservationOrigins(row, strict);
    if (origins) parts.push(origins);
    var breakdown = formatObservationBreakdown(row, strict);
    if (breakdown) parts.push(breakdown);
    return parts.join(strict ? ', ' : ' · ');
  }

  function edgeDescription(edge, range) {
    edge = edge || {};
    var strict = semanticVersionForEdge(edge);
    var observations = observationList(edge);
    if (strict) {
      // In v6 the edge is only a relationship identity.  Its observations are
      // the complete measurements, with the principal observation first.
      var semanticDetails = observations.length
        ? observations.map(function (row) { return observationText(row, null, true); }).join(', ')
        : measurementError();
      return edgeLabel(edge) + ' - ' + semanticDetails;
    }
    var start = text(edge.start || edge.startDate, range && range.start);
    var end = text(edge.end || edge.endDate, range && range.end);
    var language = languageText(edge.language || range && range.language);
    var coverage = coverageText(edge.coverage);
    var semanticStatus = edge.status && edge.status !== edge.coverage
      ? ' · ' + localeCopy().reportStatus + ': ' + coverageText(edge.status) : '';
    var basis = basisText(edge.basis);
    var observationDetails = observations.length
      ? ' · ' + observations.map(function (row) {
        return observationText(row, edge.unit, false);
      }).join(', ')
      : '';
    var edgeUnits = edge.inputUnit && edge.outputUnit
      ? ' · ' + (root.dataset?.audienceLocale === 'es' ? 'unidad de entrada' : 'input unit') + ': ' + (localeCopy().units[edge.inputUnit] || edge.inputUnit)
        + ' · ' + (root.dataset?.audienceLocale === 'es' ? 'unidad de salida' : 'output unit') + ': ' + (localeCopy().units[edge.outputUnit] || edge.outputUnit)
      : '';
    if (edge.timeZone) edgeUnits += ' · ' + edge.timeZone;
    if (Array.isArray(edge.origins) && edge.origins.length) {
      edgeUnits += ' · ' + edge.origins.map(function (origin) {
        return surfaceText(origin.peer || origin.source || origin.id) + ': ' + valueText(origin.value, origin.unit || edge.unit);
      }).join(', ');
    }
    if (edge.breakdown && typeof edge.breakdown === 'object') {
      edgeUnits += ' · ' + Object.keys(edge.breakdown).sort().map(function (key) {
        return languageText(key) + ': ' + valueText(edge.breakdown[key], edge.unit);
      }).join(', ');
    }
    var forecastEvidence = [];
    if (Object.hasOwn(edge, 'rate')) forecastEvidence.push(localeCopy().rate + ': ' + rateText(edge.rate));
    if (edge.rateStatus) forecastEvidence.push(localeCopy().rateStatus + ': ' + rateStatusText(edge.rateStatus));
    var rateBasis = edge.rateBasis;
    if (rateBasis && rateBasis !== edge.basis) forecastEvidence.push(localeCopy().basis + ': ' + basisText(rateBasis));
    if (edge.sampleSize !== undefined) forecastEvidence.push(localeCopy().matchedSample + ': ' + text(edge.sampleSize, localeCopy().unknown));
    if (edge.denominator !== undefined) forecastEvidence.push(localeCopy().matchedDenominator + ': ' + valueText(edge.denominator, edge.inputUnit));
    if (edge.numerator !== undefined) forecastEvidence.push('numerator: ' + valueText(edge.numerator, edge.outputUnit));
    if (edge.provenance) forecastEvidence.push(localeCopy().provenance + ': ' + forecastProvenanceText(edge.provenance));
    if (edge.measuredRate) {
      var measuredReference = rateText(edge.measuredRate.value);
      if (edge.measuredRate.status) measuredReference += ', ' + rateStatusText(edge.measuredRate.status);
      if (edge.measuredRate.basis) measuredReference += ', ' + basisText(edge.measuredRate.basis);
      forecastEvidence.push((root.dataset?.audienceLocale === 'es' ? 'Referencia automática' : 'Automatic reference') + ': ' + measuredReference);
    }
    if (edge.reason) forecastEvidence.push(localeCopy().missingReason + ': ' + forecastReasonText(edge.reason));
    var forecastEvidenceText = forecastEvidence.length ? ' · ' + forecastEvidence.join(' · ') : '';
    return edgeLabel(edge) + ' · ' + edgeValue(edge) + ' · ' + language + ' · '
      + start + '–' + end + ' · ' + basis + ' · ' + coverage + semanticStatus + edgeUnits + observationDetails + forecastEvidenceText;
  }

  function findEdge(source, destination, language, unit, basis) {
    var graph = graphResponse().graph;
    var edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
    var exact = edges.find(function (edge) {
      var primary = primaryMeasurement(edge) || {};
      return (edge.source || edge.from) === source && (edge.destination || edge.to) === destination
        && (!language || (primary.language || edge.language) === language)
        && (!unit || (primary.unit || edge.unit) === unit)
        && (!basis || (primary.basis || edge.basis) === basis);
    });
    return exact || edges.find(function (edge) {
      return (edge.source || edge.from) === source && (edge.destination || edge.to) === destination;
    });
  }

  function edgeFromElement(element) {
    if (!element) return null;
    var source = element.dataset && (element.dataset.edgeSource || element.dataset.source);
    var destination = element.dataset && (element.dataset.edgeDestination || element.dataset.destination);
    var language = element.dataset && element.dataset.edgeLanguage;
    var unit = element.dataset && element.dataset.edgeUnit;
    var basis = element.dataset && element.dataset.edgeBasis;
    var found = findEdge(source, destination, language, unit, basis);
    if (found) return found;
    return {
      source: source,
      destination: destination,
      value: null,
      unit: '',
      basis: 'observed',
      coverage: 'unknown',
      start: graphResponse().range && graphResponse().range.start,
      end: graphResponse().range && graphResponse().range.end
    };
  }

  function nodeContext(source, destination) {
    if (readOnly && searchControl && graphResponse().focus) return surfaceText(source) + ' → ' + surfaceText(destination);
    var graph = graphResponse().graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    var incoming = edges.filter(function (edge) { return (edge.destination || edge.to) === destination; });
    var outgoing = edges.filter(function (edge) { return (edge.source || edge.from) === source; });
    var indirectEdges = indirect.filter(function (edge) {
      return (edge.source || edge.from) === source || (edge.destination || edge.to) === destination;
    });
    var incomingText = incoming.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    var outgoingText = outgoing.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    var indirectText = indirectEdges.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    return localeCopy().incoming + ': ' + incomingText + '. ' + localeCopy().outgoing + ': ' + outgoingText
      + '. ' + localeCopy().indirectContext + ': ' + indirectText + '.';
  }

  function renderNodeDetail(node) {
    if (!node || !nodeDetail) return;
    var id = node.id || node;
    var graph = graphResponse().graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    var incoming = edges.filter(function (edge) { return (edge.destination || edge.to) === id; });
    var outgoing = edges.filter(function (edge) { return (edge.source || edge.from) === id; });
    var indirectEdges = indirect.filter(function (edge) {
      return (edge.source || edge.from) === id || (edge.destination || edge.to) === id;
    });
    var label = node.label || id;
    if (readOnly && graphResponse().focus) {
      setText(nodeDetail, localeCopy().selectedNode + ': ' + (localeCopy().surfaces[id] || label));
      var articlePicker = makeElement('button', 'audience-article-picker', localeCopy().articleInventory);
      articlePicker.setAttribute('type', 'button');
      articlePicker.setAttribute('data-audience-article-inventory', '');
      articlePicker.setAttribute('data-source-id', id);
      articlePicker.addEventListener('click', function () {
        cancelCandidateDetails();
        requestHistoryPanel('report', { source: id, report: 'articles' }, detailRequestSequence);
      });
      append(nodeDetail, articlePicker);
      return;
    }
    var incomingText = incoming.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    var outgoingText = outgoing.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    var indirectText = indirectEdges.map(function (edge) { return edgeDescription(edge, graphResponse().range); }).join(' | ') || localeCopy().noData;
    setText(nodeDetail, localeCopy().selectedNode + ': ' + label + '. '
      + localeCopy().incoming + ': ' + incomingText + '. '
      + localeCopy().outgoing + ': ' + outgoingText + '. '
      + localeCopy().indirectContext + ': ' + indirectText + '.');
    if (readOnly && modeControl?.value === 'forecast' && forecastSurfaceControl) {
      const origin = makeElement('button', 'audience-follow-control',
        root.dataset.audienceLocale === 'es' ? 'Usar como origen' : 'Use as origin');
      origin.setAttribute('type', 'button');
      origin.setAttribute('data-audience-origin', id);
      origin.addEventListener('click', function () {
        selectedNodeId = null;
        selectedForecastActivityId = null;
        selectedForecastResultId = null;
        forecastSurfaceControl.value = id;
        loadForecast();
      });
      append(nodeDetail, origin);
    }
    var destinations = [];
    outgoing.concat(indirectEdges).forEach(function (edge) {
      var destination = (edge.destination || edge.to);
      if (destination && destination !== id && !destinations.includes(destination)) destinations.push(destination);
    });
    destinations.forEach(function (destination) {
      var follow = makeElement('button', 'audience-follow-control', localeCopy().followDestination + ': ' + surfaceText(destination));
      follow.setAttribute('type', 'button');
      follow.setAttribute('data-audience-follow', destination);
      follow.addEventListener('click', function () {
        var target = selectedNodeFromGraph(destination) || { id: destination, label: surfaceText(destination) };
        selectedNodeFocus = follow;
        selectedNodeFocusId = destination;
        selectNode(target);
      });
      append(nodeDetail, follow);
    });
  }

  function selectedNodeFromGraph(id) {
    var graph = graphResponse().graph || {};
    var nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    return nodes.find(function (node) { return node && node.id === id; }) || null;
  }

  function renderSelectedNodeDetail() {
    if (!selectedNodeId) {
      if (nodeDetail) setText(nodeDetail, '');
      return;
    }
    var node = selectedNodeFromGraph(selectedNodeId);
    if (node) renderNodeDetail(node);
    else {
      selectedNodeId = null;
      if (nodeDetail) setText(nodeDetail, '');
    }
  }

  function selectNode(node) {
    if (!node) return;
    var id = node.id || node;
    if (readOnly && modeControl && modeControl.value === 'history' && selectedNodeId === id && detailPanelInFlight) return;
    if (readOnly && modeControl && modeControl.value === 'history') cancelCandidateDetails();
    pathPanelRows = [];
    selectedNodeId = node.id || node;
    if (!modeControl || modeControl.value === 'history') historySelectionId = selectedNodeId;
    if (readOnly && searchControl && historicalResponse?.focus && (!modeControl || modeControl.value === 'history')) {
      surfaceSearchValue = '';
      searchControl.value = '';
      selectedEdge = null;
      showEdge(null, false);
      renderIndirect([]);
      applySurfaceSearch();
    }
    renderNodeDetail(node);
    if (readOnly && historicalResponse?.focus && (!modeControl || modeControl.value === 'history')) {
      // Never label the previous surface's figures with the new selection.
      var totals = { views: null, sessions: null, inbound: null, clicks: null };
      var keys = { traffic: 'views', sessions: 'sessions', inbound: 'inbound', outbound: 'clicks' };
      (selectedNodeFromGraph(id)?.metrics || []).forEach(function (metric) {
        if (Object.hasOwn(keys, metric.label)) totals[keys[metric.label]] = metric.value;
      });
      var loading = { focus: id, range: historicalResponse.range, graph: historicalResponse.graph, totals: totals };
      updateFocusHeading(loading, id);
      renderTotals(loading);
      renderCoverage(loading);
      renderSourceHistory(loading);
      setText(seriesContainer, localeCopy().historyLoading);
    } else updateFocusHeading(historicalResponse, selectedNodeId);
    if (forecastSurfaceControl && !(readOnly && modeControl?.value === 'forecast')) {
      forecastSurfaceControl.value = selectedNodeId;
      if (modeControl && modeControl.value !== 'history') {
        if (forecastCanFilterLocally(forecastSurfaceControl)) renderForecast(forecastResponse, selectedForecastActivityId, selectedForecastResultId);
        else loadForecast();
      }
    }
    if (readOnly && (!modeControl || modeControl.value === 'history')) {
      requestHistoryPanel('surface', { source: id }, detailRequestSequence);
    }
  }

  function showEdge(edge, persistent) {
    if (!edgeDetail) return;
    edgeDetail.setAttribute('data-persistent', edge && persistent ? 'true' : 'false');
    if (!edge) {
      setText(edgeDetail, localeCopy().noSelection);
      return;
    }
    setText(edgeDetail, edgeDescription(edge, graphResponse().range));
  }

  function selectEdge(edge) {
    if (readOnly && modeControl && modeControl.value === 'history') {
      if (pendingDetail?.panel === 'surface') setText(seriesContainer, localeCopy().noSeries);
      cancelCandidateDetails();
    }
    selectedNodeId = null;
    selectedEdge = edge;
    showEdge(edge, true);
    if (edge && nodeDetail) {
      setText(nodeDetail, nodeContext(edge.source || edge.from, edge.destination || edge.to));
      var source = edge.source || edge.from;
      var destination = edge.destination || edge.to;
      var follow = makeElement('button', 'audience-follow-control', localeCopy().followDestination + ': ' + surfaceText(destination));
      follow.setAttribute('type', 'button');
      follow.setAttribute('data-audience-follow', destination);
      follow.addEventListener('click', function () {
        var target = selectedNodeFromGraph(destination) || { id: destination, label: surfaceText(destination) };
        selectedNodeFocus = follow;
        selectedNodeFocusId = destination;
        selectNode(target);
      });
      append(nodeDetail, follow);
      var back = makeElement('button', 'audience-follow-control', localeCopy().followSource + ': ' + surfaceText(source));
      back.setAttribute('type', 'button');
      back.setAttribute('data-audience-follow', source);
      back.addEventListener('click', function () {
        var target = selectedNodeFromGraph(source) || { id: source, label: surfaceText(source) };
        selectedNodeFocus = back;
        selectedNodeFocusId = source;
        selectNode(target);
      });
      append(nodeDetail, back);
    }
    if (readOnly && edge && (!modeControl || modeControl.value === 'history')) {
      requestHistoryPanel('connection', {
        source: edge.source || edge.from,
        destination: edge.destination || edge.to
      }, detailRequestSequence);
    }
  }

  function bindEdge(element) {
    if (!element || element.__audienceBound) return;
    element.__audienceBound = true;
    if (!element.getAttribute('tabindex')) element.setAttribute('tabindex', '0');
    element.setAttribute('role', element.tagName === 'BUTTON' ? 'button' : 'button');
    var source = element.dataset && (element.dataset.edgeSource || element.dataset.source);
    var destination = element.dataset && (element.dataset.edgeDestination || element.dataset.destination);
    if (!element.getAttribute('aria-label')) {
      element.setAttribute('aria-label', text(source, localeCopy().unknown) + ' → ' + text(destination, localeCopy().unknown));
    }
    var preview = function () {
      showEdge(edgeFromElement(element), false);
    };
    var clear = function () {
      if (selectedEdge) showEdge(selectedEdge, true);
      else showEdge(null, false);
    };
    var choose = function () { selectEdge(edgeFromElement(element)); };
    element.addEventListener('pointerenter', preview);
    element.addEventListener('pointerleave', clear);
    element.addEventListener('pointerdown', function (event) {
      if (event && event.pointerType === 'touch') choose();
    });
    element.addEventListener('pointerup', function (event) {
      if (event && event.pointerType === 'touch') choose();
    });
    element.addEventListener('click', choose);
    element.addEventListener('keydown', function (event) {
      if (event && (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar')) {
        if (event.preventDefault) event.preventDefault();
        choose();
      }
    });
  }

  function existingEdges() {
    if (!document.querySelectorAll) return [];
    return Array.prototype.slice.call(document.querySelectorAll('[data-audience-edge]'));
  }

  function graphEdges() {
    if (graphContainer && graphContainer.querySelectorAll) {
      return Array.prototype.slice.call(graphContainer.querySelectorAll('[data-audience-edge]'));
    }
    return existingEdges();
  }

  function removeGenerated(elements) {
    elements.forEach(function (element) {
      if (element && element.parentNode && element.parentNode.removeChild) {
        element.parentNode.removeChild(element);
      }
    });
    elements.length = 0;
  }

  function edgeControl(edge, className, style) {
    var source = edge.source || edge.from;
    var destination = edge.destination || edge.to;
    var primary = primaryMeasurement(edge) || {};
    var sourcePosition = nodePosition(source);
    var destinationPosition = nodePosition(destination);
    var arrow = destinationPosition.left > sourcePosition.left ? '→'
      : destinationPosition.left < sourcePosition.left ? '←' : '↔';
    var control = makeElement('button', className, arrow + ' ' + edgeValue(edge));
    control.setAttribute('type', 'button');
    control.setAttribute('data-audience-edge', '');
    control.setAttribute('data-edge-source', source);
    control.setAttribute('data-edge-destination', destination);
    control.setAttribute('data-edge-language', text(primary.language || edge.language, 'unassigned'));
    control.setAttribute('data-edge-unit', text(primary.unit || edge.unit, ''));
    control.setAttribute('data-edge-basis', text(primary.basis || edge.basis, 'observed'));
    control.setAttribute('data-edge-key', edgeIdentity(edge));
    control.setAttribute('aria-label', edgeDescription(edge, graphResponse().range));
    if (style) control.setAttribute('style', style);
    return control;
  }

  function renderDiagramNodes(nodes) {
    if (!graphContainer || !nodes.length) return;
    nodes.forEach(function (node) {
      var position = nodePosition(node.id);
      var anchor = makeElement('button', 'audience-node-anchor', text(node.label, node.id));
      anchor.setAttribute('type', 'button');
      anchor.setAttribute('style', 'left:' + position.left + '%;top:' + position.top + '%;');
      anchor.setAttribute('data-audience-diagram-node', text(node.id));
      anchor.setAttribute('data-node-id', text(node.id));
      anchor.setAttribute('aria-label', localeCopy().selectedNode + ': ' + text(node.label, node.id));
      anchor.addEventListener('click', function () { selectNode(node); });
      anchor.__audienceGenerated = true;
      append(graphContainer, anchor);
      generatedGraphElements.push(anchor);
    });
  }

  function renderEdgeList(edges) {
    if (!edgeListContainer) return;
    if (edgeListContainer.replaceChildren) edgeListContainer.replaceChildren();
    if (!edges.length) {
      append(edgeListContainer, makeElement('p', 'audience-empty', localeCopy().noEdges));
      return;
    }
    edges.forEach(function (edge) {
      var control = edgeControl(edge, 'audience-edge audience-edge-list-item');
      setText(control, edgeDescription(edge, graphResponse().range));
      control.__audienceGenerated = true;
      append(edgeListContainer, control);
      generatedListElements.push(control);
      bindEdge(control);
    });
  }

  // A fixed-position diagram cannot fit the hundreds of domains in a
  // year. Keep each measured direction on a separate, selectable row.
  function renderFlowMap(data) {
    var graph = data.graph;
    var focus = selectedNodeId || data.focus || 'personal-site';
    var nodes = graph.nodes || [];
    var edges = graph.edges || [];
    var query = surfaceSearchValue.trim().toLowerCase();
    var byId = new Map(nodes.map(function (node) { return [node.id, node]; }));
    var name = function (id) { return localeCopy().surfaces[id] || byId.get(id)?.label || id; };
    var isEnglish = root.dataset.audienceLocale === 'en';
    graphContainer.replaceChildren();
    graphContainer.setAttribute('data-flow-map', 'true');
    var choices = append(graphContainer, makeElement('div', 'flow-sites'));
    var matches = nodes.filter(function (node) {
      return query ? (name(node.id) + ' ' + node.id).toLowerCase().includes(query)
        : node.id === focus || node.metrics?.length || nodeOrder.includes(node.id);
    });
    if (!matches.length) append(choices, makeElement('p', 'audience-empty', localeCopy().noMatchingSurface));
    matches.forEach(function (node) {
      var button = append(choices, makeElement('button', 'flow-site', name(node.id)));
      button.setAttribute('type', 'button');
      button.setAttribute('data-audience-diagram-node', node.id);
      button.setAttribute('data-node-id', node.id);
      button.setAttribute('aria-pressed', String(focus === node.id));
      button.addEventListener('click', function () {
        selectNode(node);
        var current = graphContainer.querySelector('[aria-pressed="true"]');
        if (current && current.focus) current.focus({ preventScroll: true });
      });
    });
    var title = append(graphContainer, makeElement('h3', 'flow-site-heading', name(focus)));
    title.setAttribute('tabindex', '-1');
    var columns = append(graphContainer, makeElement('div', 'flow-columns'));
    ['inbound', 'outbound'].forEach(function (direction) {
      var incoming = direction === 'inbound';
      var column = append(columns, makeElement('div', 'flow-column'));
      append(column, makeElement('h4', '', incoming ? (isEnglish ? 'Incoming' : 'Entradas') : (isEnglish ? 'Outgoing' : 'Salidas')));
      var related = edges.filter(function (edge) {
        return (incoming ? edge.destination : edge.source) === focus;
      }).sort(function (a, b) {
        var left = primaryMeasurement(a) || {};
        var right = primaryMeasurement(b) || {};
        var leftUnit = text(left.unit || a.unit, '');
        var rightUnit = text(right.unit || b.unit, '');
        if (leftUnit !== rightUnit) return leftUnit.localeCompare(rightUnit);
        var leftValue = Number.isFinite(Number(left.value)) ? Number(left.value) : Number.NEGATIVE_INFINITY;
        var rightValue = Number.isFinite(Number(right.value)) ? Number(right.value) : Number.NEGATIVE_INFINITY;
        return rightValue - leftValue;
      });
      if (!related.length) append(column, makeElement('p', 'audience-empty', localeCopy().noEdges));
      related.forEach(function (edge) {
        var button = edgeControl(edge, 'audience-edge flow-edge');
        // Keep the same semantic formatter in the diagram, list, selected
        // detail and accessible label.  Direction remains in edgeLabel.
        setText(button, edgeDescription(edge, data.range));
        button.__audienceGenerated = true;
        append(column, button);
        bindEdge(button);
      });
    });
  }

  function renderGraph(data) {
    if (!graphContainer) return;
    activeGraphResponse = data;
    var graph = data.graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    if (readOnly && searchControl && data.focus && graphContainer.replaceChildren) {
      renderFlowMap(data);
      renderEdgeList(edges);
      renderIndirect(indirect);
      return;
    }
    graphContainer.removeAttribute?.('data-flow-map');
    var previousEdges = graphEdges();
    var serverRenderedEdges = previousEdges.filter(function (element) { return !element.__audienceGenerated; });
    var existing = serverRenderedEdges;
    removeGenerated(generatedGraphElements);
    removeGenerated(generatedListElements);
    if (!serverRenderedEdges.length && graphContainer.replaceChildren) graphContainer.replaceChildren();
    existing.forEach(function (element) {
      var edge = edgeFromElement(element);
      if (!edge || edge.value === null || edge.value === undefined) {
        var elementSource = element.dataset && (element.dataset.edgeSource || element.dataset.source);
        var elementDestination = element.dataset && (element.dataset.edgeDestination || element.dataset.destination);
        edge = edges.find(function (candidate) {
          return (candidate.source || candidate.from) === elementSource &&
            (candidate.destination || candidate.to) === elementDestination;
        }) || edge;
      }
      var textValue = edgeDescription(edge, data.range);
      if (edge && (semanticVersionForEdge(edge) || (edge.value !== null && edge.value !== undefined))) {
        setText(element, textValue);
        element.setAttribute('aria-label', textValue);
      }
      if (edge && edge.basis) element.setAttribute('data-basis', edge.basis);
      if (edge && edge.unit) element.setAttribute('data-unit', edge.unit);
      bindEdge(element);
    });
    // Some lightweight preview DOMs do not expose querySelectorAll on the
    // graph container.  Retain the original controls so a mode round-trip
    // still updates their accessible text even if the renderer rebuilt the
    // container meanwhile.
    retainedGraphEdges.forEach(function (element) {
      var source = element.dataset && (element.dataset.edgeSource || element.dataset.source);
      var destination = element.dataset && (element.dataset.edgeDestination || element.dataset.destination);
      var match = edges.find(function (candidate) {
        return (candidate.source || candidate.from) === source &&
          (candidate.destination || candidate.to) === destination;
      });
      if (match) {
        var retainedText = edgeDescription(match, data.range);
        setText(element, retainedText);
        element.setAttribute('aria-label', retainedText);
      }
    });
    var nodes = Array.isArray(graph.nodes) ? graph.nodes.slice() : [];
    nodes.sort(function (a, b) {
      var aIndex = nodeOrder.indexOf(a.id);
      var bIndex = nodeOrder.indexOf(b.id);
      return (aIndex < 0 ? nodeOrder.length : aIndex) - (bIndex < 0 ? nodeOrder.length : bIndex);
    });
    renderDiagramNodes(nodes);

    var represented = {};
    existing.forEach(function (element) {
      var source = element.dataset && (element.dataset.edgeSource || element.dataset.source);
      var destination = element.dataset && (element.dataset.edgeDestination || element.dataset.destination);
      represented[source + '|' + destination] = true;
    });
    var pairCounts = {};
    edges.forEach(function (edge) {
      var pair = (edge.source || edge.from) + '|' + (edge.destination || edge.to);
      pairCounts[pair] = (pairCounts[pair] || 0) + 1;
    });
    var pairSeen = {};
    edges.forEach(function (edge) {
      var source = edge.source || edge.from;
      var destination = edge.destination || edge.to;
      var pair = source + '|' + destination;
      var edgeIndex = pairSeen[pair] || 0;
      pairSeen[pair] = edgeIndex + 1;
      var key = edgeIdentity(edge);
      if (!represented[key] && !represented[pair]) {
        var control = edgeControl(edge, 'audience-edge audience-edge-track', edgeStyle(edge, edgeIndex, pairCounts[pair]));
        setText(control, edgeDescription(edge, data.range));
        control.setAttribute('aria-label', edgeDescription(edge, data.range));
        control.__audienceGenerated = true;
        append(graphContainer, control);
        generatedGraphElements.push(control);
        bindEdge(control);
      }
    });
    if (!edges.length && !serverRenderedEdges.length) {
      append(graphContainer, makeElement('p', 'audience-empty', localeCopy().noEdges));
    }
    renderEdgeList(edges);

    renderIndirect(indirect);
    applySurfaceSearch();
  }

  function renderIndirect(indirect, page, source, token) {
    if (!indirectContainer) return;
    if (!indirect.length) {
      indirectContainer.hidden = true;
      return;
    }
    indirectContainer.hidden = false;
    if (indirectContainer.replaceChildren) indirectContainer.replaceChildren();
    append(indirectContainer, makeElement('h3', 'audience-subheading', localeCopy().indirect));
    var list = append(indirectContainer, makeElement('ul', 'audience-indirect-list'));
    indirect.forEach(function (edge) {
      var item = append(list, makeElement('li', 'audience-indirect-item'));
      if (readOnly && edge.via && edge.denominatorBasis) {
        var isEnglish = root.dataset.audienceLocale === 'en';
        var summary = append(item, makeElement('button', 'flow-estimate', edgeLabel(edge) + ' | ' + basisText(edge.basis) + ' ' + edgeValue(edge)));
        summary.setAttribute('type', 'button');
        var note = append(item, makeElement('small', 'audience-indirect-evidence'));
        var base = edge.denominatorBasis === 'sessions' ? localeCopy().sessions : localeCopy().inbound;
        var calculation = valueText(edge.incoming, 'sessions') + ' × ' + valueText(edge.outgoing, 'clicks') + ' / ' + valueText(edge.denominator, '') + ' ' + base;
        var reasons = {
          'incompatible-scope': isEnglish ? 'Different populations or time zones.' : 'Las poblaciones o zonas horarias difieren.',
          'missing-positive-denominator': isEnglish ? 'No positive denominator.' : 'El denominador es cero o falta.',
          'missing-compatible-cohort': isEnglish ? 'Incomplete period.' : 'Falta cobertura del período.'
        };
        var explanation = edge.reason ? reasons[edge.reason]
          : (isEnglish ? 'Assumes the average click rate at ' : 'Usa la tasa media de clics de ') + surfaceText(edge.via) + '.';
        if (edge.denominatorBasis === 'sessions' && Number.isFinite(edge.arrivals) && Number.isFinite(edge.denominator) && edge.arrivals !== edge.denominator) {
          explanation += ' ' + localeCopy().inbound + ' ' + edge.arrivals + '. ' + localeCopy().discrepancy + ' ' + valueText(edge.arrivals - edge.denominator, 'sessions') + '.';
        }
        setText(note, [calculation, explanation, edge.start, edge.end, edge.timeZone, languageText(edge.language)].join(' | '));
        summary.setAttribute('aria-expanded', 'false');
        note.hidden = true;
        summary.addEventListener('click', function () {
          note.hidden = !note.hidden;
          summary.setAttribute('aria-expanded', String(!note.hidden));
          if (!note.hidden && edgeDetail) {
            setText(edgeDetail, summary.textContent + ' | ' + note.textContent);
            edgeDetail.setAttribute('data-persistent', 'true');
          }
        });
        return;
      }
      append(item, makeElement('strong', '', edgeLabel(edge)));
      append(item, makeElement('span', '', ' · ' + edgeValue(edge) + ' · ' + basisText(edge.basis)));
      var evidence = [localeCopy().assumptionNames ? localeCopy().assumptionNames[edge.assumption] || localeCopy().unknown : localeCopy().unknown,
        localeCopy().matchedCohort + ': ' + indirectCohortText(edge)];
      if (Number.isFinite(edge.incoming)) evidence.push(localeCopy().incoming + ': ' + valueText(edge.incoming, 'sessions'));
      if (Number.isFinite(edge.outgoing)) evidence.push(localeCopy().outgoing + ': ' + valueText(edge.outgoing, 'clicks'));
      if (Number.isFinite(edge.numerator)) evidence.push(localeCopy().outboundEvidence + ': ' + valueText(edge.numerator, 'clicks'));
      if (Number.isFinite(edge.arrivals)) evidence.push(localeCopy().inbound + ': ' + valueText(edge.arrivals, 'sessions'));
      if (Number.isFinite(edge.denominator)) evidence.push(localeCopy().denominator + ': ' + valueText(edge.denominator, 'sessions'));
      if (edge.denominatorBasis) evidence.push(localeCopy().basis + ': ' + text(edge.denominatorBasis));
      if (Number.isFinite(edge.incoming) && Number.isFinite(edge.arrivals) && edge.incoming !== edge.arrivals) {
        evidence.push(localeCopy().discrepancy + ': ' + valueText(edge.arrivals - edge.incoming, 'sessions'));
      }
      if (Number.isFinite(edge.rate)) evidence.push(localeCopy().rate + ': ' + rateText(edge.rate) + ' ' + localeCopy().units.clicks + '/' + localeCopy().units.sessions);
      append(item, makeElement('small', 'audience-indirect-evidence', ' · ' + evidence.join(' · ')));
      if (edge.status === 'unknown' || edge.value === null || edge.value === undefined) {
        append(item, makeElement('small', 'is-unknown', ' · ' + localeCopy().unknown));
      }
    });
    var nextCursor = page && (page.nextCursor || page.next);
    if (nextCursor && source && token === detailRequestSequence) {
      var more = append(indirectContainer, makeElement('button', 'audience-source-history-more', localeCopy().moreHistory));
      more.setAttribute('type', 'button');
      more.addEventListener('click', function () {
        if (more.disabled) return;
        more.disabled = true;
        requestHistoryPanel('paths', { source: source, history: nextCursor }, token)
          .finally(function () { more.disabled = false; });
      });
    }
  }

  function renderNodes(data) {
    if (!nodeList) return;
    var nodes = data.graph && Array.isArray(data.graph.nodes) ? data.graph.nodes.slice() : [];
    nodes.sort(function (a, b) {
      var aIndex = nodeOrder.indexOf(a.id);
      var bIndex = nodeOrder.indexOf(b.id);
      return (aIndex < 0 ? nodeOrder.length : aIndex) - (bIndex < 0 ? nodeOrder.length : bIndex);
    });
    if (nodeList.replaceChildren) nodeList.replaceChildren();
    if (!nodes.length) {
      append(nodeList, makeElement('li', 'audience-empty', localeCopy().noData));
      return;
    }
    var focusTarget = null;
    nodes.forEach(function (node) {
      var item = append(nodeList, makeElement('li', 'audience-node'));
      var heading = append(item, makeElement('button', 'audience-node-button', text(node.label, node.id)));
      heading.setAttribute('type', 'button');
      heading.setAttribute('data-audience-node', text(node.id));
      heading.setAttribute('data-node-id', text(node.id));
      heading.setAttribute('aria-label', localeCopy().selectedNode + ': ' + text(node.label, node.id));
      if (selectedNodeId === node.id) {
        heading.setAttribute('aria-current', 'true');
        focusTarget = heading;
      }
      heading.addEventListener('click', function () {
        selectedNodeFocus = heading;
        selectedNodeFocusId = node.id;
        selectNode(node);
      });
      var metrics = Array.isArray(node.metrics) ? node.metrics : [];
      if (metrics.length) {
        var metricList = append(item, makeElement('ul', 'audience-node-metrics'));
        metrics.forEach(function (metric) {
          var metricItem = append(metricList, makeElement('li', 'audience-node-metric'));
          append(metricItem, makeElement('span', 'metric-label', metricLabel(metric)
            + ' · ' + categoryText(metric.category)));
          append(metricItem, makeElement('span', 'metric-value', displayMeasurement(metric.value, metric.unit, semanticV5 && metric.value && typeof metric.value === 'object')));
          var metricEvidence = [];
          if (metric.coverage) metricEvidence.push(coverageText(metric.coverage));
          if (metric.status && metric.status !== 'complete') metricEvidence.push(localeCopy().reportStatus + ': ' + coverageText(metric.status));
          if (metric.language) metricEvidence.push(languageText(metric.language));
          if (metric.breakdown && typeof metric.breakdown === 'object') {
            var breakdownValues = Object.keys(metric.breakdown).map(function (key) { return metric.breakdown[key]; });
            var typedBreakdown = semanticV5 && breakdownValues.some(function (value) { return value && typeof value === 'object'; });
            var breakdownText = formatObservationBreakdown(metric, typedBreakdown);
            if (breakdownText) metricEvidence.push(breakdownText);
          }
          if (metric.report === 'visitors' || ['ga4-new', 'ga4-returning', 'ga4-unassigned'].includes(metric.label)) {
            metricEvidence.push(languageText('all'));
          }
          if (metric.cohortStart && metric.cohortEnd) {
            metricEvidence.push(localeCopy().postPeriod + ' ' + metric.cohortStart + '–' + metric.cohortEnd);
          }
          if (Array.isArray(metric.windows) && metric.windows.length) {
            metric.windows.forEach(function (window) {
              metricEvidence.push(localeCopy().reportInterval + ': ' + window.startDate + '–' + window.endDate + ' (' + window.timeZone + ')');
            });
            if (metric.observedAt) metricEvidence.push(localeCopy().observedAt + ': ' + metric.observedAt);
          } else if (metric.start && metric.end) metricEvidence.push(localeCopy().reportInterval + ': ' + metric.start + '–' + metric.end);
          else if (metric.observedAt) metricEvidence.push(localeCopy().observedAt + ': ' + metric.observedAt);
          if (metric.report === 'visitors' && metric.observedAt) {
            metricEvidence.push(localeCopy().observedAtLabel + ': ' + metric.observedAt);
          }
          if (metric.latest && typeof metric.latest === 'object' && (metric.report !== 'visitors' || metric.value == null)) {
            var latest = metric.latest;
            var latestText = semanticV5 ? metricLatestText(metric, latest)
              : text(latest.start || latest.startDate, localeCopy().unknown) + '–' + text(latest.end || latest.endDate, localeCopy().unknown)
                + ' · ' + valueText(latest.value, latest.unit || metric.unit)
                + ' · ' + coverageText(latest.coverage)
                + (latest.observedAt ? ' · ' + latest.observedAt : '')
                + (latest.timeZone ? ' · ' + latest.timeZone : '');
            metricEvidence.push(localeCopy().reportInterval + ': ' + latestText);
          }
          if (metric.value === null || metric.value === undefined || metric.value === 'unknown') {
            metricEvidence.push(localeCopy().missingMetric);
          }
          if (metricEvidence.length) append(metricItem, makeElement('small', '', ' · ' + metricEvidence.join(' · ')));
          if (readOnly && metric.report) {
            var reportButton = makeElement('button', 'audience-report-action', localeCopy().reportNames[metric.report] || metric.report);
            reportButton.setAttribute('type', 'button');
            reportButton.setAttribute('data-audience-report', metric.report);
            reportButton.setAttribute('data-source-id', node.id);
            reportButton.addEventListener('click', function () {
              cancelCandidateDetails();
              requestHistoryPanel('report', { source: node.id, report: metric.report }, detailRequestSequence);
            });
            append(metricItem, reportButton);
          }
        });
      } else {
        append(item, makeElement('p', 'metric-missing', localeCopy().missingMetric));
      }
    });
    applySurfaceSearch();
    if (selectedNodeFocusId && focusTarget && focusTarget.getAttribute('data-node-id') === selectedNodeFocusId && focusTarget.focus) {
      focusTarget.focus({ preventScroll: true });
      selectedNodeFocus = null;
      selectedNodeFocusId = null;
    }
  }

  function renderSeries(data) {
    if (!seriesContainer) return;
    var series = Array.isArray(data.series) ? data.series : [];
    if (seriesContainer.replaceChildren) seriesContainer.replaceChildren();
    var range = data && data.range || {};
    var seriesMeta = [range.start && range.end ? range.start + '–' + range.end : null,
      range.language ? languageText(range.language) : null,
      data && (data.observedAt || data.lastEvidence) ? localeCopy().observedAtLabel + ': ' + (data.observedAt || data.lastEvidence) : null]
      .filter(Boolean).join(' · ');
    if (seriesMeta) append(seriesContainer, makeElement('p', 'audience-source-history-meta', seriesMeta));
    if (!series.length) {
      append(seriesContainer, makeElement('p', 'audience-empty', localeCopy().noSeries));
      return;
    }
    var table = append(seriesContainer, makeElement('table', 'audience-series-table'));
    var head = append(table, makeElement('thead'));
    var headRow = append(head, makeElement('tr'));
    [localeCopy().date, localeCopy().views, localeCopy().sessions, localeCopy().inbound, localeCopy().clicks, localeCopy().coverage].forEach(function (label) {
      append(headRow, makeElement('th', '', label));
    });
    var body = append(table, makeElement('tbody'));
    series.forEach(function (row) {
      var tableRow = append(body, makeElement('tr'));
      append(tableRow, makeElement('th', '', text(row.date, localeCopy().unknown)));
      ['views', 'sessions', 'inbound', 'clicks'].forEach(function (key) {
        var source = row && row.measurements && typeof row.measurements === 'object' && own(row.measurements, key)
          ? row.measurements[key] : row && row[key];
        append(tableRow, makeElement('td', '', displayMeasurement(source, key, semanticV5 && source !== undefined && source !== null && typeof source === 'object')));
      });
      append(tableRow, makeElement('td', '', dailyCoverage(row, data)));
    });
  }

  function sourceHistoryValue(reportName, row) {
    if (row && typeof row === 'object') {
      var typed = historyMeasurement(row, reportName);
      if (typed) return typed;
    }
    if (reportName === 'traffic') return row.views;
    if (reportName === 'inbound' || reportName === 'sessions') return row.sessions;
    if (reportName === 'outbound') return row.clicks;
    if (reportName === 'verified-signups') return row.value;
    if (reportName === 'postStats') return row.webViews ?? row.views ?? row.value;
    if (reportName === 'emailActivity') return row.verifiedClicks ?? row.clicks ?? row.value;
    if (reportName === 'subscriptionSignups') return row.newSubscriptions ?? row.signups ?? row.value;
    if (reportName === 'subscriptionStock') return row.activeSubscriptions ?? row.subscriptions ?? row.value;
    if (reportName === 'counterSnapshot') return row.views ?? row.value;
    if (reportName === 'visitors') return row.value ?? row.users;
    return row.value;
  }

  function historyMeasurement(row, reportName) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    var candidates = [row.measurement, row.typedMeasurement, row.quantity, row.observation, row.result];
    if (row.value && typeof row.value === 'object' && !Array.isArray(row.value)) candidates.push(row.value);
    var fieldName = ({ traffic: 'views', sessions: 'sessions', inbound: 'sessions', outbound: 'clicks',
      postStats: 'webViews', emailActivity: 'verifiedClicks', subscriptionSignups: 'newSubscriptions',
      subscriptionStock: 'activeSubscriptions', counterSnapshot: 'views' })[reportName];
    if (fieldName && row[fieldName] && typeof row[fieldName] === 'object' && !Array.isArray(row[fieldName])) {
      candidates.push(row[fieldName]);
    }
    var candidate = candidates.find(function (value) {
      return value && typeof value === 'object' && !Array.isArray(value) &&
        (Object.hasOwn(value, 'value') || Object.hasOwn(value, 'knownValue') || Object.hasOwn(value, 'unit'));
    });
    var hasOwnMeasurementFields = Object.hasOwn(row, 'value') &&
      (Object.hasOwn(row, 'status') || Object.hasOwn(row, 'quantityStatus') || Object.hasOwn(row, 'coverage')) &&
      (Object.hasOwn(row, 'unit') || Object.hasOwn(row, 'basis') || Object.hasOwn(row, 'period') ||
        Object.hasOwn(row, 'periodStart') || Object.hasOwn(row, 'language') || Object.hasOwn(row, 'population'));
    if (!candidate && hasOwnMeasurementFields) candidate = row;
    if (!candidate) return null;
    // Legacy observation rows still carry a scalar value with only the fields
    // that family historically exposed. Treat the row as a v6 measurement
    // only when its complete contract is present; an explicit nested quantity
    // is always handled as its own candidate below.
    if (candidate === row && !measurementOwnFields(row, true)) return null;
    // A v6 row may carry the normalized quantity beside edition metadata.
    // Complete it only with fields from that same row; never borrow a parent
    // report's unit or status.
    if (candidate !== row && hasOwnMeasurementFields) {
      return Object.assign({}, row, candidate, {
        value: Object.hasOwn(candidate, 'value') ? candidate.value : row.value
      });
    }
    return candidate;
  }

  function historyMeasurementText(row, reportName, unit) {
    if (row && typeof row === 'object') {
      var nested = Array.isArray(row.measurements) ? row.measurements
        : Array.isArray(row.observations) ? row.observations
          : row.measurements && typeof row.measurements === 'object' ? Object.keys(row.measurements).map(function (key) {
            var value = row.measurements[key];
            return value && typeof value === 'object' ? Object.assign({ metric: key }, value) : { metric: key, value: value, unit: unit };
          }) : [];
      var nestedText = nested.map(function (item) {
        var value = historyMeasurementText(item, reportName, unit);
        if (!value && item && typeof item === 'object' && Object.hasOwn(item, 'value') &&
            (item.value === null || typeof item.value !== 'object')) value = valueText(item.value, item.unit || unit);
        if (!value) return null;
        return item && item.metric ? historyFieldLabel(item.metric) + ': ' + value : value;
      }).filter(Boolean);
      if (nestedText.length) return nestedText.join(' · ');
    }
    var measurement = historyMeasurement(row, reportName);
    if (!measurement) return null;
    if (semanticV5) {
      var formatted = formatMeasurement(measurement, { strict: true, fallbackUnit: unit });
      if (Object.hasOwn(measurement, 'knownValue') && measurement.value === null &&
          measurementOwnFields(measurement, true)) {
        formatted += ' · ' + localeCopy().recordedSubtotal + ': ' + valueText(measurement.knownValue, measurement.unit || unit);
      }
      return formatted;
    }
    var rawValue = Object.hasOwn(measurement, 'value') ? measurement.value : measurement.knownValue;
    return valueText(rawValue, measurement.unit || unit);
  }

  function historyFieldLabel(key) {
    var labels = localeCopy();
    return ({
      opens: labels.emailOpens, uniqueOpens: labels.emailUniqueOpens,
      verifiedClicks: labels.emailClicks, uniqueVerifiedClicks: labels.emailUniqueClicks,
      webViews: labels.webViews, providerId: labels.providerId,
      publicationId: labels.publicationId, promotionId: labels.promotionId
    })[key] || key;
  }

  function sourceHistoryValueText(reportName, row, unit) {
    var typedText = historyMeasurementText(row, reportName, unit);
    if (typedText) {
      if (reportName === 'postStats' && row && row.email && typeof row.email === 'object') {
        var emailText = Object.keys(row.email).sort().filter(function (key) {
          return Number.isFinite(row.email[key]);
        }).map(function (key) { return historyFieldLabel(key) + ': ' + valueText(row.email[key], 'events'); }).join(' · ');
        if (emailText) typedText += ' · ' + emailText;
      }
      return typedText;
    }
    if (semanticV5 && ['traffic', 'sessions', 'inbound', 'outbound', 'observation', 'robot-product'].includes(reportName) && row && typeof row === 'object') {
      var semanticValue = reportName === 'observation' && !own(row, 'value') ? row.originalValue : sourceHistoryValue(reportName, row);
      if (semanticValue && typeof semanticValue === 'object') return formatMeasurement(semanticValue, { strict: true });
      if (['observation', 'robot-product'].includes(reportName) &&
          (!own(row, 'unit') || row.unit === null || row.unit === '')) return measurementError();
      return valueText(semanticValue, row.unit || unit);
    }
    if (reportName === 'robot-product' || reportName === 'observation') {
      return valueText(row.value, row.unit || unit);
    }
    if (reportName === 'verified-signups' && row.value == null && Number.isSafeInteger(row.observedCount)) {
      return localeCopy().observedLowerBound + ' · ' + valueText(row.observedCount, unit);
    }
    if (reportName === 'postStats') {
      var postValues = [];
      if (row.metric && own(row, 'value')) return row.unit ? valueText(row.value, row.unit) : measurementError();
      var postViews = row.webViews ?? row.views ?? row.value;
      if (Number.isFinite(postViews)) postValues.push(valueText(postViews, 'views'));
      if (row.email && typeof row.email === 'object') Object.keys(row.email).sort().forEach(function (key) {
        if (Number.isFinite(row.email[key])) postValues.push(historyFieldLabel(key) + ': ' + valueText(row.email[key], 'events'));
      });
      return postValues.join(' · ') || valueText(null, unit);
    }
    if (reportName === 'emailActivity') {
      var emailValues = ['opens', 'uniqueOpens', 'verifiedClicks', 'uniqueVerifiedClicks'].filter(function (key) {
        return Number.isFinite(row[key]);
      }).map(function (key) { return historyFieldLabel(key) + ': ' + valueText(row[key], 'events'); }).join(' · ') || valueText(null, unit);
      if (emailValues !== valueText(null, unit)) return emailValues;
      return Number.isFinite(row.value) ? valueText(row.value, unit) : emailValues;
    }
    if (reportName === 'subscriptionSignups') {
      var signupValue = row.newSubscriptions ?? row.signups ?? row.value;
      var signup = Number.isFinite(signupValue) ? valueText(signupValue, 'subscriptions') : valueText(null, unit);
      return row.byStatus && typeof row.byStatus === 'object'
        ? signup + ' · ' + Object.keys(row.byStatus).sort().map(function (key) {
          return key + ': ' + valueText(row.byStatus[key], 'subscriptions');
        }).join(', ') : signup;
    }
    return valueText(sourceHistoryValue(reportName, row), unit);
  }

  function sourceHistoryUnit(reportName, report) {
    return report && report.unit || (reportName === 'traffic' ? 'views'
      : reportName === 'outbound' ? 'clicks'
      : reportName === 'verified-signups' ? 'verified-signups' : reportName === 'subscriptionStock' ? 'subscriptions'
        : reportName === 'postStats' ? 'views' : reportName === 'emailActivity' ? 'events' : reportName === 'counterSnapshot' ? 'views'
          : ['editions', 'promotions'].includes(reportName) ? 'items' : reportName === 'visitors' ? 'users' : 'sessions');
  }

  function sourceHistoryMeasuredZero(reportName, report) {
    return Boolean(report && ['traffic', 'sessions', 'inbound', 'outbound'].includes(reportName) &&
      report.coverage === 'complete' && report.measuredZero === true);
  }

  function sourceHistoryContext(row) {
    var parts = [];
    if (!row || typeof row !== 'object') return localeCopy().unknown;
    if (row.path) parts.push(row.path);
    if (row.id) parts.push(row.id);
    if (row.name) parts.push(row.name);
    if (row.publicationName) parts.push(row.publicationName);
    if (row.publicationId) parts.push(row.publicationId);
    if (row.book) parts.push(row.book);
    if (row.course) parts.push(row.course);
    if (row.recording) parts.push(row.recording);
    if (row.videoId) parts.push(row.videoId);
    if (row.sourceId) parts.push('← ' + row.sourceId);
    if (row.destinationId) parts.push('→ ' + row.destinationId);
    if (row.contentId) parts.push(row.contentId);
    if (row.title) parts.push(row.title);
    if (row.publication && typeof row.publication === 'object') {
      if (row.publication.title || row.publication.name) parts.push(row.publication.title || row.publication.name);
      if (row.publication.id) parts.push(localeCopy().publicationId + ': ' + row.publication.id);
      if (row.publication.providerId) parts.push(localeCopy().providerId + ': ' + row.publication.providerId);
      if (row.publication.url || row.publication.canonicalUrl) parts.push(row.publication.url || row.publication.canonicalUrl);
    }
    if (row.providerId || row.providerPostId) parts.push(localeCopy().providerId + ': ' + (row.providerId || row.providerPostId));
    if (row.editionId) parts.push(localeCopy().edition + ': ' + row.editionId);
    if (row.promotionId) parts.push(localeCopy().promotion + ': ' + row.promotionId);
    if (row.url) parts.push(row.url);
    if (row.canonicalUrl) parts.push(row.canonicalUrl);
    if (row.platform) parts.push(row.platform);
    if (row.channel) parts.push(row.channel);
    if (row.metric) parts.push(row.metric);
    if (row.kind) parts.push(row.kind);
    if (row.status) parts.push(row.status);
    if (row.basis) parts.push(basisText(row.basis));
    if (row.deliveryId) parts.push(row.deliveryId);
    if (Array.isArray(row.deliveryIds) && row.deliveryIds.length) parts.push(row.deliveryIds.join(', '));
    if (row.recordingId) parts.push(row.recordingId);
    if (Array.isArray(row.recordingIds) && row.recordingIds.length) parts.push(row.recordingIds.join(', '));
    if (row.newsletterPromotion && typeof row.newsletterPromotion === 'object') {
      parts.push(sourceHistoryContext(row.newsletterPromotion));
    }
    if (Array.isArray(row.newsletterPromotions) && row.newsletterPromotions.length) {
      parts.push(row.newsletterPromotions.map(function (promotion) {
        return promotion && (promotion.promotionId || promotion.id || promotion.providerId);
      }).filter(Boolean).join(', '));
    }
    if (row.window) parts.push(row.window);
    if (row.period && typeof row.period === 'object') {
      var periodStart = row.period.start || row.period.startDate;
      var periodEnd = row.period.endExclusive || row.period.end || row.period.endDate;
      if (periodStart || periodEnd) parts.push([periodStart, periodEnd].filter(Boolean).join(' - '));
    }
    if (!readOnly && (row.periodStart || row.periodEnd || row.endDate)) {
      parts.push(text(row.periodStart || row.date, localeCopy().unknown) + ' - ' + text(row.periodEnd || row.endDate, localeCopy().unknown));
    } else if (row.periodStart && !row.endDate) {
      parts.push(localeCopy().startDate + ': ' + row.periodStart);
    } else if (!row.periodStart && row.endDate) {
      parts.push(localeCopy().endDate + ': ' + row.endDate);
    }
    if (row.observedAt || row.collectedAt) parts.push(localeCopy().observedAtLabel + ': ' + (row.observedAt || row.collectedAt));
    if (row.timeZone) parts.push(row.timeZone);
    if (row.provenance) {
      if (typeof row.provenance === 'string') parts.push(row.provenance);
      else {
        ['source', 'reference', 'type', 'window'].forEach(function (key) {
          if (row.provenance[key]) parts.push(row.provenance[key]);
        });
      }
    }
    if (Array.isArray(row.attribution) && row.attribution.length) {
      parts.push(row.attribution.map(function (item) {
        return Object.keys(item).sort().map(function (key) { return key + ': ' + item[key]; }).join(', ');
      }).join(' · '));
    }
    if (row.medium) parts.push(row.medium);
    if (row.campaign) parts.push(row.campaign);
    if (Array.isArray(row.observedIntervals) && row.observedIntervals.length) {
      parts.push(row.observedIntervals.map(function (interval) { return interval.start + '–' + interval.end; }).join(', '));
    }
    return parts.join(' · ') || localeCopy().unknown;
  }

  function sourceHistoryRowCoverage(report, row) {
    if (row && row.coverage) return row.coverage;
    var date = row && (row.date || row.publishedAt && String(row.publishedAt).slice(0, 10) || row.asOf && String(row.asOf).slice(0, 10));
    if (!date || !report || !Array.isArray(report.receipts)) return report && report.coverage;
    var matching = report.receipts.filter(function (receipt) {
      return receipt && (!receipt.startDate || date >= receipt.startDate) && (!receipt.endDate || date <= receipt.endDate);
    });
    if (!matching.length) return report.coverage;
    var statuses = matching.map(function (receipt) {
      var partialDays = Array.isArray(receipt.partialDays) ? receipt.partialDays : [];
      if (receipt.reportStatus === 'unknown') return 'unknown';
      if (partialDays.includes(date)) return 'partial';
      return receipt.reportStatus || receipt.status || report.coverage;
    });
    if (statuses.includes('unknown') || statuses.includes('unavailable')) return 'unknown';
    if (statuses.includes('partial')) return 'partial';
    if (statuses.every(function (status) { return status === 'complete'; })) return 'complete';
    return report.coverage;
  }

  function requestSourceHistoryPage(context, retryAttempt) {
    var attempt = retryAttempt || 1;
    if (!context || context.sequence !== sourcePageSequence ||
        historicalResponse !== context.data && activeHistoryRenderIdentity !== context.data) return Promise.resolve();
    pendingSourcePage = context;
    sourcePageAttempt = attempt;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    sourcePageAbortController = controller;
    var params = new URLSearchParams(context.data.range || {});
    var offset = context.page.nextOffset;
    var cursor = context.page.nextCursor;
    params.set('history', cursor || [context.sourceId, context.reportName, offset, context.page.version].join('/'));
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch('/api/audience?' + params.toString(), options).then(function (response) {
      return (response && typeof response.json === 'function' ? response.json().catch(function () { return null; }) : Promise.resolve(null))
        .then(function (payload) {
          if (context.sequence !== sourcePageSequence ||
              historicalResponse !== context.data && activeHistoryRenderIdentity !== context.data) return null;
          if (response && response.status === 503 && ['database-resuming', 'database-busy'].includes(payload?.error)) {
            if (attempt < 6) {
              context.pageStatus.textContent = payload.error === 'database-resuming'
                ? localeCopy().forecastResuming : localeCopy().forecastBusy;
              sourcePageRetryTimer = setTimeout(function () {
                sourcePageRetryTimer = null;
                requestSourceHistoryPage(context, attempt + 1);
              }, publicationRetryDelay(response));
            } else {
              context.pageStatus.textContent = localeCopy().historyError;
            }
            return null;
          }
          if (response && response.status === 409) {
            context.reload = true;
            context.moreButton.textContent = localeCopy().historyReload;
            context.pageStatus.textContent = localeCopy().historyChanged;
            return null;
          }
          if (!response || !response.ok || !payload) throw new Error('history request failed');
          if (readOnly && response && response.ok && !candidateVersionIsCurrent(payload)) {
            context.pageStatus.textContent = localeCopy().calculationVersionError;
            return null;
          }
          var next = payload.page;
          var count = Array.isArray(payload.rows) ? payload.rows.length : 0;
          var expectedOffset = offset === undefined ? undefined : (offset + count < context.page.totalRows ? offset + count : null);
          var payloadVersions = candidateVersions(payload);
          if (Object.keys(payloadVersions).length && !sameCandidateVersions(payloadVersions, context.versions)) throw new Error('history cut changed');
          if (!count || !next || (context.page.version && next.version !== context.page.version) ||
              next.totalRows !== context.page.totalRows ||
              (cursor ? typeof next.nextCursor !== 'string' && next.nextCursor !== null :
                next.nextOffset !== expectedOffset) || (!cursor && offset + count > context.page.totalRows)) {
            throw new Error('history page changed: ' + JSON.stringify({ count: count, next: next, expectedOffset: expectedOffset, offset: offset, current: context.page }));
          }
          context.appendRows(payload.rows);
          context.page = next;
          if (context.setPage) context.setPage(next);
          context.pageStatus.textContent = '';
          if (cursor ? next.nextCursor === null : next.nextOffset === null) context.finish();
          return payload;
        });
    }).catch(function () {
      if (context.sequence === sourcePageSequence &&
          (historicalResponse === context.data || activeHistoryRenderIdentity === context.data)) {
        context.pageStatus.textContent = localeCopy().historyError;
      }
      return null;
    }).finally(function () {
      if (context.sequence === sourcePageSequence && sourcePageRetryTimer === null) {
        sourcePageAbortController = null;
        pendingSourcePage = null;
        context.moreButton.disabled = false;
      }
    });
  }

  function historyRowDate(row, reportName) {
    if (!row || typeof row !== 'object') return null;
    // `periodEnd` is the exclusive measurement boundary.  The table's
    // inclusive interval column uses the already-normalized `endDate` when a
    // reader provides it, while snapshots retain their observation date.
    var start = row.periodStart || row.startDate;
    var end = row.endDate;
    if (readOnly && start && end && start !== end) return String(start).slice(0, 10) + ' - ' + String(end).slice(0, 10);
    var date = row.date || (reportName === 'postStats' ? row.publishedAt : null) || row.asOf ||
      (readOnly ? row.observedAt : null);
    return date === null || date === undefined || date === '' ? null : String(date).slice(0, 10);
  }

  function sourceHistoryReportRows(report) {
    if (!report || typeof report !== 'object') return [];
    if (Array.isArray(report.rows)) return report.rows;
    if (Array.isArray(report.observations)) return report.observations;
    if (Array.isArray(report.measurements)) return report.measurements;
    return [];
  }

  function renderSourceHistory(data) {
    if (!sourceHistoryContainer) return;
    activeHistoryRenderIdentity = data;
    if (sourceHistoryContainer.replaceChildren) sourceHistoryContainer.replaceChildren();
    var history = data && data.sourceHistory && typeof data.sourceHistory === 'object' ? data.sourceHistory : {};
    var sourceIds = Object.keys(history);
    if (readOnly && !sourceIds.length && (!data?.graph?.nodes || data.graph.nodes.some(function (node) {
      return node.id === data.focus && node.metrics?.some(function (metric) { return metric.report === 'traffic'; });
    }))) {
      var reportActions = append(sourceHistoryContainer, makeElement('div', 'audience-source-history-actions'));
      var reportSource = text(data && data.focus, 'personal-site');
      var reportButton = makeElement('button', 'audience-report-action', localeCopy().reportNames.traffic || localeCopy().traffic);
      reportButton.setAttribute('type', 'button');
      reportButton.setAttribute('data-audience-report', 'traffic');
      reportButton.setAttribute('data-source-id', reportSource);
      reportButton.addEventListener('click', function () {
        cancelCandidateDetails();
        requestHistoryPanel('report', { source: reportSource, report: 'traffic' }, detailRequestSequence);
      });
      append(reportActions, reportButton);
    }
    if (!sourceIds.length) {
      append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().noSourceHistory));
      return;
    }
    var heading = append(sourceHistoryContainer, makeElement('h3', 'audience-subheading', localeCopy().sourceHistory));
    heading.setAttribute('data-source-history-heading', 'true');
    var rendered = 0;
    sourceIds.sort().forEach(function (sourceId) {
      var reports = history[sourceId] && typeof history[sourceId] === 'object' ? history[sourceId] : {};
      Object.keys(reports).sort().forEach(function (reportName) {
        var report = reports[reportName];
        var reportRows = sourceHistoryReportRows(report);
        if (!report || (!reportRows.length && !Array.isArray(report.rows) &&
            !Array.isArray(report.observations) && !Array.isArray(report.measurements))) return;
        var isArticleInventory = readOnly && articleInventoryReport(reportName);
        var details = append(sourceHistoryContainer, makeElement('details', 'audience-source-history-report'));
        var reportLabel = localeCopy().reportNames[reportName] || reportName;
        var summary = reportLabel + ' · ' + surfaceText(sourceId) + ' · ' + coverageText(report.coverage)
          + (report.status && report.status !== report.coverage ? ' · ' + localeCopy().reportStatus + ': ' + coverageText(report.status) : '');
        if (report.observedAt) summary += ' · ' + localeCopy().lastData + ': ' + report.observedAt;
        var summaryElement = append(details, makeElement('summary', '', summary));
        if (readOnly) {
          var reportAction = makeElement('button', 'audience-report-action', reportLabel);
          reportAction.setAttribute('type', 'button');
          reportAction.setAttribute('data-audience-report', reportName);
          reportAction.setAttribute('data-source-id', sourceId);
          reportAction.addEventListener('click', function () {
            cancelCandidateDetails();
            requestHistoryPanel('report', { source: sourceId, report: reportName }, detailRequestSequence);
          });
          append(details, reportAction);
        }
        var postCounters = reportName === 'postStats';
        var meta = postCounters ? [localeCopy().lifetimePostCounters] : [];
        if (readOnly) {
          details.open = true;
          meta.push.apply(meta, qualificationList(report.qualifications));
          if (report.basis === 'catalog') meta.push(root.dataset.audienceLocale === 'en' ? 'Current catalog' : 'Catálogo actual');
        }
        if (report.startDate || report.endDate) meta.push((postCounters ? (readOnly ? localeCopy().capturePeriod : localeCopy().postPeriod) : localeCopy().reportInterval) + ' '
          + text(report.startDate, localeCopy().unknown) + '–' + text(report.endDate, localeCopy().unknown));
        if (report.timeZone) meta.push(localeCopy().timeZone + ': ' + report.timeZone);
        if (meta.length) append(details, makeElement('p', 'audience-source-history-meta', meta.join(' · ')));
        if (isArticleInventory) append(details, makeElement('p', 'audience-source-history-meta', localeCopy().articleInventoryIntro));
        if (sourceId === 'donde-aprendo-aws' && reportName === 'verified-signups' &&
            report.rows.some(function (row) { return row.date === '2026-12-07' && row.observedCount >= 2; })) {
          append(details, makeElement('p', 'audience-source-history-meta', localeCopy().controlledSignupNote));
        }
        var selectedRange = data && data.range && typeof data.range === 'object' ? data.range : {};
        var firstRobotDaySelected = (!selectedRange.start || selectedRange.start <= '2026-12-07') &&
          (!selectedRange.end || selectedRange.end >= '2026-12-07');
        if (sourceId === 'robot-runner' && reportName === 'traffic' && firstRobotDaySelected && (readOnly && report.partialDays?.includes('2026-12-07') || Array.isArray(report.receipts) &&
            report.receipts.some(function (receipt) {
              return receipt && receipt.startDate <= '2026-12-07' && receipt.endDate >= '2026-12-07' &&
                Array.isArray(receipt.partialDays) && receipt.partialDays.includes('2026-12-07') &&
                Array.isArray(receipt.qualifications) && receipt.qualifications.includes('partial-day-overlap');
            }))) {
          append(details, makeElement('p', 'audience-source-history-meta', localeCopy().robotFirstDay));
        }
        var rows = reportRows;
        var unit = sourceHistoryUnit(reportName, report);
        if (!rows.length && sourceHistoryMeasuredZero(reportName, report)) {
          append(details, makeElement('p', 'audience-source-history-zero', valueText(0, unit)));
          rendered += 1;
          return;
        }
        if (!rows.length) {
          append(details, makeElement('p', 'audience-empty', isArticleInventory ? localeCopy().articleNoInventory : localeCopy().noData));
          rendered += 1;
          return;
        }
        var table = append(details, makeElement('table', 'audience-source-history-table'));
        var head = append(table, makeElement('thead'));
        var headRow = append(head, makeElement('tr'));
        var headers = isArticleInventory
          ? [localeCopy().title, localeCopy().language, localeCopy().articleDates, localeCopy().articleId, localeCopy().context]
          : [postCounters ? localeCopy().postDate : localeCopy().date, localeCopy().language, localeCopy().value, localeCopy().coverage, localeCopy().context];
        headers.forEach(function (label) {
          append(headRow, makeElement('th', '', label));
        });
        var body = append(table, makeElement('tbody'));
        var appendRows = function (batch) {
          batch.forEach(function (row) {
            if (isArticleInventory) {
              articleInventoryRow(body, row, sourceId, reportName);
              return;
            }
            var tr = append(body, makeElement('tr'));
            var date = historyRowDate(row, reportName);
            append(tr, makeElement('th', '', text(date, localeCopy().unknown)));
            append(tr, makeElement('td', '', languageText(reportName === 'visitors' ? 'all' : row.language)));
            var value = sourceHistoryValue(reportName, row);
            var valueLabel = sourceHistoryValueText(reportName, row, unit);
            if (reportName === 'verified-signups' && value === null && Number.isFinite(row.observedCount)) {
              valueLabel = valueText(row.observedCount, unit) + ' · ' + localeCopy().partial;
            }
            append(tr, makeElement('td', '', valueLabel));
            append(tr, makeElement('td', '', coverageText(sourceHistoryRowCoverage(report, row))));
            var context = reportName === 'visitors'
              ? metricLabel({ label: row.metric }) + ' | ' + localeCopy().observedAtLabel + ': ' + row.observedAt
              : sourceHistoryContext(row);
            if (postCounters && row.observedAt && row.observedAt !== report.observedAt) {
              context += ' · ' + localeCopy().observedAt + ' ' + row.observedAt;
            }
            append(tr, makeElement('td', '', context));
          });
        };
        var page = report.page;
        var pageCursor = page && page.nextCursor;
        var rowOffset = page ? rows.length : Math.min(rows.length, 200);
        appendRows(rows.slice(0, rowOffset));
        if ((page && (pageCursor || page.nextOffset)) || rowOffset < rows.length) {
          var moreButton = append(details, makeElement('button', 'audience-source-history-more', localeCopy().moreHistory));
          moreButton.setAttribute('type', 'button');
          var pageStatus = append(details, makeElement('p', 'audience-source-history-meta'));
          pageStatus.setAttribute('role', 'status');
          var finish = function () {
            if (document.activeElement === moreButton) summaryElement.focus();
            details.removeChild(moreButton);
          };
          var reload = false;
          moreButton.addEventListener('click', function () {
            if (moreButton.disabled) return;
            if (reload) return load();
            if (!page) {
              appendRows(rows.slice(rowOffset, rowOffset + 200));
              rowOffset += 200;
              if (rowOffset >= rows.length) finish();
              return;
            }
            moreButton.disabled = true;
            pageStatus.textContent = localeCopy().historyLoading;
            cancelSourcePageRequest();
            var sequence = sourcePageSequence;
            var context = {
              data: data, sourceId: sourceId, reportName: reportName, page: page,
              versions: data.versions, moreButton: moreButton, pageStatus: pageStatus,
              appendRows: appendRows,
              finish: finish,
              sequence: sequence,
              setPage: function (next) {
                page = next;
                pageCursor = next && next.nextCursor;
              },
              get reload() { return reload; },
              set reload(value) {
                reload = value;
                if (value) moreButton.textContent = localeCopy().historyReload;
              }
            };
            return requestSourceHistoryPage(context, 1);
          });
        }
        rendered += 1;
      });
    });
    if (!rendered) append(sourceHistoryContainer, makeElement('p', 'audience-empty', localeCopy().noSourceHistory));
  }

  function totalFor(series, key) {
    var total = 0;
    var known = false;
    series.forEach(function (row) {
      if (typeof row[key] === 'number' && Number.isFinite(row[key])) {
        total += row[key];
        known = true;
      }
    });
    return known ? total : null;
  }

  function measurementFamilies(data) {
    var value = data && (data.measurements || data.measurementFamilies || data.families || data.sourceMetrics);
    if (!value) return [];
    if (Array.isArray(value)) return value.map(function (row) {
      return { source: row.source || row.sourceId || row.surface || 'other-external', family: row.family || row.report || row.label || 'measurement', rows: Array.isArray(row.rows) ? row.rows : [row] };
    });
    if (typeof value !== 'object') return [];
    var entries = [];
    Object.keys(value).forEach(function (source) {
      var families = value[source];
      if (Array.isArray(families)) {
        entries.push({ source: source, family: 'measurements', rows: families });
        return;
      }
      if (!families || typeof families !== 'object') return;
      Object.keys(families).forEach(function (family) {
        var item = families[family];
        var rows = Array.isArray(item) ? item : item && Array.isArray(item.rows) ? item.rows : [item];
        entries.push({ source: source, family: family, rows: rows, page: item && item.page });
      });
    });
    return entries;
  }

  function renderMeasurementFamilies(data) {
    if (!measurementsContainer) return;
    if (measurementsContainer.replaceChildren) measurementsContainer.replaceChildren();
    var entries = measurementFamilies(data);
    if (!entries.length) return;
    append(measurementsContainer, makeElement('h3', 'audience-subheading', localeCopy().measurements));
    var list = append(measurementsContainer, makeElement('div', 'audience-measurement-families'));
    entries.sort(function (a, b) { return (a.source + a.family).localeCompare(b.source + b.family); }).forEach(function (entry) {
      var details = append(list, makeElement('details', 'audience-measurement-family'));
      var summary = append(details, makeElement('summary', '', surfaceText(entry.source) + ' · ' + (localeCopy().reportNames[entry.family] || entry.family)));
      var rows = Array.isArray(entry.rows) ? entry.rows : [];
      if (!rows.length) append(details, makeElement('p', 'audience-empty', localeCopy().noFamilyData));
      rows.forEach(function (row) {
        if (!row || typeof row !== 'object') return;
        var parts = [];
        var value = Object.hasOwn(row, 'value') ? row.value : row.total;
        var typedText = historyMeasurementText(row, entry.family, row.unit);
        if (typedText) parts.push(typedText);
        else if (value !== undefined) parts.push(value && typeof value === 'object'
          ? measurementError() : valueText(value, row.unit));
        if (!typedText && (row.status || row.coverage)) parts.push(coverageText(row.status || row.coverage));
        if (!typedText && row.language) parts.push(languageText(row.language));
        ['title', 'name', 'id', 'publicationId', 'deliveryId', 'recordingId', 'kind'].forEach(function (key) {
          if (row[key] !== undefined && row[key] !== null && row[key] !== '') parts.push(String(row[key]));
        });
        if (row.startDate || row.endDate || row.start || row.end) parts.push(text(row.startDate || row.start, localeCopy().unknown) + '–' + text(row.endDate || row.end, localeCopy().unknown));
        if (row.observedAt || row.collectedAt) parts.push(localeCopy().observedAtLabel + ': ' + (row.observedAt || row.collectedAt));
        if (!typedText && row.basis) parts.push(basisText(row.basis));
        var context = sourceHistoryContext(row);
        if (context !== localeCopy().unknown) parts.push(context);
        append(details, makeElement('p', 'audience-source-history-meta', parts.join(' · ') || localeCopy().noFamilyData));
      });
      var nextCursor = entry.page && (entry.page.nextCursor || entry.page.next);
      if (nextCursor && readOnly) {
        var more = append(details, makeElement('button', 'audience-source-history-more', localeCopy().moreHistory));
        more.setAttribute('type', 'button');
        more.addEventListener('click', function () {
          if (more.disabled) return;
          more.disabled = true;
          var token = detailRequestSequence;
          requestHistoryPanel('report', { source: entry.source, report: entry.family, history: nextCursor }, token)
            .finally(function () { more.disabled = false; });
        });
      }
    });
  }

  function dailyCoverage(row, data) {
    var value = row.coverage || data.coverage && data.coverage.traffic;
    if (!value || typeof value !== 'object') return coverageText(value);
    return Object.keys(value).map(function (key) {
      var status = row.status && row.status[key];
      return metricText(key) + ': ' + coverageText(value[key])
        + (status && status !== value[key] ? ' (' + localeCopy().reportStatus + ': ' + coverageText(status) + ')' : '');
    }).join(' · ');
  }

  function renderTotals(data) {
    if (!totalsContainer) return;
    if (totalsContainer.replaceChildren) totalsContainer.replaceChildren();
    var series = Array.isArray(data.series) ? data.series : [];
    var totals = data.totals && typeof data.totals === 'object' ? data.totals : {};
    var list = append(totalsContainer, makeElement('dl', 'audience-totals-list'));
    ['views', 'sessions', 'inbound', 'clicks'].forEach(function (key) {
      var value = Object.hasOwn(totals, key) ? totals[key] : totalFor(series, key);
      var item = append(list, makeElement('div', 'audience-total'));
      append(item, makeElement('dt', '', metricText(key)));
      append(item, makeElement('dd', '', displayMeasurement(value, key, semanticV5 && value && typeof value === 'object')));
    });
  }

  function renderCoverage(data) {
    if (!coverageContainer) return;
    if (coverageContainer.replaceChildren) coverageContainer.replaceChildren();
    var coverage = data.coverage && typeof data.coverage === 'object' ? data.coverage : {};
    var reports = data.versions && data.versions.reports && typeof data.versions.reports === 'object'
      ? data.versions.reports : {};
    if (readOnly && data.focus && data.graph?.nodes) {
      var metrics = data.graph.nodes.find(function (node) { return node.id === data.focus; })?.metrics || [];
      var detailList = append(coverageContainer, makeElement('ul', 'audience-receipt-list'));
      metrics.forEach(function (metric) {
        var item = append(detailList, makeElement('li', 'audience-receipt'));
        var key = metric.report || metric.label;
        var label = localeCopy().reportNames[metric.label] || metricText(metric.label);
        var parts = [label, metric.basis === 'catalog' ?
          (root.dataset.audienceLocale === 'en' ? 'Current catalog' : 'Catálogo actual') : coverageText(coverage[metric.label] || metric.coverage)];
        if (metric.observedAt) parts.push(localeCopy().lastData + ' ' + metric.observedAt);
        if (metric.timeZone) parts.push(metric.timeZone);
        if (metric.qualifications) parts.push(qualificationList(metric.qualifications).join(', '));
        var action = append(item, makeElement('button', 'audience-report-action', parts.filter(Boolean).join(' | ')));
        action.setAttribute('type', 'button');
        action.setAttribute('data-audience-report', key);
        action.setAttribute('data-source-id', data.focus);
        action.addEventListener('click', function () {
          cancelCandidateDetails();
          requestHistoryPanel('report', { source: data.focus, report: key }, detailRequestSequence);
        });
      });
      if (!metrics.length) setText(detailList, localeCopy().noReport);
      var en = root.dataset.audienceLocale === 'en';
      var rules = en ? {
        'personal-site': 'Language follows the path. /es and its subpaths are Spanish. Other known paths are English. Activation tests excluded.',
        'donde-aprendo-aws': 'Language inferred from /blog/ article paths (Spanish).',
        'aws-for-engineers': 'Language inferred from /blog/ article paths (English).',
        'simple-aws': 'Language inferred from /p/ article paths (English).',
        'robot-runner': 'Language comes from the recorded event.'
      } : {
        'personal-site': 'El idioma se infiere de la ruta. /es y sus subrutas indican español. Las demás rutas conocidas indican inglés. Se excluyen las pruebas de activación.',
        'donde-aprendo-aws': 'Se infiere español en las rutas de artículos de /blog/.',
        'aws-for-engineers': 'Se infiere inglés en las rutas de artículos de /blog/.',
        'simple-aws': 'Se infiere inglés en las rutas de artículos de /p/.',
        'robot-runner': 'El idioma proviene del evento registrado.'
      };
      if (Object.hasOwn(rules, data.focus)) {
        append(coverageContainer, makeElement('p', 'muted', rules[data.focus]));
        if (data.focus !== 'personal-site') append(coverageContainer, makeElement('p', 'muted', en
          ? 'Validation campaigns may be included.' : 'Puede incluir campañas de validación.'));
      }
      if (data.focus === 'robot-runner' && data.range.start <= '2026-12-07' && data.range.end >= '2026-12-07') {
        append(coverageContainer, makeElement('p', 'muted', localeCopy().robotFirstDay));
      }
      var sessions = metrics.find(function (m) { return m.label === 'sessions'; })?.value;
      var arrivals = metrics.find(function (m) { return m.label === 'inbound'; })?.value;
      if (data.range?.language === 'all' && Number.isFinite(sessions) && Number.isFinite(arrivals) && arrivals !== sessions) {
        append(coverageContainer, makeElement('p', '', localeCopy().discrepancy + ': ' + valueText(arrivals - sessions, 'sessions')));
      }
      return;
    }
    var reportDetails = append(coverageContainer, makeElement('div', 'audience-report-coverage'));
    Object.keys(localeCopy().reportNames).forEach(function (key) {
      var detail = append(reportDetails, makeElement('details', 'audience-report'));
      var receipts = Array.isArray(reports[key]) ? reports[key] : [];
      var latest = receipts.filter(function (receipt) { return receipt.observedAt; }).sort(function (a, b) {
        return String(b.observedAt).localeCompare(String(a.observedAt));
      })[0];
      var summaryText = localeCopy().reportNames[key] + ' · ' + coverageText(coverage[key]);
      if (latest) summaryText += ' · ' + localeCopy().lastData + ': ' + latest.observedAt;
      append(detail, makeElement('summary', '', summaryText));
      if (!receipts.length) {
        append(detail, makeElement('p', 'audience-empty', localeCopy().noReport));
        return;
      }
      var receiptList = append(detail, makeElement('ul', 'audience-receipt-list'));
      receipts.forEach(function (receipt) {
        var parts = [text(receipt.month, localeCopy().unknown), localeCopy().reportStatus + ': ' + coverageText(receipt.status)];
        if (receipt.startDate || receipt.endDate) {
          parts.push(localeCopy().reportInterval + ': ' + text(receipt.startDate, localeCopy().unknown)
            + '–' + text(receipt.endDate, localeCopy().unknown));
        }
        parts.push(localeCopy().lastData + ': ' + text(receipt.observedAt, localeCopy().unknown));
        var qualifications = qualificationList(receipt.qualifications);
        if (qualifications.length) parts.push(localeCopy().qualification + ': ' + qualifications.join(', '));
        if (Array.isArray(receipt.partialDays) && receipt.partialDays.length) {
          parts.push(receipt.partialDays.length + ' ' + localeCopy().partialDays);
        }
        append(receiptList, makeElement('li', 'audience-receipt', parts.join(' · ')));
      });
    });
    var discrepancies = data && (data.discrepancies || data.coverage && data.coverage.discrepancies);
    if (discrepancies && typeof discrepancies === 'object') {
      var items = Array.isArray(discrepancies) ? discrepancies : Object.keys(discrepancies).map(function (key) {
        return { label: key, value: discrepancies[key] };
      });
      if (items.length) {
        append(coverageContainer, makeElement('h4', 'published-reach-heading', localeCopy().discrepancy));
        var list = append(coverageContainer, makeElement('ul', 'audience-receipt-list'));
        items.forEach(function (item) {
          var label = item.label || item.kind || item.metric || localeCopy().unknown;
          var value = item.value !== undefined ? item.value : item;
          append(list, makeElement('li', 'audience-receipt', label + ': ' + text(value, localeCopy().unknown)));
        });
      }
    }
  }

  function renderComparison(data) {
    if (!comparisonContainer) return;
    if (comparisonContainer.replaceChildren) comparisonContainer.replaceChildren();
    var comparison = data.publicComparison || data.comparison || {};
    var state = ownerComparisonStatus(data);
    var label = state === 'up-to-date' ? localeCopy().upToDate
      : state === 'pending' ? localeCopy().pending : localeCopy().unverified;
    append(comparisonContainer, makeElement('strong', 'comparison-state state-' + state, label));
    var detail = [];
    if (comparison.currentAt) detail.push(localeCopy().current + ': ' + comparison.currentAt);
    if (comparison.publishedAt) detail.push(localeCopy().published + ': ' + comparison.publishedAt);
    if (comparison.checkedAt) detail.push(localeCopy().checking + ': ' + comparison.checkedAt);
    var summary = data.publicSummary || data.public || {};
    if (summary.publishedAt && !comparison.publishedAt) detail.push(localeCopy().published + ': ' + summary.publishedAt);
    if (detail.length) append(comparisonContainer, makeElement('p', '', detail.join(' · ')));
    if (readOnly && publicationStatusMessage) {
      append(comparisonContainer, makeElement('p', 'audience-panel-status', publicationStatusMessage));
    }
    if (readOnly && historyLoadMessage) {
      append(comparisonContainer, makeElement('p', 'audience-panel-status', historyLoadMessage));
    }
    var reach = summary.groups && summary.groups.contentReach;
    var selectedLanguage = data.range && data.range.language || 'all';
    var renderReach = function (group, title) {
      var results = group && Array.isArray(group.results) ? group.results : [];
      var selectedResults = results.filter(function (result) { return result.language === selectedLanguage; });
      if (!selectedResults.length) selectedResults = results.filter(function (result) { return result.language === 'all'; });
      if (!selectedResults.length) return false;
      append(comparisonContainer, makeElement('h4', 'published-reach-heading', title));
      var renderResults = function (results) {
        var list = append(comparisonContainer, makeElement('ul', 'published-reach-list'));
        results.forEach(function (result) {
        var interval = result.interval || {};
        var start = result.startDate || interval.startDate || interval.start;
        var end = result.endDate || interval.endDate || interval.end;
        var period = periodText(result.period);
        // The recorded total and the selected public windows keep their own
        // dates.  YTD is a named aggregate rather than the private History
        // range, so do not expose its start as if it were the selected cut.
        var dateText = start && end && result.period !== 'ytd' ? ' · ' + start + '–' + end : '';
        if (!start && result.observedAt) dateText = ' · ' + result.observedAt;
        var resultValue = Object.hasOwn(result, 'value') ? result.value : result.views;
        var item = append(list, makeElement('li', 'published-reach-item',
          formatText(result.format) + ' · ' + languageText(result.language) + ' · ' + period
          + ' · ' + valueText(resultValue, result.unit || 'views') + ' · '
          + coverageText(result.coverage) + dateText));
        item.setAttribute('data-period', text(result.period));
        item.setAttribute('data-language', text(result.language));
        item.setAttribute('data-format', text(result.format));
        });
      };
      renderResults(selectedResults.filter(function (result) { return result.period === 'total'; }));
      var periodResults = selectedResults.filter(function (result) { return result.period !== 'total'; });
      if (periodResults.length) {
        var breakdown = append(comparisonContainer, makeElement('details', 'published-reach-breakdown'));
        append(breakdown, makeElement('summary', '', localeCopy().periodBreakdown));
        var previousParent = comparisonContainer;
        comparisonContainer = breakdown;
        renderResults(periodResults);
        comparisonContainer = previousParent;
      }
      return true;
    };
    renderReach(comparison.confirmedReach, localeCopy().confirmedReach);
    if (!renderReach(reach, localeCopy().publicReach)) {
      append(comparisonContainer, makeElement('p', 'published-fact', localeCopy().noPublicReach));
    }
    var link = makeElement('a', 'public-link', localeCopy().publicLink);
    var publicLocale = root.dataset && root.dataset.audienceLocale === 'es' ? '/es/' : '/';
    link.setAttribute('href', 'https://guilleojeda.com' + publicLocale + '#content-stats');
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noreferrer');
    append(comparisonContainer, link);
  }

  function render(data) {
    semanticV5 = readOnly && String(versionValue(data)) === String(candidateCalculationVersion);
    historicalResponse = data;
    resumeHistory = null;
    pathPanelRows = [];
    pathPanelPage = null;
    historyLoadMessage = null;
    // A fresh History response starts a new render identity.  Detail pages
    // from the previous cut must not append into this response.
    activeHistoryRenderIdentity = null;
    var showingHistory = !modeControl || modeControl.value === 'history';
    if (showingHistory) lastResponse = data;
    if (data.range && typeof data.range === 'object') {
      if (startControl && data.range.start) startControl.value = data.range.start;
      if (endControl && data.range.end) endControl.value = data.range.end;
      if (languageControl && data.range.language) languageControl.value = data.range.language;
    }
    if (showingHistory && historySelectionId && data.graph && Array.isArray(data.graph.nodes) &&
        data.graph.nodes.some(function (node) { return node && node.id === historySelectionId; })) {
      selectedNodeId = historySelectionId;
    } else if (showingHistory && historySelectionId) {
      selectedNodeId = null;
      historySelectionId = null;
    }
    if (showingHistory) {
      renderGraph(data);
      renderNodes(data);
    }
    updateFocusHeading(data, data.focus || 'personal-site');
    renderSeries(data);
    renderSourceHistory(data);
    renderMeasurementFamilies(data);
    renderTotals(data);
    renderCoverage(data);
    if (readOnly) {
      // Keep an earlier confirmed projection visible while its replacement is
      // being checked, but never retain its served public bytes.
      var priorPublication = publicationStateFor(data);
      if (priorPublication) {
        var priorComparison = priorPublication.publicComparison || priorPublication.comparison;
        publicationResponse = priorComparison ? {
          versions: candidateVersions(data),
          publicComparison: Object.assign({}, priorComparison, { status: 'unverified', state: 'unverified' }),
          publicSummary: null
        } : null;
      } else {
        publicationResponse = null;
      }
      publicationCut = candidateVersions(data);
    }
    renderCandidateComparison(data);
    compareInputPublication(data);
    if (edgeDetail && !selectedEdge) showEdge(null, false);
    var versions = data.versions && typeof data.versions === 'object' ? data.versions : {};
    if (versions.currentAt && status) markStatus(localeCopy().ready + ' ' + versions.currentAt, 'ready');
    else markStatus(localeCopy().ready, 'ready');
    if (readOnly && showingHistory && selectedNodeId) {
      requestHistoryPanel('surface', { source: selectedNodeId }, detailRequestSequence);
    }
    if (readOnly && showingHistory) loadPublication(data);
  }

  function renderHistoryLoadState(message, kind) {
    historyLoadMessage = message;
    markDependentReadUnverified();
    var retained = historicalResponse || lastResponse;
    if (retained && typeof retained === 'object') {
      var fallback = { ...retained };
      var comparisonKey = Object.hasOwn(fallback, 'publicComparison') ? 'publicComparison' : 'comparison';
      var comparison = fallback[comparisonKey];
      if (comparison && typeof comparison === 'object') {
        fallback[comparisonKey] = { ...comparison, status: 'unverified', state: 'unverified' };
      } else fallback.publicComparison = { status: 'unverified', state: 'unverified' };
      renderComparison(fallback);
    } else {
      renderComparison({ range: currentCandidateRange(), publicComparison: { status: 'unverified' }, publicSummary: null });
    }
    markStatus(message || localeCopy().error, kind || 'error');
  }

  function renderCandidateVersionFailure() {
    semanticV5 = false;
    forecastSemanticV5 = false;
    cancelForecastRequest();
    historicalResponse = null;
    activeGraphResponse = null;
    lastResponse = null;
    selectedEdge = null;
    selectedNodeId = null;
    if (graphContainer && graphContainer.replaceChildren) graphContainer.replaceChildren();
    if (edgeListContainer && edgeListContainer.replaceChildren) edgeListContainer.replaceChildren();
    [seriesContainer, sourceHistoryContainer, totalsContainer, coverageContainer, comparisonContainer, nodeList].forEach(function (container) {
      if (!container || !container.replaceChildren) return;
      container.replaceChildren(makeElement('p', 'audience-panel-status', localeCopy().calculationVersionError));
    });
    forecastResponse = null;
    forecastGraphResponse = null;
    if (forecastRowsContainer && forecastRowsContainer.replaceChildren) forecastRowsContainer.replaceChildren(makeElement('p', 'audience-panel-status', localeCopy().calculationVersionError));
    if (forecastSelectionContainer && forecastSelectionContainer.replaceChildren) forecastSelectionContainer.replaceChildren(makeElement('p', 'audience-panel-status', localeCopy().calculationVersionError));
    setForecastStatus(localeCopy().calculationVersionError, 'conflict');
    markStatus(localeCopy().calculationVersionError, 'conflict');
  }

  function scheduleHistoryRetry(sequence, url, response, status) {
    if (sequence !== requestSequence || historyAttempt >= historyMaxAttempts) {
      if (sequence === requestSequence) renderHistoryLoadState(localeCopy().historyError, 'error');
      return;
    }
    renderHistoryLoadState(status, 'resuming');
    historyRetryTimer = setTimeout(function () {
      historyRetryTimer = null;
      if (sequence === requestSequence) requestHistory(sequence, url);
    }, publicationRetryDelay(response));
  }

  function requestHistory(sequence, url) {
    if (sequence !== requestSequence || typeof fetch !== 'function') return Promise.resolve();
    historyAttempt += 1;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    historyAbortController = controller;
    var options = { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (controller) options.signal = controller.signal;
    return fetch(url, options).then(function (response) {
      return (response && typeof response.json === 'function'
        ? response.json().catch(function () { return null; }) : Promise.resolve(null)).then(function (payload) {
        if (sequence !== requestSequence) return null;
        if (response && response.status === 503 && ['database-resuming', 'database-busy'].includes(payload?.error)) {
          scheduleHistoryRetry(sequence, url, response,
            payload.error === 'database-resuming' ? localeCopy().forecastResuming : localeCopy().forecastBusy);
          return null;
        }
        if (response && response.status === 409) {
          renderHistoryLoadState(localeCopy().historyChanged, 'conflict');
          return null;
        }
        if (!response || !response.ok || !payload) throw new Error('audience request failed');
        var historyData = safeData(payload);
        if (readOnly && response && response.ok && !candidateVersionIsCurrent(historyData)) {
          renderCandidateVersionFailure();
          return null;
        }
        historyAttempt = 0;
        render(historyData);
        return payload;
      });
    }).catch(function () {
      if (sequence !== requestSequence) return null;
      renderHistoryLoadState(localeCopy().error, 'error');
      return null;
    }).finally(function () {
      if (sequence === requestSequence && historyAbortController === controller) historyAbortController = null;
    });
  }

  function load() {
    if (typeof fetch !== 'function') return;
    cancelHistoryRequest();
    var sequence = requestSequence;
    if (readOnly) {
      invalidatePublication();
      cancelCandidateDetails();
    }
    selectedEdge = null;
    selectedNodeId = null;
    if (nodeDetail) setText(nodeDetail, '');
    historyLoadMessage = null;
    markDependentReadUnverified();
    markStatus(localeCopy().loading, 'loading');
    return requestHistory(sequence, queryUrl());
  }

  function refreshDashboard() {
    if (readOnly && modeControl && modeControl.value !== 'history') return loadForecast();
    var historyRequest = load();
    if (modeControl && modeControl.value !== 'history') loadForecast();
    return historyRequest;
  }

  if (languageControl) languageControl.addEventListener('change', load);
  if (startControl) startControl.addEventListener('change', load);
  if (endControl) endControl.addEventListener('change', load);
  if (refreshControl) refreshControl.addEventListener('click', refreshDashboard);
  if (searchControl) searchControl.addEventListener('input', function () {
    surfaceSearchValue = searchControl.value || '';
    applySurfaceSearch();
  });
  if (mapControl) mapControl.addEventListener('click', showCompleteMap);
  if (modeControl) modeControl.addEventListener('change', setDashboardMode);
  [forecastSurfaceControl, forecastHorizonControl, forecastLanguageControl, forecastArticleBasisControl, forecastMetricControl, forecastDestinationControl, forecastSortControl].forEach(function (control) {
    if (control) control.addEventListener('change', function () {
      if (control === forecastSurfaceControl) selectedNodeId = null;
      if (control === forecastMetricControl || control === forecastDestinationControl) selectedForecastResultId = null;
      if (forecastCanFilterLocally(control) ||
          control === forecastSortControl && Array.isArray(forecastResponse?.rankings?.[forecastSortControl.value])) {
        renderForecast(forecastResponse, selectedForecastActivityId, selectedForecastResultId);
      } else {
        loadForecast();
      }
    });
  });
  if (forecastMetricControl) forecastMetricControl.addEventListener('change', function () {
    var wrapper = document.querySelector('[data-audience-forecast-destination-wrap]');
    if (wrapper) wrapper.hidden = forecastMetricControl.value !== 'growth';
  });
  retainedGraphEdges = existingEdges().slice();
  retainedGraphEdges.forEach(bindEdge);
  localizeDashboard();
  localizeEditorChrome();
  if (!historyOnly && !readOnly) {
    bindInputEditor();
    loadInputs();
  }
  load();
  if (forecastMetricControl) {
    var destinationWrapper = document.querySelector('[data-audience-forecast-destination-wrap]');
    if (destinationWrapper) destinationWrapper.hidden = forecastMetricControl.value !== 'growth';
  }
  if (forecastArticleBasisControl && !['strict', 'estimated'].includes(forecastArticleBasisControl.value)) {
    forecastArticleBasisControl.value = 'strict';
  }
  setDashboardMode();
})();
