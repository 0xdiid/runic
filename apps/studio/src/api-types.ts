// The studio service's HTTP API: the error it throws and the shapes it answers with, shared by the service
// (apps/studio/service) and the browser (api.ts). Browser-safe.

/** Thrown by a route; the service answers `status` with `{error: message, details}`. */
export class HttpError extends Error {
  status: number;
  details: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** One line of a streamed run (a CLI, a build, a publish). */
export type Line = { stream: "stdout" | "stderr"; text: string };

/** `check <slug>`: world-authoring's issues as text. */
export type CheckResult = {
  ok: boolean;
  errors: string[];
  warnings: string[];
  info?: unknown;
};

/** A room's state in the game: draft or review from the file, live when the game's approved copy matches, edited after. */
export type RoomState = "draft" | "review" | "live" | "edited";
export type RoomStatus = { state: RoomState };

/** `GET /api/rooms`. */
export type RoomSummary = {
  slug: string;
  name: string;
  size: { w: number; h: number };
  status: RoomStatus;
  updatedAt: string;
  exits: number;
  placements: number;
  /** edits not yet written to the file (the store's write batching) */
  pending: number;
  version: number;
};

/** Where a game room sits in the world (the game's rooms.json). */
export type RoomBounds = {
  slug: string;
  name: string;
  origin: { x: number; y: number };
  size: { w: number; h: number };
};
/** `POST /api/live/rooms/<slug>/edit`: one in-world building step. */
export type EditRequest = {
  op: "place" | "rotate" | "remove";
  object?: string;
  x: number;
  y: number;
  rot?: number;
};

export type RoomCard = RoomBounds & {
  spawn: { x: number; y: number; level: number } | null;
  exits: Array<{
    name: string;
    to: string;
    x: number;
    y: number;
    facing: string;
  }>;
  /** the room's single-spot features at room-local tiles, from the game's studio service */
  features: Array<{ kind: string; x: number; y: number }>;
  env: { sky: string | null; tint: string | null; look: string | null } | null;
  floor: { default: string; tiles: Record<string, string> };
  placements: Array<{ object: string; x: number; y: number; rot: number }>;
  hasRoomFile: boolean;
  /** in the game's rooms.json; a room file that is not (a draft) sits at origin 0, 0 */
  inGame: boolean;
};

/** `POST /api/admin/worlds/:id/publish`: the pack queued, loc edits shipped live, or why a restart is needed. */
export type PublishResult = {
  pack: string;
  changes: number;
  restart: string[] | null;
};

export type WorldSummary = {
  id: string;
  tick: number;
  tickMs: number;
  genesisMs: number;
  accounts: number;
  saves: number;
  pendingActions: number;
  lastSave: string | null;
  /** from kit-server's status.json; `up` false when it is missing or stale */
  server: { up: boolean; updatedMs: number | null; online: number };
};
/** an active sanction's until-tick, "forever" until lifted, null when none */
export type Sanction = number | "forever" | null;
export type PlayerRow = {
  key: string;
  id: number | null;
  account: string;
  name: string;
  rank: string;
  /** the wallet the player signs in with (accounts.privy_did, lowercase); null: a guest */
  signInWallet: string | null;
  chainAddress: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  location: { x: number; y: number; level: number } | null;
  hitpoints: number | null;
  online: boolean;
  mutedUntil: Sanction;
  bannedUntil: Sanction;
  /** the room they stand in, and the room their save says they spent longest in */
  room: string | null;
  favouriteRoom: string | null;
  playSeconds: number;
  /** the game's own columns (SaveFacts.columns) */
  columns: Record<string, string | number | null>;
};
/** What the game reads out of a save for the console (its studio service's `saveFacts`). */
export type SaveFacts = {
  /** seconds spent and visits made, by room slug */
  time: Record<string, number>;
  visits: Record<string, number>;
  /** short values for the players table, by heading */
  columns: Record<string, string | number | null>;
  /** the player card's details, in order */
  details: Array<[string, string]>;
  /** numbers the overview sums over every save, by label */
  totals: Record<string, number>;
};
export type Overview = {
  online: number;
  accounts: number;
  guests: number;
  signedIn: number;
  /** ISO day → accounts created, the last 14 days oldest first */
  newPerDay: Array<{ day: string; count: number }>;
  /** who is where right now, from status.json against rooms.json; `null` is off every room */
  byRoom: Array<{ room: string | null; count: number }>;
  /** rooms by the seconds every save has spent in them */
  topRooms: Array<{ room: string; seconds: number; visits: number }>;
  /** the game's SaveFacts.totals summed over every save */
  totals: Record<string, number>;
};
export type Epoch = {
  id: number;
  startTick: number;
  pack: string;
  reason: string;
};
export type PackUpgrade = {
  id: number;
  pack: string;
  takenTick: number | null;
};
export type LogLine = Record<string, unknown> & { t?: string; msg?: string };
/** `pack`: the built pack an upgrade switches to, relative to the checkout */
export type Ops = { epochs: Epoch[]; upgrades: PackUpgrade[]; log: LogLine[]; pack: string | null };
export type CharacterRow = {
  tokenId: number;
  owner: string;
  account: string | null;
  /** the metadata kit-server would serve (metadata.rs): name, status and the art the env templates name */
  name: string;
  status: "Active" | "Banned";
  item: number | null;
  image: string | null;
  model: string | null;
};
export type OperatorEntry = {
  id: number;
  takenTick: number | null;
  operator: string | null;
  action: ({ kind?: string; target?: string } & Record<string, unknown>) | null;
};
export type WorldDetail = WorldSummary & {
  players: PlayerRow[];
  log: OperatorEntry[];
};
