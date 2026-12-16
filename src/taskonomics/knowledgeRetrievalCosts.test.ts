import { Decimal } from './calculations';
import { expect, test } from 'vitest';
import { createAwsDraft, createAwsUsage } from './awsPricing';
import {
  bdaParserQuote,
  createBdaParserEntry,
  createKnowledgeBaseEntry,
  knowledgeBaseQuote,
} from './knowledgeRetrievalCosts';

function setDraft(draft: ReturnType<typeof createAwsDraft>, value: string, invalid = false) {
  draft.value = value;
  draft.invalid = invalid;
}

function usage(value: string, period: 'task' | 'month' = 'task') {
  const input = createAwsUsage(period);
  setDraft(input.amount, value);
  return input;
}

test('managed standard retrieval prices raw inventory and only its active Retrieve meter', () => {
  const entry = createKnowledgeBaseEntry();
  setDraft(entry.rawIndexedData, '2.5');
  entry.retrieveCalls = usage('1200', 'month');
  setDraft(entry.underlyingRetrieveCalls.amount, 'invalid', true);
  setDraft(entry.agenticCalls.amount, 'invalid', true);

  const quote = knowledgeBaseQuote(entry);
  expect(quote.variant).toBe('Managed · standard retrieval');
  expect(quote.charges).toEqual([
    {
      price: { label: 'Raw indexed data', rate: 5, per: 1, unit: 'GB-month' },
      quantity: { kind: 'complete', value: new Decimal(2.5) }, period: 'month', inventory: true,
    },
    {
      price: { label: 'Retrieve calls', rate: 1, per: 1000, unit: 'calls' },
      quantity: { kind: 'complete', value: new Decimal(1200) }, period: 'month',
    },
  ]);
  expect(quote.errors).toEqual({});
  expect(quote.details?.join(' ')).toMatch(/parser, embeddings and reranker are included/i);
  expect(quote.details?.join(' ')).toMatch(/includes managed answer generation/i);
});

test('managed agentic retrieval charges underlying and agentic calls but not standard calls', () => {
  const entry = createKnowledgeBaseEntry();
  entry.retrieval = 'managed-agentic';
  entry.rawIndexedData = { ...createAwsDraft(), value: '1' };
  entry.retrieveCalls = usage('bad');
  entry.retrieveCalls.amount.invalid = true;
  entry.underlyingRetrieveCalls = usage('3000', 'month');
  entry.agenticCalls = usage('4');

  const quote = knowledgeBaseQuote(entry);
  expect(quote.variant).toBe('Managed · managed agentic retrieval');
  expect(quote.charges.map(charge => [charge.price.rate, charge.quantity, charge.period])).toEqual([
    [5, { kind: 'complete', value: new Decimal(1) }, 'month'],
    [1, { kind: 'complete', value: new Decimal(3000) }, 'month'],
    [4, { kind: 'complete', value: new Decimal(4) }, 'task'],
  ]);
  expect(quote.errors).toEqual({});
});

test('custom agentic retrieval leaves the planner to its separately billed model and ignores inactive meters', () => {
  const entry = createKnowledgeBaseEntry();
  entry.retrieval = 'custom-agentic';
  entry.rawIndexedData = { ...createAwsDraft(), value: '0' };
  entry.retrieveCalls = usage('bad');
  entry.retrieveCalls.amount.invalid = true;
  entry.underlyingRetrieveCalls = usage('10');
  entry.agenticCalls = usage('bad');
  entry.agenticCalls.amount.invalid = true;

  const quote = knowledgeBaseQuote(entry);
  expect(quote.variant).toBe('Managed · custom agentic retrieval');
  expect(quote.charges.map(charge => charge.price.label)).toEqual(['Raw indexed data', 'Retrieve calls']);
  expect(quote.errors).toEqual({});
  expect(quote.details?.join(' ')).toMatch(/custom agentic retrieval uses the selected model/i);
});

test('customer-managed Knowledge Bases have an explicit zero Retrieve fee and ignore managed drafts', () => {
  const entry = createKnowledgeBaseEntry();
  entry.configuration = 'customer-managed';
  setDraft(entry.rawIndexedData, 'bad', true);
  entry.retrieveCalls = usage('bad');
  entry.retrieveCalls.amount.invalid = true;
  entry.underlyingRetrieveCalls = usage('bad');
  entry.underlyingRetrieveCalls.amount.invalid = true;
  entry.agenticCalls = usage('bad');
  entry.agenticCalls.amount.invalid = true;

  const quote = knowledgeBaseQuote(entry);
  expect(quote).toEqual({
    charges: [], errors: {}, variant: 'Customer-managed · $0 Bedrock Retrieve fee',
    details: [expect.stringMatching(/selected store and any separately billed embedding, parsing, reranking or answer-model usage are separate charges/i)],
    included: true,
  });
});

test('BDA parser quotes the page price, allows task averages and validates measured monthly totals as whole pages', () => {
  const entry = createBdaParserEntry();
  entry.pages = usage('1.5');
  const taskQuote = bdaParserQuote(entry);
  expect(taskQuote).toMatchObject({
    variant: 'Bedrock Data Automation · Knowledge Base parser',
    charges: [{
      price: { label: 'Bedrock Data Automation parser pages', rate: 0.01, per: 1, unit: 'page' },
      quantity: { kind: 'complete', value: new Decimal(1.5) }, period: 'task',
    }],
    errors: {},
  });
  expect(taskQuote.details?.join(' ')).toMatch(/standardized Bedrock Data Automation output/i);

  entry.pages = usage('1.5', 'month');
  const invalidMonthQuote = bdaParserQuote(entry);
  expect(invalidMonthQuote.charges[0]?.quantity.kind).toBe('invalid');
  expect(invalidMonthQuote.errors.pages).toMatch(/whole number/i);

  entry.pages = usage('2', 'month');
  const monthQuote = bdaParserQuote(entry);
  expect(monthQuote.charges[0]?.quantity).toEqual({ kind: 'complete', value: new Decimal(2) });
  expect(monthQuote.errors).toEqual({});
});
