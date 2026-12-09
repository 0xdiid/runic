//! Releasing sandbox function handles (`entry.dropFn`) once nothing in the world holds them:
//! dialog and widget callbacks, removed subscriptions and registrations.

use std::collections::BTreeSet;

use kit_content::{FnId, Registry};
use serde_json::Value as Json;

use crate::host::{ContentState, Continue, Job};

/// Ticks between sweeps.
pub(crate) const SWEEP_TICKS: u64 = 100;

/// The handles the sandbox has issued that the engine has not released.
#[derive(Default)]
pub(crate) struct FnSweep {
    /// Handles below this are in `live` or released.
    floor: FnId,
    live: BTreeSet<FnId>,
}

impl FnSweep {
    /// Handles below `next` came from an earlier sandbox: none are live here.
    pub(crate) fn start_at(&mut self, next: FnId) {
        self.floor = self.floor.max(next);
    }

    /// The live handles nothing holds, given the sandbox's next handle. Forgets them.
    pub(crate) fn unheld(&mut self, next: FnId, held: &BTreeSet<FnId>) -> Vec<FnId> {
        self.live.extend(self.floor..next);
        self.floor = self.floor.max(next);
        let gone: Vec<FnId> = self.live.difference(held).copied().collect();
        for f in &gone {
            self.live.remove(f);
        }
        gone
    }
}

/// Every handle the engine holds: typed fields, `{"$fn": id}` inside stored Json, the
/// registry's handlers. `None` when the state does not serialize (nothing is released then).
pub(crate) fn held(content: &ContentState, registry: &Registry) -> Option<BTreeSet<FnId>> {
    let mut out: BTreeSet<FnId> = registry.handler_fns().collect();
    walk(&serde_json::to_value(content).ok()?, &mut out);
    for p in content.players.values() {
        for w in &p.widgets {
            out.extend(w.on_close.into_iter().chain(w.on_resume));
        }
        if let Some(d) = &p.dialog {
            out.extend(d.on_select.into_iter().chain(d.on_close));
            if let Continue::Fn(f) = d.on_continue {
                out.insert(f);
            }
        }
        if let Some(a) = &p.approach {
            out.extend([a.validate, a.on_arrive]);
            out.extend(a.can_arrive);
        }
        let until = p.queue.tasks().iter().filter_map(|t| t.until());
        out.extend(until.map(|f| f as FnId));
    }
    out.extend(content.subscriptions.iter().map(|s| s.handler));
    out.extend(content.trackers.values().filter_map(|t| t.on_expire));
    out.extend(content.jobs.values().filter_map(|j| match j {
        Job::Callback(f) => Some(*f),
        Job::Invoke { .. } | Job::InventoryOption { .. } => None,
    }));
    out.extend(content.on_terminate.values().copied());
    out.extend(content.deferred.iter().map(|d| d.0));
    out.extend(content.open_hooks.values().flatten().copied());
    out.extend(content.close_hooks.values().flatten().copied());
    out.extend(content.widget_close.values().copied());
    for (f, sent) in content.encoders.values() {
        out.extend(std::iter::once(*f).chain(*sent));
    }
    Some(out)
}

fn walk(v: &Json, out: &mut BTreeSet<FnId>) {
    match v {
        Json::Array(a) => a.iter().for_each(|v| walk(v, out)),
        Json::Object(o) => {
            if let Some(f) = o.get("$fn").and_then(Json::as_u64) {
                out.insert(f as FnId);
            }
            o.values().for_each(|v| walk(v, out));
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::FnSweep;

    #[test]
    fn released_handles_are_the_unheld_live_ones() {
        let mut s = FnSweep::default();
        s.start_at(3);
        assert_eq!(s.unheld(6, &[4].into()), [3, 5]);
        assert_eq!(s.unheld(8, &[4].into()), [6, 7]);
        assert_eq!(s.unheld(8, &[].into()), [4]);
    }
}
