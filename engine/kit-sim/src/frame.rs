//! A player's tick frame from the messages the phases sent: each message goes to its section in
//! send order, and container snapshots become `reset` slot deltas (the gateway narrows those to
//! the slots that changed for its connection).

use kit_protocol::wire::{
    Actors, Bank, BankSlot, Frame, Inventory, ItemSlot, Receipt, ServerMessage, SlotDelta, SlotItem,
};
use kit_protocol::{BANK, INVENTORY};

pub(crate) fn build<'a>(
    tick: u64,
    time: u64,
    actors: Option<Actors>,
    msgs: impl Iterator<Item = &'a ServerMessage>,
    receipts: Vec<Receipt>,
    inventory_size: u32,
) -> Frame {
    use ServerMessage as M;
    let mut f = Frame {
        tick,
        time,
        actors,
        receipts,
        ..Frame::default()
    };
    for m in msgs {
        match m {
            M::Varp { .. } | M::Varbit { .. } => f.vars.push(m.clone()),
            M::Widget(_) | M::RunClientScript { .. } => f.ui.push(m.clone()),
            M::Chat { .. } => f.chat.push(m.clone()),
            M::Inventory(Inventory::Snapshot { slots }) => f.inventories.push(items(
                INVENTORY,
                inventory_size.max(slots.len() as u32),
                true,
                slots,
            )),
            M::Inventory(Inventory::Slot { slot }) => f.inventories.push(items(
                INVENTORY,
                inventory_size,
                false,
                std::slice::from_ref(slot),
            )),
            M::ItemContainer {
                container_id,
                capacity,
                slots,
            } => f
                .inventories
                .push(items(*container_id, *capacity as u32, true, slots)),
            M::Bank(Bank::Snapshot { capacity, slots }) => {
                f.inventories.push(bank(*capacity as u32, true, slots))
            }
            M::Bank(Bank::Slot { slot }) => {
                f.inventories
                    .push(bank(0, false, std::slice::from_ref(slot)))
            }
            M::LocAddChange { .. }
            | M::LocDel { .. }
            | M::LocChange { .. }
            | M::LocAnim { .. }
            | M::Spot { .. }
            | M::RebuildRegion { .. }
            | M::RebuildNormal { .. }
            | M::RebuildWorldentity { .. }
            | M::WorldentityInfo { .. }
            | M::GroundItems(_)
            | M::Projectiles { .. }
            | M::Sound { .. }
            | M::PlayJingle { .. }
            | M::PlaySong { .. }
            | M::Camera(_)
            | M::MinimapState { .. }
            | M::ZoneReset { .. } => f.world.push(m.clone()),
            _ => f.events.push(m.clone()),
        }
    }
    f
}

fn items(container: i64, capacity: u32, reset: bool, slots: &[ItemSlot]) -> SlotDelta {
    SlotDelta {
        container,
        capacity,
        reset,
        slots: slots
            .iter()
            .map(|s| SlotItem {
                slot: s.slot as u32,
                item_id: s.item_id,
                quantity: s.quantity,
                placeholder: false,
                tab: None,
            })
            .collect(),
    }
}

fn bank(capacity: u32, reset: bool, slots: &[BankSlot]) -> SlotDelta {
    SlotDelta {
        container: BANK,
        capacity,
        reset,
        slots: slots
            .iter()
            .map(|s| SlotItem {
                slot: s.slot as u32,
                item_id: s.item_id,
                quantity: s.quantity,
                placeholder: s.placeholder,
                tab: s.tab,
            })
            .collect(),
    }
}
