import { BALANCE } from './config/balance';
import { SEA_GLASS } from './config/catalog';

/** Placeholder shell; HUD and Three.js scene arrive in later tasks. */
export function App() {
  return (
    <main
      style={{
        minHeight: '100vh',
        margin: 0,
        display: 'grid',
        placeItems: 'center',
        background: SEA_GLASS.ground,
        color: SEA_GLASS.line,
        fontFamily: 'system-ui, sans-serif',
      }}
    >
      <div style={{ textAlign: 'center' }}>
        <h1 style={{ margin: 0 }}>Sea Glass Canteen</h1>
        <p>
          Starting cash ${BALANCE.startingCash} · Reputation {BALANCE.startingReputation}/100
        </p>
      </div>
    </main>
  );
}
