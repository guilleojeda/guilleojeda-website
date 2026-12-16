import { estimateReducer, type CategoryId, type Estimate, type EstimateAction, type Period } from './estimate';

export type Provenance = 'example' | 'edited-example' | 'fresh';

export type NumericEdit = {
  field: symbol;
  startingValue: string;
};

type EstimateInputs = {
  estimate: Estimate;
  provenance: Provenance;
  displayPeriods: Partial<Record<CategoryId, Period>>;
};

type EstimateEditor = EstimateInputs & {
  numericEdit?: NumericEdit & { original: EstimateInputs };
};

type EditorAction =
  | { type: 'change'; action: EstimateAction; edited: boolean; edit: NumericEdit | undefined }
  | { type: 'finish-number'; field: symbol }
  | { type: 'restore-number'; field: symbol }
  | { type: 'display-period'; categoryId: CategoryId; period: Period }
  | { type: 'reset'; estimate: Estimate; provenance: Provenance };

export function createEstimateEditor(estimate: Estimate, provenance: Provenance): EstimateEditor {
  return { estimate, provenance, displayPeriods: {} };
}

export function editEstimate(state: EstimateEditor, action: EditorAction): EstimateEditor {
  const { estimate, provenance, displayPeriods, numericEdit } = state;
  switch (action.type) {
    case 'change': {
      const nextEstimate = estimateReducer(estimate, action.action);
      if (nextEstimate === estimate) return state;
      const nextPeriods = action.action.type === 'replace-task-rollup'
        ? { ...displayPeriods, [action.action.categoryId]: 'task' as const }
        : displayPeriods;
      // Only the active field's own input events can restore a prior source.
      const edit = action.edit && (numericEdit?.field === action.edit.field
        ? numericEdit
        : { ...action.edit, original: { estimate, provenance, displayPeriods } });
      return {
        estimate: nextEstimate,
        provenance: action.edited && provenance === 'example' ? 'edited-example' : provenance,
        displayPeriods: nextPeriods,
        ...(edit && { numericEdit: edit }),
      };
    }
    case 'finish-number':
      return numericEdit?.field === action.field ? { estimate, provenance, displayPeriods } : state;
    case 'restore-number':
      return numericEdit?.field === action.field ? numericEdit.original : state;
    case 'display-period':
      return { estimate, provenance, displayPeriods: { ...displayPeriods, [action.categoryId]: action.period } };
    case 'reset':
      return createEstimateEditor(action.estimate, action.provenance);
  }
}
