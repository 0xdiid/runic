import type { RawSoundData } from "./legacy/SoundEffect";

/** True for a RIFF WAVE file: an authored sound (kit-cache-build writes mono 8-bit PCM). */
export function isWav(data: Int8Array): boolean {
    return data.length >= 12 && String.fromCharCode(...data.subarray(0, 4)) === "RIFF" && String.fromCharCode(...data.subarray(8, 12)) === "WAVE";
}

/** A mono 8-bit PCM WAV as a raw sound: no onset to trim; start and end are its `smpl` loop (end exclusive), or 0. */
export function decodeWav(data: Int8Array): RawSoundData {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let sampleRate = 0;
    let samples: Int8Array | undefined;
    let start = 0;
    let end = 0;
    let at = 12;
    while (at + 8 <= data.length) {
        const id = String.fromCharCode(...data.subarray(at, at + 4));
        const len = view.getUint32(at + 4, true);
        if (id === "fmt ") {
            if (view.getUint16(at + 8, true) !== 1 || view.getUint16(at + 10, true) !== 1 || view.getUint16(at + 22, true) !== 8) {
                throw new Error("wav: expected mono 8-bit PCM");
            }
            sampleRate = view.getUint32(at + 12, true);
        } else if (id === "data") {
            samples = new Int8Array(len);
            // WAV 8-bit is unsigned.
            for (let i = 0; i < len; i++) samples[i] = (data[at + 8 + i] & 0xff) - 128;
        } else if (id === "smpl" && len >= 60 && view.getUint32(at + 8 + 28, true) > 0) {
            // The first loop; its end is inclusive.
            start = view.getUint32(at + 8 + 44, true);
            end = view.getUint32(at + 8 + 48, true) + 1;
        }
        at += 8 + len + (len & 1);
    }
    if (!samples) throw new Error("wav: no data chunk");
    return { sampleRate, samples, start, end };
}
