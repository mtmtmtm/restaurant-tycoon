/**
 * Commands are the only way UI mutates the sim. Expanded in later tasks.
 */

export type SimCommand =
  | { type: 'noop' }
  | { type: 'reassign_staff'; staffId: string; taskId: string }
  | { type: 'set_task_priority'; taskId: string; priority: number };

export type CommandResult = { ok: true } | { ok: false; reason: string };
