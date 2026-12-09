//! Policy for the native fallback pickup; game rules stay in content.
use super::*;

impl KitContent {
    pub(super) fn take_ground(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        item: i64,
        stack: u32,
        tile: (i32, i32, i32),
    ) {
        let mut limit = kit_items::MAX_STACK;
        let quantity_hook = gamemode_hook(world, "getGroundItemPickupLimit");
        let failure_hook = gamemode_hook(world, "getGroundItemPickupFailure");
        let plan_hook = gamemode_hook(world, "getGroundItemPickupPlan");
        let mut plan = None;
        if quantity_hook.is_some() || failure_hook.is_some() || plan_hook.is_some() {
            let Some(p) = world.players.get(&player).filter(|p| p.connected()) else {
                return;
            };
            let origin = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
            let scope = world.content.interaction_scope(player, None);
            let generation = world.content.player(player).teleport_generation;
            let before = world.ground.get(stack).map(crate::services::ground_json);
            if let Some(hook) = failure_hook {
                let Some(selected) = before.clone() else {
                    return;
                };
                match self.run(world, ctx, |sb, h, t| {
                    sb.callback(hook, &[player_ref(player), selected], h, t)
                }) {
                    Some(Outcome::Value(Json::Null)) => {}
                    Some(Outcome::Value(Json::String(message))) => {
                        self.host(world, ctx).chat(player, "game", &message);
                        return;
                    }
                    Some(Outcome::Script(s)) => {
                        self.sandbox.drop_script(s);
                        return;
                    }
                    _ => return,
                }
            }
            if let Some(hook) = quantity_hook {
                let result = self.run(world, ctx, |sb, h, t| {
                    sb.callback(hook, &[player_ref(player), json!(item)], h, t)
                });
                limit = match result {
                    Some(Outcome::Value(Json::Null)) => kit_items::MAX_STACK,
                    Some(Outcome::Value(v)) => match v.as_f64() {
                        Some(n)
                            if n.is_finite()
                                && n >= 0.0
                                && n.fract() == 0.0
                                && n <= kit_core::MAX_SAFE_INTEGER as f64 =>
                        {
                            (n as i64).min(kit_items::MAX_STACK)
                        }
                        _ => return,
                    },
                    Some(Outcome::Script(s)) => {
                        self.sandbox.drop_script(s);
                        return;
                    }
                    None => return,
                };
            }
            if let Some(hook) = plan_hook {
                let Some(selected) = before.clone() else {
                    return;
                };
                match self.read_policy(world, ctx, hook, &[player_ref(player), selected]) {
                    Some(Json::Null) => {}
                    Some(value) => {
                        match serde_json::from_value::<crate::content::GroundPickupPlan>(value) {
                            Ok(value) if value.valid() => {
                                limit = limit.min(value.limit);
                                plan = Some(value);
                            }
                            _ => {
                                world
                                    .content
                                    .logs
                                    .push(("error".into(), "Invalid ground pickup plan".into()));
                                return;
                            }
                        }
                    }
                    None => {
                        world.content.logs.push((
                            "error".into(),
                            "Failed or effectful ground pickup plan".into(),
                        ));
                        return;
                    }
                }
            }
            if !world.content.interaction_scope_valid(player, Some(scope))
                || !world.players.get(&player).is_some_and(|p| {
                    p.connected() && (p.actor.tile_x, p.actor.tile_y, p.actor.level) == origin
                })
                || world.content.player(player).teleport_generation != generation
                || before.is_none()
                || world.ground.get(stack).map(crate::services::ground_json) != before
            {
                return;
            }
        }
        crate::interact::take(
            &mut self.host(world, ctx),
            player,
            item,
            stack,
            tile,
            limit,
            plan.as_ref(),
        );
    }
}
