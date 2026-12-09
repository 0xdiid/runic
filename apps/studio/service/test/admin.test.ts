// The admin dashboard over a throwaway game database: summaries, players, saves, the operator log, ranks, and
// the operator command lines actions turn into.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { GameWorlds, kitServerOperator, operatorArgs, rankArgs, type Facts } from "../src/admin.ts";
import { gameServerCommand } from "../../../../tools/game.mjs";
import type { RoomBounds } from "../../src/api-types.ts";

/** A game's reading of its own save state, as its studio module would supply. */
const saveFacts: Facts = (save) => {
    const s = ((save.content as { state?: Record<string, any> } | undefined)?.state ?? {});
    return {
        time: s.time ?? {},
        visits: s.visits ?? {},
        columns: { Met: s.met?.length ?? 0, Mood: s.mood ?? null, Look: s.look ?? null },
        details: [],
        totals: { "Seat uses": s.sits ?? 0, "Notes left": s.note ? 1 : 0 },
    };
};

const ROOMS: RoomBounds[] = [
    { slug: "glade", name: "The Glade", origin: { x: 3200, y: 3200 }, size: { w: 32, h: 24 } },
    { slug: "hollow", name: "The Hollow", origin: { x: 3300, y: 3200 }, size: { w: 8, h: 8 } },
];

function world() {
    const root = mkdtempSync(path.join(os.tmpdir(), "admin-test-"));
    mkdirSync(path.join(root, ".runic/gamemodes/life"), { recursive: true });
    mkdirSync(path.join(root, ".runic/gamemodes/empty-dir"), { recursive: true });
    const db = new DatabaseSync(
        path.join(root, ".runic/gamemodes/life/game.sqlite"),
    );
    db.exec(`
                CREATE TABLE accounts (username TEXT PRIMARY KEY, permission_level TEXT NOT NULL DEFAULT 'player', created_at TEXT NOT NULL, id INTEGER, privy_did TEXT, chain_address TEXT);
                CREATE TABLE player_states (account_name TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE world_state (world_id TEXT PRIMARY KEY, tick INTEGER NOT NULL, genesis_ms INTEGER NOT NULL, secret BLOB NOT NULL, tick_ms INTEGER NOT NULL DEFAULT 600);
                CREATE TABLE save_history (world_id TEXT NOT NULL, account TEXT NOT NULL, tick INTEGER NOT NULL, state_json TEXT NOT NULL, PRIMARY KEY (world_id, account, tick));
                CREATE TABLE operator_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL, record BLOB NOT NULL, taken_tick INTEGER);
                INSERT INTO accounts VALUES ('alice', 'player', '1792936416', 1, '0xabc', '0xAbc');
                INSERT INTO accounts VALUES ('bob', 'admin', '1792936417', 2, NULL, NULL);
                INSERT INTO player_states VALUES ('#1', '{"name":"Alice","hitpoints":7,"location":{"x":3224,"y":3220,"level":0},"equipment":[{"slot":0,"itemId":101,"quantity":1}],"content":{"props":{"operator.mutedUntil":18446744073709551615,"operator.bannedUntil":1100},"state":{"look":"builtin:1","note":"hello","mood":"happy","met":["Bob","Cy"],"time":{"glade":600,"hollow":1500},"visits":{"glade":2,"hollow":1},"sits":3}}}', '2026-10-27T10:00:00Z');
                CREATE TABLE epochs (id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL, start_tick INTEGER NOT NULL, pack TEXT NOT NULL, reason TEXT NOT NULL, snapshot BLOB NOT NULL);
                CREATE TABLE pack_upgrades (id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL, pack TEXT NOT NULL, taken_tick INTEGER);
                CREATE TABLE characters (token_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, account TEXT, acquired INTEGER NOT NULL, checked_ms INTEGER NOT NULL);
                ALTER TABLE accounts ADD COLUMN guest_key_hash TEXT;
                ALTER TABLE accounts ADD COLUMN character_token_id INTEGER;
                UPDATE accounts SET character_token_id = 7 WHERE username = 'alice';
                UPDATE accounts SET guest_key_hash = 'g' WHERE username = 'bob';
                INSERT INTO epochs (world_id, start_tick, pack, reason, snapshot) VALUES ('life', 0, 'aaaa:bbbb', 'boot', zeroblob(1)), ('life', 1200, 'cccc:bbbb', 'upgrade', zeroblob(1));
                INSERT INTO pack_upgrades (world_id, pack, taken_tick) VALUES ('life', 'cccc', 1200), ('life', 'dddd', NULL);
                INSERT INTO characters VALUES (7, '0xOwner', 'alice', 1, 1), (9, '0xOther', NULL, 1, 1);
                INSERT INTO world_state VALUES ('life', 1200, 1792936393781, zeroblob(32), 400);
                INSERT INTO save_history VALUES ('life', '#1', 900, '{}'), ('life', '#1', 1100, '{}');
        `);
    db.prepare(
        "INSERT INTO operator_requests (world_id, record, taken_tick) VALUES ('life', ?, ?)",
    ).run(
        Buffer.from(
            JSON.stringify({
                operator: "console",
                rank: "admin",
                action: { kind: "kick", target: "bob" },
            }),
        ),
        1000,
    );
    db.prepare(
        "INSERT INTO operator_requests (world_id, record, taken_tick) VALUES ('life', ?, NULL)",
    ).run(
        Buffer.from(
            JSON.stringify({
                operator: "will",
                rank: "admin",
                action: { kind: "mute", target: "alice", ticks: 0 },
            }),
        ),
    );
    db.close();
    return {
        root,
        worlds: new GameWorlds(root, ["life", "empty-dir", "missing"], () => ROOMS, () => {}, saveFacts),
        done: () => rmSync(root, { recursive: true, force: true }),
    };
}

