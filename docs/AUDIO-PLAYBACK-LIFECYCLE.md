# Client music playback lifecycle

`RealtimeMidiSynth.subscribeCycleEnd` observes natural MIDI cycle boundaries
using the AudioContext clock. Scheduling the last MIDI event ahead of time does
not finish the cycle. Each fresh `play()` has a playback identity and starts its
cycle counter at zero. Pause/resume preserves that identity and counter. Stop,
replacement and disposal do not emit a natural completion. Looping continues
normally after a boundary; non-looping playback stops and reports its last cycle.

`MusicSystem.subscribePlayback` exposes `start` and `cycle_end` events containing
an immutable `{phase, playbackId, trackId, cycle}` snapshot. Its playback identity
belongs to a song entry, so reusing one of the pooled synthesizers or replaying
the same track does not reuse that identity. Only the current primary music song
is reported. Jingles, secondary layers, retiring songs and songs superseded by a
new queued primary request do not supply music-cycle events.

Subscriptions return an unsubscribe function and are cleared on disposal.
Listener failures are isolated. A synth listener may start replacement playback;
the old scheduler then returns without creating a second timer. Reentrant
replacement also stops delivery of the old event to remaining synth listeners.
The API supplies audio observations; game-specific playlist and network policy
belongs to the game module and server content.

The focused scheduler acceptance uses a controlled AudioContext clock and the
actual MIDI scheduler. It checks lookahead versus real end time, successive loop
cycles, non-looping completion, explicit stop, pause/resume, reentrant replacement,
unsubscribe/disposal and primary-only forwarding through the music manager.
These tests establish callback behavior without a browser audio device; they do
not establish waveform rendering or network delivery. OSRS integration work is
tracked under PAR-63 in [the backlog](BACKLOG.md).

Seven focused lifecycle tests pass.
Client TypeScript passes with `--ignoreDeprecations 5.0` (the installed compiler
rejects the repository configuration's `6.0` value). No game rules or wire
messages changed in this checkpoint.

## Caller context

`MusicSystem.playSong` accepts an optional opaque string context. Start and cycle
events snapshot it without interpreting it. A duplicate request with an explicit
context rebinds the current/pending music entry without restarting audio; a
legacy request without context preserves the existing binding. Rebinding cannot
change a previously emitted immutable event. Jingle suspension preserves context
for resumed music. Requests made while muted keep their latest track, fades and
context and are queued when volume becomes positive. Stop clears queued context.

OSRS uses this neutral value for its server playback receipt; the audio layer
contains no playlist, varp, clue or custom-intent identifier.

## Browser handover acceptance

A real-browser run exposed a missing start observation when a newly started song
sat behind the retiring primary during a fade. The music manager now announces
that song once when it becomes primary, in addition to the immediate-start path.
An entry-local marker prevents duplicate starts on later ticks. A focused
regression exercises the delayed handover; the combined lifecycle/client bridge
suite now passes fourteen cases.

The manual browser fixture (`music-cycle.html`) lives with the OSRS game's client tests, which are not part of this repository.
It creates actual AudioContext/AudioWorklet instances and runs a prepared silent
one-second MIDI end marker through the real scheduler and music manager. The
OSRS module sends duplicated cycle reports using the actual binary intent codec
over a loopback WebSocket. The relay invokes real OSRS music content against a
fake host and returns declared playback messages as JSON. It does not substitute
for the native server's schema/wire acceptance or prove sample rendering.

To reproduce, start the fixture's two local processes: its relay (`music-relay.ts`, run with `node --import tsx`) and a Vite server over the fixture directory:

```sh
node_modules/.bin/vite <fixture directory> --config apps/client/vite.config.mjs --host 127.0.0.1 --port 5185 --strictPort
```

Open `http://127.0.0.1:5185/music-cycle.html` and click the acceptance
button to grant normal browser audio activation. Both services bind loopback.
The verified Chrome result is PASS: four reports, two advances, two duplicate
rejections, a running audio context, and start/end pairs for tracks 362 and 118.
The fixture shuts down its subscriptions, timer and socket on completion. Stop
the two local server processes after testing. The harness and client TypeScript
checks pass with the installed compiler's `--ignoreDeprecations 5.0` override.
