// The client behind the network layer: what the server's world messages drive, and what outgoing
// intents read. OsrsClient implements it and installs itself with setClientSink while it is
// subscribed; with none installed the messages are dropped and item ops send nothing.
import type {
  Camera,
  LocAnimationClock,
  ScriptArg,
  Tile,
} from "@runic/protocol/wire";

export interface ClientSink {
  applyServerCamera(camera: Camera): void;
  onLocChange(
    oldId: number,
    newId: number,
    tile: Tile,
    level: number,
    opts: {
      oldTile: Tile;
      newTile: Tile;
      oldRotation?: number;
      newRotation?: number;
      newShape?: number;
      sourceKey?: string;
    },
  ): void;
  onLocAddChange(
    locId: number,
    tile: Tile,
    level: number,
    shape: number,
    rotation: number,
  ): void;
  onLocDel(tile: Tile, level: number, shape: number, rotation: number): void;
  onZoneReset(zoneX: number, zoneY: number, level: number): void;
  onLocAnim(
    locId: number,
    tile: Tile,
    level: number,
    shape: number,
    rotation: number,
    animId: number,
    worldViewId: number,
    persistent: boolean,
    sourceKey?: string,
    clock?: LocAnimationClock,
  ): void;
  applyServerVarp(varpId: number, value: number): void;
  applyServerVarbit(varbitId: number, value: number): void;
  runServerClientScript(scriptId: number, args: ScriptArg[]): void;
  refreshGamemodeWorldLocs(): void;
  /** An item's inventory ops (`inventoryActions`), to turn a label into an op. */
  inventoryItemOps(itemId: number): readonly (string | null | undefined)[];
  /** The run toggle, which ctrl-click intents invert. */
  runToggled(): boolean;
}

let sink: ClientSink | undefined;

export function setClientSink(next: ClientSink | undefined): void {
  sink = next;
}

export function clientSink(): ClientSink | undefined {
  return sink;
}
