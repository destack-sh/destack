import {
    Backup,
    backup,
    BACKUP_PHASES,
    BACKUP_REASONS,
    READY_CONDITION,
} from "@destack/installation/object";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { swatch } from "@destack/theme/tokens.stylex";
import {
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    omit,
    Show,
    useClient,
    useLocale,
} from "@destack/view";
import { Icon } from "../icon/index.ts";
import { ObjectLayoutContent, ObjectLayoutDisplay } from "../object-layout/index.ts";
import {
    ObjectListItem,
    ObjectListItemContent,
    ObjectListItemControl,
    ObjectListItemIcon,
    ObjectListItemLast,
    type ObjectListItemProperties,
    ObjectListItemSubtitle,
    ObjectListItemTitle,
    ObjectListItemValue,
} from "../object-list/index.ts";
import type { BackupItem } from "./backups.ts";
import { type InstallationItem, useInstallations } from "../installation/index.ts";
import { BackupContents } from "./contents.tsx";

/** The titles of backups without one of their own, by reason. */
const TITLES = {
    ...BACKUP_REASONS,
    person: { title: t.context("title")`Backup` },
    schedule: { title: t.context("title")`Automatic backup` },
} as const;

/** Why a backup failed on a full disk. */
const FULL = t.context("label")`the disk is full`;

/** The width of a list whose rows stack their values below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** The styles of a backup's row. */
const styles = style.create({
    // share the first line with the time, and the second with the size
    title: {
        order: { default: null, [STACKED]: -2 },
        flexGrow: { default: 0, [STACKED]: 1 },
        flexBasis: { default: "auto", [STACKED]: "60%" },
    },
    time: { order: { default: null, [STACKED]: -1 } },
    contents: { flexBasis: { default: 0, [STACKED]: "60%" } },
    failed: { color: swatch.destructiveTintText },
});

/** Render the backups of the space by day, each with what it has and its size. */
export function BackupList(): JSX.Element {
    // read the backups, and the apps whose objects they count
    const client = useClient({ backup });
    const query = new LayoutQuery(client.backup, {
        catalog: new LayoutCatalog(backup),
        within: {},
    });
    const installations = useInstallations();

    return (
        <ObjectLayoutContent query={query}>
            <ObjectLayoutDisplay
                query={query}
                row={(item) => <BackupListItem {...item} installations={installations()} />}
            />
        </ObjectLayoutContent>
    );
}

/** Render a backup in the list: what it is, what it has or how far it is, its size and time. */
function BackupListItem(
    properties: ObjectListItemProperties<BackupItem> & {
        /** The installations of the space by package. */
        readonly installations: ReadonlyMap<string, InstallationItem>;
    },
): JSX.Element {
    const isFailed = () => Backup.isFailed(properties.item);
    const value = (name: string) => ({
        object: backup,
        row: properties.item,
        name,
        properties: {},
    });

    return (
        <ObjectListItem {...omit(properties, "installations")}>
            <ObjectListItemControl>
                <ObjectListItemIcon>
                    <Icon icon="database-backup" />
                </ObjectListItemIcon>
            </ObjectListItemControl>
            <ObjectListItemContent>
                <ObjectListItemTitle xstyle={[styles.title, isFailed() && styles.failed]}>
                    <BackupTitle row={properties.item} />
                </ObjectListItemTitle>
                <ObjectListItemSubtitle xstyle={styles.contents}>
                    <BackupState row={properties.item}>
                        <BackupContents
                            row={properties.item}
                            installations={properties.installations}
                        />
                    </BackupState>
                </ObjectListItemSubtitle>
                <ObjectListItemValue {...value("size")} />
                <ObjectListItemLast {...value("createdAt")} xstyle={styles.time} />
            </ObjectListItemContent>
        </ObjectListItem>
    );
}

/** Render how far a backup is, or what it has once it is copied. */
export function BackupState(properties: {
    /** The backup. */
    readonly row: BackupItem;
    /** What it has. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const state = () => {
        // leave a copied one to what it has
        const phase = Backup.phase(properties.row);
        const reason = properties.row.conditions[READY_CONDITION]?.reason;
        if (phase === "copied") {
            return undefined;
        }

        return phase === "copyFailed" && reason === "DISK_EXHAUSTED"
            ? FULL
            : BACKUP_PHASES[phase].title;
    };

    return (
        <Show when={state()} fallback={properties.children}>
            {(shown) => <>{locale().capitalize(locale().render(shown()))}</>}
        </Show>
    );
}

/** Render a backup's own title, else what it is. */
export function BackupTitle(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "title" | "reason">;
}): JSX.Element {
    const locale = useLocale();

    return <>{properties.row.title ?? locale().render(TITLES[properties.row.reason].title)}</>;
}
