import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { BALANCE } from '../config/balance';
import type { DaySummary as DaySummaryReport } from '../sim/economy';
import { formatCash, formatDelta, formatSatisfaction, summaryCostRows } from './feedback';

export function DaySummary({
  summary,
  onNextDay,
}: {
  summary: DaySummaryReport | null;
  onNextDay: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>('button, [href], input, select, textarea')];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="modal-back">
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="day-summary-title"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <h2 id="day-summary-title">{summary ? `Day ${summary.day} report` : 'Day report'}</h2>
        {summary ? (
          <>
            <dl className="report">
              <div><dt>Guests served</dt><dd>{summary.servedGuests} of {summary.arrivedGuests}</dd></div>
              <div><dt>Parties</dt><dd>{summary.arrivedParties} arrived · {summary.lostGuests} guests left unpaid</dd></div>
              <div><dt>Satisfaction</dt><dd>{formatSatisfaction(summary.avgSatisfaction)}</dd></div>
              <div><dt>Revenue</dt><dd>{formatCash(summary.revenue)}</dd></div>
              {(summary.tips ?? 0) > 0 && <div><dt>Tips</dt><dd>{formatCash(summary.tips)}</dd></div>}
              {summaryCostRows(summary).map((row) => (
                <div key={row.label}><dt>{row.label}</dt><dd>{formatCash(row.amount)}</dd></div>
              ))}
              <div><dt>Profit</dt><dd>{formatCash(summary.profit)}</dd></div>
              <div><dt>Reputation</dt><dd>{summary.reputationStart} → {summary.reputationEnd} ({formatDelta(summary.reputationDelta)})</dd></div>
              <div><dt>Level</dt><dd>{summary.levelStart} → {summary.levelEnd}</dd></div>
              <div><dt>Cash</dt><dd>{formatCash(summary.cashEnd)}</dd></div>
            </dl>
            {summary.belowBailoutFloor && (
              <p>Cash is under the bailout floor. Purchases stay blocked until the register recovers.</p>
            )}
            {summary.levelEnd >= BALANCE.campaignWinLevel && (
              <p>Level {summary.levelEnd}: the canteen has reached the top of this campaign.</p>
            )}
          </>
        ) : (
          <p>The day ended without a report.</p>
        )}
        <button type="button" className="btn primary" onClick={onNextDay}>Next day</button>
      </div>
    </div>
  );
}
