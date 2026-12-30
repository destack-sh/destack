import {
    Backup,
    BACKUP_OTHER,
    type BackupChange,
    installation,
} from "@destack/installation/object";
import { argument, BYTES, plural, t } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createMemo,
    For,
    type JSX,
    Show,
    useClient,
    useLocale,
    useObjectStoreDescription,
    useObjectTypes,
    useQuery,
    useView,
} from "@destack/view";
import { Icon } from "../icon/index.ts";

/** The most types a row shows, as many as a person compares at a glance. */
const SHOWN_TYPES = 3;

/** The styles of what a backup has. */
const styles = style.create({
    // line up the types, their counts and their changes
    table: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) auto auto",
        columnGap: space[4],
        rowGap: space[2],
        alignItems: "center",
        fontVariantNumeric: "tabular-nums",
    },
    title: { display: "flex", alignItems: "center", gap: space[2] },
    // wrap each type that does not fit whole onto a line that is cut off
    contents: { display: "flex", flexWrap: "wrap", height: "1lh", overflow: "hidden" },
    content: {
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "pre",
    },
    number: { textAlign: "end", whiteSpace: "nowrap" },
    change: { display: "inline-flex", gap: space[2] },
    quiet: { color: color.mutedForeground },
});

/** The objects of one type in a list by type. */
interface TypeEntry<Count> {
    /** The type. */
    readonly type: ObjectType;
    /** Its counts. */
    readonly count: Count;
}

/** Match counts to the object types that the space has, whose apps are not removed. */
export function useTypeEntries<Count extends ObjectTypeReference>(
    counts: Accessor<readonly Count[]>,
): Accessor<readonly TypeEntry<Count>[]> {
    // find the types that the space has
    const view = useView();
    const description = useObjectStoreDescription();
    const present = createMemo(() => {
        const listed = new Set(
            description().packages.flatMap(({ types }) =>
                types.map((type) => ObjectTypeReference.key(type)),
            ),
        );

        return counts().filter((count) => listed.has(ObjectTypeReference.key(count)));
    });

    // declare them, then match each by its key
    const types = useObjectTypes(
        () => present().map((count) => ObjectTypeReference.of(count)),
        () => view().space,
    );

    return createMemo(() => {
        const declared = new Map(
            types().map((type) => [ObjectTypeReference.key(type.typeReference), type]),
        );

        return present().flatMap((count) => {
            const type = declared.get(ObjectTypeReference.key(count));

            return type === undefined ? [] : [{ type, count }];
        });
    });
}

/** Render the most common types of a backup with their counts, such as "124 notes, 12 pages". */
export function BackupContents(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "contents">;
    /** The packages of the apps in the space. */
    readonly packages: ReadonlySet<string>;
}): JSX.Element {
    // list the types of apps, the most common first
    const locale = useLocale();
    const found = useTypeEntries(() => Backup.counts(properties.row));
    const entries = createMemo(() =>
        found()
            .filter(({ count }) => properties.packages.has(count.packageId))
            .toSorted((one, other) => other.count.count - one.count.count)
            .slice(0, SHOWN_TYPES),
    );

    return (
        <span {...style.attrs(styles.contents)}>
            <For each={entries()}>
                {({ type, count: { count } }, index) => (
                    <span {...style.attrs(styles.content)}>
                        {index() > 0 && ", "}
                        {locale().number(count)} {locale().render(type.source.title, { count })}
                    </span>
                )}
            </For>
        </span>
    );
}

