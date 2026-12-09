// Read-only definition lookups (cache configs, item definitions, db tables). Results are plain
// data; the few helper methods (params.get, row.getColumn) are local over that data.

import type { Shape } from "./shape";

/** Cache params by key; `get` and `entries` are local over the wire record. */
export interface ParamsMap {
  get(key: number): number | string | undefined;
  entries(): IterableIterator<[number, number | string]>;
}

export interface ObjType {
  readonly id: number;
  readonly name: string;
  readonly price: number;
  readonly isTradable: boolean;
  readonly stackability: number;
  readonly note: number;
  readonly noteTemplate: number;
  /** The linked placeholder obj, -1 when none. */
  readonly placeholder: number;
  readonly placeholderTemplate: number;
  readonly wearPos: number;
  /** Cache inventory options in zero-based slot order, when definitions are loaded. */
  readonly iops?: readonly (string | null)[];
  readonly params: ParamsMap | undefined;
}
export interface LocType {
  readonly id: number;
  readonly name: string;
  readonly actions: (string | null)[];
  readonly sizeX: number;
  readonly sizeY: number;
  readonly supportItems: number;
}
export interface NpcType {
  /** Cached footprint, when supplied by the host. Older providers may omit it. */
  readonly size?: number;
  readonly id: number;
  readonly name: string;
  readonly actions: (string | null)[];
  readonly transforms: number[] | undefined;
  readonly transformVarbit: number;
  readonly transformVarp: number;
}
export interface EnumType {
  readonly id: number;
  readonly outputCount: number;
  readonly keys: number[];
  readonly intValues: number[];
}
export interface StructType {
  readonly id: number;
  readonly params: ParamsMap | undefined;
}

export interface DbColumnValueSet {
  readonly columnId: number;
  readonly types: number[];
  readonly values: (number | string)[];
}
export interface DbColumnDefinition {
  readonly columnId: number;
  readonly defaultValues?: (number | string)[];
  readonly types: number[];
}
export interface DbTableDefinition {
  readonly id: number;
  /** Sparse by column ID; undeclared columns are null. */
  readonly columns: (DbColumnDefinition | null)[];
}
export interface DbRow {
  readonly id: number;
  readonly table: number;
  /** Local over the row's column data. */
  getColumn(column: number): DbColumnValueSet | undefined;
}
export interface DbRepository {
  getRows(table: number): DbRow[];
  getTables(): DbTableDefinition[];
}

/** One lookup per cache config kind. */
export interface TypeLookup<T> {
  load(id: number): T | undefined;
}

/** Engine item definition (data/items.ts): the subset content reads. */
export interface ItemDefinition {
  readonly id: number;
  readonly name: string | undefined;
  readonly stackable: boolean;
  /** Opt-in bank grouping by identical full instance state. Inventory remains singleton. */
  readonly bankStateStackable?: boolean;
  readonly noted: boolean;
  readonly noteId: number | undefined;
  readonly value: number | undefined;
  readonly sellable: boolean | undefined;
  readonly equipmentType: string | undefined;
  readonly weaponInterface: string | undefined;
  readonly standAnim: number;
  readonly walkAnim: number;
  readonly runAnim: number;
  readonly blockAnim: number;
}

export interface Data {
  /** hot in combat and item handlers. */
  obj(itemId: number): ObjType | undefined;
  /** Cache obj IDs whose resolved definitions contain a param, optionally equal to a typed value.
   * Ordered by ID; absence is distinct from a present zero or empty string.
   * Includes linked/template variants; callers choose their own eligibility. */
  objsWithParam(paramId: number, value?: number | string): number[];
  loc(locId: number): LocType | undefined;
  item(itemId: number): ItemDefinition | undefined;
  /** Tracked guide price, falling back to the definition value unless allowFallback is false
   * (for operations that need an actual price feed entry). */
  guidePrice(itemId: number, options?: {allowFallback?: boolean}): number | undefined;
  /** A data file shipped in the content pack (the game's data directory). */
  packFile(name: string): string | undefined;
  readonly objs: TypeLookup<ObjType>;
  readonly locs: TypeLookup<LocType>;
  readonly npcs: TypeLookup<NpcType>;
  readonly enums: TypeLookup<EnumType>;
  readonly structs: TypeLookup<StructType>;
  readonly db: DbRepository;
}

export const DataShape = {
  obj: "hot",
  objsWithParam: "call",
  loc: "call",
  item: "call",
  guidePrice: "call",
  packFile: "call",
  objs: { load: "call" },
  locs: { load: "call" },
  npcs: { load: "call" },
  enums: { load: "call" },
  structs: { load: "call" },
  db: { getRows: "call", getTables: "call" },
} as const satisfies Shape<Data>;