test("worlds list only directories with a database, with their summary", () => {
    const w = world();
    const prev = process.env.RUNIC_DATA_DIR;
    delete process.env.RUNIC_DATA_DIR;
    try {
        assert.deepEqual(w.worlds.ids(), ["life"]);
        assert.deepEqual(w.worlds.summary("life"), {
            id: "life",
            tick: 1200,
            tickMs: 400,
            genesisMs: 1792936393781,
            accounts: 2,
            saves: 1,
            pendingActions: 1,
            lastSave: "2026-10-27T10:00:00Z",
            server: { up: false, updatedMs: null, online: 0 },
        });
        assert.throws(() => w.worlds.summary("../etc"), /no world/);
    } finally {
        if (prev !== undefined) process.env.RUNIC_DATA_DIR = prev;
        w.done();
    }
});

test("players join accounts to saves; the log decodes console records", () => {
    const w = world();
    try {
        const [alice, bob] = w.worlds.players("life");
        assert.deepEqual(alice, {
            key: "#1",
            id: 1,
            account: "alice",
            name: "Alice",
            rank: "player",
            signInWallet: "0xabc",
            chainAddress: "0xAbc",
            createdAt: "1792936416",
            updatedAt: "2026-10-27T10:00:00Z",
            location: { x: 3224, y: 3220, level: 0 },
            hitpoints: 7,
            online: false,
            mutedUntil: "forever",
            bannedUntil: null,
            room: "glade",
            favouriteRoom: "hollow",
            playSeconds: 2100,
            columns: { Met: 2, Mood: "happy", Look: "builtin:1" },
        });
        assert.equal(bob.name, "bob");
        assert.equal(bob.location, null);
        assert.deepEqual([bob.room, bob.favouriteRoom, bob.playSeconds, bob.columns], [null, null, 0, { Met: 0, Mood: null, Look: null }]);
        const one = w.worlds.player("life", "#1");
        assert.deepEqual(one.history, [1100, 900]);
        assert.deepEqual([one.facts.time, one.facts.visits, one.facts.columns], [{ glade: 600, hollow: 1500 }, { glade: 2, hollow: 1 }, { Met: 2, Mood: "happy", Look: "builtin:1" }]);
        const log = w.worlds.operatorLog("life");
        assert.deepEqual(
            log.map((e) => [e.operator, e.action?.kind, e.takenTick]),
            [
                ["will", "mute", null],
                ["console", "kick", 1000],
            ],
        );
    } finally {
        w.done();
    }
});

