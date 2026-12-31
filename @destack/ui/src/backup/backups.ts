import { backup } from "@destack/installation/object";
import type { FindResult } from "@destack/object";
import { TimeZone } from "@destack/schema";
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

/** Write a moment by its time, with its day where that is another than today. */
export function useDayTime(): (moment: number) => string {
    // compare the day with today, once the clock is read
    const locale = useLocale();
    const now = useNow({ minutes: 1 });

    return (moment) => {
        // read both days in the person's time zone
        const { timeZone } = locale();
        const date = TimeZone.date(timeZone, moment);
        const today = TimeZone.date(timeZone, now() ?? 0);
        const time = locale().date(moment, { timeStyle: "short" });

        return date === today
            ? time
            : `${locale().nearDay(date, today, { dateStyle: "medium" })}, ${time}`;
    };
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

/** Report whether the history lists a backup: a complete one that is no copy of a restore. */
export function isListed({ reason, copiedAt }: BackupItem): boolean {
    return reason !== "restore" && copiedAt !== null;
}
