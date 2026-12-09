// The existing rooms' bundles are frozen: every file of the office, the lobby (pinned and proposed on Shape
// Sepolia with `manifest=93150936…`) and green hashes exactly as it did on
// main at c659dbcd3 / 6e1b573ff, before the outdoor-rooms work. A
// schema, floor, collision or library change that moves any of these bytes fails here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { upstreamRooms } from "./upstream-rooms.ts";
const historicalRooms = upstreamRooms();

import { buildBundle, sha256 } from "../src/bundle.ts";
import { bundleContent } from "../src/content/pack.ts";
import { checkSlugWithContent } from "../src/content/run.ts";
import { libraryWith } from "../src/extra.ts";
import { Library, loadRoom } from "../src/room.ts";

const FROZEN: Record<string, { hash: string; manifest: string; files: Record<string, string> }> = {
    office: {
        hash: "3226519acffbd5d97d6ee6b2fccd2dc5cb4bbdf07a81521b78379ee208a24cb8",
        manifest: "d01bf9f7eb73ac10f09fa1d09a8509e9fe6cd986aed8c7842b69c15a8814c78f",
        files: {
            "host.json": "df0474758a7f3a1aca493b1dffddbfa8525ce6243216d9e55323979433994da1",
            "locs.bin": "7fa8e309efdc08017c265064fdc909f503689a69b3a0b874f0c1433efb1f119a",
            "room.json": "48a16bc0f9bd6c6090bc3a8db2f102c3a457109370a7517eeae4c35b1222759d",
            "terrain.bin": "7d547f1847bdee53fcf4c4880ab0683d71e2d6c8cd78580a2ac0397260f988e8",
        },
    },
    lobby: {
        hash: "ab3164d479006b8d58febe6b90dbdfe6f16e07aa77b73ec24bbe52428ff417f1",
        manifest: "93150936284da814561df89c19e3af2ef6a49be23adcd145f5d792e3d3916f6e",
        files: {
            "host.json": "db65985484763b920c216d4ab7a29c3381b1d0074b2eafe2fe1aa3253b46c36d",
            "locs.bin": "81c8ca8af598f87e2ac9f616f19a6a5132fc25139165a419d6f934249d727b5b",
            "room.json": "7d443525c8af79342f6f3a165ea3f8492816e5996458602ab255da9073632ab5",
            "terrain.bin": "c316fead794b477129115ad4991e764ff3fe514780de267d482d5af06468a712",
        },
    },
    green: {
        hash: "2185c4c381ca288d5fb0f1192e6151c347b1cdd54e25448b834bca90fa03bfbe",
        manifest: "800ee1fccaba19c53d3816f461fc2b597f0cf769ba15aa4960d62f2ff1eb65e5",
        files: {
            "host.json": "94f804262094f9ac7727d82dd73db9de25c62e9765f920287bfa921fea49320f",
            "locs.bin": "66843995a1a6eb6839035c28c964029e2685cab4e19095b5ddb6dccb551402e1",
            "room.json": "ccb05bb0a7caf13b672ec239e09dc5df7590176d89813b452d4d92fba2ca99c8",
            "terrain.bin": "662a9d31be11fec60a2c09667ac0c278f1a6ca23100fb879f178c77cac477196",
        },
    },
};

for (const [slug, want] of Object.entries(FROZEN)) {
    test(`${slug}: every bundle file, the bundle hash and manifest.json are byte-identical to the frozen build`, () => {
        const b = buildBundle(loadRoom(historicalRooms, slug), new Library());
        const got = Object.fromEntries(Object.entries(b.files).map(([k, v]) => [k, sha256(v)]));
        assert.deepEqual(got, want.files);
        assert.equal(b.hash, want.hash);
        // writeBundle writes the manifest exactly like this; the lobby's on-chain pin names its sha256
        assert.equal(sha256(JSON.stringify(b.manifest, null, 2) + "\n"), want.manifest);
    });
}

test("the lobby's frozen hashes are the ones its on-chain pin names", () => {
    const pin = loadRoom(historicalRooms, "lobby").chain.pin ?? "";
    assert.ok(pin.includes(`#sha256=${FROZEN.lobby.hash};`), pin);
    assert.ok(pin.endsWith(`;manifest=${FROZEN.lobby.manifest}`), pin);
});

// World format 2 (behaviour spec §4.6, principle 6): with world/ in the repo, the item models appended to the
// library and the content pass in check, the prologue builds exactly as before: no content.json, so no bundle
// file is added and the manifest has no `content`; the library the CLI builds with gives the same bytes.
for (const [slug, want] of Object.entries(FROZEN)) {
    test(`${slug}: unchanged by world format 2 (no content.json, the CLI's library, the content-aware check)`, () => {
        assert.equal(bundleContent(historicalRooms, slug), undefined);
        const lib = libraryWith();
        const b = buildBundle(loadRoom(historicalRooms, slug), lib, bundleContent(historicalRooms, slug));
        assert.deepEqual(Object.fromEntries(Object.entries(b.files).map(([k, v]) => [k, sha256(v)])), want.files);
        assert.equal(b.hash, want.hash);
        assert.equal(sha256(JSON.stringify(b.manifest, null, 2) + "\n"), want.manifest);
        assert.equal(checkSlugWithContent(slug, { roomsDir: historicalRooms, lib, regionsFile: false, overlaps: false }).info.content, undefined);
    });
}
