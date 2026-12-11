import { BALANCE } from '../config/balance';
import type { SimPhase } from '../sim/types';

export function ServiceControls({
  phase,
  paused,
  speed,
  onPause,
  onSpeed,
  onCloseDay,
  onNextDay,
}: {
  phase: SimPhase;
  paused: boolean;
  speed: number;
  onPause: (paused: boolean) => void;
  onSpeed: (speed: number) => void;
  onCloseDay: () => void;
  onNextDay: () => void;
}) {
  const live = phase === 'service' || phase === 'closing';
  if (!live && phase !== 'summary') return null;
  return (
    <div className="service-controls" role="group" aria-label="Day controls">
      {live && (
        <>
          <button type="button" className="btn" aria-pressed={paused} onClick={() => onPause(!paused)}>
            {paused ? 'Resume' : 'Pause'}
          </button>
          {BALANCE.speeds.map((option) => (
            <button
              key={option}
              type="button"
              className="btn"
              aria-pressed={speed === option}
              onClick={() => onSpeed(option)}
            >
              {option}×
            </button>
          ))}
          {phase === 'service' && (
            <button type="button" className="btn" onClick={onCloseDay}>Close doors</button>
          )}
        </>
      )}
      {phase === 'summary' && (
        <button type="button" className="btn primary" onClick={onNextDay}>Next day</button>
      )}
    </div>
  );
}
