//! The sandbox against engine/fixtures/content/sandbox-pack.ts, a pack built with @runic/kit.

mod common;

use std::time::Instant;

use common::{FakeHost, PACK, event, load, load_with, tick};
use kit_content::{
    Error, HOST_API_VERSION, Limits, Manifest, Outcome, Sandbox, Step, ZoneEventType,
};
use serde_json::{Value as Json, json};

const MANIFEST: &str = include_str!("../../fixtures/content/sandbox-pack.manifest.json");

fn command(sandbox: &Sandbox, name: &str) -> u32 {
    sandbox.registry().find_command(name).unwrap()
}

fn value(out: Outcome) -> Json {
    match out {
        Outcome::Value(v) => v,
        Outcome::Script(s) => panic!("unexpected script {s}"),
    }
}

#[test]
fn loc_op_and_tick_handler_mutate_the_host() {
    let mut host = FakeHost::with_players(&[1, 2]);
    let mut sandbox = load(PACK, &mut host);
    let registry = sandbox.registry();
    // Options are trimmed and lowercased.
    let door = registry
        .find_loc_interaction(1530, Some("  OPEN "))
        .unwrap();
    assert_eq!(registry.find_loc_interaction(1530, Some("close")), None);
    let ticks = registry.tick_handlers();
    drop(registry);

    let e = event(1, json!({ "locId": 1530, "action": "open" }));
    for _ in 0..2 {
        sandbox.invoke(door, &e, &mut host, &mut tick(5)).unwrap();
    }
    let out = sandbox.invoke(door, &e, &mut host, &mut tick(5)).unwrap();
    assert_eq!(out, Outcome::Value(json!({ "opens": 3 })));
    assert_eq!(host.varps[&(1, 10)], 3);
    assert_eq!(host.inv[&(1, 0)], (995, 30));
    assert_eq!(
        host.messages.last().unwrap(),
        &(1, "You open the door (3).".to_string())
    );

    for t in 1..=3 {
        for &id in &ticks {
            let e = json!({ "$event": 1, "tick": t });
            sandbox.invoke(id, &e, &mut host, &mut tick(t)).unwrap();
        }
    }
    assert_eq!((host.varps[&(1, 11)], host.varps[&(2, 11)]), (6, 6));
}

#[test]
fn scripts_suspend_and_resume_with_plain_data() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let id = sandbox
        .registry()
        .find_loc_interaction(1531, Some("search"))
        .unwrap();
    let Outcome::Script(script) = sandbox
        .invoke(id, &event(1, json!({})), &mut host, &mut tick(1))
        .unwrap()
    else {
        panic!("expected a script");
    };
    assert!(
        host.messages.is_empty(),
        "generators start on the first resume"
    );
    let step = sandbox.resume(script, &Json::Null, &mut host, &mut tick(1));
    assert_eq!(step, Ok(Step::Yield(json!({ "kind": "wait", "ticks": 2 }))));
    let step = sandbox.resume(script, &json!(42), &mut host, &mut tick(3));
    assert_eq!(step, Ok(Step::Done));
    assert_eq!(
        host.messages,
        vec![(1, "start".into()), (1, "resumed with 42".into())]
    );
    assert!(
        sandbox
            .resume(script, &Json::Null, &mut host, &mut tick(3))
            .is_err()
    );
}

#[test]
fn function_handles_are_called_back() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let id = command(&sandbox, "callback");
    let out = value(
        sandbox
            .invoke(id, &event(1, json!({})), &mut host, &mut tick(1))
            .unwrap(),
    );
    let f = out["cb"]["$fn"].as_u64().unwrap() as u32;
    sandbox
        .callback(f, &[json!(2)], &mut host, &mut tick(2))
        .unwrap();
    assert_eq!(host.varps[&(1, 30)], 3);
    sandbox.drop_fn(f);
    // A dropped handle is gone: the kit's callback finds nothing and returns null.
    let out = sandbox
        .callback(f, &[json!(5)], &mut host, &mut tick(2))
        .unwrap();
    assert_eq!(out, Outcome::Value(Json::Null));
    assert_eq!(host.varps[&(1, 30)], 3);
}

