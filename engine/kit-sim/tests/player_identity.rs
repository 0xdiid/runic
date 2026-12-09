//! The player getters a pack reads to know whose account a player is.
use kit_content::Host;
use kit_core::{InputKind, InputRecord, JournalEntry};
use kit_protocol::{codec::encode, wire::Upstream};
use kit_sim::{
    Data, MemStore, NoContent, Rank, SimRules, World, WorldHost, default_rules, entry_record,
};
use kit_world::CollisionWorld;
use serde_json::{Value as Json, json};

fn get(w: &mut World, method: &str, id: u32) -> Json {
    WorldHost {
        world: w,
        data: &mut Data::default(),
        tick: 2,
        cycling: None,
    }
    .call(method, &[json!({ "$player": id })])
    .unwrap()
}

#[test]
fn rank_and_account_key_are_the_accounts() {
    let mut w = World::new(
        "identity".into(),
        0,
        [0; 32],
        0,
        SimRules::default(),
        CollisionWorld::new(),
        vec![],
        default_rules(),
    );
    // login needs the fixture's skill and equipment schema
    let fixture: Json = serde_json::from_str(include_str!("../../fixtures/sim-walk.json")).unwrap();
    w.rules = SimRules::from_json(&fixture["rules"]).unwrap();
    let frame = encode(&Upstream::Handshake { client_type: 0 });
    let enter = |name: &str, rank: Rank, account: Option<u64>| InputRecord {
        kind: InputKind::WorldEntry,
        player_id: 0,
        bytes: entry_record(name, rank, false, account, &frame),
    };
    let records = vec![
        enter("Boss", Rank::Admin, Some(7)),
        enter("Pip", Rank::Player, Some(8)),
        enter("Moss", Rank::Player, None),
    ];
    let entry = JournalEntry::new(w.id.clone(), 1, records);
    w.tick(&entry, &mut MemStore::default(), &mut NoContent)
        .unwrap();
    for (name, rank, key) in [
        ("Boss", "admin", "#7"),
        ("Pip", "player", "#8"),
        ("Moss", "player", "moss"),
    ] {
        let id = w.player_by_name(name).unwrap().id;
        assert_eq!(get(&mut w, "player.rank", id), json!(rank), "{name}");
        assert_eq!(get(&mut w, "player.accountKey", id), json!(key), "{name}");
    }
}
