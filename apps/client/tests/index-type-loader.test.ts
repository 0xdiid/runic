// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { IndexTypeLoader } from "../rs/config/TypeLoader";

// Archives 0 and 5 of an index with 4 files per archive; archive 5 holds files 0 and 3.
const index = {
    getArchiveCount: () => 2,
    getLastArchiveId: () => 5,
    getArchiveReference: (id: number) => (id === 0 ? { lastFileId: 3 } : id === 5 ? { lastFileId: 3 } : undefined),
    getArchive: (id: number) => ({ getFile: (file: number) => (id === 5 && file === 3 ? { getDataAsBuffer: () => "last" } : undefined) }),
};

class Fake {
    data: unknown;
    constructor(readonly id: number) {}
    decode(buffer: unknown) {
        this.data = buffer;
    }
    post() {}
}

test("an index-per-type count is the id range, past sparse archives (CLI-31)", () => {
    const loader = new IndexTypeLoader(Fake as any, {} as any, index as any, 2);
    assert.equal(loader.getCount(), 5 * 4 + 3 + 1);
    assert.equal((loader.load(loader.getCount() - 1) as unknown as Fake).data, "last");
});

test("an empty index counts 0", () => {
    const empty = { getLastArchiveId: () => -1, getArchiveReference: () => undefined };
    assert.equal(new IndexTypeLoader(Fake as any, {} as any, empty as any).getCount(), 0);
});
