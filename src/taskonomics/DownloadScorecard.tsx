import { useState } from 'react';
import { renderScorecardPng, type ScorecardData } from './scorecard';
import { t } from './i18n';
import './scorecard.css';

type Feedback = 'preparing' | 'started' | 'failed';

function snapshotScorecard(estimate: ScorecardData): ScorecardData {
  return {
    ...estimate,
    costs: { ...estimate.costs },
    pricingAssumptions: [...estimate.pricingAssumptions],
    excluded: { ...estimate.excluded },
    manualBaseline: estimate.manualBaseline === null ? null : { ...estimate.manualBaseline },
    comparison: estimate.comparison === null ? null : {
      ...estimate.comparison,
      costs: { ...estimate.comparison.costs },
    },
  };
}

function startDownload(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'taskonomics-scorecard.png';
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export function DownloadScorecard({ estimate }: { estimate: ScorecardData }) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function download(): Promise<void> {
    const snapshot = snapshotScorecard(estimate);
    setFeedback('preparing');
    try {
      const blob = await renderScorecardPng(snapshot);
      startDownload(blob);
      setFeedback('started');
    } catch {
      setFeedback('failed');
    }
  }

  const message = feedback === 'preparing'
    ? t('Preparing scorecard…', 'Preparando el PNG…')
    : feedback === 'started'
      ? t('Download started.', 'Descarga iniciada.')
      : feedback === 'failed'
        ? t('Could not create the scorecard. Try again.', 'No se pudo crear el PNG. Probá de nuevo.')
        : null;

  const downloadLabel = t('Download scorecard', 'Descargar resumen PNG');

  return (
    <span className="scorecard-export">
      <button
        className="scorecard-download-button"
        type="button"
        aria-label={downloadLabel}
        title={downloadLabel}
        disabled={feedback === 'preparing'}
        onClick={() => void download()}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
          <path d="M12 3.75v11.5m0 0 4.25-4.25M12 15.25 7.75 11M4.5 16.25v3.5h15v-3.5" />
        </svg>
      </button>
      {feedback === 'failed'
        ? <span className="scorecard-feedback" role="alert">{message}</span>
        : message && <span className="scorecard-feedback" role="status" aria-live="polite">{message}</span>}
    </span>
  );
}