test("ranks and actions become operator command lines with checked arguments", () => {
    const head = ["--gamemode", "life", "--db", "/db", "--as", "Will D"];
    const actions = (action: string, args: Record<string, unknown>) => {
        const line = operatorArgs("life", "/db", "Will D.", action, "alice", args);
        assert.deepEqual(line.slice(0, -2), head);
        assert.equal(line.at(-2), "actions");
        return JSON.parse(line.at(-1)!) as unknown[];
    };
    assert.deepEqual(actions("ban", { ticks: 100 }), [{ kind: "ban", target: "alice", ticks: 100 }]);
    assert.deepEqual(actions("mute", {}), [{ kind: "mute", target: "alice", ticks: 0 }]);
    assert.deepEqual(actions("rename", { name: " Ally " }), [{ kind: "rename", target: "alice", name: "Ally" }]);
    assert.deepEqual(actions("restore", { item: 995, quantity: 3 }), [{ kind: "restore_item", target: "alice", item: 995, quantity: 3 }]);
    assert.deepEqual(operatorArgs("life", "/db", "w", "erase", "alice", {}).slice(-2), ["erase", "alice"]);
    assert.deepEqual(rankArgs("life", "/db", "w", "alice", "moderator").slice(-3), ["rank", "alice", "moderator"]);
    assert.throws(() => operatorArgs("life", "/db", "w", "teleport", "alice", {}), /action/);
    assert.throws(() => operatorArgs("life", "/db", "w", "kick", "--db", {}), /account/);
    assert.throws(() => rankArgs("life", "/db", "w", "--db", "admin"), /account/);
    assert.throws(() => operatorArgs("life", "/db", "w", "restore", "alice", { item: 995, quantity: -1 }), /quantity/);
    assert.throws(() => operatorArgs("life", "/db", "w", "rename", "alice", { name: "way too long a name" }), /name/);
    assert.throws(() => operatorArgs("life", "/db", "w", "rename", "alice", { name: "--as" }), /name/);
    // An announcement names no account, and its text rides in the JSON, never as a flag.
    assert.deepEqual(actions("announce", { text: " --db Restart in 60 s " }), [{ kind: "announce", text: "--db Restart in 60 s" }]);
    assert.throws(() => operatorArgs("life", "/db", "w", "announce", "world", { text: " " }), /text/);
    assert.throws(() => operatorArgs("life", "/db", "w", "announce", "world", { text: "a\nb" }), /text/);
    assert.throws(() => operatorArgs("life", "/db", "w", "announce", "world", { text: "x".repeat(201) }), /text/);
});

test("a fresh status.json marks the server up and its players online with live sanctions", () => {
    const w = world();
    const status = (updatedMs: number) =>
        writeFileSync(
            path.join(w.root, ".runic/gamemodes/life/status.json"),
            JSON.stringify({ updatedMs, staleMs: 6000, tick: 1300, tickMs: 400, online: [{ key: "#2", name: "Bobby", rank: "admin", x: 1, y: 2, level: 0, mutedUntil: 1500, bannedUntil: null }] }),
        );
    try {
        status(Date.now());
        const s = w.worlds.summary("life");
        assert.deepEqual([s.server.up, s.server.online, s.tick], [true, 1, 1300]);
        const [alice, bob] = w.worlds.players("life");
        assert.deepEqual([alice.online, alice.mutedUntil], [false, "forever"]);
        assert.deepEqual([bob.online, bob.name, bob.location, bob.mutedUntil], [true, "Bobby", { x: 1, y: 2, level: 0 }, 1500]);
        status(Date.now() - 60_000);
        assert.equal(w.worlds.summary("life").server.up, false);
        assert.equal(w.worlds.players("life")[1].online, false);
    } finally {
        w.done();
    }
});

