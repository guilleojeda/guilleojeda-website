// @vitest-environment jsdom
import { Decimal } from './calculations';
import { afterEach, expect, test, vi } from 'vitest';
import { categoryIds as categories, type CategoryId as Category } from './estimate';
import { renderScorecardPng, type ScorecardData } from './scorecard';

const costs: Record<Category, Decimal> = {
  aiModelUsage: new Decimal(200),
  findingInformation: new Decimal(100),
  infrastructure: new Decimal(500),
  automatedChecks: new Decimal(100),
  humanWork: new Decimal(5000),
  correctionsFallback: new Decimal(2000),
  downstreamConsequences: new Decimal(100),
  additionalCosts: new Decimal(0),
};

function estimate(overrides: Partial<ScorecardData> = {}): ScorecardData {
  return {
    currency: 'USD',
    provenance: 'example',
    basis: 'month',
    taskCost: (overrides.total ?? new Decimal(8000)).div(100),
    monthlyCost: overrides.total ?? new Decimal(8000),
    acceptancePercent: overrides.acceptedOutcomes ?? 95,
    acceptanceSource: 'counts',
    pricingAssumptions: [],
    workItems: 100,
    acceptedOutcomes: 95,
    total: new Decimal(8000),
    cvo: new Decimal(8000).div(95),
    cvoIssue: null,
    costs: { ...costs },
    excluded: Object.fromEntries(categories.map(category => [category, false])) as Record<Category, boolean>,
    manualBaseline: { hours: '8', hourlyRate: new Decimal(50), cost: new Decimal(400) },
    comparison: null,
    ...overrides,
  };
}

let drawCalls: { text: string; x: number; y: number; font: string }[];
let drawRects: { x: number; y: number; width: number; height: number; color: string }[];
let canvas: HTMLCanvasElement;
let fontLoads: string[];
let encodedBlob: Blob | null;

function installCanvasAndFonts(): void {
  drawCalls = [];
  drawRects = [];
  fontLoads = [];
  encodedBlob = new Blob(['png-bytes'], { type: 'image/png' });
  let currentFont = '';
  let currentFill = '';
  const context = {
    get fillStyle() { return currentFill; },
    set fillStyle(value: string) { currentFill = value; },
    get font() { return currentFont; },
    set font(value: string) { currentFont = value; },
    textBaseline: '',
    textAlign: '',
    measureText(text: string) {
      const fontSize = Number.parseFloat(currentFont.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '16');
      return { width: [...text].length * fontSize * 0.56 };
    },
    fillRect(x: number, y: number, width: number, height: number) {
      drawRects.push({ x, y, width, height, color: currentFill });
    },
    fillText(text: string, x: number, y: number) {
      drawCalls.push({ text, x, y, font: currentFont });
    },
  } as unknown as CanvasRenderingContext2D;

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(encodedBlob));
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      ready: Promise.resolve(),
      load: vi.fn(async (font: string) => {
        fontLoads.push(font);
        return [{} as FontFace];
      }),
    },
  });
  canvas = document.createElement('canvas');
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(tagName => {
    const element = createElement(tagName);
    if (tagName === 'canvas') canvas = element as HTMLCanvasElement;
    return element;
  });
}

afterEach(() => vi.restoreAllMocks());

function expectComparisonBottomPadding(minimum: number): void {
  const comparisonPanel = drawRects.find(rectangle => rectangle.color === '#e8e3d5');
  expect(comparisonPanel).toBeDefined();
  const panel = comparisonPanel!;
  const panelText = drawCalls.filter(call => call.y >= panel.y && call.y < panel.y + panel.height);
  const lastTextBottom = Math.max(...panelText.map(call => {
    const fontSize = Number.parseFloat(call.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '16');
    return call.y + fontSize + 6;
  }));
  expect(panel.y + panel.height - lastTextBottom).toBeGreaterThanOrEqual(minimum);
}

