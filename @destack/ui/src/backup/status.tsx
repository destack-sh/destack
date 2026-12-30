import { Backup, backup, BACKUP_PHASES } from "@destack/installation/object";
import { backupSchedule, BackupSchedule } from "@destack/installation/setting";
import { argument, t } from "@destack/locale";
import { type JSX, Match, Show, Switch, useLocale, useNow, useSetting } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { Banner, BannerAction, BannerDescription, BannerTitle } from "../banner/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { useBackups } from "./backups.ts";
import { BackupRestoreButton } from "./revision.tsx";

/** What a restore under way means for the people in the space. */
const CLOSED = t`The space is closed to everyone until it is done.`;

/** The reasons of the backups that a person or the schedule made. */
const MADE: ReadonlySet<string> = new Set(["person", "schedule"]);

/** The phases of a restore that a person needs to know about before the last backup. */
const RESTORES: ReadonlySet<string> = new Set(["restoring", "partial"]);

/** What the button that undoes a restore reads of its copy. */
type Copy = Pick<Backup, "id" | "scope" | "reason" | "undoes">;

/** Render how the last backup or restore of the space went, and when the next backup is made. */
export function BackupStatus(properties: {
    /** The actions beside it, such as the link to the schedule. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the last backup, and one whose restore runs or failed
    const locale = useLocale();
    const rows = useBackups();
    const made = () => rows().filter(({ reason }) => MADE.has(reason));
    const shown = () => {
        const [last] = made();
        const restored = rows().find((row) => RESTORES.has(Backup.phase(row)));

        return restored ?? last;
    };
    const phase = () => {
        const row = shown();

        return row === undefined ? undefined : Backup.phase(row);
    };
    const remedy = () => {
        const row = shown();

        return row === undefined ? undefined : Backup.remedy(row);
    };

    // read when the next one is made, after a change at the earliest
    const now = useNow({ minutes: 1 });
    const [schedule] = useSetting(backupSchedule);
    const next = () => {
        // read how long a change waits
        const interval = BackupSchedule.interval(schedule());
        const last = rows().find((row) => row.reason === "schedule" && row.copiedAt !== null);

        // wait for the interval since the last one
        const time = (last?.createdAt ?? 0) + (interval ?? 0);
        if (interval === undefined) {
            return locale().render(t`Automatic backups are off`);
        }

        // promise the next change once the interval is over
        const today = now() ?? 0;
        if (time <= today) {
            return locale().render(
                last === undefined
                    ? t`The first one is made after the next change`
                    : t`The next one is made after the next change`,
            );
        }

        // write the day of a later one
        const day = (moment: number) => locale().date(moment, { dateStyle: "medium" });
        const format = { timeStyle: "short" } as const;

        return locale().render(
            t`The next one is made after a change, not before ${argument("time")}`,
            {
                time: locale().date(
                    time,
                    day(time) === day(today) ? format : { ...format, dateStyle: "medium" },
                ),
            },
        );
    };

    return (
        <Banner variant={remedy() === undefined ? "default" : "destructive"}>
            <BannerTitle>
                <Switch fallback={locale().render(t.context("title")`No backup yet`)}>
                    <Match when={phase() === "copied" ? shown() : undefined}>
                        {(row) => (
                            <>
                                {locale().render(BACKUP_PHASES.copied.title)}{" "}
                                <RelativeTime value={row().createdAt} />
                            </>
                        )}
                    </Match>
                    <Match when={phase()}>
                        {(each) => <>{locale().render(BACKUP_PHASES[each()].title)}</>}
                    </Match>
                </Switch>
            </BannerTitle>
            <BannerDescription>
                <Show
                    when={remedy()}
                    fallback={phase() === "restoring" ? locale().render(CLOSED) : next()}
                >
                    {(each) => <>{locale().render(each())}</>}
                </Show>
            </BannerDescription>
            <BannerAction>
                <Show when={phase() === "failed"}>
                    <ActionButton action={backup.action("create")} variant="ghost" size="sm">
                        {locale().render(t.context("action")`Try again`)}
                    </ActionButton>
                </Show>
                <Show when={phase() === "partial" ? copyOf(rows(), shown()) : undefined}>
                    {(copy) => <BackupRestoreButton row={copy()} variant="ghost" />}
                </Show>
                {properties.children}
            </BannerAction>
        </Banner>
    );
}

/** Find the latest copy that was made before the restore of a backup. */
function copyOf(
    rows: readonly Copy[],
    restored: { readonly id: string } | undefined,
): Copy | undefined {
    return rows.find(({ undoes }) => undoes !== null && undoes.id === restored?.id);
}
