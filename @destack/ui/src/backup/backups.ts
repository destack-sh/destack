import { backup } from "@destack/installation/object";
import type { FindResult } from "@destack/object";
import { type Accessor, createMemo, useClient, useLocale, useNow, useQuery } from "@destack/view";

/** The steps of a restore that does not fail, in order. */
export const RESTORE_STEPS: readonly string[] = ["copy", "write", "record"];

/** A backup as a person reads it. */
export type BackupItem = FindResult<typeof backup>;

/** Read the backups of the space, the latest first. */
export function useBackups(): Accessor<readonly BackupItem[]> {
    const client = useClient({ backup });

    return useQuery(() => client.backup.findMany({ orderBy: { createdAt: "desc" } }));
}

/** Write a moment by its time, with its date on another day than today. */
export function useDayTime(): (moment: number) => string {
    // compare the day with today, once the clock is read
    const locale = useLocale();
    const now = useNow({ minutes: 1 });
    const day = (moment: number) => locale().date(moment, { dateStyle: "medium" });

    return (moment) =>
        locale().date(
            moment,
            day(moment) === day(now() ?? 0)
                ? { timeStyle: "short" }
                : { dateStyle: "medium", timeStyle: "short" },
        );
}

/** Report whether a restore of the space is under way, which closes the space to changes. */
export function useRestoring(): Accessor<boolean> {
    const rows = useBackups();

    return createMemo(() => rows().some(({ restore }) => restore !== null));
}

/** Find the latest copy that was made before the restore of a backup. */
export function copyOf<Copy extends Pick<BackupItem, "undoes">>(
    rows: readonly Copy[],
    restored: { readonly id: string } | undefined,
): Copy | undefined {
    return rows.find(({ undoes }) => undoes !== null && undoes.id === restored?.id);
}
