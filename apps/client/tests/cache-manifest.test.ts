// @test-environment: unit
import assert from "node:assert/strict";
import {
  isCacheManifestComplete,
  type CacheManifestEntry,
} from "../common/utils/CacheManifest";

async function main() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  let files = ["main_file_cache.idx255", "main_file_cache.idx0"];
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      open: async () => ({
        keys: async () =>
          files.map((file) => new Request(`http://local/${file}`)),
      }),
    },
  });
  try {
    const entry: CacheManifestEntry = {
      cacheName: "test",
      files: [...files, "main_file_cache.dat2"],
      updatedAt: "2026-10-14",
    };
    assert.equal(
      await isCacheManifestComplete(entry),
      true,
      "legacy manifests migrate without eviction",
    );
    assert.equal(
      await isCacheManifestComplete({ ...entry, storageMode: "sparse" }),
      true,
    );
    assert.equal(
      await isCacheManifestComplete({ ...entry, storageMode: "files" }),
      false,
    );
    files.push("main_file_cache.dat2");
    assert.equal(
      await isCacheManifestComplete({ ...entry, storageMode: "files" }),
      true,
    );
    files = ["main_file_cache.dat2"];
    assert.equal(
      await isCacheManifestComplete({ ...entry, storageMode: "sparse" }),
      false,
      "missing indexes still detected",
    );
    console.log("Cache manifest tests passed");
  } finally {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else delete (globalThis as any).caches;
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
