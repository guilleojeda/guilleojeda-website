// @vitest-environment jsdom
import { Decimal } from './calculations';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { categoryIds as categories, type CategoryId as Category } from './estimate';
import { DownloadScorecard } from './DownloadScorecard';
import type { ScorecardData } from './scorecard';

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
    manualBaseline: null,
    comparison: null,
    ...overrides,
  };
}

let fills: { text: string; y: number }[];
let fontReady: Promise<void>;
let releaseFonts: () => void;
let createObjectUrl: ReturnType<typeof vi.fn>;
let clickedDownloads: { href: string; filename: string }[];

function installBrowserSubstitutes(): void {
  fills = [];
  clickedDownloads = [];
  fontReady = new Promise(resolve => { releaseFonts = resolve; });
  let currentFont = '';
  const context = {
    fillStyle: '',
    get font() { return currentFont; },
    set font(value: string) { currentFont = value; },
    textBaseline: '',
    textAlign: '',
    measureText(text: string) {
      const fontSize = Number.parseFloat(currentFont.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? '16');
      return { width: [...text].length * fontSize * 0.56 };
    },
    fillRect: vi.fn(),
    fillText(text: string, _x: number, y: number) { fills.push({ text, y }); },
  } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(new Blob(['png'], { type: 'image/png' })));
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    value: { ready: fontReady, load: vi.fn(async () => [{} as FontFace]) },
  });
  createObjectUrl = vi.fn(() => 'blob:taskonomics-scorecard');
  vi.stubGlobal('URL', { ...URL, createObjectURL: createObjectUrl, revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clickedDownloads.push({ href: this.href, filename: this.download });
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('starts a user-requested PNG download from the captured estimate snapshot', async () => {
  installBrowserSubstitutes();
  const original = estimate({
    pricingAssumptions: ['Manual input $2 per 1M.'],
    manualBaseline: { hours: '8', hourlyRate: new Decimal(50), cost: new Decimal(400) },
    comparison: {
      label: 'Model cost −50%',
      acceptanceSource: 'counts',
      acceptancePercent: 95,
      acceptedOutcomes: 95,
      total: new Decimal(7900),
      cvo: new Decimal(7900).div(95),
      cvoIssue: null,
      costs: { ...costs, aiModelUsage: new Decimal(100) },
    },
  });
  const originalCosts = original.costs as Record<Category, Decimal>;
  const renderEstimate = (data: ScorecardData) => <DownloadScorecard key={String(data.total)} estimate={data} />;
  const view = render(renderEstimate(original));
  const button = screen.getByRole('button', { name: 'Download scorecard' });

  expect(button.getAttribute('title')).toBe('Download scorecard');
  expect(button.className).toBe('scorecard-download-button');
  expect(clickedDownloads).toHaveLength(0);
  expect(screen.queryByRole('status')).toBeNull();

  fireEvent.click(button);
  expect(screen.getByRole('status').textContent).toBe('Preparing scorecard…');
  originalCosts.aiModelUsage = new Decimal(9000);
  (original.pricingAssumptions as string[])[0] = 'Changed input $9 per 1M.';
  view.rerender(renderEstimate(estimate({ total: new Decimal(8200), cvo: new Decimal(8200).div(95) })));
  expect(screen.queryByText('Preparing scorecard…')).toBeNull();
  releaseFonts();

  await waitFor(() => expect(clickedDownloads).toHaveLength(1));
  expect(clickedDownloads[0]).toEqual({ href: 'blob:taskonomics-scorecard', filename: 'taskonomics-scorecard.png' });
  expect(fills.map(fill => fill.text).join('\n')).toContain('$200.00');
  expect(fills.map(fill => fill.text).join('\n')).not.toContain('$9,000.00');
  expect(fills.map(fill => fill.text).join('\n')).toContain('Manual input $2 per 1M.');
  expect(fills.map(fill => fill.text).join('\n')).not.toContain('Changed input $9 per 1M.');
  expect(screen.queryByRole('status')).toBeNull();
});

test('keeps the button disabled while preparing and uses polite status feedback', async () => {
  installBrowserSubstitutes();
  render(<DownloadScorecard estimate={estimate()} />);
  const button = screen.getByRole('button', { name: 'Download scorecard' });

  fireEvent.click(button);
  expect(button.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Preparing scorecard…');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(button);
  releaseFonts();

  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Download started.'));
  expect(button.hasAttribute('disabled')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(clickedDownloads).toHaveLength(1);
});

test('reports export failures honestly and allows retry', async () => {
  installBrowserSubstitutes();
  releaseFonts();
  createObjectUrl.mockImplementationOnce(() => { throw new Error('download unavailable'); });
  render(<DownloadScorecard estimate={estimate()} />);
  const button = screen.getByRole('button', { name: 'Download scorecard' });

  fireEvent.click(button);
  expect((await screen.findByRole('alert')).textContent).toBe('Could not create the scorecard. Try again.');
  expect(screen.queryByRole('status')).toBeNull();
  expect(button.hasAttribute('disabled')).toBe(false);

  fireEvent.click(button);
  await waitFor(() => expect(clickedDownloads).toHaveLength(1));
  expect((await screen.findByRole('status')).textContent).toBe('Download started.');
  expect(createObjectUrl).toHaveBeenCalledTimes(2);
});
