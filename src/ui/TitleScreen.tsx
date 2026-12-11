import { useState } from 'react';

export function TitleScreen({
  booting,
  hasSave,
  error,
  busy,
  onContinue,
  onNewGame,
}: {
  booting: boolean;
  hasSave: boolean;
  error: string | null;
  busy: boolean;
  onContinue: () => void;
  onNewGame: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  return (
    <section className="title" aria-busy={booting || busy}>
      <div className="title-card">
        <div className="title-band" aria-hidden="true" />
        <p className="eyebrow">Restaurant tycoon</p>
        <h1>Sea Glass Canteen</h1>
        <p className="lede">Open the doors, seat the room, and keep the kitchen moving.</p>
        {booting ? (
          <p role="status">Checking for a saved game…</p>
        ) : (
          <>
            {error && (
              <div className="banner-inline" role="alert">
                <p>{error}</p>
                <p>New game replaces the save on this browser. Continue does not delete it.</p>
              </div>
            )}
            {confirming ? (
              <div className="title-actions">
                <p>Starting over replaces the save on this browser.</p>
                <button type="button" className="btn primary" disabled={busy} onClick={onNewGame}>
                  {busy ? 'Working…' : 'Replace save'}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setConfirming(false)}>
                  Keep save
                </button>
              </div>
            ) : (
              <div className="title-actions">
                {hasSave && (
                  <button type="button" className="btn primary" disabled={busy} onClick={onContinue}>
                    {busy ? 'Working…' : 'Continue'}
                  </button>
                )}
                <button
                  type="button"
                  className={hasSave ? 'btn' : 'btn primary'}
                  disabled={busy}
                  onClick={() => (hasSave ? setConfirming(true) : onNewGame())}
                >
                  {busy && !hasSave ? 'Working…' : 'New game'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