test('renders a complete, branded example PNG after bundled fonts load', async () => {
  installCanvasAndFonts();

  const blob = await renderScorecardPng(estimate());

  expect(blob.type).toBe('image/png');
  expect(fontLoads).toEqual(expect.arrayContaining(['700 30px "Taskonomics Sans"', '400 18px "Taskonomics Mono"']));
  const imageText = drawCalls.map(call => call.text).join('\n');
  expect(imageText).toContain('Taskonomics');
  expect(imageText).toContain('Illustrative example');
  expect(imageText).toContain('$84.21');
  expect(imageText).toContain('100');
  expect(imageText).toContain('95');
  expect(imageText).toContain('AI model usage');
  expect(imageText).toContain('Downstream consequences');
  expect(imageText).toContain('Cost breakdown · per month');
  expect(imageText).toContain('$5,000.00');
  expect(imageText).toContain('MANUAL LABOR BASELINE');
  expect(imageText.replace(/\s+/g, ' ')).toContain('Cost per Verified Outcome (CVO)');
  expect(imageText).toContain('Costs for unsuccessful tasks are included.');
  expect(imageText).toContain('caylent.com');
  expect(drawCalls.some(call => call.text === 'AI model usage' && call.font.includes('22px "Taskonomics Sans"'))).toBe(true);
  expect(canvas.width).toBe(1200);
  expect(canvas.height).toBeGreaterThan(700);
  expect(canvas.height).toBeLessThan(1300);
});

test('marks excluded costs and keeps zero-outcome CVO undefined', async () => {
  installCanvasAndFonts();
  const excluded: Record<Category, boolean> = Object.fromEntries(categories.map(category => [category, false])) as Record<Category, boolean>;
  excluded.aiModelUsage = true;

  await renderScorecardPng(estimate({ acceptedOutcomes: 0, cvo: null, cvoIssue: 'zero-acceptance', excluded }));

  const imageText = drawCalls.map(call => call.text).join('\n');
  expect(imageText).toContain('No accepted tasks; cost per accepted task is undefined.');
  expect(imageText).toContain('Excluded from total');
  expect(imageText).toContain('—');
  expect(imageText).not.toContain('$0.00 per accepted task');
});

test('separates a hypothetical result, its own accepted count, and changed costs', async () => {
  installCanvasAndFonts();
  const comparisonCosts = { ...costs, aiModelUsage: new Decimal(100) };

  await renderScorecardPng(estimate({
    comparison: {
      label: 'Custom comparison',
      acceptanceSource: 'counts',
      acceptancePercent: 93,
      acceptedOutcomes: 93,
      total: new Decimal(7900),
      cvo: new Decimal(7900).div(93),
      cvoIssue: null,
      costs: comparisonCosts,
    },
  }));

  const imageText = drawCalls.map(call => call.text).join('\n');
  expect(imageText).toContain('HYPOTHETICAL COMPARISON');
  expect(imageText).toContain('Custom comparison');
  expect(imageText).toContain('$84.95');
  expect(imageText).toContain('93');
  expect(imageText).toContain('$200.00 → $100.00');
  expect(imageText).toContain('All other assumptions held fixed.');
  expectComparisonBottomPadding(16);
});

test('explains a hypothetical CVO range failure without labeling it zero acceptance', async () => {
  installCanvasAndFonts();
  await renderScorecardPng(estimate({
    comparison: {
      label: 'Custom comparison',
      acceptanceSource: 'rate',
      acceptancePercent: 1,
      acceptedOutcomes: null,
      total: new Decimal(1e308),
      cvo: null,
      cvoIssue: 'range',
      costs,
    },
  }));

  const imageText = drawCalls.map(call => call.text).join('\n');
  expect(imageText).toContain('These values are too large for the supported range.');
  expect(imageText).not.toContain('No accepted tasks; cost per accepted task is undefined.');
});

test('renders authored consequence assumptions and their workload share', async () => {
  installCanvasAndFonts();
  await renderScorecardPng(estimate({
    pricingAssumptions: [
      'Downstream consequences · incidents 1 per task · incremental cost $1 per incident · remediation $200 per month. Workload share 50%.',
    ],
  }));

  const imageText = drawCalls.map(call => call.text).join(' ');
  expect(imageText).toContain('incremental cost $1 per incident');
  expect(imageText).toContain('remediation $200 per month');
  expect(imageText).toContain('Workload share 50%.');
});

test('wraps long currency values into a taller image instead of clipping them', async () => {
  installCanvasAndFonts();
  const longCosts = { ...costs, aiModelUsage: new Decimal(1e308) };
  const data = estimate({ costs: longCosts, total: new Decimal(1e308), cvo: new Decimal(1e308).div(95), manualBaseline: null });

  await renderScorecardPng(data);

  expect(canvas.height).toBeGreaterThan(1000);
  expect(drawCalls.map(call => call.text).join(' ')).toContain('caylent.com');
  expect(drawCalls.every(call => call.y < canvas.height)).toBe(true);
  expect(drawCalls.some(call => call.text.length < 40 && call.font.includes('Taskonomics Mono'))).toBe(true);
});

