// Keeps the engine generic. Fails on a numeric or `&str` const in engine/kit-sim/src (outside
// rules.rs and ids.rs) or engine/kit-core/src that is not on the allowlist below (game ids and tunables belong in the pack's rules
// data, ruleset policy in the game's engine crate), on an inline integer literal of three or more
// digits in the non-test code of the generic crates that is neither a format value nor
// allowlisted with a reason, on an allowlist entry that no longer exists, and on kit-sim
// depending on a ruleset crate outside its dev-dependencies. A line ending in `// id:` or
// `// format:` with a reason passes too. It also fails on an OSRS word (wilderness, osrs and the
// like) in the code or strings of the scanned crates, outside comments and tests, unless
// allowlisted with a reason.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const root = fileURLToPath(new URL('../engine/kit-sim/src/', import.meta.url));
/// Other crates scanned for consts; their keys carry the crate prefix.
const constRoots = ['kit-core'];
const exempt = new Set(['rules.rs', 'ids.rs']);
// Numbers and strings: a `&str` const can hide a game's names as well as a number its tunables.
const checked = /\b(?:[iu](?:8|16|32|64|128|size)|f32|f64)\b|&(?:'static\s+)?str\b/;

// Known consts. Adding one needs an "engine or content rule?" answer in the PR.
export const allowed = new Set([
  // The file name the word filter's list is read from (data/bad-words.json): where to look, not what a game says.
  'words.rs:FILE',
  // Engine limits and scales: path and view radii, id spaces, region sizes, string caps.
  'phases.rs:MAX_PATH_STEPS',
  // JavaScript's largest exact integer, the bound on numbers content hands the engine: a format.
  'kit-core/lib.rs:MAX_SAFE_INTEGER',
  // The longest content key or name; the kit checks it too (host-methods.json limits.keyUnits).
  'kit-core/lib.rs:MAX_KEY_UNITS',
  // The cache's centrepiece shape, for a loc change that names none: a format.
  'locations.rs:DEFAULT_LOC_SHAPE',
  'trade.rs:FOLLOW_PATH_STEPS',
  'npcs.rs:NPC_SIM_RADIUS',
  'services.rs:VIEW_RADIUS',
  'zones.rs:LOC_VIEW_RADIUS',
  'services.rs:FIRST_INSTANCE_VIEW',
  'services.rs:INSTANCE_CHUNKS',
  'kit/triggers.rs:WIDE_ZONE_REGIONS',
  'world.rs:MAX_NPC_ID',
  'world.rs:NPC_REGION_SIZE',
  'world.rs:PLAYER_INDEX_OFFSET',
  'kit/intents.rs:MAX_STR',
  'kit/intents.rs:MAX_BYTES',
  // The equipment bonus array's columns (the cache's layout).
  'kit-core/combat.rs:MAGIC_ATTACK',
  'kit-core/combat.rs:RANGED_ATTACK',
  'kit-core/combat.rs:STAB_DEFENCE',
  'kit-core/combat.rs:MAGIC_DEFENCE',
  'kit-core/combat.rs:RANGED_DEFENCE',
  'kit-core/combat.rs:MELEE_STRENGTH',
  'kit-core/combat.rs:RANGED_STRENGTH',
  'kit-core/combat.rs:MAGIC_DAMAGE',
  'kit-core/combat.rs:PRAYER',
  'kit-core/combat.rs:COUNT',
  // Formats: IF_SETEVENTS bits, the save entry version, scrypt params.
  'kit/intents.rs:DRAG_SOURCE',
  'kit/intents.rs:DRAG_TARGET',
  'trade.rs:EXAMINE_FLAGS',
  'social.rs:ENTRY_V2',
  'social.rs:ENTRY_V3',
  // Persisted world-entry rank byte: its high bit records guest identity, not a game rule.
  'social.rs:GUEST_BIT',
  'providers.rs:VERSION',
  // Neutral plan budgets and the engine-owned physical-instance nonce store.
  'content.rs:MAX_DROP_ALTERNATIVES',
  'content.rs:MAX_PLAN_MESSAGE_UNITS',
  'pickup_storage.rs:MAX_STORAGE_INVENTORY_EDITS',
  'services.rs:ITEM_INSTANCE_SERIAL_KEY',
  'services.rs:PIN_SCRYPT',
  // The client's world entity pose: fine units per tile, orientation units per half turn.
  'entities.rs:FINE',
  'entities.rs:HALF_TURN',
  // The friends chat model: its persisted rank ladder and private filter values.
  'social.rs:UNRANKED',
  'social.rs:FRIEND',
  'social.rs:CORPORAL',
  'social.rs:GENERAL',
  'social.rs:OWNER',
  'social.rs:PRIVATE_ON',
  'social.rs:PRIVATE_FRIENDS',
  'social.rs:PRIVATE_OFF',
  'social.rs:RANK_OPTIONS',
  // Fixed-point scale of equipment bonuses (thousandths of a point): an encoding, not a tunable.
  'kit-core/combat.rs:SUBUNITS_PER_POINT',
  // The version of the derived location-collision semantics (zero marks legacy saves): a format.
  'services.rs:LOC_COLLISION_VERSION',
  // How long an empty shared instance group is retained: an engine housekeeping window, not a game rule.
  'services.rs:SHARED_GROUP_IDLE_MS',
  // Engine-internal codes and the host's default reach and input windows.
  'magic.rs:NO_CHARGES',
  'views.rs:RECENT_INPUT_TICKS',
  'kit/fns.rs:SWEEP_TICKS',
  // Engine state, timer and save keys and the engine's own zone flag names.
  'operator.rs:MUTED_UNTIL',
  'operator.rs:BANNED_UNTIL',
  // The reason a banned player's kick carries to the login screen.
  'operator.rs:BANNED',
  'host.rs:GROUP_SAVE_PREFIX',
  // The kit's staged XP grant key (host-methods.json engineStateKeys, checked by a kit-sim test).
  'dispatch.rs:PENDING_XP_GRANTS',
  'host.rs:TRANSIENT_EXIT',
  'services.rs:TELEPORT_GROUP',
  'services.rs:SESSION',
  'special.rs:MELEE_HALVED',
  'special.rs:NEXT_HIT_MINIMUM',
  'special.rs:NEXT_ATTACK_BUFF',
  'special.rs:CLICK_COOLDOWN',
  'pvp.rs:PVP',
  'pvp.rs:LEVEL_RANGE',
  'pvp.rs:MULTI',
  'pvp.rs:SAFE',
  'pvp.rs:SAFE_DEATH',
  'pvp.rs:PVP_SUPPLIES',
  'pvp.rs:MAIN_WORLD',
  // kit-core: the journal's sealed flag and the default tick length (a config overrides it).
  'kit-core/journal.rs:SEALED',
  'kit-core/tick.rs:DEFAULT_TICK_MS',
  // The engine's state areas.
  'root.rs:AREAS',
]);

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.rs') ? [join(dir, e.name)] : []);
}

