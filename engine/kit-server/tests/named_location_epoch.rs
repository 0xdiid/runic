//! Shared declarations must reclaim ownership after the boot snapshot is restored,
//! including worlds with no players to trigger player:reattach.
use kit_content::Manifest;
use kit_server::boot::Genesis;
use kit_server::pack::Pack;
use kit_sim::WorldState;

fn genesis() -> Genesis {
    let bundle = include_str!("../../fixtures/content/named-locs-pack.js").to_string();
    let manifest = Manifest::parse(include_str!(
        "../../fixtures/content/named-locs-pack.manifest.json"
    ))
    .unwrap();
    Genesis {
        state: WorldState {
            world: "named-locations".into(),
            tick: 0,
            genesis_ms: 1700000000000,
            tick_ms: 600,
            secret: [9; 32],
        },
        gamemode: "named-locations".into(),
        ruleset: kit_sim::default_rules(),
        rules: Default::default(),
        npcs: vec![],
        collision: Default::default(),
        pack: Some(Pack {
            id: Pack::id_of(&manifest, "{}"),
            bundle,
            manifest,
            files: Default::default(),
            defs: None,
        }),
        content_files: Default::default(),
        registry: Default::default(),
        saves: Default::default(),
        names: Default::default(),
    }
}

/// A pack built against another engine provider table fails the boot.
#[test]
fn a_pack_on_another_provider_version_is_refused() {
    let mut g = genesis();
    let manifest = &mut g.pack.as_mut().unwrap().manifest;
    manifest.engine_providers = Some(kit_sim::providers::VERSION + 1);
    let e = g.build().err().unwrap();
    assert!(e.contains("engineProviders"), "{e}");
    g.pack.as_mut().unwrap().manifest.engine_providers = Some(kit_sim::providers::VERSION);
    assert!(g.build().is_ok());
}

#[test]
fn named_locations_reclaim_after_every_real_epoch_restore() {
    let genesis = genesis();
    let mut run = genesis.build().unwrap();
    for generation in 1..=3 {
        assert!(run.world.players.is_empty());
        assert_eq!(run.world.content.loc_changes.len(), 2);
        let owners: Vec<_> = run
            .world
            .content
            .world_state
            .iter()
            .filter(|(key, _)| key.starts_with("runic.loc.owner:"))
            .map(|(_, value)| value)
            .collect();
        assert_eq!(owners.len(), 2);
        assert!(
            owners
                .iter()
                .all(|value| value["generation"] == generation && value["active"] == true)
        );
        assert!(
            run.world.content.logs.is_empty(),
            "{:?}",
            run.world.content.logs
        );
        let snapshot = run.snapshot();
        run = genesis.resume(&snapshot).unwrap();
    }
}

#[test]
fn static_dataset_spawns_resume_runtime_edits_without_duplicate_client_geometry() {
    use kit_protocol::wire::ServerMessage;
    use serde_json::json;
    let mut genesis = genesis();
    let files = &mut genesis.pack.as_mut().unwrap().files;
    files.insert("client-data.json".into(),json!({"named-locations":{
        "structs":[],"enums":[],"locChanges":[],"terrain":[],"locSpawns":[
            {"sourceKey":"dataset:a","locId":9750,"x":3225,"y":3220,"level":0,"shape":10,"rotation":0},
            {"sourceKey":"dataset:b","locId":9750,"x":3225,"y":3220,"level":0,"shape":10,"rotation":0}
        ]
    }}).to_string());
    let sends = kit_sim::client_sends(Some(files), None, "named-locations").unwrap();
    assert!(
        matches!(&sends[..], [ServerMessage::ClientData {loc_spawns,..}] if loc_spawns.is_empty())
    );
    let mut run = genesis.build().unwrap();
    assert_eq!(run.world.content.loc_changes.len(), 4);
    let mut data = kit_sim::Data::default();
    let tick = run.world.tick;
    let mut host = kit_sim::WorldHost {
        world: &mut run.world,
        data: &mut data,
        tick,
        cycling: None,
    };
    kit_content::Host::call(&mut host,"locs.commitChanges",&[json!({"worldViewId":-1,"changes":[
        {"sourceKey":"dataset:a","oldId":0,"newId":0,"oldTile":{"x":3225,"y":3220},"newTile":{"x":3225,"y":3220},"level":0},
        {"sourceKey":"dataset:b","oldId":0,"newId":9750,"oldTile":{"x":3300,"y":3220},"newTile":{"x":3300,"y":3220},"level":0}
    ]})]).unwrap();
    for _ in 0..3 {
        let snapshot = run.snapshot();
        run = genesis.resume(&snapshot).unwrap();
        assert_eq!(run.world.content.loc_changes.len(), 3);
        let records: Vec<_> = run
            .world
            .content
            .loc_changes
            .values()
            .filter(|v| v["sourceKey"] == "dataset:b")
            .collect();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0]["newTile"]["x"], 3300);
        assert!(
            !run.world
                .content
                .loc_changes
                .values()
                .any(|v| v["sourceKey"] == "dataset:a")
        );
    }
}

/// An upgraded pack plays the ruleset its manifest names; the boot pack keeps the boot's.
#[test]
fn an_upgraded_pack_plays_its_own_ruleset() {
    struct Stacking;
    impl kit_sim::WorldRules for Stacking {
        fn players_block_each_other(&self) -> bool {
            false
        }
    }
    let mut g = genesis();
    g.registry = std::sync::Arc::new(
        kit_server::registry::Registry::default()
            .ruleset("stacking", || std::sync::Arc::new(Stacking)),
    );
    let bundle = include_str!("../../fixtures/content/named-locs-pack.js");
    let files = |ruleset: &str| kit_server::pack::PackFiles {
        bundle: bundle.into(),
        manifest_text: format!(
            r#"{{"contentHash":"{}","hostApi":{},"ruleset":"{ruleset}"}}"#,
            kit_content::content_hash(bundle),
            kit_content::HOST_API_VERSION
        ),
        manifest: Manifest {
            ruleset: ruleset.into(),
            ..Manifest::for_bundle(bundle, ruleset)
        },
        data: r#"{"rules":{"features":{"combat":false}},"npcs":[]}"#.into(),
    };
    // The boot pack under the flag's ruleset.
    let boot = files("stacking").stored().unwrap();
    g.pack.as_mut().unwrap().id = boot.id.clone();
    assert!(
        g.with_pack(Some(&boot))
            .unwrap()
            .ruleset
            .players_block_each_other()
    );
    let mut upgrade = files("stacking");
    upgrade.data = r#"{"rules":{"features":{"combat":false},"tickMs":600},"npcs":[]}"#.into();
    let upgraded = g.with_pack(Some(&upgrade.stored().unwrap())).unwrap();
    assert!(!upgraded.ruleset.players_block_each_other());
}

/// A world with no pack loads its ruleset files from the fixture's data files.
#[test]
fn a_world_without_a_pack_loads_the_fixture_ruleset_files() {
    let mut g = genesis();
    g.pack = None;
    g.rules.ruleset_file_names = vec!["probe.json".into()];
    assert!(
        g.build().is_err(),
        "a listed ruleset file the content lacks fails the boot"
    );
    g.content_files.insert("probe.json".into(), "{}".into());
    let runner = g.build().unwrap();
    assert!(runner.world.rules.ruleset_files.contains_key("probe.json"));
}