test('supports a free model, known zero group costs, and a zero-cost zero-outcome comparison', async () => {
  installCanvasAndFonts();
  const freeCosts = { ...costs, aiModelUsage: new Decimal(0) };
  await renderScorecardPng(estimate({ costs: freeCosts, total: new Decimal(7800), cvo: new Decimal(7800).div(95), manualBaseline: null }));
  expect(drawCalls.map(call => call.text).join('\n')).toContain('$0.00');
  expect(drawCalls.map(call => call.text).join('\n')).not.toContain('0% of total');

  vi.restoreAllMocks();
  installCanvasAndFonts();
  const noCosts = Object.fromEntries(categories.map(category => [category, new Decimal(0)])) as Record<Category, Decimal>;
  const zeroEstimate = estimate({
    acceptedOutcomes: 0,
    total: new Decimal(0),
    cvo: null,
    cvoIssue: 'zero-acceptance',
    costs: noCosts,
    manualBaseline: null,
    comparison: {
      label: 'Price comparison with several fixed operating and acceptance assumptions across the entire workflow and reporting period',
      acceptanceSource: 'counts',
      acceptancePercent: 0,
      acceptedOutcomes: 0,
      total: new Decimal(0),
      cvo: null,
      cvoIssue: 'zero-acceptance',
      costs: noCosts,
    },
  });
  await renderScorecardPng(zeroEstimate);
  const imageText = drawCalls.map(call => call.text).join('\n');
  expect(imageText).toContain('Costs are unchanged from the actual estimate.');
  expect(imageText).toContain('No accepted tasks; cost per accepted task is undefined.');
  expect(imageText).toContain('reporting period');
  expect(imageText).not.toContain('% of total');
  expectComparisonBottomPadding(16);
});

test('sizes a hypothetical panel for wrapped labels and long changed currency values', async () => {
  installCanvasAndFonts();
  const longActualCosts = { ...costs, aiModelUsage: new Decimal(1e308) };
  const longComparisonCosts = { ...longActualCosts, aiModelUsage: new Decimal(5e307) };

  await renderScorecardPng(estimate({
    costs: longActualCosts,
    total: new Decimal(1e308),
    cvo: new Decimal(1e308).div(95),
    manualBaseline: null,
    comparison: {
      label: 'Model price comparison with many fixed workflow and reporting assumptions that wrap over several lines in this scorecard',
      acceptanceSource: 'counts',
      acceptancePercent: 93,
      acceptedOutcomes: 93,
      total: new Decimal(5e307),
      cvo: new Decimal(5e307).div(93),
      cvoIssue: null,
      costs: longComparisonCosts,
    },
  }));

  expectComparisonBottomPadding(16);
  expect(canvas.height).toBeGreaterThan(1400);
  const panel = drawRects.find(rectangle => rectangle.color === '#e8e3d5')!;
  const currencyLines = drawCalls.filter(call => call.y >= panel.y
    && call.y < panel.y + panel.height
    && call.font.includes('22px "Taskonomics Mono"'));
  expect(currencyLines.length).toBeGreaterThan(10);
});

test('fails clearly when either bundled font or canvas context is unavailable', async () => {
  installCanvasAndFonts();
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      ready: Promise.resolve(),
      load: vi.fn(async (font: string) => font.includes('Taskonomics Mono') ? [] : [{} as FontFace]),
    },
  });
  await expect(renderScorecardPng(estimate())).rejects.toThrow('Taskonomics fonts could not be loaded');

  vi.restoreAllMocks();
  installCanvasAndFonts();
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: {
      ready: Promise.resolve(),
      load: vi.fn(async (font: string) => font.includes('Taskonomics Mono') ? [{} as FontFace] : []),
    },
  });
  await expect(renderScorecardPng(estimate())).rejects.toThrow('Taskonomics fonts could not be loaded');

  Object.defineProperty(document, 'fonts', { configurable: true, value: undefined });
  await expect(renderScorecardPng(estimate())).rejects.toThrow('Taskonomics fonts could not be loaded');

  vi.restoreAllMocks();
  installCanvasAndFonts();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  await expect(renderScorecardPng(estimate())).rejects.toThrow('Canvas is unavailable');
});

test('rejects an empty PNG encoding result', async () => {
  installCanvasAndFonts();
  encodedBlob = null;

  await expect(renderScorecardPng(estimate())).rejects.toThrow('PNG image could not be created');
});

