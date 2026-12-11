/**
 * Prep-tool selection and the tap → command mapping. The sim still decides
 * whether a command is legal.
 */

import { useCallback, useState } from 'react';
import type { ObjectKind } from '../../config/catalog';
import type { CommandResult, CommandRotation, SimCommand } from '../../sim/commands';
import type { SimSnapshot } from '../../sim/snapshot';
import type { Tile } from '../../sim/types';
import {
  inspectTile,
  resolveFloorTap,
  type FloorTool,
  type TileInspection,
} from '../floorModel';

export interface FloorTools {
  tool: FloorTool;
  placeKind: ObjectKind;
  placeRotation: CommandRotation;
  pendingMoveId: string | null;
  selection: TileInspection | null;
  notice: string | null;
  chooseTool: (tool: FloorTool) => void;
  setPlaceKind: (kind: ObjectKind) => void;
  setPlaceRotation: (rotation: CommandRotation) => void;
  applyTap: (snapshot: SimSnapshot, tile: Tile | null) => void;
  inspectAt: (snapshot: SimSnapshot, tile: Tile) => void;
}

export function useFloorTools(dispatch: (cmd: SimCommand) => CommandResult): FloorTools {
  const [tool, setTool] = useState<FloorTool>('inspect');
  const [placeKind, setPlaceKind] = useState<ObjectKind>('table_small');
  const [placeRotation, setPlaceRotation] = useState<CommandRotation>(0);
  const [pendingMoveId, setPendingMoveId] = useState<string | null>(null);
  const [selection, setSelection] = useState<TileInspection | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const chooseTool = useCallback((next: FloorTool) => {
    setTool(next);
    setPendingMoveId(null);
    setNotice(null);
  }, []);

  const applyTap = useCallback((snapshot: SimSnapshot, tile: Tile | null) => {
    const outcome = resolveFloorTap(snapshot, tile, { tool, placeKind, placeRotation, pendingMoveId });
    if (!outcome.command) {
      setSelection(outcome.selection);
      setPendingMoveId(outcome.pendingMoveId);
      setNotice(outcome.notice);
      return;
    }
    const result = dispatch(outcome.command);
    if (!result.ok && outcome.command.type === 'move_object') {
      setSelection(outcome.selection);
      setPendingMoveId(outcome.command.objectId);
      setNotice('That spot did not work. Tap another tile.');
      return;
    }
    setPendingMoveId(outcome.pendingMoveId);
    setNotice(outcome.notice);
    if (result.ok && result.objectId && outcome.selection) {
      setSelection({ ...outcome.selection, objectId: result.objectId });
    } else if (result.ok && outcome.command.type === 'remove_object' && outcome.selection) {
      setSelection({ ...outcome.selection, objectId: undefined });
    } else {
      setSelection(outcome.selection);
    }
  }, [dispatch, pendingMoveId, placeKind, placeRotation, tool]);

  const inspectAt = useCallback((snapshot: SimSnapshot, tile: Tile) => {
    setSelection(inspectTile(snapshot, tile));
    setNotice(null);
  }, []);

  return {
    tool,
    placeKind,
    placeRotation,
    pendingMoveId,
    selection,
    notice,
    chooseTool,
    setPlaceKind,
    setPlaceRotation,
    applyTap,
    inspectAt,
  };
}
