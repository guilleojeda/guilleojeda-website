(function audienceDashboardClient() {
  'use strict';

  if (typeof document === 'undefined') return;

  var root = document.querySelector('[data-audience-dashboard]');
  if (!root) return;

  var languageControl = document.querySelector('[data-audience-language]');
  var startControl = document.querySelector('[data-audience-start]');
  var endControl = document.querySelector('[data-audience-end]');
  var graphContainer = document.querySelector('[data-audience-graph]');
  var edgeListContainer = document.querySelector('[data-audience-edge-list]');
  var edgeDetail = document.querySelector('[data-audience-edge-detail]');
  var nodeDetail = document.querySelector('[data-audience-node-detail]');
  var status = document.querySelector('[data-audience-status]');
  var seriesContainer = document.querySelector('[data-audience-series]');
  var nodeList = document.querySelector('[data-audience-nodes]');
  var totalsContainer = document.querySelector('[data-audience-totals]');
  var coverageContainer = document.querySelector('[data-audience-coverage]');
  var comparisonContainer = document.querySelector('[data-audience-comparison]');
  var indirectContainer = document.querySelector('[data-audience-indirect]');
  var refreshControl = document.querySelector('[data-audience-refresh]');
  var lastResponse = null;
  var selectedEdge = null;
  var hoveredEdge = null;
  var generatedGraphElements = [];
  var generatedListElements = [];
  var requestSequence = 0;

  var nodeOrder = [
    'personal-site', 'simple-aws', 'cloudy-things', 'donde-aprendo-aws',
    'robot-runner', 'builder-center', 'linkedin-articles', 'caylent', 'talks', 'books'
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
      unknown: 'Unknown',
      noData: 'No data in this range',
      observed: 'Observed',
      estimated: 'Estimated',
      partial: 'Partial',
      complete: 'Complete',
      unavailable: 'Unavailable',
      incoming: 'Incoming',
      outgoing: 'Outgoing',
      indirect: 'Indirect influence',
      noEdges: 'No directed relationships in this range.',
      noSeries: 'No daily measurements in this range.',
      date: 'Date',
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
      observation: 'Evidence',
      medium: 'medium',
      campaign: 'campaign',
      publicReach: 'Published reach',
      publicLink: 'Open public statistics',
      periodNames: {
        total: 'Recorded total', '7d': 'Last 7 days', '30d': 'Last 30 days',
        '90d': 'Last 90 days', '12m': 'Last 12 months', ytd: 'Year to date'
      },
      formatNames: { articles: 'Articles', talks: 'Talks', books: 'Books', newsletter: 'Newsletter' },
      noPublicReach: 'No published reach for this language.',
      indirectContext: 'Indirect',
      missingMetric: 'Metric unavailable',
      lastData: 'Last data',
      reportStatus: 'Status',
      reportInterval: 'Report interval',
      qualification: 'Qualification',
      partialDays: 'partial days',
      noReport: 'No compatible report',
      reportNames: { traffic: 'Traffic', sessions: 'Sessions', inbound: 'Incoming sessions', outbound: 'Outbound clicks' },
      qualificationNames: { sampled: 'sampled', thresholding: 'thresholding', 'other-row': 'other rows' },
      assumptionNames: { 'site-average-clicks-per-session': 'Average site clicks per session', 'missing-compatible-cohort': 'Compatible cohort is missing' },
      matchedCohort: 'Matched cohort',
      siteCohort: 'complete site sessions',
      denominator: 'Denominator',
      rate: 'Average rate',
      units: { views: 'views', sessions: 'sessions', clicks: 'clicks', subscriptions: 'subscriptions' },
      surfaces: {
        'personal-site': 'guilleojeda.com', 'simple-aws': 'Simple AWS', 'cloudy-things': 'Cloudy Things',
        'donde-aprendo-aws': 'Dónde Aprendo AWS', robot: 'Robot Runner', 'builder-center': 'AWS Builder Center',
        linkedin: 'LinkedIn', 'linkedin-articles': 'LinkedIn', caylent: 'Caylent', talks: 'Talks and recordings', books: 'Books and course',
        'aws-for-engineers': 'AWS for Engineers', 'dev-community': 'DEV Community', spainclouds: 'SpainClouds', hackernoon: 'HackerNoon',
        search: 'Search', direct: 'Direct traffic', 'unknown-referral': 'Other sources', 'other-external': 'Other sites'
      }
    },
    es: {
      loading: 'Cargando historia observada…',
      ready: 'Historia observada cargada.',
      error: 'No se pudo cargar la historia privada. Intenta de nuevo.',
      unknown: 'Desconocido',
      noData: 'Sin datos en este período',
      observed: 'Observado',
      estimated: 'Estimado',
      partial: 'Parcial',
      complete: 'Completa',
      unavailable: 'No disponible',
      incoming: 'Entrada',
      outgoing: 'Salida',
      indirect: 'Influencia indirecta',
      noEdges: 'No hay relaciones dirigidas en este período.',
      noSeries: 'No hay mediciones diarias en este período.',
      date: 'Fecha',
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
      observation: 'Evidencia',
      medium: 'medio',
      campaign: 'campaña',
      publicReach: 'Alcance publicado',
      publicLink: 'Abrir estadísticas públicas',
      periodNames: {
        total: 'Total registrado', '7d': 'Últimos 7 días', '30d': 'Últimos 30 días',
        '90d': 'Últimos 90 días', '12m': 'Últimos 12 meses', ytd: 'Año hasta la fecha'
      },
      formatNames: { articles: 'Artículos', talks: 'Charlas', books: 'Libros', newsletter: 'Boletín' },
      noPublicReach: 'No hay alcance publicado para este idioma.',
      indirectContext: 'Indirecta',
      missingMetric: 'Métrica no disponible',
      lastData: 'Último dato',
      reportStatus: 'Estado',
      reportInterval: 'Intervalo del reporte',
      qualification: 'Calificación',
      partialDays: 'días parciales',
      noReport: 'Sin reporte compatible',
      reportNames: { traffic: 'Tráfico', sessions: 'Sesiones', inbound: 'Sesiones de entrada', outbound: 'Clics de salida' },
      qualificationNames: { sampled: 'muestreo', thresholding: 'umbral', 'other-row': 'otras filas' },
      assumptionNames: { 'site-average-clicks-per-session': 'Promedio de clics por sesión del sitio', 'missing-compatible-cohort': 'Falta la cohorte compatible' },
      matchedCohort: 'Cohorte coincidente',
      siteCohort: 'sesiones completas del sitio',
      denominator: 'Denominador',
      rate: 'Tasa promedio',
      units: { views: 'vistas', sessions: 'sesiones', clicks: 'clics', subscriptions: 'suscripciones' },
      surfaces: {
        'personal-site': 'guilleojeda.com', 'simple-aws': 'Simple AWS', 'cloudy-things': 'Cloudy Things',
        'donde-aprendo-aws': 'Dónde Aprendo AWS', robot: 'Robot Runner', 'builder-center': 'AWS Builder Center',
        linkedin: 'LinkedIn', 'linkedin-articles': 'LinkedIn', caylent: 'Caylent', talks: 'Charlas y grabaciones', books: 'Libros y curso',
        'aws-for-engineers': 'AWS for Engineers', 'dev-community': 'DEV Community', spainclouds: 'SpainClouds', hackernoon: 'HackerNoon',
        search: 'Buscadores', direct: 'Tráfico directo', 'unknown-referral': 'Otros orígenes', 'other-external': 'Otros sitios'
      }
    }
  };

  function localeCopy() {
    return copy[root.dataset?.audienceLocale === 'es' ? 'es' : 'en'];
  }

  function text(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback || '';
    return String(value);
  }

  function valueText(value, unit) {
    if (value === null || value === undefined || value === 'unknown') return localeCopy().unknown;
    if (typeof value === 'number' && Number.isFinite(value)) {
      var label = localeCopy().units[unit] || unit;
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
      return Object.keys(value).filter(function (key) { return value[key]; }).map(qualificationText);
    }
    return [];
  }

  function assumptionText(value) {
    return localeCopy().assumptionNames[value] || localeCopy().unknown;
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

  function periodText(value) {
    return localeCopy().periodNames[value] || text(value, localeCopy().period);
  }

  function formatText(value) {
    return localeCopy().formatNames[value] || text(value, value);
  }

  function basisText(value) {
    if (value === 'estimated') return localeCopy().estimated;
    if (value === 'observed' || value === 'manual') return localeCopy().observed;
    return text(value, localeCopy().unknown);
  }

  function coverageText(value) {
    if (value === 'complete') return localeCopy().complete;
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

  function markStatus(message, kind) {
    if (!status) return;
    setText(status, message);
    if (kind) status.setAttribute('data-state', kind);
  }

  function edgeIdentity(edge) {
    edge = edge || {};
    return [edge.source || edge.from || '', edge.destination || edge.to || '',
      edge.language || '', edge.unit || '', edge.basis || '', edge.start || edge.startDate || '',
      edge.end || edge.endDate || ''].join('|');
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

  function edgeLabel(edge) {
    var source = surfaceText(edge.source || edge.from);
    var destination = surfaceText(edge.destination || edge.to);
    return source + ' → ' + destination;
  }

  function edgeValue(edge) {
    var value = edge && Object.hasOwn(edge, 'value') ? edge.value : edge && edge.views;
    return valueText(value, edge && edge.unit);
  }

  function observationText(row, unit) {
    var labels = localeCopy();
    var parts = [];
    if (row.medium) parts.push(labels.medium + ': ' + text(row.medium).slice(0, 80));
    if (row.campaign) parts.push(labels.campaign + ': ' + text(row.campaign).slice(0, 80));
    if (!parts.length) parts.push(labels.observation);
    parts.push(valueText(row.value, unit));
    return parts.join(' · ');
  }

  function edgeDescription(edge, range) {
    edge = edge || {};
    var start = text(edge.start || edge.startDate, range && range.start);
    var end = text(edge.end || edge.endDate, range && range.end);
    var language = languageText(edge.language || range && range.language);
    var coverage = coverageText(edge.coverage);
    var basis = basisText(edge.basis);
    var observations = Array.isArray(edge.observations) && edge.observations.length
      ? ' · ' + edge.observations.map(function (row) {
        return observationText(row, edge.unit);
      }).join(', ')
      : '';
    return edgeLabel(edge) + ' · ' + edgeValue(edge) + ' · ' + language + ' · '
      + start + '–' + end + ' · ' + basis + ' · ' + coverage + observations;
  }

  function findEdge(source, destination, language, unit, basis) {
    var graph = lastResponse && lastResponse.graph;
    var edges = graph && Array.isArray(graph.edges) ? graph.edges : [];
    var exact = edges.find(function (edge) {
      return (edge.source || edge.from) === source && (edge.destination || edge.to) === destination
        && (!language || edge.language === language)
        && (!unit || edge.unit === unit)
        && (!basis || edge.basis === basis);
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
      start: lastResponse && lastResponse.range && lastResponse.range.start,
      end: lastResponse && lastResponse.range && lastResponse.range.end
    };
  }

  function nodeContext(source, destination) {
    var graph = lastResponse && lastResponse.graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    var incoming = edges.filter(function (edge) { return (edge.destination || edge.to) === destination; });
    var outgoing = edges.filter(function (edge) { return (edge.source || edge.from) === source; });
    var indirectEdges = indirect.filter(function (edge) {
      return (edge.source || edge.from) === source || (edge.destination || edge.to) === destination;
    });
    var incomingText = incoming.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    var outgoingText = outgoing.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    var indirectText = indirectEdges.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    return localeCopy().incoming + ': ' + incomingText + '. ' + localeCopy().outgoing + ': ' + outgoingText
      + '. ' + localeCopy().indirectContext + ': ' + indirectText + '.';
  }

  function selectNode(node) {
    if (!node || !nodeDetail) return;
    var id = node.id || node;
    var graph = lastResponse && lastResponse.graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    var incoming = edges.filter(function (edge) { return (edge.destination || edge.to) === id; });
    var outgoing = edges.filter(function (edge) { return (edge.source || edge.from) === id; });
    var indirectEdges = indirect.filter(function (edge) {
      return (edge.source || edge.from) === id || (edge.destination || edge.to) === id;
    });
    var label = node.label || id;
    var incomingText = incoming.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    var outgoingText = outgoing.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    var indirectText = indirectEdges.map(function (edge) { return edgeDescription(edge, lastResponse && lastResponse.range); }).join(' | ') || localeCopy().noData;
    setText(nodeDetail, localeCopy().selectedNode + ': ' + label + '. '
      + localeCopy().incoming + ': ' + incomingText + '. '
      + localeCopy().outgoing + ': ' + outgoingText + '. '
      + localeCopy().indirectContext + ': ' + indirectText + '.');
  }

  function showEdge(edge, persistent) {
    if (!edgeDetail) return;
    if (!edge) {
      setText(edgeDetail, localeCopy().noSelection);
      return;
    }
    setText(edgeDetail, edgeDescription(edge, lastResponse && lastResponse.range));
    edgeDetail.setAttribute('data-persistent', persistent ? 'true' : 'false');
  }

  function selectEdge(edge) {
    selectedEdge = edge;
    hoveredEdge = null;
    showEdge(edge, true);
    if (edge && nodeDetail) {
      setText(nodeDetail, nodeContext(edge.source || edge.from, edge.destination || edge.to));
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
      hoveredEdge = edgeFromElement(element);
      showEdge(hoveredEdge, false);
    };
    var clear = function () {
      hoveredEdge = null;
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
    var sourcePosition = nodePosition(source);
    var destinationPosition = nodePosition(destination);
    var arrow = destinationPosition.left > sourcePosition.left ? '→'
      : destinationPosition.left < sourcePosition.left ? '←' : '↔';
    var control = makeElement('button', className, arrow + ' ' + edgeValue(edge));
    control.setAttribute('type', 'button');
    control.setAttribute('data-audience-edge', '');
    control.setAttribute('data-edge-source', source);
    control.setAttribute('data-edge-destination', destination);
    control.setAttribute('data-edge-language', text(edge.language, 'unassigned'));
    control.setAttribute('data-edge-unit', text(edge.unit, ''));
    control.setAttribute('data-edge-basis', text(edge.basis, 'observed'));
    control.setAttribute('data-edge-key', edgeIdentity(edge));
    control.setAttribute('aria-label', edgeDescription(edge, lastResponse && lastResponse.range));
    if (style) control.setAttribute('style', style);
    return control;
  }

  function renderDiagramNodes(nodes) {
    if (!graphContainer || !nodes.length) return;
    nodes.forEach(function (node) {
      var position = nodePosition(node.id);
      var anchor = makeElement('span', 'audience-node-anchor', text(node.label, node.id));
      anchor.setAttribute('style', 'left:' + position.left + '%;top:' + position.top + '%;');
      anchor.setAttribute('data-audience-diagram-node', text(node.id));
      anchor.setAttribute('aria-hidden', 'true');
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
      setText(control, edgeDescription(edge, lastResponse && lastResponse.range));
      control.__audienceGenerated = true;
      append(edgeListContainer, control);
      generatedListElements.push(control);
      bindEdge(control);
    });
  }

  function renderGraph(data) {
    if (!graphContainer) return;
    var graph = data.graph || {};
    var edges = Array.isArray(graph.edges) ? graph.edges : [];
    var indirect = Array.isArray(graph.indirect) ? graph.indirect : [];
    var previousEdges = graphEdges();
    var serverRenderedEdges = previousEdges.filter(function (element) { return !element.__audienceGenerated; });
    var existing = serverRenderedEdges;
    removeGenerated(generatedGraphElements);
    removeGenerated(generatedListElements);
    if (!serverRenderedEdges.length && graphContainer.replaceChildren) graphContainer.replaceChildren();
    existing.forEach(function (element) {
      var edge = edgeFromElement(element);
      var textValue = edgeDescription(edge, data.range);
      if (edge && edge.value !== null && edge.value !== undefined) setText(element, textValue);
      if (edge && edge.basis) element.setAttribute('data-basis', edge.basis);
      if (edge && edge.unit) element.setAttribute('data-unit', edge.unit);
      bindEdge(element);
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
  }

  function renderIndirect(indirect) {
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
      append(item, makeElement('strong', '', edgeLabel(edge)));
      append(item, makeElement('span', '', ' · ' + edgeValue(edge) + ' · ' + basisText(edge.basis)));
      var evidence = [localeCopy().assumptionNames ? localeCopy().assumptionNames[edge.assumption] || localeCopy().unknown : localeCopy().unknown,
        localeCopy().matchedCohort + ': ' + indirectCohortText(edge)];
      if (Number.isFinite(edge.denominator)) evidence.push(localeCopy().denominator + ': ' + valueText(edge.denominator, 'sessions'));
      if (Number.isFinite(edge.rate)) evidence.push(localeCopy().rate + ': ' + rateText(edge.rate) + ' ' + localeCopy().units.clicks + '/' + localeCopy().units.sessions);
      append(item, makeElement('small', 'audience-indirect-evidence', ' · ' + evidence.join(' · ')));
      if (edge.status === 'unknown' || edge.value === null || edge.value === undefined) {
        append(item, makeElement('small', 'is-unknown', ' · ' + localeCopy().unknown));
      }
    });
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
    nodes.forEach(function (node) {
      var item = append(nodeList, makeElement('li', 'audience-node'));
      var heading = append(item, makeElement('button', 'audience-node-button', text(node.label, node.id)));
      heading.setAttribute('type', 'button');
      heading.setAttribute('data-audience-node', text(node.id));
      heading.setAttribute('data-node-id', text(node.id));
      heading.setAttribute('aria-label', localeCopy().selectedNode + ': ' + text(node.label, node.id));
      heading.addEventListener('click', function () { selectNode(node); });
      var metrics = Array.isArray(node.metrics) ? node.metrics : [];
      if (metrics.length) {
        var metricList = append(item, makeElement('ul', 'audience-node-metrics'));
        metrics.forEach(function (metric) {
          var metricItem = append(metricList, makeElement('li', 'audience-node-metric'));
          append(metricItem, makeElement('span', 'metric-label', text(metric.label, metric.category || localeCopy().metrics)
            + ' · ' + categoryText(metric.category)));
          append(metricItem, makeElement('span', 'metric-value', valueText(metric.value, metric.unit)));
          var metricEvidence = [];
          if (metric.coverage) metricEvidence.push(coverageText(metric.coverage));
          if (metric.language) metricEvidence.push(languageText(metric.language));
          if (metric.start && metric.end) metricEvidence.push(metric.start + '–' + metric.end);
          else if (metric.observedAt) metricEvidence.push(metric.observedAt);
          if (metric.value === null || metric.value === undefined || metric.value === 'unknown') {
            metricEvidence.push(localeCopy().missingMetric);
          }
          if (metricEvidence.length) append(metricItem, makeElement('small', '', ' · ' + metricEvidence.join(' · ')));
        });
      } else {
        append(item, makeElement('p', 'metric-missing', localeCopy().missingMetric));
      }
    });
  }

  function renderSeries(data) {
    if (!seriesContainer) return;
    var series = Array.isArray(data.series) ? data.series : [];
    if (seriesContainer.replaceChildren) seriesContainer.replaceChildren();
    if (!series.length) {
      append(seriesContainer, makeElement('p', 'audience-empty', localeCopy().noSeries));
      return;
    }
    var table = append(seriesContainer, makeElement('table', 'audience-series-table'));
    var head = append(table, makeElement('thead'));
    var headRow = append(head, makeElement('tr'));
    [localeCopy().date, localeCopy().views, localeCopy().sessions, localeCopy().clicks, localeCopy().coverage].forEach(function (label) {
      append(headRow, makeElement('th', '', label));
    });
    var body = append(table, makeElement('tbody'));
    series.forEach(function (row) {
      var tableRow = append(body, makeElement('tr'));
      append(tableRow, makeElement('th', '', text(row.date, localeCopy().unknown)));
      ['views', 'sessions', 'clicks'].forEach(function (key) {
        append(tableRow, makeElement('td', '', valueText(row[key], key)));
      });
      append(tableRow, makeElement('td', '', dailyCoverage(row, data)));
    });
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

  function dailyCoverage(row, data) {
    var value = row.coverage || data.coverage && data.coverage.traffic;
    if (!value || typeof value !== 'object') return coverageText(value);
    return Object.keys(value).map(function (key) {
      return metricText(key) + ': ' + coverageText(value[key]);
    }).join(' · ');
  }

  function renderTotals(data) {
    if (!totalsContainer) return;
    if (totalsContainer.replaceChildren) totalsContainer.replaceChildren();
    var series = Array.isArray(data.series) ? data.series : [];
    var totals = data.totals && typeof data.totals === 'object' ? data.totals : {};
    var list = append(totalsContainer, makeElement('dl', 'audience-totals-list'));
    ['views', 'sessions', 'clicks'].forEach(function (key) {
      var value = Object.hasOwn(totals, key) ? totals[key] : totalFor(series, key);
      var item = append(list, makeElement('div', 'audience-total'));
      append(item, makeElement('dt', '', metricText(key)));
      append(item, makeElement('dd', '', valueText(value, key)));
    });
  }

  function renderCoverage(data) {
    if (!coverageContainer) return;
    if (coverageContainer.replaceChildren) coverageContainer.replaceChildren();
    var coverage = data.coverage && typeof data.coverage === 'object' ? data.coverage : {};
    var reports = data.versions && data.versions.reports && typeof data.versions.reports === 'object'
      ? data.versions.reports : {};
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
  }

  function renderComparison(data) {
    if (!comparisonContainer) return;
    if (comparisonContainer.replaceChildren) comparisonContainer.replaceChildren();
    var comparison = data.publicComparison || data.comparison || {};
    var state = comparison.status || comparison.state || 'unverified';
    var label = state === 'up-to-date' ? localeCopy().upToDate
      : state === 'pending' ? localeCopy().pending : localeCopy().unverified;
    append(comparisonContainer, makeElement('strong', 'comparison-state state-' + state, label));
    var detail = [];
    if (comparison.currentAt) detail.push(localeCopy().current + ': ' + comparison.currentAt);
    if (comparison.publishedAt) detail.push(localeCopy().published + ': ' + comparison.publishedAt);
    var summary = data.publicSummary || data.public || {};
    if (summary.publishedAt && !comparison.publishedAt) detail.push(localeCopy().published + ': ' + summary.publishedAt);
    if (detail.length) append(comparisonContainer, makeElement('p', '', detail.join(' · ')));
    var reach = summary.groups && summary.groups.contentReach;
    var results = reach && Array.isArray(reach.results) ? reach.results : [];
    var selectedLanguage = data.range && data.range.language || 'all';
    var selectedResults = results.filter(function (result) {
      return result.language === selectedLanguage;
    });
    if (!selectedResults.length) selectedResults = results.filter(function (result) { return result.language === 'all'; });
    if (selectedResults.length) {
      append(comparisonContainer, makeElement('h4', 'published-reach-heading', localeCopy().publicReach));
      var list = append(comparisonContainer, makeElement('ul', 'published-reach-list'));
      selectedResults.forEach(function (result) {
        var interval = result.interval || {};
        var start = result.startDate || interval.startDate || interval.start;
        var end = result.endDate || interval.endDate || interval.end;
        var period = periodText(result.period);
        var dateText = start && end ? ' · ' + start + '–' + end : '';
        if (!start && result.observedAt) dateText = ' · ' + result.observedAt;
        var item = append(list, makeElement('li', 'published-reach-item',
          formatText(result.format) + ' · ' + languageText(result.language) + ' · ' + period
          + ' · ' + valueText(result.views, result.unit || 'views') + ' · '
          + coverageText(result.coverage) + dateText));
        item.setAttribute('data-period', text(result.period));
        item.setAttribute('data-language', text(result.language));
      });
    } else {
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
    lastResponse = data;
    if (data.range && typeof data.range === 'object') {
      if (startControl && data.range.start) startControl.value = data.range.start;
      if (endControl && data.range.end) endControl.value = data.range.end;
      if (languageControl && data.range.language) languageControl.value = data.range.language;
    }
    renderGraph(data);
    renderNodes(data);
    renderSeries(data);
    renderTotals(data);
    renderCoverage(data);
    renderComparison(data);
    if (edgeDetail && !selectedEdge) showEdge(null, false);
    var versions = data.versions && typeof data.versions === 'object' ? data.versions : {};
    if (versions.currentAt && status) markStatus(localeCopy().ready + ' ' + versions.currentAt, 'ready');
    else markStatus(localeCopy().ready, 'ready');
  }

  function load() {
    if (typeof fetch !== 'function') return;
    var sequence = ++requestSequence;
    selectedEdge = null;
    hoveredEdge = null;
    markStatus(localeCopy().loading, 'loading');
    fetch(queryUrl(), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    }).then(function (response) {
      if (!response || !response.ok) throw new Error('audience request failed');
      return response.json();
    }).then(function (payload) {
      if (sequence !== requestSequence) return;
      render(safeData(payload));
    }).catch(function () {
      if (sequence !== requestSequence) return;
      markStatus(localeCopy().error, 'error');
    });
  }

  if (languageControl) languageControl.addEventListener('change', load);
  if (startControl) startControl.addEventListener('change', load);
  if (endControl) endControl.addEventListener('change', load);
  if (refreshControl) refreshControl.addEventListener('click', load);
  existingEdges().forEach(bindEdge);
  load();
})();
