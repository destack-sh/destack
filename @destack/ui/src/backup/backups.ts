import { backup } from "@destack/installation/object";
import type { FindResult } from "@destack/object";
import { TimeZone } from "@destack/schema";
import {
    type Accessor,
    createMemo,
    useClient,
    useEnvironment,
    useLocale,
    useNow,
    useQuery,
} from "@destack/view";

/** The steps of a restore that does not fail, in order. */
export const RESTORE_STEPS: readonly string[] = ["copy", "write", "record"];

/** A backup as a person reads it. */
export type BackupItem = FindResult<typeof backup>;

/** Write a moment by its time, with its day where that is another than today. */
export function useDayTime(): (moment: number) => string {
    // read today's date
    const locale = useLocale();
    const { clock } = useEnvironment();
    const now = useNow("day");
    const today = createMemo(() => TimeZone.date(locale().timeZone, now() ?? clock.now()));

    return (moment) => {
        // compare the day with today
        const date = TimeZone.date(locale().timeZone, moment);
        const time = locale().date(moment, { timeStyle: "short" });

        return date === today()
            ? time
            : `${locale().nearDay(date, today(), { dateStyle: "medium" })}, ${time}`;
    };
}

/** Report whether a restore of the space is under way, which closes the space to changes. */
export function useRestoring(): Accessor<boolean> {
    const client = useClient({ backup });
    const rows = useQuery(() => client.backup.findMany({ orderBy: { createdAt: "desc" } }));

    return createMemo(() => rows().some(({ restore }) => restore !== null));
}

/** Find the latest copy that was made before the restore of a backup. */
export function copyOf<Copy extends Pick<BackupItem, "undoes">>(
    rows: readonly Copy[],
    restored: { readonly id: string } | undefined,
): Copy | undefined {
    return rows.find(({ undoes }) => undoes !== null && undoes.id === restored?.id);
}
