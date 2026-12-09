use kit_session::runner::{Input, Runner};
use kit_session::{Minigame, Refusal, Verifier, replay, verify};

/// The autopilot's log for `frames` frames from `seed`.
fn played(seed: u32, frames: u32) -> Vec<u8> {
    let mut g = Runner::new(seed);
    let mut log = Vec::new();
    while !g.over() && log.len() < frames as usize {
        let i = g.autopilot();
        log.push(Runner::encode(i));
        g.step(i);
    }
    log
}

#[test]
fn a_replay_is_a_pure_function_of_seed_and_log() {
    let log = played(7, 900);
    assert_eq!(log.len(), 900, "the autopilot never crashes");
    let a = replay::<Runner>(7, &log).unwrap();
    assert_eq!(a, replay::<Runner>(7, &log).unwrap());
    assert!(a.score > 900, "coins were taken: {a:?}");
    // The same log on another seed runs into a wall, and the inputs after it are refused.
    assert!(matches!(
        replay::<Runner>(8, &log),
        Err(Refusal::AfterEnd { .. })
    ));
}

#[test]
fn a_forged_score_or_log_is_refused() {
    let log = played(7, 300);
    let real = replay::<Runner>(7, &log).unwrap().score;
    let check: Verifier = verify::<Runner>;
    assert_eq!(check(7, &log, real).unwrap().score, real);
    assert_eq!(
        check(7, &log, real + 500),
        Err(Refusal::Mismatch {
            claimed: real + 500,
            replayed: real
        })
    );
    let mut bad = log.clone();
    bad[5] = 9;
    assert_eq!(
        replay::<Runner>(7, &bad),
        Err(Refusal::BadInput { frame: 5, byte: 9 })
    );
    let long = vec![0; Runner::MAX_FRAMES as usize + 1];
    assert!(matches!(
        replay::<Runner>(7, &long),
        Err(Refusal::TooLong { .. })
    ));
    // Standing still hits a wall; inputs after it are refused.
    let still = vec![Runner::encode(Input::Stay); 60];
    let end = replay::<Runner>(7, &still);
    assert!(matches!(end, Err(Refusal::AfterEnd { .. })), "{end:?}");
}

/// The wasm demo (`tools/check-wasm.mjs`) replays this log and expects this score.
#[test]
fn the_wasm_demo_log_scores_as_native() {
    let out = replay::<Runner>(12345, &played(12345, 600));
    assert_eq!(out.map(|o| o.score), Ok(DEMO_SCORE), "{out:?}");
}
const DEMO_SCORE: u32 = 1000;
