/**
 * Commands are the only way UI mutates the sim. Expanded in later tasks.
 */

export type SimCommand = { type: 'noop' };

export type CommandResult = { ok: true } | { ok: false; reason: string };
