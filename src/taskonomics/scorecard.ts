import { categoryIds as categories, categoryLabels, type CategoryId as Category, type EstimateEvaluation, type Period } from './estimate';
import { Decimal, rangeAmount } from './calculations';
import { formatMoney } from './money';
import { costMixGroups as costGroups } from './estimateInsights';
import { localDecimal, locale, t } from './i18n';

export type ScorecardData = {
  currency: string;
  provenance: 'example' | 'edited-example' | 'fresh';
  basis: Period;
  taskCost: Decimal | null;
  monthlyCost: Decimal | null;
  acceptancePercent: number | null;
  acceptanceSource: 'counts' | 'rate';
  pricingAssumptions: readonly string[];
  workItems: number | null;
  acceptedOutcomes: number | null;
  total: Decimal;
  cvo: Decimal | null;
  cvoIssue: CvoIssue | null;
  costs: Readonly<Record<Category, Decimal>>;
  excluded: Readonly<Record<Category, boolean>>;
  manualBaseline: EstimateEvaluation['manualBaseline'];
  comparison: {
    label: string;
    acceptancePercent: number | null;
    acceptanceSource: 'counts' | 'rate';
    acceptedOutcomes: number | null;
    total: Decimal;
    cvo: Decimal | null;
    cvoIssue: CvoIssue | null;
    costs: Readonly<Record<Category, Decimal>>;
  } | null;
};

export type CvoIssue = 'zero-acceptance' | 'range';

export function cvoIssueMessage(issue: CvoIssue | null): string {
  if (issue === 'zero-acceptance') return t('No accepted tasks; cost per accepted task is undefined.', 'No hay tareas aceptadas; el costo por tarea aceptada no está definido.');
  if (issue === 'range') return rangeAmount.message;
  return '';
}

const canvasWidth = 1200;
const pagePadding = 64;
const contentWidth = canvasWidth - pagePadding * 2;
const ink = '#1e2c26';
const muted = '#657069';
const lime = '#556931';
const canvasBackground = '#f6f4ed';
const cardBackground = '#fbfaf5';
const subtleBackground = '#fffefa';
const comparisonBackground = '#e8e3d5';
const divider = '#d7d5ca';
const groupColors = ['#29483a', '#6d7d42', '#b7b9a9'] as const;
const provenanceLabel: Record<ScorecardData['provenance'], string> = {
  example: t('Illustrative example', 'Ejemplo ilustrativo'),
  'edited-example': t('Edited example', 'Ejemplo editado'),
  fresh: t('User estimate', 'Estimación propia'),
};

const sans = '"Taskonomics Sans"';
const mono = '"Taskonomics Mono"';
const credit = t(
  'Originally created for Caylent and published at caylent.com/taskonomics. Caylent explicitly authorized this recreation.',
  'Creada originalmente para Caylent y publicada en caylent.com/taskonomics. Caylent autorizó expresamente esta recreación.',
);

function localNumber(value: number | string): string {
  return localDecimal(String(value));
}

function textLines(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string,
): string[] {
  context.font = font;
  const lines: string[] = [];
  let line = '';

  for (const word of text.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (context.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }

    if (line) lines.push(line);
    if (context.measureText(word).width <= maxWidth) {
      line = word;
      continue;
    }

    let fragment = '';
    for (const character of [...word]) {
      const next = fragment + character;
      if (fragment && context.measureText(next).width > maxWidth) {
        lines.push(fragment);
        fragment = character;
      } else {
        fragment = next;
      }
    }
    line = fragment;
  }

  lines.push(line);
  return lines;
}

function drawText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  font: string,
  color: string,
  lineHeight: number,
  align: CanvasTextAlign = 'left',
  draw = true,
): number {
  const lines = textLines(context, text, maxWidth, font);
  if (draw) {
    context.font = font;
    context.fillStyle = color;
    context.textBaseline = 'top';
    context.textAlign = align;
    const textX = align === 'right' ? x + maxWidth : x;
    lines.forEach((line, index) => context.fillText(line, textX, y + index * lineHeight));
  }
  return lines.length * lineHeight;
}

function drawRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  color: string,
  draw: boolean,
): void {
  if (draw) {
    context.fillStyle = color;
    context.fillRect(x, y, width, height);
  }
}

