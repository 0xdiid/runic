// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { RealtimeMidiSynth } from "../game/audio/music/realtime/RealtimeMidiSynth";

// Patch sample ids are (number << 2 | music bit) + 1; sfx 5 and music 5 share the number.
const SFX_5 = (5 << 2) + 1;
const MUSIC_5 = ((5 << 2) | 1) + 1;

test("a sound effect and a music sample with the same number load into separate slots", async () => {
    const synth = new RealtimeMidiSynth({} as never) as any;
    const posted: any[] = [];
    synth.workletNode = { port: { postMessage: (msg: unknown) => posted.push(msg) } };
    const raw = (v: number) => ({ samples: new Int8Array([v]), sampleRate: 22050, looped: false, start: 0, end: 1 });
    synth.soundCache = { method881: async () => raw(1), method883: async () => raw(2) };

    const sampleIds = new Array(128).fill(0);
    sampleIds[60] = SFX_5;
    sampleIds[61] = MUSIC_5;
    await synth.preloadSamplesForPatch({ sampleIds }, 0);

    const loads = posted.filter((m) => m.type === "loadSample");
    assert.equal(loads.length, 2);
    assert.notEqual(loads[0].index, loads[1].index);
    assert.deepEqual(loads.map((m) => m.samples[0]), [1 / 128, 2 / 128]);

    const patch = {
        sampleIds,
        pitchOffsets: new Array(128).fill(0),
        volumes: new Array(128).fill(0),
        pans: new Array(128).fill(0),
        exclusiveClasses: new Array(128).fill(0),
        envelopes: [],
        globalVolume: 0,
    };
    synth.channelPatches[0] = patch;
    for (const key of [60, 61]) synth.handleNoteOn({ type: "noteOn", channel: 0, key, velocity: 100, tick: 0 }, 0);
    const notes = posted.filter((m) => m.type === "noteOn").map((m) => m.sampleIndex);
    assert.deepEqual(notes, [loads[0].index, loads[1].index]);
});
