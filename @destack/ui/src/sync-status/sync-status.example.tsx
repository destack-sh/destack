import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { SyncStatus } from "./sync-status.tsx";

/** A page whose changes wait while the device is offline. */
export const syncStatusOfflineWaiting = defineScenario({
    of: SyncStatus,
    name: "offlineWaiting",
    description: t`A page whose changes wait while the device is offline.`,
    render: () => <SyncStatus connection="offline" waiting={3} />,
});

/** A page waiting for its first answer. */
export const syncStatusConnecting = defineScenario({
    of: SyncStatus,
    name: "connecting",
    description: t`A page waiting for its first answer.`,
    render: () => <SyncStatus connection="connecting" waiting={0} />,
});
