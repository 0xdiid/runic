import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runtimeDataRoot, runtimeCacheRoot } from '../runtime-paths.mjs';

test('the data root is RUNIC_DATA_DIR, else .runic in the repository', () => {
    assert.equal(runtimeDataRoot('/tmp/repo', {}), '/tmp/repo/.runic');
    assert.equal(runtimeDataRoot('/tmp/repo', { RUNIC_DATA_DIR: '/tmp/data' }), '/tmp/data');
});

test('the cache root is RUNIC_CACHE_DIR, else caches in the repository', () => {
    assert.equal(runtimeCacheRoot('/tmp/repo', {}), '/tmp/repo/caches');
    assert.equal(runtimeCacheRoot('/tmp/repo', { RUNIC_CACHE_DIR: '/tmp/cache' }), '/tmp/cache');
});
