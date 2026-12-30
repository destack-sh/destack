import { Backup, backup, BACKUP_PHASES, READY_CONDITION } from "@destack/installation/object";
import { backupSchedule, BackupSchedule } from "@destack/installation/setting";
import { argument, type Localization, type Message, t } from "@destack/locale";
import { type JSX, Show, useLocale, useNow, useSetting } from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { Banner, BannerAction, BannerDescription, BannerTitle } from "../banner/index.ts";
import {
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyLabel,
    ObjectPropertyRow,
} from "../object-properties/index.ts";
import { RelativeTime } from "../relative-time/index.ts";
import { copyOf, useBackups, useDayTime } from "./backups.ts";
import { BackupUndoButton } from "./restore.tsx";
import { TRY_AGAIN } from "./upload.tsx";

/** What a restore under way means for the people in the space. */
const RESTORE_CLOSED = t`The space is closed to everyone until it is done.`;

/** The reasons of the backups that a person or the schedule made. */
const MADE: ReadonlySet<string> = new Set(["person", "schedule"]);

/** The phases of a restore that a person needs to know about before the last backup. */
const RESTORES: ReadonlySet<string> = new Set(["restoring", "partial"]);

/** Write what a failure means for the space and what to do, absent without a failure. */
export function failureOf(
    row: Pick<Backup, "copiedAt" | "restore" | "conditions">,
    description: Message | undefined,
    locale: Localization,
): string | undefined {
    if (!Backup.isFailed(row)) {
        return undefined;
    }
    const remedy = Backup.remedy(row.conditions[READY_CONDITION]?.reason) ?? TRY_AGAIN;

    return [description, remedy]
        .flatMap((sentence) => (sentence === undefined ? [] : [locale.render(sentence)]))
        .join(" ");
}

/** Render a failed backup or restore, or a restore under way, nothing while all is well. */
export function BackupStatus(): JSX.Element {
    // read the last backup, and one whose restore runs or failed
    const locale = useLocale();
    const rows = useBackups();
    const shown = () => {
        const last = rows().find(({ reason }) => MADE.has(reason));
        const restored = rows().find((row) => RESTORES.has(Backup.phase(row)));

        return restored ?? last;
    };
    const phase = () => {
        const row = shown();

        return row === undefined ? undefined : Backup.phase(row);
    };
    const failure = () => {
        // write it for the row shown, if any
        const row = shown();
        if (row === undefined) {
            return undefined;
        }

        // write the reason alone beside a title that says it failed
        const { description } = BACKUP_PHASES[Backup.phase(row)];
        const remedy = Backup.remedy(row.conditions[READY_CONDITION]?.reason) ?? description;

        return phase() === "copyFailed" && remedy !== undefined
            ? locale().render(remedy)
            : failureOf(row, description, locale());
    };

    return (
        <Show when={failure() !== undefined || phase() === "restoring" ? phase() : undefined}>
            {(each) => (
                <Banner variant={failure() === undefined ? "default" : "destructive"}>
                    <BannerTitle>{locale().render(BACKUP_PHASES[each()].title)}</BannerTitle>
                    <BannerDescription>
                        {failure() ?? locale().render(RESTORE_CLOSED)}
                    </BannerDescription>
                    <BannerAction>
                        <Show when={each() === "copyFailed"}>
                            <ActionButton
                                action={backup.action("create")}
                                variant="ghost"
                                size="sm"
                            >
                                {locale().render(t.context("action")`Try again`)}
                            </ActionButton>
                        </Show>
                        <Show when={each() === "partial" ? copyOf(rows(), shown()) : undefined}>
                            {(copy) => <BackupUndoButton row={copy()} />}
                        </Show>
                    </BannerAction>
                </Banner>
            )}
        </Show>
    );
}

/** Render when the last backup was made and the next one is, above further rows. */
export function BackupProperties(properties: {
    /** The title, absent on a page of backups. */
    readonly title?: string | undefined;
    /** The further rows, such as the schedule. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the last finished backup, and the schedule of the next
    const locale = useLocale();
    const rows = useBackups();
    const last = () => rows().find((row) => MADE.has(row.reason) && row.copiedAt !== null);
    const now = useNow({ minutes: 1 });
    const write = useDayTime();
    const [schedule] = useSetting(backupSchedule);
    const next = () => {
        // read how long a change waits
        const interval = BackupSchedule.interval(schedule());
        if (interval === undefined) {
            return undefined;
        }

        // write the next change once the interval is over
        const scheduled = rows().find((row) => row.reason === "schedule" && row.copiedAt !== null);
        const time = (scheduled?.createdAt ?? 0) + interval;
        const today = now() ?? 0;
        if (time <= today) {
            return locale().render(t.context("label")`After the next change`);
        }

        return locale().render(t.context("label")`After a change, from ${argument("time")}`, {
            time: write(time),
        });
    };

    return (
        <ObjectProperties>
            <Show when={properties.title}>
                {(title) => <ObjectPropertiesTitle>{title()}</ObjectPropertiesTitle>}
            </Show>
            <ObjectPropertiesValues>
                <ObjectPropertyRow>
                    <ObjectPropertyLabel>
                        {locale().render(t.context("label")`Last`)}
                    </ObjectPropertyLabel>
                    <Show
                        when={last()}
                        fallback={<span>{locale().render(t.context("label")`No backup yet`)}</span>}
                    >
                        {(row) => <RelativeTime value={row().createdAt} />}
                    </Show>
                </ObjectPropertyRow>
                <Show when={next()}>
                    {(text) => (
                        <ObjectPropertyRow>
                            <ObjectPropertyLabel>
                                {locale().render(t.context("label")`Next`)}
                            </ObjectPropertyLabel>
                            <span>{text()}</span>
                        </ObjectPropertyRow>
                    )}
                </Show>
                {properties.children}
            </ObjectPropertiesValues>
        </ObjectProperties>
    );
}

/** Render how often the space is backed up by itself, in a word. */
export function BackupScheduleTitle(): JSX.Element {
    const locale = useLocale();
    const [schedule] = useSetting(backupSchedule);

    return <>{locale().render(BackupSchedule.title(schedule()))}</>;
}
