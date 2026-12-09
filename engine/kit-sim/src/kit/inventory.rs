//! Content interception of inventory inputs, independent of any item/game policy.
use super::*;
use crate::dispatch::slot_json;

impl KitContent {
    pub(super) fn capture_inventory_input(
        world: &World,
        player: u32,
        source: (i64, i64),
        target: Option<(i64, i64)>,
        kind: &str,
        option: Option<&str>,
    ) -> Option<Json> {
        let selected = |(slot, item): (i64, i64)| {
            let index = usize::try_from(slot).ok()?;
            let entry = world
                .players
                .get(&player)?
                .record
                .inventory
                .slots
                .get(index)?;
            (entry.item > 0 && entry.qty > 0 && i64::from(entry.item) == item)
                .then(|| slot_json(index, entry))
        };
        let mut input = json!({"kind":kind,"source":selected(source)?});
        if let Some(target) = target {
            input["target"] = selected(target)?;
        }
        if let Some(option) = option {
            input["option"] = json!(option);
        }
        Some(input)
    }

    pub(super) fn inventory_input_matches(world: &World, player: u32, input: &Json) -> bool {
        let Some(source) = input.get("source") else {
            return false;
        };
        if !matches!(input["kind"].as_str(), Some("option" | "use")) {
            return false;
        }
        [Some(source), input.get("target")]
            .into_iter()
            .flatten()
            .all(|expected| {
                let Some(index) = expected["slot"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                else {
                    return false;
                };
                world
                    .players
                    .get(&player)
                    .filter(|p| p.connected())
                    .and_then(|p| p.record.inventory.slots.get(index))
                    .is_some_and(|entry| {
                        entry.item > 0 && entry.qty > 0 && slot_json(index, entry) == *expected
                    })
            })
    }

    /// No configured policy permits the validated input. A configured callback
    /// must return false to continue; errors/invalid responses consume/refuse it.
    pub(super) fn inventory_input_allowed(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        input: &Json,
    ) -> bool {
        if !Self::inventory_input_matches(world, player, input) {
            return false;
        }
        let Some(hook) = gamemode_hook(world, "interceptInventoryInput") else {
            return true;
        };
        let scope = world.content.interaction_scope(player, None);
        let level = world.players[&player].actor.level;
        let generation = world.content.player(player).teleport_generation;
        let result = self.call(world, ctx, hook, &[player_ref(player), input.clone()]);
        result == json!(false)
            && world.content.interaction_scope_valid(player, Some(scope))
            && world
                .players
                .get(&player)
                .is_some_and(|p| p.connected() && p.actor.level == level)
            && world.content.player(player).teleport_generation == generation
            && Self::inventory_input_matches(world, player, input)
    }
}