/** Render each type of the apps a backup has with its count, then the rest, and what changed. */
export function BackupDetails(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "contents" | "changes">;
}): JSX.Element {
    // read the apps in the space
    const locale = useLocale();
    const client = useClient({ installation });
    const installations = useQuery(() => client.installation.findMany());
    const packages = createMemo(() => new Set(installations().map(({ packageId }) => packageId)));

    // list the types of the apps, the most common first
    const counts = () => Backup.counts(properties.row);
    const found = useTypeEntries(counts);
    const entries = createMemo(() =>
        found()
            .filter(({ count }) => packages().has(count.packageId))
            .toSorted((one, other) => other.count.count - one.count.count),
    );

    // count the other objects of the space, and those of apps that it lacks
    const other = () =>
        totalOf(found().map(({ count }) => count)) - totalOf(entries().map(({ count }) => count));
    const removed = () => totalOf(counts()) - totalOf(found().map(({ count }) => count));
    const changed = (type: ObjectTypeReference): BackupChange["count"] | undefined => {
        // find the type, whose objects in the trash count as deleted
        const difference = properties.row.changes?.find(
            (each) => ObjectTypeReference.key(each) === ObjectTypeReference.key(type),
        );

        return difference === undefined
            ? undefined
            : { ...difference, deleted: difference.trashed + difference.deleted };
    };

    return (
        <div data-slot="backup-details" {...style.attrs(text.sm, styles.table)}>
            {/* What the changes are compared with */}
            <Show when={properties.row.changes !== null}>
                <span />
                <span />
                <span {...style.attrs(styles.number, styles.quiet)}>
                    {locale().render(t.context("label")`Since the backup before`)}
                </span>
            </Show>

            {/* Types of apps */}
            <For each={entries()}>
                {({ type, count }) => (
                    <>
                        <span {...style.attrs(styles.title)}>
                            <Icon icon={type.declared.icon ?? "box"} />
                            {locale().capitalize(locale().render(type.source.title, { count: 2 }))}
                        </span>
                        <span {...style.attrs(styles.number)}>{locale().number(count.count)}</span>
                        <span {...style.attrs(styles.number, styles.quiet)}>
                            <Show when={changed(count)}>
                                {(difference) => <BackupCounts count={difference()} of="since" />}
                            </Show>
                        </span>
                    </>
                )}
            </For>

            {/* Other objects of the space */}
            <Show when={other() > 0}>
                <span {...style.attrs(styles.title, styles.quiet)}>
                    <Icon icon="settings" />
                    {locale().capitalize(locale().render(BACKUP_OTHER))}
                </span>
                <span {...style.attrs(styles.number, styles.quiet)}>
                    {locale().number(other())}
                </span>
                <span />
            </Show>

            {/* Objects of apps that the space lacks */}
            <Show when={removed() > 0}>
                <span {...style.attrs(styles.title, styles.quiet)}>
                    <Icon icon="box" />
                    {locale().render(t.context("label")`From removed apps`)}
                </span>
                <span {...style.attrs(styles.number)}>{locale().number(removed())}</span>
                <span />
            </Show>
        </div>
    );
}

/** Render the size of a backup and how long it stays, on one line. */
export function BackupSummary(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "copiedAt" | "expiresAt" | "size">;
}): JSX.Element {
    const locale = useLocale();

    return (
        <>
            <Show when={properties.row.copiedAt ?? undefined}>
                {(copiedAt) => (
                    <>
                        {locale().date(copiedAt(), { dateStyle: "medium", timeStyle: "short" })}
                        {" · "}
                    </>
                )}
            </Show>
            <Show when={properties.row.size !== null}>
                <BackupSize row={properties.row} />
                {" · "}
            </Show>
            <Show
                when={properties.row.expiresAt ?? undefined}
                fallback={locale().render(t`Stays until you delete it`)}
            >
                {(expiresAt) => (
                    <>
                        {locale().render(t`Stays until ${argument("day")}`, {
                            day: locale().date(expiresAt(), { dateStyle: "medium" }),
                        })}
                    </>
                )}
            </Show>
            {" · "}
            {locale().render(t`A downloaded file is not encrypted`)}
        </>
    );
}

/** What changed since the backup before, in words. */
const SINCE = {
    added: t`${argument("count")} new`,
    changed: t`${argument("count")} changed`,
    deleted: t`${argument("count")} deleted`,
} as const;

/** What a restore does, in words. */
const RESTORED = {
    added: t`${plural(argument("count"), { one: "# comes back", other: "# come back" })}`,
    changed: t`${plural(argument("count"), { one: "# changes", other: "# change" })}`,
    deleted: t`${plural(argument("count"), { one: "# is removed", other: "# are removed" })}`,
} as const;

/** What an import does, in words. */
const IMPORTED = { ...SINCE, deleted: t`${argument("count")} removed` } as const;

/** The words of the counts by what they count. */
const COUNT_WORDS = { since: SINCE, restore: RESTORED, import: IMPORTED } as const;

/** Render how much is added, changed and deleted, such as "3 come back, 12 change". */
export function BackupCounts(properties: {
    /** The counts. */
    readonly count: BackupChange["count"];
    /** What they count. */
    readonly of: keyof typeof COUNT_WORDS;
}): JSX.Element {
    // write each count but zero
    const locale = useLocale();
    const words = () =>
        (["added", "changed", "deleted"] as const).flatMap((each) => {
            const count = properties.count[each];

            return count > 0 ? [locale().render(COUNT_WORDS[properties.of][each], { count })] : [];
        });

    return <>{words().join(", ")}</>;
}

/** Render the size of a backup, nothing until it is copied. */
export function BackupSize(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "size">;
}): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.row.size ?? undefined}>
            {(size) => <>{locale().number(size(), BYTES)}</>}
        </Show>
    );
}

/** Add the objects of every type. */
function totalOf(counts: readonly { readonly count: number }[]): number {
    return counts.reduce((sum, { count }) => sum + count, 0);
}
