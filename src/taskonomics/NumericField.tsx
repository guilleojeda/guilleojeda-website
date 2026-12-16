import { createContext, useContext, useEffect, useRef, useState, type ClipboardEvent, type SyntheticEvent, type KeyboardEvent } from 'react';
import { Decimal, decimalInputPattern, parseDecimal } from './calculations';
import { es, localDecimal } from './i18n';

type NumericFieldProps = {
  id: string;
  inputRef?: (input: HTMLInputElement | null) => void;
  label: string;
  value: string;
  displayValue?: string;
  invalid: boolean;
  onChange: (value: string) => void;
  onInvalidInput: () => void;
  onBlur: () => void;
  error?: string | undefined;
  hint?: string | undefined;
  sharedErrorId?: string | undefined;
  sharedInvalid?: boolean | undefined;
  disabled?: boolean | undefined;
  step?: '1' | 'any';
  min?: number;
  max?: number | undefined;
  prefix?: string;
  className?: string;
  editingContext?: string;
  retainedContext?: string;
};

type NumericFieldInputProps = NumericFieldProps & {
  active: boolean;
};

export type NumericInputChange = {
  field: symbol;
  displayed: string | undefined;
  entered: string | undefined;
  incremental: boolean;
};

export const NumericEditContext = createContext<{
  update: (input: NumericInputChange, apply: () => void) => void;
  finish: (field: symbol) => void;
} | null>(null);

function normalizeInput(text: string): string {
  return es ? text.replace(',', '.') : text;
}

function normalizedNumber(text: string): string | undefined {
  const parsed = parseDecimal(normalizeInput(text));
  return 'value' in parsed ? parsed.value.toString() : undefined;
}

function isCompleteNumericInput(text: string): boolean {
  return text === '' || (text.trim() === text && decimalInputPattern.test(normalizeInput(text)));
}

function isIncrementalInput(event: Event): boolean {
  if (typeof InputEvent === 'undefined' || !(event instanceof InputEvent)) return false;
  // Pasting, stepping, and inserting a whole value are standalone edits.
  return event.inputType.startsWith('delete')
    || (event.inputType === 'insertText' && (event.data?.length ?? 0) <= 1);
}

function allowNumericPaste(event: ClipboardEvent<HTMLInputElement>) {
  const pasted = event.clipboardData.getData('text');
  const input = event.currentTarget;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const next = input.value.slice(0, start) + pasted + input.value.slice(end);
  if (!pasted || !isCompleteNumericInput(next) || normalizedNumber(next) === undefined) event.preventDefault();
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return <p id={id} className="field-error" role="alert">{message}</p>;
}

export function NumericField(props: NumericFieldProps) {
  const currentContext = props.editingContext ?? '';
  const contexts = [...new Set([
    currentContext,
    ...(props.retainedContext === undefined ? [] : [props.retainedContext]),
  ])];

  return <>
    {contexts.map((context, index) => {
      const active = context === currentContext;
      return <NumericFieldInput
        key={context}
        {...props}
        active={active}
        id={active ? props.id : `${props.id}-buffer-${index}`}
        {...(active && props.inputRef ? { inputRef: props.inputRef } : {})}
      />;
    })}
  </>;
}

