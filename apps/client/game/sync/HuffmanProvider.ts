import type { CacheSystem } from "../../rs/cache/CacheSystem";
import { Huffman, tryLoadOsrsHuffman } from "../../rs/chat/Huffman";

let huffman: Huffman | undefined;

export function initPlayerSyncHuffman(cacheSystem: CacheSystem | undefined): void {
    huffman = tryLoadOsrsHuffman(cacheSystem);
    if (!huffman) {
        // kit-server reads the same cache, so with no table it sends public chat uncompressed.
        console.info("[chat] no Huffman table in the cache (idx10); public chat is uncompressed");
    }
}

export function getPlayerSyncHuffman(): Huffman | undefined {
    return huffman;
}
