import { state } from "../state";
import type { Payload, SpotAnimationPayload } from "../types";

export function subscribeSpot(cb: (payload: SpotAnimationPayload) => void): () => void {
    state.spotListeners.add(cb);
    return () => state.spotListeners.delete(cb);
}

/**
 * `loops` is the play count (1 = once), `delay` is in 20 ms client cycles, `radius` (0-31 tiles) is
 * where the sound goes silent, and it is full volume up to (attenuation & 31) - 1 tiles.
 */
export function subscribeSound(cb: (payload: Payload<"sound">) => void): () => void {
    state.soundListeners.add(cb);
    return () => state.soundListeners.delete(cb);
}

export function subscribePlaySong(cb: (payload: Payload<"play_song">) => void): () => void {
    state.playSongListeners.add(cb);
    return () => state.playSongListeners.delete(cb);
}

export function subscribePlayJingle(cb: (payload: Payload<"play_jingle">) => void): () => void {
    state.playJingleListeners.add(cb);
    return () => state.playJingleListeners.delete(cb);
}
