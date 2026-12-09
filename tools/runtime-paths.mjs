import path from 'node:path';

/** `RUNIC_DATA_DIR`, else `.runic` in the repository; kit-server resolves the same way. */
export function runtimeDataRoot(root, env = process.env) {
    return path.resolve(env.RUNIC_DATA_DIR ?? path.join(root, '.runic'));
}

export function runtimeCacheRoot(root, env = process.env) {
    return path.resolve(env.RUNIC_CACHE_DIR ?? path.join(root, 'caches'));
}