function drawHero(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  const leftX = pagePadding + 24;
  const leftWidth = 626;
  const rightX = pagePadding + 702;
  const rightWidth = contentWidth - 726;
  const top = y + 23;
  const cvo = formatMoney(estimate.cvo, estimate.currency);
  const cvoHeight = textLines(context, cvo, leftWidth, `700 64px ${mono}`).length * 76;
  const cvoNote = cvoIssueMessage(estimate.cvoIssue);
  const noteHeight = cvoNote ? textLines(context, cvoNote, leftWidth, `400 18px ${sans}`).length * 23 : 0;
  const total = formatMoney(estimate.total, estimate.currency);
  const totalHeight = textLines(context, total, rightWidth, `500 30px ${mono}`).length * 37;
  const facts = [
    ...(estimate.basis === 'task' && estimate.monthlyCost !== null ? [`${t('Monthly cost', 'Costo mensual')}: ${formatMoney(estimate.monthlyCost, estimate.currency)}`] : []),
    ...(estimate.basis === 'month' && estimate.taskCost !== null ? [`${t('Cost per task', 'Costo por tarea')}: ${formatMoney(estimate.taskCost, estimate.currency)}`] : []),
    ...(estimate.workItems === null ? [] : [`${t('Tasks per month', 'Tareas por mes')}: ${localNumber(estimate.workItems)}`]),
    ...(estimate.acceptedOutcomes === null ? [] : [`${estimate.acceptanceSource === 'rate' ? t('Expected accepted', 'Aceptadas esperadas') : t('Accepted', 'Aceptadas')} ${t('tasks/month', 'por mes')}: ${localNumber(estimate.acceptedOutcomes)}`]),
    ...(estimate.acceptancePercent === null ? [] : [`${t('Acceptance', 'Aceptación')}: ${localNumber(estimate.acceptancePercent)}%${estimate.acceptanceSource === 'rate' ? ` (${t('estimate', 'estimada')})` : ''}`]),
  ];
  const factsHeight = facts.reduce((height, fact) => height + textLines(context, fact, rightWidth, `400 20px ${sans}`).length * 26 + 3, 0);
  const heroHeight = Math.max(206, 23 + 22 + 10 + cvoHeight + (cvoNote ? 9 + noteHeight : 0) + 23, 23 + 24 + 7 + totalHeight + 17 + factsHeight + 18);
  drawRect(context, pagePadding, y, contentWidth, heroHeight, cardBackground, draw);
  drawRect(context, pagePadding + 674, y + 20, 1, heroHeight - 40, divider, draw);
  let leftY = top;
  leftY += drawText(context, t('COST PER ACCEPTED TASK', 'COSTO POR TAREA ACEPTADA'), leftX, leftY, leftWidth, `600 20px ${sans}`, muted, 24, 'left', draw);
  leftY += 10;
  leftY += drawText(context, cvo, leftX, leftY, leftWidth, `700 64px ${mono}`, lime, 76, 'left', draw);
  if (cvoNote) drawText(context, cvoNote, leftX, leftY + 9, leftWidth, `400 18px ${sans}`, muted, 23, 'left', draw);
  let rightY = top;
  rightY += drawText(context, estimate.basis === 'month' ? t('MONTHLY COST', 'COSTO MENSUAL') : t('COST PER TASK', 'COSTO POR TAREA'), rightX, rightY, rightWidth, `600 20px ${sans}`, muted, 24, 'left', draw);
  rightY += 7;
  rightY += drawText(context, total, rightX, rightY, rightWidth, `500 30px ${mono}`, ink, 37, 'left', draw);
  rightY += 17;
  facts.forEach(fact => {
    rightY += drawText(context, fact, rightX, rightY, rightWidth, `400 20px ${sans}`, ink, 26, 'left', draw) + 3;
  });
  return y + heroHeight + 26;
}

function groupAmounts(estimate: ScorecardData): Decimal[] {
  return costGroups.map(group => Decimal.sum(...group.categories.map(category => estimate.costs[category])));
}

