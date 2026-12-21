import { Check, X } from 'lucide-react';

export interface TxStep {
  label: string;
  state: 'waiting' | 'active' | 'done' | 'failed';
  /** what is happening now, for the active step */
  note?: string;
  href?: string | null;
}

/** The transactions of one action, in order: to do, in progress, done with its link, failed. */
export function TxSteps({ steps }: { steps: readonly TxStep[] }) {
  return (
    <ol className="nb-tx" aria-live="polite">
      {steps.map((step, i) => (
        <li key={step.label} data-state={step.state}>
          <span className="nb-tx__mark" aria-hidden="true">
            {step.state === 'done' ? <Check size={14} /> : step.state === 'failed' ? <X size={14} /> : i + 1}
          </span>
          <span className="nb-tx__text">
            <strong>{step.label}</strong>
            <span>
              {step.state === 'done' ? 'Done' : step.state === 'failed' ? 'Failed' : step.state === 'active' ? step.note ?? 'In progress' : 'To do'}
            </span>
          </span>
          {step.href && (
            <a className="nb-link" href={step.href} target="_blank" rel="noopener noreferrer">
              View transaction
            </a>
          )}
        </li>
      ))}
    </ol>
  );
}
