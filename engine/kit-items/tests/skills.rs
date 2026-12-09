use kit_items::{ContainerRules, PlayerRecord, Rules, SkillRules};
use serde_json::Value;

#[test]
fn earned_experience_preserves_overhealed_health_across_level_up_and_save() {
    let rules = Rules {
        skills: SkillRules {
            xp_table: vec![0, 0, 100, 200, 400],
            max_real: 4,
            max_virtual: 4,
            max_xp: 1000,
            hitpoints: 0,
            hitpoints_cap: 12,
            min_level: vec![1],
            initial_xp: vec![2000],
        },
        containers: ContainerRules {
            inventory_size: 28,
            ..Default::default()
        },
        ..Rules::default()
    };
    let mut player = PlayerRecord::new(&rules);
    let skills = &mut player.skills;
    assert_eq!(skills.hp_base(&rules.skills), 3);
    assert_eq!(skills.overheal(&rules.skills, 2, 5), 5);
    skills.add_xp(&rules.skills, 0, 10);
    assert_eq!(skills.hitpoints, 5);
    skills.add_xp(&rules.skills, 0, 2000);
    assert_eq!(skills.hp_base(&rules.skills), 4);
    assert_eq!(skills.hitpoints, 5);
    let saved = Value::Object(player.to_json(&rules));
    let mut restored = PlayerRecord::from_json(&saved, &rules).unwrap();
    assert_eq!(restored.skills.hitpoints, 5);
    assert_eq!(restored.skills.current_level(&rules.skills, 0), 5);
    assert_eq!(restored.skills.heal(&rules.skills, 1), 5);
    assert_eq!(restored.skills.damage(&rules.skills, 1), 4);
    // Explicitly resetting XP retains the administrative setter's documented cap.
    restored.skills.set_xp(&rules.skills, 0, 2000);
    assert_eq!(restored.skills.hitpoints, 3);
}
