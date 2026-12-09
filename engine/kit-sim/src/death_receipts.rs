//! Opt-in, account-bound death evidence. No encounter or reward policy lives here.
use crate::{content::NpcDeathFacts, world::World};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    pub token: String,
    pub tick: u64,
    pub npc_id: u32,
    pub npc_type_id: i64,
    pub npc_created_tick: u64,
    pub npc_generation: i64,
    pub world_view_id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_key: Option<String>,
    pub owned_by_player: bool,
    pub primary_damage: bool,
    pub damage: i64,
    pub player_combat_generation: i64,
}
#[derive(Debug, Serialize, Deserialize)]
struct Watch {
    token: String,
    npc: u32,
    created: u64,
    generation: i64,
    // Interaction generations also change on live movement resets. The combat
    // epoch instead retires on removal, respawn or scene-scope changes.
    // None marks a checkpoint without it, where only the strict check is safe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lifetime: Option<u64>,
    owner: Option<u32>,
    owned: bool,
    player_generation: i64,
    receipt: Option<Receipt>,
}
#[derive(Debug, Default, Serialize, Deserialize)]
pub(crate) struct Ledger {
    sequence: u64,
    accounts: BTreeMap<String, BTreeMap<String, Watch>>,
}
impl Ledger {
    pub fn is_empty(&self) -> bool {
        self.sequence == 0 && self.accounts.is_empty()
    }
    pub fn watch(
        &mut self,
        world: &World,
        player: u32,
        npc: u32,
        stream: &str,
    ) -> Result<String, String> {
        valid_stream(stream)?;
        let account = &world
            .players
            .get(&player)
            .ok_or("death watch: missing player")?
            .account;
        let actor = world
            .npc_world
            .npcs
            .get(&npc)
            .ok_or("death watch: missing NPC")?;
        let meta = world.content.npcs.get(&npc).cloned().unwrap_or_default();
        if actor.dead || world.npc_hp(npc) <= 0 {
            return Err("death watch: NPC is dead".into());
        }
        let lifetime = *world
            .content
            .combat_lifetimes
            .get(&kit_core::EntityRef::Npc(npc))
            .unwrap_or(&0);
        if let Some(w) = self
            .accounts
            .get_mut(account)
            .and_then(|a| a.get_mut(stream))
        {
            if w.receipt.is_some() {
                return Err("death watch: unacknowledged receipt".into());
            }
            if w.matches(npc, meta.created_tick, meta.generation, lifetime) {
                // A still-provable watch without a lifetime gets one and keeps its token.
                w.lifetime = Some(lifetime);
                return Ok(w.token.clone());
            }
        }
        let sequence = self
            .sequence
            .checked_add(1)
            .ok_or("death watch: sequence exhausted")?;
        let token = sequence.to_string();
        let owned = meta
            .owner
            .and_then(|id| world.players.get(&id))
            .is_some_and(|p| &p.account == account);
        self.accounts.entry(account.clone()).or_default().insert(
            stream.into(),
            Watch {
                token: token.clone(),
                npc,
                created: meta.created_tick,
                generation: meta.generation,
                lifetime: Some(lifetime),
                owner: meta.owner,
                owned,
                player_generation: world
                    .content
                    .players
                    .get(&player)
                    .map_or(0, |p| p.combat_generation),
                receipt: None,
            },
        );
        self.sequence = sequence;
        Ok(token)
    }
    pub fn receipt(&self, account: &str, stream: &str) -> Option<&Receipt> {
        self.accounts.get(account)?.get(stream)?.receipt.as_ref()
    }
    pub fn acknowledge(&mut self, account: &str, stream: &str, token: &str) -> bool {
        if self
            .receipt(account, stream)
            .is_none_or(|r| r.token != token)
        {
            return false;
        }
        let streams = self.accounts.get_mut(account).unwrap();
        streams.remove(stream);
        if streams.is_empty() {
            self.accounts.remove(account);
        }
        true
    }
    pub fn forget(&mut self, npc: u32) {
        self.accounts.retain(|_, streams| {
            streams.retain(|_, w| w.npc != npc || w.receipt.is_some());
            !streams.is_empty()
        });
    }
    pub fn publish(&mut self, world: &World, npc: u32, facts: &NpcDeathFacts, tick: u64) {
        if !world.npc_world.npcs.contains_key(&npc) {
            return;
        }
        let Some(spawn) = world.npcs.get(&npc) else {
            return;
        };
        let meta = world.content.npcs.get(&npc).cloned().unwrap_or_default();
        let lifetime = *world
            .content
            .combat_lifetimes
            .get(&kit_core::EntityRef::Npc(npc))
            .unwrap_or(&0);
        for (account, streams) in &mut self.accounts {
            for w in streams.values_mut() {
                if w.receipt.is_some()
                    || !w.matches(npc, meta.created_tick, meta.generation, lifetime)
                {
                    continue;
                }
                // Ownership was account-bound at subscription, and cannot be inherited
                // by another account reusing the old owner's connection index.
                let owned = w.owned
                    && meta.owner == w.owner
                    && meta
                        .owner
                        .and_then(|id| world.players.get(&id))
                        .is_none_or(|p| &p.account == account);
                w.receipt = Some(Receipt {
                    token: w.token.clone(),
                    tick,
                    npc_id: npc,
                    npc_type_id: spawn.spawn.type_id,
                    npc_created_tick: meta.created_tick,
                    // This is the interaction identity captured by the watch,
                    // so content can match its original admission record.
                    npc_generation: w.generation,
                    world_view_id: meta.world_view,
                    source_key: meta.source_key.clone(),
                    owned_by_player: owned,
                    primary_damage: facts.primary_damage_account.as_deref()
                        == Some(account.as_str()),
                    damage: facts
                        .contributions
                        .iter()
                        .filter(|c| c.account.as_deref() == Some(account.as_str()))
                        .map(|c| c.damage)
                        .fold(0i64, i64::saturating_add),
                    player_combat_generation: w.player_generation,
                });
            }
        }
    }
}
impl Watch {
    fn matches(&self, npc: u32, created: u64, generation: i64, lifetime: u64) -> bool {
        self.npc == npc
            && self.created == created
            && self
                .lifetime
                .map_or(self.generation == generation, |saved| saved == lifetime)
    }
}
pub(crate) fn valid_stream(stream: &str) -> Result<(), String> {
    if !kit_core::bounded_key(stream) {
        Err("death watch: invalid stream".into())
    } else {
        Ok(())
    }
}
