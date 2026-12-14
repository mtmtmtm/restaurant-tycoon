/**
 * Prep-tool selection and the tap → command mapping. The sim still decides
 * whether a command is legal.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ObjectKind } from '../../config/catalog';
import type { CommandResult, CommandRotation, SimCommand } from '../../sim/commands';
import type { SimSnapshot } from '../../sim/snapshot';
import type { Tile } from '../../sim/types';
import {
  inspectTile,
  resolveFloorTap,
  type FloorTool,
  type HudPanel,
  type TileInspection,
} from '../floorModel';

export interface FloorTools {
  tool: FloorTool;
  panel: HudPanel;
  placeKind: ObjectKind;
  placeRotation: CommandRotation;
  pendingMoveId: string | null;
  selection: TileInspection | null;
  notice: string | null;
  chooseTool: (tool: FloorTool) => void;
  setPanel: (panel: HudPanel) => void;
  setPlaceKind: (kind: ObjectKind) => void;
  setPlaceRotation: (rotation: CommandRotation) => void;
  applyTap: (snapshot: SimSnapshot, tile: Tile | null) => void;
  inspectAt: (snapshot: SimSnapshot, tile: Tile, explicitStaffId?: string) => void;
}

export function useFloorTools(
  dispatch: (cmd: SimCommand) => CommandResult,
  activeRestaurantId: string | null,
): FloorTools {
  const [tool, setTool] = useState<FloorTool>('inspect');
  const [panel, setPanelState] = useState<HudPanel>('prepare');
  const [placeKind, setPlaceKind] = useState<ObjectKind>('table_small');
  const [placeRotation, setPlaceRotation] = useState<CommandRotation>(0);
  const [pendingMoveId, setPendingMoveId] = useState<string | null>(null);
  const [selection, setSelection] = useState<TileInspection | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const seenSite = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (seenSite.current === undefined) {
      seenSite.current = activeRestaurantId;
      return;
    }
    if (seenSite.current === activeRestaurantId) return;
    seenSite.current = activeRestaurantId;
    setSelection(null);
    setPendingMoveId(null);
    setNotice(null);
  }, [activeRestaurantId]);

  const chooseTool = useCallback((next: FloorTool) => {
    setTool(next);
    setPanelState('prepare');
    setPendingMoveId(null);
    setNotice(null);
  }, []);

  const setPanel = useCallback((next: HudPanel) => {
    setPanelState(next);
    if (next === 'inspect') {
      setTool('inspect');
      setPendingMoveId(null);
      setNotice(null);
    }
  }, []);

  const applyTap = useCallback((snapshot: SimSnapshot, tile: Tile | null) => {
    const outcome = resolveFloorTap(snapshot, tile, { tool, placeKind, placeRotation, pendingMoveId }, panel);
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
      if (result.refund !== undefined) setNotice(`Removed · refunded $${result.refund}.`);
    } else {
      setSelection(outcome.selection);
    }
  }, [dispatch, panel, pendingMoveId, placeKind, placeRotation, tool]);

  const inspectAt = useCallback((snapshot: SimSnapshot, tile: Tile, explicitStaffId?: string) => {
    const next = inspectTile(snapshot, tile);
    setSelection(explicitStaffId ? { ...next, explicitStaffId } : next);
    setNotice(null);
  }, []);

  return {
    tool,
    panel,
    placeKind,
    placeRotation,
    pendingMoveId,
    selection,
    notice,
    chooseTool,
    setPanel,
    setPlaceKind,
    setPlaceRotation,
    applyTap,
    inspectAt,
  };
}