function drawCostMix(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  let cursor = y;
  cursor += drawText(context, t('Cost mix', 'Distribución del costo'), pagePadding, cursor, contentWidth, `600 24px ${sans}`, ink, 30, 'left', draw);
  cursor += 12;
  const columnGap = 14;
  const columnWidth = (contentWidth - columnGap * 2) / 3;
  const amounts = groupAmounts(estimate);
  const shares = amounts.map(amount => amount.gt(0) && estimate.total.gt(0)
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(amount.times(100).div(estimate.total).toNumber())}% ${t('of total', 'del total')}`
    : '');
  const labels = costGroups.map(group => group.label);
  const labelHeights = labels.map(label => textLines(context, label, columnWidth - 32, `500 22px ${sans}`).length * 28);
  const amountHeights = amounts.map(amount => textLines(context, formatMoney(amount, estimate.currency), columnWidth - 32, `400 22px ${mono}`).length * 28);
  const shareHeights = shares.map(share => share ? textLines(context, share, columnWidth - 32, `400 18px ${sans}`).length * 22 : 0);
  const groupRowHeight = Math.max(...labelHeights.map((height, index) => 15 + height + 7 + amountHeights[index]! + (shareHeights[index] ? 4 + shareHeights[index]! : 0) + 15));

  drawRect(context, pagePadding, cursor, contentWidth, groupRowHeight, subtleBackground, draw);
  costGroups.forEach((_, index) => {
    const x = pagePadding + index * (columnWidth + columnGap);
    if (index > 0) drawRect(context, x - columnGap / 2, cursor + 12, 1, groupRowHeight - 24, divider, draw);
    let groupY = cursor + 15;
    groupY += drawText(context, labels[index]!, x + 16, groupY, columnWidth - 32, `500 22px ${sans}`, ink, 28, 'left', draw);
    groupY += 7;
    groupY += drawText(context, formatMoney(amounts[index]!, estimate.currency), x + 16, groupY, columnWidth - 32, `400 22px ${mono}`, lime, 28, 'right', draw);
    if (shares[index]) {
      groupY += 4;
      drawText(context, shares[index]!, x + 16, groupY, columnWidth - 32, `400 18px ${sans}`, muted, 22, 'left', draw);
    }
  });
  cursor += groupRowHeight + 12;

  if (estimate.total.gt(0)) {
    drawRect(context, pagePadding, cursor, contentWidth, 8, divider, draw);
    let segmentX = pagePadding;
    amounts.forEach((amount, index) => {
      const width = amount.times(contentWidth).div(estimate.total).toNumber();
      drawRect(context, segmentX, cursor, width, 8, groupColors[index]!, draw);
      segmentX += width;
    });
    cursor += 21;
  }
  return cursor + 2;
}

function drawCostRow(
  context: CanvasRenderingContext2D,
  estimate: ScorecardData,
  category: Category,
  x: number,
  y: number,
  width: number,
  draw: boolean,
): number {
  const amount = estimate.costs[category];
  const excluded = estimate.excluded[category];
  const innerWidth = width - 28;
  const labelWidth = innerWidth * 0.58;
  const amountWidth = innerWidth - labelWidth - 10;
  const label = categoryLabels[category];
  const labelHeight = textLines(context, label, labelWidth, `500 22px ${sans}`).length * 28;
  const excludedHeight = excluded ? 23 : 0;
  const amountHeight = textLines(context, formatMoney(amount, estimate.currency), amountWidth, `400 22px ${mono}`).length * 28;
  const contentHeight = Math.max(labelHeight + excludedHeight, amountHeight);
  const height = 10 + contentHeight + 10;
  let labelY = y + 10;
  labelY += drawText(context, label, x + 12, labelY, labelWidth, `500 22px ${sans}`, ink, 28, 'left', draw);
  if (excluded) {
    drawText(context, t('Excluded from total', 'Excluido del total'), x + 12, labelY, labelWidth, `500 18px ${sans}`, lime, 23, 'left', draw);
  }
  drawText(context, formatMoney(amount, estimate.currency), x + 12 + labelWidth + 10, y + 10, amountWidth, `400 22px ${mono}`, ink, 28, 'right', draw);
  drawRect(context, x, y + height - 1, width, 1, divider, draw);
  return height;
}

function drawCosts(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  let cursor = y;
  cursor += drawText(context, `${t('Cost breakdown', 'Desglose de costos')} · ${t('per', 'por')} ${estimate.basis === 'task' ? t('task', 'tarea') : t('month', 'mes')}`, pagePadding, cursor, contentWidth, `600 24px ${sans}`, ink, 30, 'left', draw);
  cursor += 10;
  const columnGap = 18;
  const columnWidth = (contentWidth - columnGap) / 2;
  const columns = [categories.slice(0, 4), categories.slice(4)];
  const columnEnds = columns.map((column, columnIndex) => {
    let columnY = cursor;
    const x = pagePadding + columnIndex * (columnWidth + columnGap);
    column.forEach(category => {
      columnY += drawCostRow(context, estimate, category, x, columnY, columnWidth, draw);
    });
    return columnY;
  });
  const tableBottom = Math.max(...columnEnds);
  drawRect(context, pagePadding + columnWidth + columnGap / 2, cursor, 1, tableBottom - cursor, divider, draw);
  return tableBottom + 11;
}

function drawBaseline(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  const baseline = estimate.manualBaseline;
  if (baseline === null) return y;

  const x = pagePadding;
  const leftWidth = 615;
  const amount = `${formatMoney(baseline.cost, estimate.currency)} ${t('per accepted task', 'por tarea aceptada')}`;
  const amountHeight = textLines(context, amount, contentWidth - 48, `400 22px ${mono}`).length * 29;
  const basis = `${localNumber(baseline.hours)} ${t('hours per accepted task', 'horas por tarea aceptada')} × ${formatMoney(baseline.hourlyRate, estimate.currency)} ${t('per hour', 'por hora')}`;
  const basisHeight = textLines(context, basis, leftWidth, `400 18px ${sans}`).length * 23;
  const height = 16 + 22 + 7 + amountHeight + 8 + basisHeight + 16;
  drawRect(context, x, y, contentWidth, height, cardBackground, draw);
  let leftY = y + 16;
  leftY += drawText(context, t('MANUAL LABOR BASELINE', 'COSTO MANUAL POR TAREA ACEPTADA'), x + 18, leftY, leftWidth, `600 18px ${sans}`, muted, 22, 'left', draw);
  leftY += 7;
  leftY += drawText(context, amount, x + 18, leftY, contentWidth - 48, `400 22px ${mono}`, lime, 29, 'left', draw);
  leftY += 8;
  drawText(context, basis, x + 18, leftY, leftWidth, `400 18px ${sans}`, muted, 23, 'left', draw);
  return y + height + 22;
}

function drawComparison(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  const comparison = estimate.comparison;
  if (comparison === null) return y;
  const activeComparison = comparison;

  const x = pagePadding;
  const innerX = x + 22;
  const innerWidth = contentWidth - 44;
  const valueGap = 16;
  const valueWidth = (innerWidth - valueGap * 2) / 3;
  const changedCosts = categories.filter(category => !comparison.costs[category].eq(estimate.costs[category]));
  const cvo = comparison.cvo === null ? '—' : formatMoney(comparison.cvo, estimate.currency);
  const metrics = [
    { label: t('COST PER ACCEPTED TASK', 'COSTO POR TAREA ACEPTADA'), value: cvo, font: `600 38px ${mono}`, line: 46 },
    { label: estimate.basis === 'month' ? t('MONTHLY COST', 'COSTO MENSUAL') : t('COST PER TASK', 'COSTO POR TAREA'), value: formatMoney(comparison.total, estimate.currency), font: `400 24px ${mono}`, line: 30 },
    { label: comparison.acceptedOutcomes === null ? t('ACCEPTANCE', 'ACEPTACIÓN') : comparison.acceptanceSource === 'rate' ? t('EXPECTED ACCEPTED TASKS/MONTH', 'TAREAS ACEPTADAS ESPERADAS POR MES') : t('ACCEPTED TASKS/MONTH', 'TAREAS ACEPTADAS POR MES'), value: comparison.acceptedOutcomes === null ? `${localNumber(comparison.acceptancePercent ?? 0)}%` : localNumber(comparison.acceptedOutcomes), font: `500 24px ${mono}`, line: 32 },
  ] as const;
  const valueTop = 13 + Math.max(...metrics.map(metric => drawText(context, metric.label, 0, 0, valueWidth - 28, `600 18px ${sans}`, muted, 22, 'left', false))) + 8;
  const metricsHeight = Math.max(...metrics.map(metric => {
    const valueHeight = drawText(context, metric.value, 0, 0, valueWidth - 28, metric.font, ink, metric.line, 'left', false);
    return valueTop + valueHeight + 16;
  }));

  function layoutContent(paint: boolean): number {
    let cursor = y + 19;
    cursor += drawText(context, t('HYPOTHETICAL COMPARISON', 'COMPARACIÓN SIMULADA'), innerX, cursor, innerWidth, `600 17px ${sans}`, lime, 21, 'left', paint);
    cursor += 7;
    cursor += drawText(context, activeComparison.label, innerX, cursor, innerWidth, `500 23px ${sans}`, ink, 29, 'left', paint);
    cursor += 7;
    cursor += drawText(context, t('All other assumptions held fixed.', 'Todos los demás supuestos se mantienen.'), innerX, cursor, innerWidth, `400 18px ${sans}`, muted, 23, 'left', paint);
    cursor += 16;

    metrics.forEach((metric, index) => {
      const metricX = innerX + index * (valueWidth + valueGap);
      drawRect(context, metricX, cursor, valueWidth, metricsHeight, cardBackground, paint);
      drawText(context, metric.label, metricX + 14, cursor + 13, valueWidth - 28, `600 18px ${sans}`, muted, 22, 'left', paint);
      drawText(context, metric.value, metricX + 14, cursor + valueTop, valueWidth - 28, metric.font, index === 0 ? lime : ink, metric.line, 'left', paint);
    });
    cursor += metricsHeight;
    const cvoNote = cvoIssueMessage(activeComparison.cvoIssue);
    if (activeComparison.cvo === null && cvoNote) {
      cursor += 10;
      cursor += drawText(context, cvoNote, innerX, cursor, innerWidth, `400 18px ${sans}`, muted, 23, 'left', paint);
    }
    cursor += 10;
    drawRect(context, innerX, cursor, innerWidth, 1, divider, paint);
    cursor += 12;
    cursor += drawText(context, t('Changed costs', 'Costos modificados'), innerX, cursor, innerWidth, `600 18px ${sans}`, muted, 22, 'left', paint);
    cursor += 4;
    if (changedCosts.length === 0) {
      cursor += drawText(context, t('Costs are unchanged from the actual estimate.', 'Los costos no cambiaron respecto de la estimación real.'), innerX, cursor, innerWidth, `400 18px ${sans}`, ink, 23, 'left', paint);
    } else {
      changedCosts.forEach(category => {
        const amount = `${formatMoney(estimate.costs[category], estimate.currency)} → ${formatMoney(activeComparison.costs[category], estimate.currency)}`;
        const labelHeight = drawText(context, categoryLabels[category], innerX + 16, 0, innerWidth - 32, `500 22px ${sans}`, ink, 28, 'left', false);
        const amountHeight = drawText(context, amount, innerX + 16, 0, innerWidth - 32, `400 22px ${mono}`, lime, 28, 'left', false);
        const rowHeight = 13 + labelHeight + 5 + amountHeight + 13;
        drawRect(context, innerX, cursor, innerWidth, rowHeight, cardBackground, paint);
        let rowY = cursor + 13;
        rowY += drawText(context, categoryLabels[category], innerX + 16, rowY, innerWidth - 32, `500 22px ${sans}`, ink, 28, 'left', paint);
        rowY += 5;
        drawText(context, amount, innerX + 16, rowY, innerWidth - 32, `400 22px ${mono}`, lime, 28, 'left', paint);
        cursor += rowHeight + 8;
      });
    }
    return cursor;
  }

  const contentBottom = layoutContent(false);
  const height = contentBottom - y + 24;
  drawRect(context, x, y, contentWidth, height, comparisonBackground, draw);
  if (draw) layoutContent(true);
  return y + height + 22;
}

function drawAssumptions(context: CanvasRenderingContext2D, estimate: ScorecardData, y: number, draw: boolean): number {
  const lines = [
    t('Cost per accepted task = Cost per Verified Outcome (CVO).', 'Costo por tarea aceptada = Costo por resultado verificado (CVO).'),
    t('Same workflow, reporting period, and acceptance standard across costs.', 'Mismo flujo, período de medición y estándar de aceptación para todos los costos.'),
    t('Costs for unsuccessful tasks are included. Acceptance includes work that meets the standard after correction or human fallback.', 'Se incluyen los costos de las tareas no exitosas. La aceptación incluye el trabajo que cumple el estándar después de correcciones o respaldo manual.'),
    ...estimate.pricingAssumptions,
  ];
  const textHeight = lines.reduce((sum, line) => sum + textLines(context, line, contentWidth - 40, `400 18px ${sans}`).length * 24, 0);
  const height = 14 + 22 + 8 + textHeight + 14;
  drawRect(context, pagePadding, y, contentWidth, height, cardBackground, draw);
  let cursor = y + 14;
  cursor += drawText(context, t('Assumptions', 'Supuestos'), pagePadding + 20, cursor, contentWidth - 40, `600 20px ${sans}`, ink, 22, 'left', draw);
  cursor += 8;
  lines.forEach(line => {
    cursor += drawText(context, line, pagePadding + 20, cursor, contentWidth - 40, `400 18px ${sans}`, muted, 24, 'left', draw);
  });
  return y + height + 24;
}

function drawScorecard(context: CanvasRenderingContext2D, estimate: ScorecardData, draw: boolean, height = 1): number {
  if (draw) {
    context.fillStyle = canvasBackground;
    context.fillRect(0, 0, canvasWidth, height);
  }

  let cursor = 47;
  cursor += drawText(context, 'Taskonomics', pagePadding, cursor, contentWidth, `700 36px ${sans}`, ink, 44, 'left', draw);
  cursor += 5;
  cursor += drawText(context, `${provenanceLabel[estimate.provenance]} · ${t('Currency', 'Moneda')}: ${estimate.currency}`, pagePadding, cursor, contentWidth, `400 18px ${sans}`, lime, 24, 'left', draw);
  cursor += 23;
  cursor = drawHero(context, estimate, cursor, draw);
  cursor = drawCostMix(context, estimate, cursor, draw);
  cursor = drawCosts(context, estimate, cursor, draw);
  cursor = drawBaseline(context, estimate, cursor, draw);
  cursor = drawComparison(context, estimate, cursor, draw);
  cursor = drawAssumptions(context, estimate, cursor, draw);
  cursor += drawText(context, credit, pagePadding, cursor, contentWidth, `500 18px ${sans}`, muted, 23, 'left', draw);
  return cursor + 43;
}

export async function renderScorecardPng(estimate: ScorecardData): Promise<Blob> {
  const fonts = document.fonts;
  if (!fonts) throw new Error(t('Taskonomics fonts could not be loaded', 'No se pudieron cargar las fuentes de Taskonomics'));
  await fonts.ready;
  const [bodyFaces, monoFaces] = await Promise.all([
    fonts.load(`700 30px ${sans}`, 'Taskonomics'),
    fonts.load(`400 18px ${mono}`, '0123456789$,.–'),
  ]);
  if (bodyFaces.length === 0 || monoFaces.length === 0) throw new Error(t('Taskonomics fonts could not be loaded', 'No se pudieron cargar las fuentes de Taskonomics'));

  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = 1;
  const context = canvas.getContext('2d');
  if (!context) throw new Error(t('Canvas is unavailable', 'Canvas no disponible'));

  const height = Math.ceil(drawScorecard(context, estimate, false));
  canvas.height = height;
  if (!Number.isSafeInteger(height) || height <= 0 || canvas.height !== height || canvas.width !== canvasWidth) {
    throw new Error(t('Scorecard exceeds the available canvas size.', 'El resumen supera el tamaño de imagen disponible.'));
  }
  drawScorecard(context, estimate, true, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.type === 'image/png' && blob.size > 0) {
        resolve(blob);
      } else {
        reject(new Error(t('PNG image could not be created', 'No se pudo crear la imagen PNG')));
      }
    }, 'image/png');
  });
}
