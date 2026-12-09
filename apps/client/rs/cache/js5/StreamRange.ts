import { validatePartialContentResponse } from "./HttpRange";

/** Return delivered bytes; the caller may retain complete sectors of a short response. */
export async function fetchRangeStreaming(
    url: string, startByte: number, endByte: number, buffer: ArrayBuffer,
    signal: AbortSignal | undefined, onChunk: (byteLength: number) => void,
): Promise<number> {
    if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
        startByte < 0 || endByte <= startByte || endByte > buffer.byteLength) {
        throw new Error(`Invalid cache range ${startByte}-${endByte} for ${url}`);
    }
    const response = await fetch(url, { headers: { Range: `bytes=${startByte}-${endByte - 1}` }, signal });
    try {
        validatePartialContentResponse(response, startByte, endByte, url, buffer.byteLength);
    } catch (error) {
        await response.body?.cancel().catch(() => {});
        throw error;
    }
    if (!response.body) return 0;
    const target = new Uint8Array(buffer);
    const reader = response.body.getReader();
    let offset = startByte;
    let complete = false;
    try {
        while (true) {
            const result = await reader.read();
            if (result.done) { complete = true; break; }
            if (result.value.byteLength > endByte - offset) {
                throw new Error(`Oversized range response for ${url}`);
            }
            target.set(result.value, offset);
            offset += result.value.byteLength;
            onChunk(result.value.byteLength);
        }
        return offset - startByte;
    } finally {
        if (!complete) await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
