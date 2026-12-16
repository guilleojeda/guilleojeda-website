import { Decimal } from './calculations';
import { expect, test } from 'vitest';
import { agentCoreQuote, createAgentCoreEntry } from './agentCoreCosts';
import { calculateAwsQuote } from './awsPricing';

test('Gateway meters reproduce AWS’s published monthly example without combining ordinary calls and searches', () => {
  const entry = createAgentCoreEntry('gateway');
  if (entry.service !== 'gateway') throw new Error('Gateway entry has the wrong service type');
  entry.operations = {
    period: 'month',
    amount: { value: '200000000', invalid: false, touched: false },
  };
  entry.searchesEnabled = true;
  entry.searches = {
    period: 'month',
    amount: { value: '50000000', invalid: false, touched: false },
  };
  entry.indexingEnabled = true;
  entry.indexedTools = { value: '200', invalid: false, touched: false };

  const quote = agentCoreQuote(entry);
  expect(quote.charges.map(({ price, quantity, period, inventory }) => ({
    label: price.label,
    quantity,
    period,
    inventory,
  }))).toEqual([
    {
      label: 'Ordinary Gateway operations',
      quantity: { kind: 'complete', value: new Decimal(200000000) },
      period: 'month',
      inventory: undefined,
    },
    {
      label: 'Semantic tool searches',
      quantity: { kind: 'complete', value: new Decimal(50000000) },
      period: 'month',
      inventory: undefined,
    },
    {
      label: 'Gateway indexed tools',
      quantity: { kind: 'complete', value: new Decimal(200) },
      period: 'month',
      inventory: true,
    },
  ]);
  expect(calculateAwsQuote(quote, 'USD').monthPart).toEqual({ kind: 'complete', value: new Decimal(2250.04) });
});

test('new Runtime entries use V2 while V1 retains its own N. Virginia consumption rates', () => {
  const entry = createAgentCoreEntry('runtime');
  if (entry.service !== 'runtime') throw new Error('Runtime entry has the wrong service type');

  expect(entry.pricing).toBe('v2');
  const v2 = agentCoreQuote(entry);
  expect(v2.variant).toBe('V2 consumption');
  expect(v2.charges.map(charge => charge.price.rate)).toEqual([0.1276, 0.0169]);

  entry.pricing = 'v1';
  const v1 = agentCoreQuote(entry);
  expect(v1.variant).toBe('V1 consumption');
  expect(v1.charges.map(charge => charge.price.rate)).toEqual([0.0895, 0.00945]);
});

test('a compute charge applies its hourly rate to seconds before dividing', () => {
  const entry = createAgentCoreEntry('runtime');
  if (entry.service !== 'runtime') throw new Error('Runtime entry has the wrong service type');
  entry.pricing = 'v1';
  entry.vcpuTime.amount.value = '0';
  entry.memoryTime.amount.value = '37';
  entry.memoryTimeUnits = 3600;

  // 37 GB-seconds at $0.00945 per GB-hour.
  expect(calculateAwsQuote(agentCoreQuote(entry), 'USD').taskPart).toEqual({
    kind: 'complete', value: new Decimal('0.000097125'),
  });
});
