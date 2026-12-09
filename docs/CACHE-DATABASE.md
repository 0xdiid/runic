# Cache database access

The native content host implements the SDK's read-only `data.db` repository
from the active game's `AssetSource`. `data.db.getRows(tableId)` returns rows
for that table in row-ID order. `data.db.getTables()` returns table definitions
in table-ID order. A host without asset definitions returns empty arrays.

A row exposes `id`, `table` and a local `getColumn(columnId)` helper. Columns
carry their original `columnId`, numeric script-var `types`, and flattened
`values`, ordered tuple first and then tuple member. Missing row columns return
`undefined`; a declared column containing zero tuples returns an empty value
array. Table `columns` arrays preserve numeric column IDs with `null` entries
for undeclared columns. Definitions expose `defaultValues` when present.
Defaults remain separate from row values: content chooses whether to use them
when a row omits a column.

`kit-cache` decodes the dat2 database row/table config groups (38/39), including
smart type/count fields, little-endian variable-length table IDs, signed integer
values and null-terminated CP-1252 strings. Type 36 is a string; other types
carry signed 32-bit values in this format. See the upstream format readers
[DBRowLoader](https://github.com/runelite/runelite/blob/master/cache/src/main/java/net/runelite/cache/definitions/loaders/DBRowLoader.java)
and [DBTableLoader](https://github.com/runelite/runelite/blob/master/cache/src/main/java/net/runelite/cache/definitions/loaders/DBTableLoader.java).

Each group decodes once per shared `Definitions` instance. Missing groups are
empty. Truncated payloads, invalid column bounds, overflowing table IDs and
unknown opcodes return errors with the config group and entry ID. A malformed
group is never served as a partial dataset, and subsequent calls retain that
failure. This API reads definitions; it does not execute cache scripts, implement
database search indexes, or assign gameplay meaning to a column.

Validation:

- `kit-cache` synthetic decoder cases cover mixed tuples, sparse columns,
  string encoding, multibyte type/table IDs, defaults, empty values and malformed
  input, including every truncated prefix of a complete row.
- `kit-sim` native host cases cover table selection, wire shapes, missing assets,
  rejected table arguments and repeated malformed dataset errors.
- The SDK runtime check verifies local column access and preservation of sparse
  table metadata across transport. SDK and script TypeScript checks pass.
- Game-specific cache acceptance belongs in the game's tests. The OSRS content
  test loads all database configs and resolves its complete 21-entry minigame
  menu through the cache enums and table, including its default membership field.
