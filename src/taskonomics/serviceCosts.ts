import {
  addCalculationAmounts,
  calculatedAmount,
  completeCalculationAmount,
  isRangeError,
  multiplyDivide,
  parseNonnegative,
  projectUnitAmount,
  type CalculationAmount,
  type Decimal,
  type DraftNumber,
  type PeriodicCalculation,
} from './calculations';
import { t } from './i18n';

export type ServiceCategory =
  | 'Finding information'
  | 'Actions and workflow infrastructure'
  | 'Automated checks';

export type ServiceBasis = 'per-item' | 'total-usage' | 'allocated-bill';
export type ServiceUsageBasis = Exclude<ServiceBasis, 'allocated-bill'>;
export type BillingUnit = 1 | 1000 | 1000000;
export type ServiceField = 'average' | 'totalQuantity' | 'unitPrice' | 'unitsPerCheck' | 'billAmount';

export type ServiceNumberDraft = {
  value: string;
  invalid: boolean;
  touched: boolean;
};

export type ServiceCharge = {
  id: number;
  /** Currently active source for calculation, including an allocated bill. */
  basis: ServiceBasis;
  /** Last authored usage source, retained while an allocated bill is active. */
  usageBasis: ServiceUsageBasis;
  toolName?: string;
  fields: Record<ServiceField, ServiceNumberDraft>;
  /** Unit attached to the stored price; display-unit changes leave this intact. */
  authoredPriceUnit: BillingUnit;
  priceUnit: BillingUnit;
};

export type ServiceCalculation = PeriodicCalculation<Record<number, Partial<Record<ServiceField, string>>>>;

const numberError = t('Enter a nonnegative finite number.', 'Ingresá un número finito no negativo.');

function emptyField(): ServiceNumberDraft {
  return { value: '', invalid: false, touched: false };
}

function emptyFields(): Record<ServiceField, ServiceNumberDraft> {
  return {
    average: emptyField(),
    totalQuantity: emptyField(),
    unitPrice: emptyField(),
    unitsPerCheck: emptyField(),
    billAmount: emptyField(),
  };
}

export function createServiceCharge(id: number, category: ServiceCategory, example = false): ServiceCharge {
  const charge: ServiceCharge = {
    id,
    basis: 'per-item',
    usageBasis: 'per-item',
    fields: emptyFields(),
    authoredPriceUnit: 1,
    priceUnit: 1,
  };
  if (!example) return charge;

  const exampleValues: Record<ServiceCategory, { average: string; totalQuantity: string; unitPrice: string }> = {
    'Finding information': { average: '10', totalQuantity: '1000', unitPrice: '0.05' },
    'Actions and workflow infrastructure': { average: '10', totalQuantity: '1000', unitPrice: '0.1' },
    'Automated checks': { average: '50', totalQuantity: '5000', unitPrice: '0.02' },
  };
  const values = exampleValues[category];
  charge.fields.average.value = values.average;
  charge.fields.totalQuantity.value = values.totalQuantity;
  charge.fields.unitPrice.value = values.unitPrice;
  if (category === 'Automated checks') charge.fields.unitsPerCheck.value = '1';
  return charge;
}

export function createServiceExample(category: ServiceCategory): ServiceCharge[] {
  const primary = createServiceCharge(1, category, true);
  if (category === 'Automated checks') return [primary];

  const bill = createServiceCharge(2, category);
  bill.basis = 'allocated-bill';
  bill.fields.billAmount.value = category === 'Finding information' ? '50' : '400';
  return [primary, bill];
}

function activeFields(charge: ServiceCharge, category: ServiceCategory): ServiceField[] {
  switch (charge.basis) {
    case 'per-item':
      return category === 'Automated checks'
        ? ['average', 'unitsPerCheck', 'unitPrice']
        : ['average', 'unitPrice'];
    case 'total-usage':
      return ['totalQuantity', 'unitPrice'];
    case 'allocated-bill':
      return ['billAmount'];
  }
}

function readDraft(draft: ServiceNumberDraft): DraftNumber {
  return draft.invalid ? { kind: 'invalid' } : parseNonnegative(draft.value);
}

export function calculateServiceCosts(
  charges: ServiceCharge[],
  category: ServiceCategory,
): ServiceCalculation {
  const errors: ServiceCalculation['errors'] = {};
  let taskPart: CalculationAmount = completeCalculationAmount(0);
  let monthPart: CalculationAmount = completeCalculationAmount(0);
  let rangeError = false;

  for (const charge of charges) {
    const chargeErrors: Partial<Record<ServiceField, string>> = {};
    errors[charge.id] = chargeErrors;
    const fields = activeFields(charge, category);
    const values: Partial<Record<ServiceField, DraftNumber>> = {};
    let chargeReady = true;

    for (const field of fields) {
      const parsed = readDraft(charge.fields[field]);
      values[field] = parsed;
      if (!('value' in parsed)) {
        chargeReady = false;
        if (parsed.kind === 'invalid') {
          chargeErrors[field] = numberError;
        }
      }
    }
    const period = charge.basis === 'per-item' ? 'task' : 'month';
    let amount: CalculationAmount;
    if (!chargeReady) {
      const invalid = Object.keys(chargeErrors).length > 0;
      amount = invalid ? { kind: 'invalid' } : { kind: 'unknown' };
    } else {
      let factors: Decimal[];
      if (charge.basis === 'allocated-bill') {
        factors = [valueOf(values, 'billAmount')];
      } else if (charge.basis === 'total-usage') {
        factors = [valueOf(values, 'totalQuantity'), valueOf(values, 'unitPrice')];
      } else {
        factors = [valueOf(values, 'average')];
        if (category === 'Automated checks') factors.push(valueOf(values, 'unitsPerCheck'));
        factors.push(valueOf(values, 'unitPrice'));
      }
      const divisor = charge.basis === 'allocated-bill' ? 1 : charge.authoredPriceUnit;
      amount = calculatedAmount(multiplyDivide(factors, divisor));
    }
    if (period === 'task') {
      taskPart = addCalculationAmounts(taskPart, amount);
      if (isRangeError(taskPart)) rangeError = true;
    } else {
      monthPart = addCalculationAmounts(monthPart, amount);
      if (isRangeError(monthPart)) rangeError = true;
    }
  }

  return { taskPart, monthPart, errors, rangeError };
}

export function projectServicePrice(charge: ServiceCharge): string | undefined {
  return projectUnitAmount(
    charge.fields.unitPrice.value,
    charge.fields.unitPrice.invalid,
    charge.authoredPriceUnit,
    charge.priceUnit,
  );
}

function valueOf(values: Partial<Record<ServiceField, DraftNumber>>, field: ServiceField): Decimal {
  return (values[field] as { value: Decimal }).value;
}