#[test]
fn random_and_date_come_from_the_tick_context() {
    let run = || {
        let mut host = FakeHost::with_players(&[1]);
        let mut sandbox = load(PACK, &mut host);
        let roll = command(&sandbox, "ROLL");
        let mut t = tick(9);
        let mut expected = t.clone();
        let out = value(
            sandbox
                .invoke(roll, &event(1, json!({})), &mut host, &mut t)
                .unwrap(),
        );
        let r = [
            expected.rng.random(),
            expected.rng.random(),
            expected.rng.random(),
        ];
        assert_eq!(out["r"], json!([r[0], r[1], r[2], expected.rng.int(10)]));
        for k in ["now", "date", "kitNow"] {
            assert_eq!(out[k], json!(expected.time), "{k}");
        }
        // The draws advanced the caller's tick stream.
        assert_eq!(t.rng.state(), expected.rng.state());
        out
    };
    assert_eq!(run(), run());
}

#[test]
fn infinite_loop_is_aborted_and_the_sandbox_stays_usable() {
    let mut host = FakeHost::with_players(&[1]);
    let limits = Limits {
        fuel: 50,
        ..Limits::default()
    };
    let mut sandbox = load_with(PACK, &mut host, limits);
    let spin = command(&sandbox, "spin");
    let door = sandbox
        .registry()
        .find_loc_interaction(1530, Some("open"))
        .unwrap();
    let start = Instant::now();
    assert_eq!(
        sandbox.invoke(spin, &event(1, json!({})), &mut host, &mut tick(1)),
        Err(Error::OutOfFuel)
    );
    eprintln!("fuel 50 exhausted in {:?}", start.elapsed());
    // Fuel is per call: the next call runs normally, twice.
    for _ in 0..2 {
        sandbox
            .invoke(door, &event(1, json!({})), &mut host, &mut tick(1))
            .unwrap();
    }
    assert_eq!(host.varps[&(1, 10)], 2);
}

#[test]
fn host_errors_become_js_errors() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let bad = command(&sandbox, "bad");
    let Err(Error::Js(message)) =
        sandbox.invoke(bad, &event(1, json!({})), &mut host, &mut tick(1))
    else {
        panic!()
    };
    assert!(message.starts_with("no player 999"), "{message}");
}

#[test]
fn timers_and_microtasks_drain_inside_the_call() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let id = command(&sandbox, "timers");
    sandbox
        .invoke(id, &event(1, json!({})), &mut host, &mut tick(1))
        .unwrap();
    assert_eq!(
        host.logs,
        vec![("log".into(), "sync,micro,promise,t0,t10".into())]
    );
}

#[test]
fn only_the_shimmed_globals_exist() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let id = command(&sandbox, "globals");
    let out = sandbox.invoke(id, &event(1, json!({})), &mut host, &mut tick(1));
    assert_eq!(out, Ok(Outcome::Value(json!([]))));
}

#[test]
fn registry_lookups_follow_script_registry() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    {
        let r = sandbox.registry();
        let chisel = r.find_item_on_item(1755, 1623, None).unwrap();
        assert_eq!(r.find_item_on_item(1623, 1755, None), Some(chisel));
        assert_eq!(r.find_widget_action(100, Some(1), None).len(), 2);
        assert_eq!(r.find_widget_action(7, None, None).len(), 1);
        let zone = &r.zone_definitions()[0];
        assert_eq!((zone.id.as_str(), zone.min_x, zone.max_x), ("pen", 0, 10));
        assert!(r.find_zone_handler("pen", ZoneEventType::Enter).is_some());
        assert!(r.find_zone_handler("pen", ZoneEventType::Exit).is_none());
    }
    // The kit's find* goes through the same registry.
    let find = command(&sandbox, "find");
    let out = sandbox.invoke(find, &event(1, json!({})), &mut host, &mut tick(1));
    assert_eq!(out, Ok(Outcome::Value(json!([true, false]))));
    // Unregistering a zone drops its handlers too.
    let unzone = command(&sandbox, "unzone");
    sandbox
        .invoke(unzone, &event(1, json!({})), &mut host, &mut tick(1))
        .unwrap();
    let r = sandbox.registry();
    assert!(r.zone_definitions().is_empty());
    assert!(r.find_zone_handler("pen", ZoneEventType::Enter).is_none());
}

