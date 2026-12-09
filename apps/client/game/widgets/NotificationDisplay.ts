import type { Cs2Vm } from "../../rs/cs2/Cs2Vm";
import type { WidgetManager } from "../../widgets/WidgetManager";
import { layoutRoot } from "../../common/gamemode/ClientLayout";
import { NOTIFICATION_GROUP, SCRIPT_NOTIFICATION_INIT } from "../../common/gamemode/ClientIds";

export type NotificationDisplayDeps = {
    getWidgetManager: () => WidgetManager | undefined;
    getCs2Vm: () => Cs2Vm | undefined;
    triggerInitialVarTransmitForGroup: (groupId: number) => void;
};

/** Mounts the notification popup into the root interface's notifications child. */
export class NotificationDisplay {
    constructor(private readonly deps: NotificationDisplayDeps) {}

    ensureNotificationDisplayMounted(rootGroupId?: number): void {
        const widgetManager = this.deps.getWidgetManager();
        if (!widgetManager || NOTIFICATION_GROUP < 0) return;

        const root = (rootGroupId ?? widgetManager.rootInterface) | 0;
        if (root === -1) return;

        const targetUid = this.findNotificationsContainerUid(root);
        if (targetUid === null) return;

        const mounted = widgetManager.getSubInterface(targetUid);
        if (mounted && (mounted.group | 0) === NOTIFICATION_GROUP) {
            return;
        }

        widgetManager.openSubInterface(targetUid, NOTIFICATION_GROUP, 1);
        this.deps.triggerInitialVarTransmitForGroup(NOTIFICATION_GROUP);

        try {
            const cs2Vm = this.deps.getCs2Vm();
            const init = cs2Vm?.context?.loadScript?.(SCRIPT_NOTIFICATION_INIT);
            if (init) {
                cs2Vm!.run(init, [targetUid], []);
            }
        } catch {
            // The display script still positions the popup without it.
        }
    }

    private findNotificationsContainerUid(rootGroupId: number): number | null {
        const widgetManager = this.deps.getWidgetManager();
        if (!widgetManager?.getGroup(rootGroupId)) return null;
        const child = layoutRoot(rootGroupId)?.notificationsChild;
        if (child === undefined) return null;
        const uid = (rootGroupId << 16) | child;
        return widgetManager.getWidgetByUid(uid) ? uid : null;
    }
}
