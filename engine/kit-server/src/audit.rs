//! Replays a world's journal epoch by epoch from the database alone: each epoch's pack from the
//! `packs` table, its snapshot, and the journal ticks it ran, checking every journaled state
//! root and that each epoch ends in the state the next one starts from (DETERMINISM.md section 9).

use kit_sim::Store;
use kit_sim::root::{AREAS, combine, diff};

use crate::store::SqliteStore;

use crate::boot::Genesis;

/// A state the replay reached, with its combined root.
pub enum Reached {
    /// A content epoch resumed at this tick; ticks after it are replaced from here on.
    EpochStart(u64, [u8; 32]),
    /// A journaled tick ran.
    Tick(u64, [u8; 32]),
}

/// Replays epochs `first..` of `base`'s world; returns the ticks checked. Fails at the first
/// tick whose root differs from the journal's, or a record it cannot open (an erased key).
pub fn verify(store: &mut SqliteStore, base: &Genesis, first: usize) -> Result<u64, String> {
    replay(store, base, first, |_| {})
}

/// `verify`, reporting every state it reaches to `reached`.
pub fn replay(
    store: &mut SqliteStore,
    base: &Genesis,
    first: usize,
    mut reached: impl FnMut(Reached),
) -> Result<u64, String> {
    let world = base.state.world.clone();
    let err = |e: kit_sim::StoreError| e.to_string();
    let epochs = store.epochs(&world).map_err(err)?;
    let mut checked = 0;
    for (i, e) in epochs.iter().enumerate().skip(first) {
        let end = epochs.get(i + 1).map_or(u64::MAX, |n| n.start);
        let stored = match e.pack.as_str() {
            "none" => None,
            id => Some(
                store
                    .pack(id)
                    .map_err(err)?
                    .ok_or(format!("no pack {id}"))?,
            ),
        };
        let g = base.with_pack(stored.as_ref())?;
        let mut run = g.resume(&e.snapshot)?;
        reached(Reached::EpochStart(e.start, combine(&run.roots())));
        let roots = store.state_roots(&world, e.start + 1).map_err(err)?;
        let entries = store.read_journal(&world, e.start + 1).map_err(err)?;
        for (entry, (tick, root)) in entries.iter().zip(roots).take_while(|(x, _)| x.tick <= end) {
            let (_, _, mine) = run.step_root(entry)?;
            run.world.content.logs.clear();
            if root.as_deref() != Some(&mine[..]) {
                return Err(format!(
                    "epoch {i}: tick {tick} replays to another state root"
                ));
            }
            reached(Reached::Tick(tick, mine));
            checked += 1;
        }
        if let Some(next) = epochs.get(i + 1) {
            let mut from = g.build()?;
            from.world.restore(&next.snapshot)?;
            let areas = diff(&run.roots(), &from.roots());
            if areas.iter().any(|a| *a != AREAS[AREAS.len() - 1]) {
                return Err(format!(
                    "epoch {i} ends in another state than epoch {} starts from: {areas:?}",
                    i + 1
                ));
            }
        }
    }
    Ok(checked)
}
