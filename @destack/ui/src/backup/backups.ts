import { backup } from "@destack/installation/object";
import type { FindResult } from "@destack/object";
import { type Accessor, createMemo, useClient, useQuery } from "@destack/view";

/** A backup as a person reads it. */
export type BackupItem = FindResult<typeof backup>;

/** Read the backups of the space, the latest first. */
export function useBackups(): Accessor<readonly BackupItem[]> {
    const client = useClient({ backup });

    return useQuery(() => client.backup.findMany({ orderBy: { createdAt: "desc" } }));
}

/** Report whether a restore of the space is under way, which closes the space to changes. */
export function useRestoring(): Accessor<boolean> {
    const rows = useBackups();

    return createMemo(() => rows().some(({ restore }) => restore !== null));
}