/// The checked consts in one file's source, up to its test module.
export function constsIn(rel, source) {
  const tests = source.search(/^#\[cfg\(test\)\]/m);
  const src = tests >= 0 ? source.slice(0, tests) : source;
  return [...src.matchAll(/^\s*(?:pub(?:\([a-z]+\))?\s+)?const\s+([A-Z0-9_]+)\s*:\s*([^=]+)=/gm)]
    .filter((m) => checked.test(m[2]))
    .map((m) => `${rel}:${m[1]}`);
}

export function numericConsts() {
  const sim = files(root).map((path) => relative(root, path)).filter((rel) => !exempt.has(rel))
    .flatMap((rel) => constsIn(rel, readFileSync(join(root, rel), 'utf8')));
  const others = constRoots.flatMap((crate) => {
    const dir = fileURLToPath(new URL(`../engine/${crate}/src/`, import.meta.url));
    return files(dir).flatMap((path) => constsIn(`${crate}/${relative(dir, path)}`, readFileSync(path, 'utf8')));
  });
  return [...sim, ...others].sort();
}

// ---------------------------------------------------------------- inline literals

const engine = fileURLToPath(new URL('../engine/', import.meta.url));
export const crates = ['kit-sim', 'kit-core', 'kit-combat', 'kit-world', 'kit-items', 'kit-ground', 'kit-protocol', 'kit-server', 'kit-tasks', 'kit-content', 'kit-session'];
/// The engine's own tables of defaults, read by the pack's rules.
const literalExempt = new Set(['kit-sim/src/rules.rs', 'kit-sim/src/ids.rs']);

/// Values that are formats, not game choices.
export const formats = new Map([
  ['100', 'percent'],
  ['127', 'signed byte'], ['128', 'byte bias; fine units per tile'], ['255', 'u8 max'], ['256', 'byte range'],
  ['1024', 'half turn'], ['2047', 'angle mask'], ['2048', 'full turn; player index space'],
  ['32766', 'smart sentinel'], ['32767', 'i16 max; smart max'], ['32768', 'u16 bias'], ['65535', 'u16 max'],
  ['2147483647', 'i32 max'],
]);

/// `crate/src/file.rs:literal` -> why it stays. A whole file of formats is `file:*`.
export const allowedLiterals = new Map([
  // Wire and client formats.
  ['kit-protocol/src/players.rs:*', 'player info bitstream'],
  ['kit-protocol/src/npcs.rs:*', 'npc info bitstream'],
  ['kit-protocol/src/wire.rs:10000', 'RUN_ENERGY_MAX: build.rs needs a literal; lib.rs asserts it equals kit_world'],
  ['kit-world/src/movement.rs:*', 'angle units, run energy units and the step queue'],
  ['kit-world/src/scene.rs:*', 'collision flags and map file encodings'],
  ['kit-world/src/npc.rs:500', 'engine NPC rule: a walled-off recovering NPC resets home'],
  ['kit-sim/src/kit/intents.rs:8192', 'custom intent byte field cap'],
  ['kit-server/src/net.rs:1008', 'WebSocket close code'],
  ['kit-server/src/gate.rs:1008', 'WebSocket close code'],
  ['kit-server/src/alert.rs:3600', 'seconds in an hour: an operator alert repeats at most hourly'],
  ['kit-server/src/net.rs:600', 'ten minutes, in seconds: how long a world-full episode and a bad-name strike last'],
  ['kit-server/src/tick.rs:1000', 'milliseconds per second'],
  ['kit-server/src/tick.rs:600', 'ten minutes, in seconds: how long a masked-word strike lasts'],
  ['kit-server/src/anchor.rs:300', 'anchor poster retry ceiling, seconds'],
  ['kit-server/src/anchor.rs:120', 'anchor poster receipt timeout, seconds'],
  ['kit-server/src/auth.rs:84532', 'Base Sepolia chain id: the chain of character rows from before the binding'],
  ['kit-server/src/auth.rs:9999', 'last year a sign-in timestamp may name'],
  ['kit-server/src/auth.rs:400', 'days-from-civil-date arithmetic: years per Gregorian era'],
  ['kit-server/src/auth.rs:153', 'days-from-civil-date arithmetic: days in five months from March'],
  ['kit-server/src/auth.rs:146097', 'days-from-civil-date arithmetic: days per Gregorian era'],
  ['kit-server/src/auth.rs:365', 'days-from-civil-date arithmetic: days per year'],
  ['kit-server/src/auth.rs:719468', 'days-from-civil-date arithmetic: days from 0000-03-01 to 1970-01-01'],
  ['kit-server/src/character.rs:1000', 'milliseconds per second'],
  ['kit-server/src/character.rs:300', 'character listener retry ceiling, seconds'],
  ['kit-server/src/character.rs:200', 'eth_getLogs block range the public RPC allows'],
  ['kit-server/src/character.rs:100000', 'log ordinal: block number times 100000 plus log index'],
  ['kit-server/src/metadata.rs:1000', 'milliseconds per second'],
  ['kit-server/src/metadata.rs:200', 'HTTP status line (a multi-line string the scanner cannot strip)'],
  ['kit-server/src/metadata.rs:404', 'HTTP status line (a multi-line string the scanner cannot strip)'],
  ['kit-sim/src/services.rs:1000', 'milliseconds per second (SHARED_GROUP_IDLE_MS)'],
  ['kit-core/src/combat.rs:1000', 'thousandths of a bonus point (SUBUNITS_PER_POINT)'],
  ['kit-server/src/net.rs:1000', 'WebSocket close code'],
  ['kit-server/src/tick.rs:1001', 'WebSocket close code'],
  ['kit-server/src/tick.rs:1013', 'WebSocket close code'],
  ['kit-server/src/auth.rs:1000', 'milliseconds per second'],
  ['kit-server/src/validate.rs:1000', 'progress log interval'],
  ['kit-server/src/cli.rs:43594', 'default port'],
  ['kit-server/src/cli.rs:*', 'checkpoint interval and the world number range'],
  ['kit-combat/src/formula.rs:*', 'the RSMod formulas, kept by design'],
  ['kit-world/src/pathfinder.rs:*', 'pathfinder search bounds'],
  // kit-sim engine limits and defaults.
  ['kit-core/src/tick.rs:600', 'default tick length, the config overrides it'],
  ['kit-sim/src/magic.rs:124', 'default impact spot height when the pack omits it'],
  ['kit-sim/src/services.rs:4000', 'first instance world view'],
  ['kit-sim/src/views.rs:500', 'recent input window'],
  ['kit-content/src/lib.rs:10000', 'sandbox fuel per host call, an engine limit'],
  ['kit-session/src/runner.rs:120', "the runner minigame's length in seconds; the minigame is its own game"],
]);

/// The inline literals in one file's source, up to its test module.
export function literalsIn(rel, source) {
  const found = [];
  const tests = source.search(/^#\[cfg\(test\)\]/m);
  const src = tests >= 0 ? source.slice(0, tests) : source;
  src.split('\n').forEach((line, i) => {
    if (/\/\/\s*(?:id|format):/.test(line)) return;
    const code = line.replace(/\/\/.*$/, '').replace(/"(?:[^"\\]|\\.)*"/g, '""');
    for (const m of code.matchAll(/(?<![\w.])(\d[\d_]{2,})(?![\w.])/g)) {
      const v = m[1].replaceAll('_', '');
      if (v.length >= 3 && !formats.has(v)) found.push({ key: `${rel}:${v}`, file: rel, at: `${rel}:${i + 1}: ${v}` });
    }
  });
  return found;
}

// ---------------------------------------------------------------- OSRS words

export const osrsWords = /wilderness|lumbridge|osrs|runescape|gielinor/gi;

/// `crate/src/file.rs:word` (lower case) -> why it stays.
export const allowedWords = new Map([
  // The OSRS defaults a pack overrides, and the name a ruleset crate registers.
  ['kit-protocol/src/players.rs:osrs', 'the default appearance schema'],
]);

/// OSRS words in one file's code and strings, up to its test module.
export function wordsIn(rel, source) {
  const tests = source.search(/^#\[cfg\(test\)\]/m);
  const src = tests >= 0 ? source.slice(0, tests) : source;
  return src.split('\n').flatMap((line, i) =>
    [...line.replace(/\/\/.*$/, '').matchAll(osrsWords)].map((m) => {
      const word = m[0].toLowerCase();
      return { key: `${rel}:${word}`, at: `${rel}:${i + 1}: ${word}` };
    }));
}

export function wordViolations() {
  const found = crates.flatMap((crate) => files(join(engine, crate, 'src'))
    .flatMap((path) => wordsIn(relative(engine, path), readFileSync(path, 'utf8'))));
  const used = new Set(found.map((f) => f.key));
  return [
    ...found.filter((f) => !allowedWords.has(f.key)).map((f) => `${f.at} (OSRS word)`),
    ...[...allowedWords.keys()].filter((k) => !used.has(k)).map((k) => `${k} (allowlisted word, gone: remove it)`),
  ];
}

function inlineLiterals() {
  return crates.flatMap((crate) => files(join(engine, crate, 'src')).flatMap((path) => {
    const rel = relative(engine, path);
    return literalExempt.has(rel) ? [] : literalsIn(rel, readFileSync(path, 'utf8'));
  }));
}

export function literalViolations() {
  const found = inlineLiterals();
  const ok = (f) => allowedLiterals.has(f.key) || allowedLiterals.has(`${f.file}:*`);
  const used = new Set(found.flatMap((f) => [f.key, `${f.file}:*`]));
  return [
    ...found.filter((f) => !ok(f)).map((f) => `${f.at} (inline literal)`),
    ...[...allowedLiterals.keys()].filter((k) => !used.has(k)).map((k) => `${k} (allowlisted literal, gone: remove it)`),
  ];
}

/// kit-sim's normal dependencies that name a ruleset crate.
export function rulesetDependencies() {
  const toml = readFileSync(new URL('../engine/kit-sim/Cargo.toml', import.meta.url), 'utf8');
  const deps = toml.match(/^\[dependencies\]\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] ?? '';
  return [...deps.matchAll(/^(kit-rules-[\w-]+)\s*=/gm)].map((m) => m[1]);
}

export function check() {
  const found = numericConsts();
  return [
    ...found.filter((c) => !allowed.has(c)),
    ...[...allowed].filter((c) => !found.includes(c)).map((c) => `${c} (allowlisted, gone: remove it)`),
    ...rulesetDependencies().map((d) => `kit-sim depends on ${d}`),
    ...literalViolations(),
    ...wordViolations(),
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bad = check();
  if (bad.length) {
    console.error(`kit-sim guard (move consts to the rules ids or constants or the ruleset crate, or update tools/check-sim-consts.mjs):\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  console.log('engine consts and literals: ok');
}