function NumericFieldInput({
  active,
  id,
  inputRef,
  label,
  value,
  displayValue: projection,
  invalid,
  onChange,
  onInvalidInput,
  onBlur,
  error,
  hint,
  sharedErrorId,
  sharedInvalid = false,
  disabled = false,
  step = 'any',
  min = 0,
  max,
  prefix,
  className = '',
}: NumericFieldInputProps) {
  const displayValue = localDecimal(projection ?? value);
  const numericEditor = useContext(NumericEditContext);
  const field = useRef(Symbol());
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const localInput = useRef<HTMLInputElement>(null);
  const ownsDraft = useRef(false);
  const [initialValue] = useState(displayValue);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const input = localInput.current;
    if (!input || !active || focused) return;
    if (ownsDraft.current && invalid) return;
    if (ownsDraft.current && !invalid) ownsDraft.current = false;
    if (input.value !== displayValue) {
      input.value = displayValue;
      ownsDraft.current = false;
    }
  }, [active, displayValue, focused, invalid]);

  const setInputRef = (input: HTMLInputElement | null) => {
    localInput.current = input;
    if (inputRef) inputRef(input);
  };

  function handleInput(event: SyntheticEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const badInput = !isCompleteNumericInput(input.value);
    const shown = invalid ? undefined : normalizedNumber(displayValue);
    const entered = badInput ? undefined : normalizedNumber(input.value);
    function apply() {
      if (badInput) {
        ownsDraft.current = true;
        if (!invalid) onInvalidInput();
      } else if (entered === undefined || entered !== shown) {
        ownsDraft.current = false;
        onChange(normalizeInput(input.value));
      }
    }
    if (focused && projection !== undefined && numericEditor) {
      numericEditor.update({
        field: field.current, displayed: shown, entered, incremental: isIncrementalInput(event.nativeEvent),
      }, apply);
    } else apply();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Keep navigation, clipboard shortcuts and incomplete exponents available.
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && /[a-df-z]/i.test(event.key)) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (disabled || !active) return;
    const text = event.currentTarget.value;
    const current = parseDecimal(text === '' ? '0' : normalizeInput(text));
    if (!('value' in current)) return;
    event.preventDefault();

    const up = event.key === 'ArrowUp';
    const amount = current.value;
    if (text !== '' && (up ? max !== undefined && amount.gte(max) : amount.lte(min))) return;
    // Native count inputs step to the next integer. Unrestricted prices keep their fraction.
    const start = step === 'any' ? amount : up ? amount.floor() : amount.ceil();
    const next = up ? start.plus(1) : start.minus(1);
    const lowerBounded = Decimal.max(min, next);
    const value = (max === undefined ? lowerBounded : Decimal.min(max, lowerBounded)).toString();
    ownsDraft.current = false;
    if (localInput.current) localInput.current.value = localDecimal(value);
    onChange(value);
  }

  function finish() {
    setFocused(false);
    onBlur();
    numericEditor?.finish(field.current);
  }

  const parsedDisplay = invalid || !active ? undefined : normalizedNumber(displayValue);
  const describedBy = [error ? errorId : undefined, sharedErrorId, hint ? hintId : undefined].filter(Boolean).join(' ') || undefined;

  return (
    <div className={`field-with-error ${className}`.trim()} hidden={!active}>
      <label htmlFor={id}>
        <span className="field-label-text">{label}</span>
        <span className="number-input-shell">
          {prefix && <span className="currency-prefix" aria-hidden="true">{prefix}</span>}
          <input
            id={id}
            ref={setInputRef}
            type="text"
            role="spinbutton"
            inputMode={step === '1' ? 'numeric' : 'decimal'}
            min={min}
            max={max}
            step={step}
            defaultValue={initialValue}
            disabled={disabled || !active}
            aria-invalid={error || sharedInvalid || (!active && ownsDraft.current) ? 'true' : undefined}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={parsedDisplay === undefined ? undefined : Number(parsedDisplay)}
            aria-describedby={describedBy}
            onInput={active ? handleInput : undefined}
            onChange={active ? event => {
              // React also emits change for input. Process a standalone change only once.
              if (event.nativeEvent.type === 'change') handleInput(event);
            } : undefined}
            onFocus={active ? () => setFocused(true) : undefined}
            onBlur={active ? finish : undefined}
            onKeyDown={active ? handleKeyDown : undefined}
            onPaste={active ? allowNumericPaste : undefined}
          />
        </span>
      </label>
      <FieldError id={errorId} message={error} />
      {hint && <p id={hintId} className="field-hint">{hint}</p>}
    </div>
  );
}
