//! React + react-reconciler inside the sandbox; the bundle is built by engine/fixtures/content/build.mjs.

mod common;

use std::time::Instant;

use common::{FakeHost, event, tick};
use kit_content::{Limits, Manifest, Outcome, Registry, Sandbox};
use serde_json::json;

const BUNDLE: &str = include_str!("../../fixtures/content/react-pack.js");
const MANIFEST: &str = include_str!("../../fixtures/content/react-pack.manifest.json");

fn load(host: &mut FakeHost) -> Sandbox {
    let start = Instant::now();
    let mut sandbox = Sandbox::new(Limits::default()).unwrap();
    let created = start.elapsed();
    sandbox
        .load(
            BUNDLE,
            &Manifest::parse(MANIFEST).unwrap(),
            host,
            &mut tick(0),
        )
        .unwrap();
    eprintln!(
        "sandbox {created:?}, {} KB pack load + first render {:?}, heap {} KB",
        BUNDLE.len() / 1024,
        start.elapsed() - created,
        sandbox.memory_used() / 1024
    );
    sandbox
}

#[test]
fn components_bind_on_mount_and_unbind_on_rerender() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(&mut host);
    assert!(host.logs.is_empty(), "{:?}", host.logs);

    let (door, ticks) = {
        let r = sandbox.registry();
        assert_eq!(r.find_npc_interaction(200, Some("talk-to")), None);
        assert_eq!(r.find_loc_interaction(101, Some("search")), None);
        (
            r.find_loc_interaction(100, Some("Open")).unwrap(),
            r.tick_handlers(),
        )
    };
    assert_eq!(ticks.len(), 1);

    // The op advances the quest; the next tick re-renders from the varp.
    sandbox
        .invoke(door, &event(1, json!({})), &mut host, &mut tick(1))
        .unwrap();
    sandbox
        .invoke(
            ticks[0],
            &json!({ "$event": 1, "tick": 2 }),
            &mut host,
            &mut tick(2),
        )
        .unwrap();
    let (npc, chest) = {
        let r = sandbox.registry();
        assert_eq!(
            r.find_loc_interaction(100, Some("open")),
            None,
            "door unbound on unmount"
        );
        assert_eq!(
            r.tick_handlers(),
            ticks,
            "unchanged runes keep their binding"
        );
        (
            r.find_npc_interaction(200, Some("talk-to")).unwrap(),
            r.find_loc_interaction(101, Some("search")).unwrap(),
        )
    };

    let mut t = tick(3);
    let mut expected = t.clone();
    sandbox
        .invoke(npc, &event(1, json!({})), &mut host, &mut t)
        .unwrap();
    let rolled = expected.rng.random();
    assert_eq!(
        host.messages.last().unwrap().1,
        format!("Well done, rolled {rolled}")
    );
    let found = sandbox
        .invoke(chest, &event(1, json!({})), &mut host, &mut tick(3))
        .unwrap();
    assert_eq!(found, Outcome::Value(json!({ "found": tick(3).time })));
    assert!(host.logs.is_empty(), "{:?}", host.logs);
}

#[test]
fn set_state_in_a_handler_rebinds_before_the_call_returns() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(&mut host);
    for n in 0..3 {
        let id = sandbox
            .registry()
            .find_npc_interaction(300 + n, Some("count"))
            .unwrap();
        sandbox
            .invoke(id, &event(1, json!({})), &mut host, &mut tick(1))
            .unwrap();
        let r = sandbox.registry();
        assert_eq!(r.find_npc_interaction(300 + n, Some("count")), None);
        assert!(r.find_npc_interaction(301 + n, Some("count")).is_some());
    }
}

#[test]
fn two_runs_are_identical() {
    let run = || {
        let mut host = FakeHost::with_players(&[1]);
        let mut sandbox = load(&mut host);
        for t in 1..5 {
            // Look each binding up right before use: a call can re-render and unbind others.
            let lookups: [fn(&Registry) -> Option<u32>; 3] = [
                |r| r.tick_handlers().first().copied(),
                |r| r.find_loc_interaction(100, Some("open")),
                |r| r.find_npc_interaction(200, Some("talk-to")),
            ];
            for find in lookups {
                let Some(id) = find(&sandbox.registry()) else {
                    continue;
                };
                sandbox
                    .invoke(id, &event(1, json!({ "tick": t })), &mut host, &mut tick(t))
                    .unwrap();
            }
        }
        host
    };
    let a = run();
    assert_eq!(a.messages.len(), 4);
    assert_eq!(a, run());
}

#[test]
#[ignore = "timing; run in release with --nocapture"]
fn render_cost() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(&mut host);
    let tick_id = sandbox.registry().tick_handlers()[0];
    let n = 1000;
    let start = Instant::now();
    for t in 0..n {
        sandbox
            .invoke(
                tick_id,
                &json!({ "$event": 1, "tick": t }),
                &mut host,
                &mut tick(t),
            )
            .unwrap();
    }
    eprintln!(
        "re-render via tick handler: {:?}",
        start.elapsed() / n as u32
    );
}
