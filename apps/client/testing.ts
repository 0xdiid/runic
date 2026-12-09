// The client as a test harness for game tests (`@xrsps/client/testing`): a cache on disk read
// through the client's loaders, for content tests that run the client's CS2 VM over it.
export {
  loadCacheEnv,
  loadCacheInfos,
  loadCacheList,
  loadCache,
  loadCacheFiles,
  loadXteas,
} from "./scripts/cache/load-util";
import {
  type CacheLoaderFactory,
  getCacheLoaderFactory as createFactory,
} from "./rs/cache/loader/CacheLoaderFactory";

/**
 * The client's loader factory, with each no-argument `get...Loader()` built once. A factory call
 * decodes its config archive again, so tests that call `f.getObjTypeLoader().load(id)` in a loop
 * would otherwise pay that per row.
 */
export function getCacheLoaderFactory(
  ...args: Parameters<typeof createFactory>
): CacheLoaderFactory {
  const built = new Map<PropertyKey, unknown>();
  return new Proxy(createFactory(...args), {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      if (!/^get\w*Loader$/.test(String(key))) return value.bind(target);
      return (...rest: unknown[]) => {
        if (rest.length) return value.apply(target, rest);
        if (!built.has(key)) built.set(key, value.call(target));
        return built.get(key);
      };
    },
  });
}
export { buildAuthoredCache, helloSource, repo } from "./tests/authoredCache";
