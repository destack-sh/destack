import { HOME_INSTALLATION } from "@destack/account/object";
import {
    Backup,
    type BackupChange,
    BackupComparison,
    installation,
} from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, space, weight } from "@destack/theme/tokens.stylex";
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
const SHOWN_TYPES = 2;

/** What a backup counts. */
const OBJECTS = t.context(
    "label",
)`${plural(argument("count"), { one: "object", other: "objects" })}`;

/** The styles of what a backup has. */
const styles = style.create({
    unchanged: { display: "grid", gap: space[3], color: color.mutedForeground },
    heading: { margin: 0, fontWeight: weight.medium },
    title: { display: "flex", alignItems: "center", gap: space[2] },
    // wrap each type that does not fit whole onto a line that is cut off
    contents: { display: "flex", flexWrap: "wrap", height: "1lh", overflow: "hidden" },
    content: {
        maxWidth: "100%",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "pre",
    },
    number: { marginInlineStart: "auto", fontVariantNumeric: "tabular-nums" },
});

/** The objects of one type in a list by type. */
interface TypeEntry<Count> {
    /** The type. */
    readonly type: ObjectType;
    /** Its counts. */
    readonly count: Count;
}

/** Match counts to the object types that the space has, whose apps are not removed. */
function useTypeEntries<Count extends ObjectTypeReference>(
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

/** Read the packages of the apps in the space, without Home, whose objects are open tabs. */
export function useInstalledPackages(): Accessor<ReadonlySet<string>> {
    const client = useClient({ installation });
    const installations = useQuery(() =>
        client.installation.findMany({ where: { name: { ne: HOME_INSTALLATION } } }),
    );

    return createMemo(() => new Set(installations().map(({ packageId }) => packageId)));
}

/** The properties of what a backup has. */
export interface BackupContentsProperties {
    /** The backup. */
    readonly row: Pick<Backup, "contents">;
    /** The packages of the apps in the space. */
    readonly packages: ReadonlySet<string>;
}

/** Render the most common types of a backup and how many others, as in "124 notes, 12 pages +1". */
export function BackupContents(properties: BackupContentsProperties): JSX.Element {
    // list the types of apps, the most common first
    const locale = useLocale();
    const found = useTypeEntries(() => Backup.counts(properties.row));
    const entries = createMemo(() =>
        found()
            .filter(({ count }) => properties.packages.has(count.packageId))
            .toSorted((one, other) => other.count.count - one.count.count),
    );

    return (
        <span {...style.attrs(styles.contents)}>
            <For each={entries().slice(0, SHOWN_TYPES)}>
                {({ type, count: { count } }, index) => (
                    <span {...style.attrs(styles.content)}>
                        {index() > 0 && ", "}
                        {locale().count(count)} {locale().render(type.source.title, { count })}
                    </span>
                )}
            </For>
            <Show when={entries().length > SHOWN_TYPES}>
                <span {...style.attrs(styles.content)}>
                    {" "}
                    +{locale().number(entries().length - SHOWN_TYPES)}
                </span>
            </Show>
        </span>
    );
}

/** Render how many objects of apps a backup has. */
export function BackupCount(properties: BackupContentsProperties): JSX.Element {
    const locale = useLocale();
    const count = () =>
        Backup.counts(properties.row)
            .filter(({ packageId }) => properties.packages.has(packageId))
            .reduce((total, each) => total + each.count, 0);

    return (
        <>
            {locale().count(count())} {locale().render(OBJECTS, { count: count() })}
        </>
    );
}

/** Render the types of a backup that its restore leaves as they are, with their counts. */
export function BackupUnchanged(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "contents">;
    /** The changes of its restore, absent until compared. */
    readonly changes: readonly BackupChange[];
}): JSX.Element {
    // list the types of the apps, the most common first
    const locale = useLocale();
    const packages = useInstalledPackages();
    const found = useTypeEntries(() => Backup.counts(properties.row));
    const entries = createMemo(() => {
        const changed = new Set(
            properties.changes.flatMap(({ type }) =>
                type === undefined ? [] : [ObjectTypeReference.key(type)],
            ),
        );

        return found()
            .filter(({ count }) => packages().has(count.packageId))
            .filter(({ count }) => !changed.has(ObjectTypeReference.key(count)))
            .toSorted((one, other) => other.count.count - one.count.count);
    });

    return (
        <Show when={entries().length > 0}>
            <section data-slot="backup-unchanged" {...style.attrs(text.sm, styles.unchanged)}>
                <h2 {...style.attrs(text.sm, styles.heading)}>
                    {locale().render(t.context("label")`Unchanged`)}
                </h2>
                <For each={entries()}>
                    {({ type, count }) => (
                        <span {...style.attrs(styles.title)}>
                            <Icon icon={type.declared.icon ?? "shapes"} />
                            {locale().capitalize(locale().render(type.source.title, { count: 2 }))}
                            <span {...style.attrs(styles.number)}>
                                {locale().number(count.count)}
                            </span>
                        </span>
                    )}
                </For>
            </section>
        </Show>
    );
}

/** Read what a restore changes by kind, with the titles of the types that the space has. */
export function useBackupChanges(
    comparison: Accessor<BackupComparison | undefined>,
): Accessor<readonly BackupChange[]> {
    const entries = useTypeEntries(() => comparison()?.changes ?? []);

    return createMemo(() => {
        const compared = comparison();
        const titles = new Map(
            entries().map(({ type }) => [
                ObjectTypeReference.key(type.typeReference),
                { ...type.source.title, values: { count: 2 } },
            ]),
        );

        return compared === undefined
            ? []
            : BackupComparison.changes(compared, (type) =>
                  titles.get(ObjectTypeReference.key(type)),
              );
    });
}