test("with KIT_SERVER_BIN the operator runs the built binary and reports its last line", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "admin-bin-"));
    const bin = path.join(dir, "kit-server");
    writeFileSync(bin, '#!/bin/sh\n[ "$1" = operator ] || exit 2\nshift\nif [ "$*" = "kick nobody" ]; then echo "kit-server: no account" >&2; exit 1; fi\necho "kit-server: queued $*" >&2\n');
    chmodSync(bin, 0o755);
    try {
        const run = kitServerOperator(dir, gameServerCommand(dir, { name: "test", entry: "" }, { bin }));
        assert.equal(await run(["kick", "alice"]), "queued kick alice");
        await assert.rejects(run(["kick", "nobody"]), /^Error: no account$/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("the overview counts guests, sign-ins, joins per day, who is where and the rooms with the most time", () => {
    const w = world();
    try {
        const now = 1792936416_000 + 3 * 86_400_000;
        writeFileSync(
            path.join(w.root, ".runic/gamemodes/life/status.json"),
            JSON.stringify({ updatedMs: Date.now(), staleMs: 6000, tick: 1300, tickMs: 400, online: [{ key: "#1", name: "Alice", x: 3301, y: 3201, level: 0 }, { key: "#2", name: "bob", x: 3305, y: 3205, level: 0 }, { key: "#3", name: "lost", x: 1, y: 1, level: 0 }] }),
        );
        const o = w.worlds.overview("life", now);
        assert.deepEqual([o.online, o.accounts, o.guests, o.signedIn, o.totals], [3, 2, 1, 1, { "Seat uses": 3, "Notes left": 1 }]);
        assert.equal(o.newPerDay.length, 14);
        assert.deepEqual(o.newPerDay[10], { day: "2026-10-25", count: 2 });
        assert.deepEqual(o.byRoom, [{ room: "hollow", count: 2 }, { room: null, count: 1 }]);
        assert.deepEqual(o.topRooms, [{ room: "hollow", seconds: 1500, visits: 1 }, { room: "glade", seconds: 600, visits: 2 }]);
    } finally {
        w.done();
    }
});

test("ops lists epochs and pack upgrades; characters compose kit-server's metadata", () => {
    const w = world();
    const prev = process.env.RUNIC_CHARACTER_IMAGE;
    process.env.RUNIC_CHARACTER_IMAGE = "https://example.test/characters/{item}.png";
    try {
        const ops = w.worlds.ops("life");
        assert.deepEqual(ops.epochs.map((e) => [e.startTick, e.reason]), [[1200, "upgrade"], [0, "boot"]]);
        assert.deepEqual(ops.upgrades.map((u) => [u.pack, u.takenTick]), [["dddd", null], ["cccc", 1200]]);
        const [alice, other] = w.worlds.characters("life");
        assert.deepEqual(alice, { tokenId: 7, owner: "0xOwner", account: "alice", name: "Alice", status: "Active", item: 101, image: "https://example.test/characters/101.png", model: null });
        assert.deepEqual([other.tokenId, other.account, other.name, other.item, other.image], [9, null, "Character #9", null, "https://example.test/characters/default.png"]);
    } finally {
        if (prev === undefined) delete process.env.RUNIC_CHARACTER_IMAGE;
        else process.env.RUNIC_CHARACTER_IMAGE = prev;
        w.done();
    }
});

test("an upgrade names a built pack inside the checkout and no account", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "admin-upgrade-"));
    try {
        const bundle = path.join(root, "dist/pack.js");
        mkdirSync(path.dirname(bundle));
        writeFileSync(bundle, "");
        assert.deepEqual(operatorArgs("life", "/db", "w", "upgrade", "world", { bundle }, root).slice(-2), ["upgrade", bundle]);
        assert.throws(() => operatorArgs("life", "/db", "w", "upgrade", "world", { bundle: "/etc/passwd" }, root), /bundle/);
        assert.throws(() => operatorArgs("life", "/db", "w", "upgrade", "world", { bundle: path.join(root, "missing.js") }, root), /bundle/);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