test('a task-only scorecard includes all eight costs, tiny amounts and pricing assumptions without invented counts', async () => {
  installCanvasAndFonts();
  const taskCosts = Object.fromEntries(categories.map(category => [category, new Decimal(0)])) as Record<Category, Decimal>;
  taskCosts.aiModelUsage = new Decimal(1);
  taskCosts.additionalCosts = new Decimal(0.000075);
  await renderScorecardPng(estimate({
    basis: 'task', taskCost: new Decimal(1.000075), monthlyCost: null,
    total: new Decimal(1.000075), cvo: new Decimal(1.000075).div(0.8),
    workItems: null, acceptedOutcomes: null,
    acceptancePercent: 80, acceptanceSource: 'rate',
    costs: taskCosts, manualBaseline: null,
    pricingAssumptions: ['Other / manual prices: Input price $2 per 1M tokens.'],
    comparison: {
      label: 'Model cost reduction 50%; acceptance: 50%',
      acceptancePercent: 50, acceptanceSource: 'rate', acceptedOutcomes: null,
      total: new Decimal(0.500075), cvo: new Decimal(1.00015),
      cvoIssue: null,
      costs: { ...taskCosts, aiModelUsage: new Decimal(0.5) },
    },
  }));
  const text = drawCalls.map(call => call.text).join('\n');
  expect(text).toContain('COST PER TASK');
  expect(text).toContain('Cost breakdown · per task');
  expect(text).toContain('Acceptance: 80% (estimate)');
  expect(text).toContain('Additional costs');
  expect(text).toContain('$0.000075');
  expect(text).toContain('Input price $2 per 1M tokens.');
  expect(text).not.toContain('Tasks per month:');
  expect(text).not.toContain('Accepted tasks/month:');
  expect(text).not.toContain('Monthly cost:');
  expectComparisonBottomPadding(16);
});

test('a task-basis scorecard retains known monthly totals and labels rate-derived comparison counts', async () => {
  installCanvasAndFonts();
  const taskCosts = Object.fromEntries(categories.map(category => [category, new Decimal(0)])) as Record<Category, Decimal>;
  taskCosts.aiModelUsage = new Decimal(1);
  taskCosts.additionalCosts = new Decimal(0.2);
  await renderScorecardPng(estimate({
    basis: 'task', total: new Decimal(1.2), taskCost: new Decimal(1.2), monthlyCost: new Decimal(3.6), cvo: new Decimal(2.4),
    workItems: 3, acceptedOutcomes: 1.5, acceptancePercent: 50, acceptanceSource: 'rate',
    costs: taskCosts, manualBaseline: null,
    comparison: {
      label: 'Model cost reduction 50%; acceptance: 75%',
      total: new Decimal(0.7), cvo: new Decimal(0.7).div(0.75),
      cvoIssue: null,
      acceptancePercent: 75, acceptanceSource: 'rate', acceptedOutcomes: 2.25,
      costs: { ...taskCosts, aiModelUsage: new Decimal(0.5) },
    },
  }));
  const text = drawCalls.map(call => call.text).join(' ');
  expect(text).toContain('Monthly cost: $3.60');
  expect(text).toContain('Expected accepted tasks/month: 1.5');
  expect(text).toContain('EXPECTED ACCEPTED TASKS/MONTH');
  expect(text).toContain('2.25');
  expectComparisonBottomPadding(16);
});

test('zero observed tasks retain the monthly bill and omit undefined rate and task allocation', async () => {
  installCanvasAndFonts();
  const monthlyCosts = Object.fromEntries(categories.map(category => [category, new Decimal(0)])) as Record<Category, Decimal>;
  monthlyCosts.additionalCosts = new Decimal(200);
  await renderScorecardPng(estimate({
    basis: 'month', total: new Decimal(200), monthlyCost: new Decimal(200), taskCost: null, cvo: null, cvoIssue: 'zero-acceptance',
    workItems: 0, acceptedOutcomes: 0, acceptancePercent: null, acceptanceSource: 'counts',
    costs: monthlyCosts, manualBaseline: null,
  }));
  const text = drawCalls.map(call => call.text).join(' ');
  expect(text).toContain('$200.00');
  expect(text).toContain('Tasks per month: 0');
  expect(text).toContain('Accepted tasks/month: 0');
  expect(text).not.toContain('Acceptance:');
  expect(text).not.toContain('Cost per task:');
  expect(text).not.toContain('null');
});
