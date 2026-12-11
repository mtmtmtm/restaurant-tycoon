/**
 * Cloud sync seam, reserved for phase 2 (Google sign-in + cross-device
 * saves). MVP ships the no-op: always disabled, never touches the network,
 * and has no auth UI.
 */

import type { SaveEnvelope } from './schema';

export type CloudSyncStatus =
  | { state: 'disabled' }
  | { state: 'signed_out' }
  | { state: 'idle'; lastSyncedAt: number | null }
  | { state: 'error'; message: string };

export type CloudSyncResult = { ok: true } | { ok: false; reason: string };

export interface CloudSyncAdapter {
  readonly enabled: boolean;
  status(): Promise<CloudSyncStatus>;
  /** Uploads the local save. */
  push(save: SaveEnvelope): Promise<CloudSyncResult>;
  /** Remote save (raw, run it through `migrateSave`), or null. */
  pull(): Promise<SaveEnvelope | null>;
}

export class NoopCloudSync implements CloudSyncAdapter {
  readonly enabled = false;
  async status(): Promise<CloudSyncStatus> {
    return { state: 'disabled' };
  }
  async push(_save: SaveEnvelope): Promise<CloudSyncResult> {
    return { ok: false, reason: 'cloud sync is not available' };
  }
  async pull(): Promise<SaveEnvelope | null> {
    return null;
  }
}
