# Interface open hooks

`interfaces.onOpen(group, hook)` now observes every tracked mount of that group,
including `player.widgets.open` and `dialog.openSubInterface`. Previously only
higher-level modal services fired it, leaving raw composite panels without their
content initialization.

The central tracked-mount operation records and dispatches the mount before
queuing its hooks. A callback can therefore open a nested child against its
already tracked parent. Each mount/reopen queues one notification with the
mount's data. Modal, chatbox-modal and sidemodal wrappers no longer queue a
second copy; inventory side panels use the same path as other tracked mounts.
Close-hook behavior is unchanged.

The native host test covers raw widgets, subinterfaces, modals, chatbox modals,
sidemodals and inventory side panels. It verifies one notification, correct data
and an existing mount for every route. OSRS's side-channel container supplies
native acceptance of a hook opening its nested panel during real login and tab
navigation. No interface IDs or panel policies were added to the framework.