#[test]
fn pack_manifest_is_verified() {
    let mut host = FakeHost::default();
    let mut sandbox = Sandbox::new(Limits::default()).unwrap();
    let bad_hash = Manifest {
        content_hash: "00".into(),
        host_api: HOST_API_VERSION,
        ruleset: "default".into(),
        data_hash: None,
        engine_providers: None,
    };
    assert!(matches!(
        sandbox.load(PACK, &bad_hash, &mut host, &mut tick(0)),
        Err(Error::HashMismatch { .. })
    ));
    let bad_api = Manifest {
        host_api: 1,
        ..Manifest::for_bundle(PACK, "default")
    };
    assert!(matches!(
        sandbox.load(PACK, &bad_api, &mut host, &mut tick(0)),
        Err(Error::HostApi { .. })
    ));
    sandbox
        .load(
            PACK,
            &Manifest::parse(MANIFEST).unwrap(),
            &mut host,
            &mut tick(0),
        )
        .unwrap();
    assert!(!sandbox.registry().is_empty());
}

#[test]
fn a_bundle_without_the_kit_entry_points_is_rejected() {
    let mut host = FakeHost::default();
    let mut sandbox = Sandbox::new(Limits::default()).unwrap();
    let bundle = "var pack = { register() {} };";
    let Err(Error::Js(message)) = sandbox.load(
        bundle,
        &Manifest::for_bundle(bundle, "default"),
        &mut host,
        &mut tick(0),
    ) else {
        panic!()
    };
    assert!(message.contains("createKit"), "{message}");
}

#[test]
#[ignore = "timing; run in release with --nocapture"]
fn host_call_overhead() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let (b, noop) = (command(&sandbox, "bench"), command(&sandbox, "noop"));
    let n = 100_000;
    let start = Instant::now();
    sandbox
        .invoke(b, &event(1, json!({ "n": n })), &mut host, &mut tick(1))
        .unwrap();
    let per_host_call = start.elapsed() / n;
    let start = Instant::now();
    for _ in 0..10_000 {
        sandbox
            .invoke(noop, &event(1, json!({})), &mut host, &mut tick(1))
            .unwrap();
    }
    let per_invoke = start.elapsed() / 10_000;
    eprintln!("JS->host call: {per_host_call:?}; engine->JS invoke: {per_invoke:?}");
}

#[test]
fn memory_cap_aborts_the_call_and_the_sandbox_stays_usable() {
    let mut host = FakeHost::with_players(&[1]);
    let limits = Limits {
        memory: 8 << 20,
        ..Limits::default()
    };
    let mut sandbox = load_with(PACK, &mut host, limits);
    let hog = command(&sandbox, "hog");
    let door = sandbox
        .registry()
        .find_loc_interaction(1530, Some("open"))
        .unwrap();
    // QuickJS throws "out of memory", or null when it cannot allocate the error either.
    let Err(Error::Js(message)) =
        sandbox.invoke(hog, &event(1, json!({})), &mut host, &mut tick(1))
    else {
        panic!()
    };
    assert!(
        message.contains("out of memory") || message == "null",
        "{message}"
    );
    sandbox
        .invoke(door, &event(1, json!({})), &mut host, &mut tick(1))
        .unwrap();
    assert_eq!(host.varps[&(1, 10)], 1);
}

#[test]
fn nested_read_policies_isolate_effects_jobs_randomness_and_registration() {
    let mut host = FakeHost::with_players(&[1]);
    let mut sandbox = load(PACK, &mut host);
    let id = command(&sandbox, "readonly");
    let count = sandbox.registry().len();
    for mode in 0..=9 {
        host.varps.insert((1, 30), 7);
        let mut ctx = tick(5);
        let rng = ctx.rng.clone();
        let result = sandbox.invoke(id, &event(1, json!({"n":mode})), &mut host, &mut ctx);
        if mode == 6 {
            if let Ok(out) = result {
                assert_eq!(
                    value(out),
                    "refused",
                    "exhausted policy cannot return a successful value"
                );
            }
        } else {
            let value = value(result.unwrap());
            if mode == 0 || mode == 9 {
                assert_eq!(value["value"], if mode == 9 { 9 } else { 7 });
            } else {
                assert_eq!(value, "refused", "mode {mode}");
            }
        }
        assert_eq!(ctx.rng, rng, "mode {mode}: no random draw");
        assert_eq!(
            sandbox.registry().len(),
            count,
            "mode {mode}: no registration"
        );
        // A subsequent normal entry must not execute any policy's queued write.
        let out = sandbox
            .invoke(id, &event(1, json!({"n":0})), &mut host, &mut tick(6))
            .unwrap();
        assert_eq!(
            value(out)["value"],
            if mode == 9 { 9 } else { 7 },
            "mode {mode}: no escaped job and later evaluation works"
        );
    }
}
