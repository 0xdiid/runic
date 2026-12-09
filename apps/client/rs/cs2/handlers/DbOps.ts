/**
 * Database operations
 */
import { isReferenceType, isStringType } from "../../config/db/ScriptVarType";
import { Opcodes } from "../Opcodes";
import type { HandlerMap } from "./HandlerTypes";

/**
 * Helper to get the effective value for a column in a row, considering table defaults.
 * Returns the explicit value if present, or the table default if not.
 */
function getEffectiveColumnValue(
    ctx: any,
    tableId: number,
    columnId: number,
    row: any,
): { found: boolean; values: any[] } {
    // First check if row has explicit column data
    const col = row.getColumn(columnId);
    if (col && col.values && col.values.length > 0) {
        return { found: true, values: col.values };
    }

    // Fall back to table default values
    if (ctx.dbRepository) {
        const tables = ctx.dbRepository.getTables();
        const tableDef = tables.get(tableId);
        if (tableDef) {
            const colDef = tableDef.getColumn(columnId);
            if (colDef && colDef.defaultValues && colDef.defaultValues.length > 0) {
                return { found: true, values: colDef.defaultValues };
            }
        }
    }

    return { found: false, values: [] };
}

export function registerDbOps(handlers: HandlerMap): void {
    handlers.set(Opcodes.DB_FIND_WITH_COUNT, (ctx) => {
        const isString = ctx.intStack[--ctx.intStackSize] === 2;
        let query: string | number;
        if (isString) {
            query = ctx.stringStack[--ctx.stringStackSize];
        } else {
            query = ctx.intStack[--ctx.intStackSize];
        }
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        const rowQuery: number[] = [];

        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                const { found, values } = getEffectiveColumnValue(ctx, tableId, columnId, row);
                if (found) {
                    for (const val of values) {
                        if (val === query) {
                            rowQuery.push(row.id);
                            break;
                        }
                    }
                }
            }
        } else {
            console.warn(`[DB_FIND] No dbRepository available!`);
        }

        ctx.setDbRowQuery(rowQuery);
        ctx.setDbRowIndex(-1);
        ctx.setDbTableId(tableId);
        ctx.pushInt(rowQuery.length);
    });

    handlers.set(Opcodes.DB_FIND, (ctx) => {
        const isString = ctx.intStack[--ctx.intStackSize] === 2;
        let query: string | number;
        if (isString) {
            query = ctx.stringStack[--ctx.stringStackSize];
        } else {
            query = ctx.intStack[--ctx.intStackSize];
        }
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        const rowQuery: number[] = [];

        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                const { found, values } = getEffectiveColumnValue(ctx, tableId, columnId, row);
                if (found) {
                    for (const val of values) {
                        if (val === query) {
                            rowQuery.push(row.id);
                            break;
                        }
                    }
                }
            }
        }

        ctx.setDbRowQuery(rowQuery);
        ctx.setDbRowIndex(-1);
        ctx.setDbTableId(tableId);
    });

    handlers.set(Opcodes.DB_FINDNEXT, (ctx) => {
        ctx.setDbRowIndex(ctx.dbRowIndex + 1);
        if (ctx.dbRowIndex < ctx.dbRowQuery.length) {
            ctx.pushInt(ctx.dbRowQuery[ctx.dbRowIndex]);
        } else {
            ctx.pushInt(-1);
        }
    });

    handlers.set(Opcodes.DB_GETFIELD, (ctx) => {
        const subIndex = ctx.intStack[--ctx.intStackSize];
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];
        const rowId = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        // Low nibble: zero requests the whole tuple, otherwise one-based field.
        const field = (tableColumnPacked & 15) - 1;
        const row = ctx.dbRepository?.getRowById(rowId);
        const tableColumn = ctx.dbRepository?.getTables().get(tableId)?.getColumn(columnId);
        const column = row?.getColumn(columnId);
        const types = tableColumn?.types ?? column?.types ?? [];
        if (field >= types.length) throw new Error("Tuple index out-of-bounds");
        const first = field < 0 ? 0 : field;
        const end = field < 0 ? types.length : field + 1;
        const values = column?.values ?? tableColumn?.defaultValues;
        if (values && (subIndex < 0 || subIndex >= values.length / types.length)) {
            throw new Error("Database tuple row index out-of-bounds");
        }
        for (let i = first; i < end; i++) {
            const type = types[i];
            const value = values?.[subIndex * types.length + i];
            if (isStringType(type)) {
                ctx.pushString(typeof value === "string" ? value : "");
            } else {
                ctx.pushInt(typeof value === "number" ? value : isReferenceType(type) ? -1 : 0);
            }
        }

    });

    handlers.set(Opcodes.DB_GETFIELDCOUNT, (ctx) => {
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];
        const rowId = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        let count = 0;

        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            const row = rows.find((r) => r.id === rowId);
            if (row) {
                const col = row.getColumn(columnId);
                if (col && col.values && col.types.length > 0) {
                    // Return number of tuples, not total values
                    // Each tuple has col.types.length values
                    count = Math.floor(col.values.length / col.types.length);
                }
            }
        }

        ctx.pushInt(count);
    });

    handlers.set(Opcodes.DB_FINDALL_WITH_COUNT, (ctx) => {
        const tableId = ctx.intStack[--ctx.intStackSize];

        const rowQuery: number[] = [];

        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                rowQuery.push(row.id);
            }
        }

        ctx.setDbRowQuery(rowQuery);
        ctx.setDbRowIndex(-1);
        ctx.setDbTableId(tableId);
        ctx.pushInt(rowQuery.length);
    });

    // DB_FIND_FILTER (7510) intersects the current query without pushing a count.
    handlers.set(Opcodes.DB_FIND_FILTER, (ctx) => {
        const isString = ctx.intStack[--ctx.intStackSize] === 2;
        let query: string | number;
        if (isString) {
            query = ctx.stringStack[--ctx.stringStackSize];
        } else {
            query = ctx.intStack[--ctx.intStackSize];
        }
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        // Verify table matches current query
        if (tableId !== ctx.dbTableId) {
            throw new Error("Database filter table mismatch");
        }

        const matchingRowIds = new Set<number>();
        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                const { found, values } = getEffectiveColumnValue(ctx, tableId, columnId, row);
                if (found) {
                    for (const val of values) {
                        if (val === query) {
                            matchingRowIds.add(row.id);
                            break;
                        }
                    }
                }
            }
        }

        // Intersect with existing query (filter down to matching rows)
        const filtered = ctx.dbRowQuery.filter((id) => matchingRowIds.has(id));
        ctx.setDbRowQuery(filtered);
        ctx.setDbRowIndex(-1);
    });

    handlers.set(Opcodes.DB_GETROWTABLE, (ctx) => {
        const rowId = ctx.intStack[--ctx.intStackSize];
        if (ctx.dbRepository) {
            const row = ctx.dbRepository.getRowById(rowId);
            if (row) {
                ctx.pushInt(row.tableId);
                return;
            }
        }
        // Fallback: return -1 if row not found
        ctx.pushInt(-1);
    });

    handlers.set(Opcodes.DB_GETROW, (ctx) => {
        // Pop index from stack and return the row at that index in the query
        const index = ctx.intStack[--ctx.intStackSize];
        if (index >= 0 && index < ctx.dbRowQuery.length) {
            ctx.pushInt(ctx.dbRowQuery[index]);
        } else {
            ctx.pushInt(-1);
        }
    });

    // DB_FIND_FILTER_WITH_COUNT (7507) - Filter existing query by column value, push count
    // This filters an existing query (started by DB_FIND, DB_FINDALL_WITH_COUNT, etc.)
    handlers.set(Opcodes.DB_FIND_FILTER_WITH_COUNT, (ctx) => {
        const isString = ctx.intStack[--ctx.intStackSize] === 2;
        let query: string | number;
        if (isString) {
            query = ctx.stringStack[--ctx.stringStackSize];
        } else {
            query = ctx.intStack[--ctx.intStackSize];
        }
        const tableColumnPacked = ctx.intStack[--ctx.intStackSize];

        const tableId = (tableColumnPacked >> 12) & 0xffff;
        const columnId = (tableColumnPacked >> 4) & 0x7f;

        // Verify table matches current query
        if (tableId !== ctx.dbTableId) {
            throw new Error("Database filter table mismatch");
        }

        const matchingRowIds = new Set<number>();
        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                const { found, values } = getEffectiveColumnValue(ctx, tableId, columnId, row);
                if (found) {
                    for (const val of values) {
                        if (val === query) {
                            matchingRowIds.add(row.id);
                            break;
                        }
                    }
                }
            }
        }

        // Intersect with existing query (filter down to matching rows)
        const filtered = ctx.dbRowQuery.filter((id) => matchingRowIds.has(id));
        ctx.setDbRowQuery(filtered);
        ctx.setDbRowIndex(-1);
        ctx.pushInt(filtered.length);
    });

    // DB_FINDALL (7509) initializes a table query without pushing a count.
    handlers.set(Opcodes.DB_FINDALL, (ctx) => {
        const tableId = ctx.intStack[--ctx.intStackSize];

        const rowQuery: number[] = [];

        if (ctx.dbRepository) {
            const rows = ctx.dbRepository.getRows(tableId);
            for (const row of rows) {
                rowQuery.push(row.id);
            }
        }

        ctx.setDbRowQuery(rowQuery);
        ctx.setDbRowIndex(-1);
        ctx.setDbTableId(tableId);
    });
}
