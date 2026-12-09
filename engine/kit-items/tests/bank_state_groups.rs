use kit_items::{Bank, BankRules, ContainerRules, Inventory, ItemDef, ItemState, MAX_STACK, Rules};

/// The OSRS bank the cases were written against.
const BANK: BankRules = BankRules {
    default_capacity: 800,
    max_capacity: 1410,
    max_tabs: 9,
};

fn rules(enabled: bool) -> Rules {
    let mut rules = Rules {
        containers: ContainerRules {
            inventory_size: 28,
            bank: BANK,
        },
        ..Rules::default()
    };
    rules.items.insert(
        101,
        ItemDef {
            bank_state_stackable: enabled,
            note_link: -1,
            ..Default::default()
        },
    );
    rules
}
fn state(id: u8) -> Option<ItemState> {
    Some(ItemState {
        instance_id: Some([id; 16]),
        ..Default::default()
    })
}

#[test]
fn identical_full_states_group_only_with_the_declared_policy() {
    for enabled in [false, true] {
        let rules = rules(enabled);
        let mut bank = Bank::new(BANK);
        assert!(bank.add(&rules, 101, 1, None, state(1)));
        assert!(bank.add(&rules, 101, 1, None, state(1)));
        assert_eq!(bank.slots[0].qty, if enabled { 2 } else { 1 });
        assert!(bank.add(&rules, 101, 1, None, state(2)));
        let mut changed = state(1).unwrap();
        changed.charges = 1;
        assert!(bank.add(&rules, 101, 1, None, Some(changed)));
        changed = state(1).unwrap();
        changed.consumed_charges = Some(0);
        assert!(bank.add(&rules, 101, 1, None, Some(changed)));
        changed = state(1).unwrap();
        changed.tag = Some(1);
        assert!(bank.add(&rules, 101, 1, None, Some(changed)));
        assert!(bank.add(&rules, 101, 1, None, None));
        assert_eq!(
            bank.slots.iter().filter(|e| e.item > 0).count(),
            if enabled { 6 } else { 7 }
        );
        assert_eq!(bank.add(&rules, 101, 2, None, state(3)), enabled);
        let mut inv = Inventory::new(2);
        assert!(
            inv.add(&rules, 101, 2, true, state(1)).is_err(),
            "bank policy cannot create inventory stacks"
        );
    }
}

#[test]
fn a_full_bank_refuses_a_new_stack() {
    let rules = rules(true);
    let mut bank = Bank::new(BankRules {
        default_capacity: 1,
        ..BANK
    });
    assert!(bank.add(&rules, 101, MAX_STACK, None, state(1)));
    let saved = bank.clone();
    assert!(!bank.add(&rules, 101, 1, None, state(2)));
    assert_eq!(bank, saved);
}

#[test]
fn save_round_trip_requires_the_policy_for_grouped_state() {
    let enabled = rules(true);
    let mut player = kit_items::PlayerRecord::new(&enabled);
    assert!(player.bank.add(&enabled, 101, 3, None, state(1)));
    let save = serde_json::Value::Object(player.to_json(&enabled));
    assert!(kit_items::PlayerRecord::from_json(&save, &rules(false)).is_err());
    let restored = kit_items::PlayerRecord::from_json(&save, &enabled).unwrap();
    assert_eq!(restored.bank, player.bank);
}
