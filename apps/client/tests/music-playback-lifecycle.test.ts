// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MusicSystem, type MusicPlaybackEvent } from '../game/audio/MusicSystem';
import { RealtimeMidiSynth } from '../game/audio/music/realtime/RealtimeMidiSynth';

// Exercise the actual scheduler against a controlled AudioContext clock. The
// end marker represents a one-second MIDI file, consumed early by lookahead.
function clocked(synth = new RealtimeMidiSynth({} as any)) {
    const internal = synth as any;
    const context = { currentTime: 0, state: 'running' };
    Object.assign(internal, { context, workletReady: true, events: [{ type: 'endOfTrack', tick: 960 }], trackDurationTicks: 960 });
    internal.buildTempoMap();
    const at = (time: number) => {
        clearTimeout(internal.schedulerTimer); internal.schedulerTimer = null;
        context.currentTime = time; internal.scheduleEvents();
    };
    return { synth, internal, context, at };
}
test('lookahead does not report completion before the audio clock; loops count once each', () => {
    const f = clocked(), events: any[] = [];
    f.synth.subscribeCycleEnd(e => events.push(e));
    try {
        f.synth.play(); f.at(0.99); assert.equal(events.length, 0);
        f.at(1.1); assert.deepEqual(events, [{ playbackId: 1, cycle: 1, looping: true }]);
        f.at(1.1); assert.equal(events.length, 1);
        f.at(2.1); assert.deepEqual(events[1], { playbackId: 1, cycle: 2, looping: true });
        assert.equal(f.synth.playing, true);
        assert.equal(Object.isFrozen(events[0]), true);
    } finally { f.synth.stop(); }
});
test('non-looping completion fires once and stops, while explicit stop never completes', () => {
    const f = clocked(), events: any[] = [];
    f.synth.setLooping(false); f.synth.subscribeCycleEnd(e => events.push(e));
    try {
        f.synth.play(); f.synth.stop(); f.at(5); assert.equal(events.length, 0);
        f.synth.play(); f.at(6.1);
        assert.deepEqual(events, [{ playbackId: 2, cycle: 1, looping: false }]);
        assert.equal(f.synth.playing, false); f.at(8); assert.equal(events.length, 1);
    } finally { f.synth.stop(); }
});
test('pause and resume preserve playback identity and defer completion', () => {
    const f = clocked(), events: any[] = [];
    f.synth.subscribeCycleEnd(e => events.push(e));
    try {
        f.synth.play(); f.context.currentTime = 0.6; f.synth.pause(); f.at(10);
        assert.equal(events.length, 0); f.synth.play(); f.at(10.4); assert.equal(events.length, 0);
        f.at(10.5); assert.deepEqual(events, [{ playbackId: 1, cycle: 1, looping: true }]);
    } finally { f.synth.stop(); }
});
test('a cycle listener can replace playback without duplicating the scheduler', () => {
    const f = clocked(); let replacementTimer: unknown; const later: any[] = [];
    const off = f.synth.subscribeCycleEnd(() => { f.synth.play(); replacementTimer = f.internal.schedulerTimer; });
    f.synth.subscribeCycleEnd(e => later.push(e));
    try {
        f.synth.play(); f.at(1.1);
        assert.equal(f.internal.schedulerTimer, replacementTimer);
        assert.equal(later.length, 0, 'old playback observers stop after replacement');
        off(); f.at(2.3); assert.equal(later[0].playbackId, 2); assert.equal(later[0].cycle, 1);
    } finally { f.synth.stop(); }
});
test('unsubscribing or disposing suppresses future cycle callbacks', () => {
    const f = clocked(); let count = 0;
    const off = f.synth.subscribeCycleEnd(() => count++);
    try {
        f.synth.play(); off(); f.at(1.1); assert.equal(count, 0);
        f.synth.subscribeCycleEnd(() => count++); f.synth.dispose();
        f.internal.context = f.context; f.internal.workletReady = true;
        f.synth.play(); f.at(2.3); assert.equal(count, 0);
    } finally { f.synth.stop(); }
});
test('music lifecycle forwards primary music only and keeps playback ids distinct', () => {
    const system = new MusicSystem({} as any), state = system as any;
    const primary = clocked(state.realtimeSynth), secondary = clocked(state.secondarySynth);
    const events: MusicPlaybackEvent[] = [];
    const off = system.subscribePlayback(e => events.push(e));
    const song = state.createOsrsSongEntries([362], 'music')[0];
    Object.assign(song, { synth: primary.synth, loaded: true });
    state.osrsSongs.push(song); state.osrsQueuedAreaTracks = [362];
    try {
        state.makeStartSongsTask(null).run();
        assert.deepEqual(events[0], { phase: 'start', playbackId: song.playbackId, trackId: 362, cycle: 0 });
        primary.at(1.1); assert.equal(events[1].phase, 'cycle_end');
        secondary.synth.play(); secondary.at(1.1); assert.equal(events.length, 2);
        state._playingJingle = true; primary.at(2.1); assert.equal(events.length, 2);
        state._playingJingle = false; state.osrsQueuedAreaTracks = [118];
        primary.at(3.1); assert.equal(events.length, 2, 'replaced primary cannot finish the next request');
        state.osrsQueuedAreaTracks = [362]; song.markedForRemoval = true;
        primary.at(4.1); assert.equal(events.length, 2);
        off(); song.markedForRemoval = false; primary.at(5.1); assert.equal(events.length, 2);
        const next = state.createOsrsSongEntries([362], 'music')[0];
        assert.ok(next.playbackId > song.playbackId, 'same-track replacement gets a new identity');
    } finally { primary.synth.stop(); secondary.synth.stop(); }
});
test('listener failures do not prevent later observers or subsequent cycles', () => {
    const f = clocked(), seen: number[] = [];
    const warn = console.warn; let failures = 0;
    console.warn = () => failures++;
    f.synth.subscribeCycleEnd(() => { throw Error('observer failure'); });
    f.synth.subscribeCycleEnd(e => seen.push(e.cycle));
    try {
        f.synth.play(); f.at(1.1); f.at(2.1);
        assert.deepEqual(seen, [1, 2]); assert.equal(failures, 2);
        assert.equal(f.synth.playing, true);
    } finally { f.synth.stop(); console.warn = warn; }
});
test('opaque context survives core de-duplication and queued jingle resume', () => {
    const system = new MusicSystem({} as any), state = system as any, f = clocked(state.realtimeSynth);
    const song = state.createOsrsSongEntries([362], 'music')[0];
    Object.assign(song, { synth: f.synth, loaded: true }); state.osrsSongs.push(song); state.osrsQueuedAreaTracks = [362];
    const events: MusicPlaybackEvent[] = []; system.subscribePlayback(e => events.push(e));
    try {
        system.playSong(362, 0, 0, 0, 0, 'receipt:1'); state.makeStartSongsTask(null).run();
        system.playSong(362, 0, 0, 0, 0); f.at(1.1);
        assert.equal(events.at(-1)?.context, 'receipt:1'); const old = events.at(-1)!;
        system.playSong(362, 0, 0, 0, 0, 'receipt:2'); f.at(2.1);
        assert.equal(events.at(-1)?.context, 'receipt:2'); assert.equal(old.context, 'receipt:1');
        state._playingJingle = true; system.playSong(118, 0, 0, 0, 0, 'receipt:3');
        assert.equal(state.osrsQueuedAreaContext, 'receipt:3');
        f.synth.stop(); state.osrsTaskQueue.length = 0; state.processOsrsJingleQueueTick();
        assert.equal(state.osrsRequests[0].context, 'receipt:3');
        assert.equal(state.osrsRequests[0].trackId, 118);
    } finally { system.dispose(); }
});
test('muted requests retain their latest context and resume when volume returns', () => {
    const system = new MusicSystem({} as any), state = system as any;
    try {
        system.setVolume(0); system.playSong(362, 0, 0, 0, 0, 'receipt:1');
        assert.equal(state.osrsRequests.length, 0);
        system.playSong(118, 0, 0, 0, 0, 'receipt:2'); system.setVolume(1);
        assert.equal(state.osrsRequests[0].trackId, 118);
        assert.equal(state.osrsRequests[0].context, 'receipt:2');
    } finally { system.dispose(); }
});
test('a song started behind a retiring primary reports start once on handover', () => {
    const system = new MusicSystem({} as any), state = system as any;
    const first = clocked(state.realtimeSynth), second = clocked(state.secondarySynth);
    const old = state.createOsrsSongEntries([362], 'music')[0], next = state.createOsrsSongEntries([118], 'music')[0];
    Object.assign(old, { synth: first.synth, loaded: true, started: true, markedForRemoval: true });
    Object.assign(next, { synth: second.synth, loaded: true });
    state.osrsSongs.push(old, next); state.osrsQueuedAreaTracks = [118];
    const events: MusicPlaybackEvent[] = []; system.subscribePlayback(e => events.push(e));
    try {
        state.makeStartSongsTask(null).run(); assert.equal(events.length, 0);
        state.osrsSongs.shift(); system.tick(1); system.tick(1);
        assert.deepEqual(events, [{ phase: 'start', playbackId: next.playbackId, trackId: 118, cycle: 0 }]);
    } finally { system.dispose(); }
});
