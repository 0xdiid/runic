import { DrawRange } from "../../render/DrawRange";

// A unified clip description for actors (NPCs or Players).
// Contains pre-baked draw ranges and minimal stepping metadata.
export type ActorAnimationClip = {
    frames: DrawRange[];
    framesAlpha?: DrawRange[];
    // Sequencer metadata
    isSkeletal: boolean;
    frameCount: number;
    frameLengths?: number[]; // per-frame lengths (non-skeletal)
    frameStep: number; // step used when looping wraps
    looping: boolean;
    maxLoops: number;
};
