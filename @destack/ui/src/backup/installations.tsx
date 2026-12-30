import {
    BACKUP_OMISSIONS,
    type BackupComparison,
    type BackupInstallation,
    type BackupOmission,
} from "@destack/installation/object";
import type { IconName } from "@destack/icon";
import { argument, type Localization, type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { color, size, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { Emblem } from "../emblem/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Item,
    ItemContent,
    ItemDescription,
    ItemGroup,
    ItemMedia,
    ItemTitle,
} from "../item/index.ts";
import { AccessMark } from "../permission/index.ts";
import { BackupChanges } from "./changes.tsx";
import { useBackupChanges } from "./contents.tsx";
import { BackupObject } from "./object.tsx";

/** The kinds of apps that cannot run here. */
const ABSENT_KINDS: ReadonlySet<BackupOmission["kind"]> = new Set(["installation", "release"]);

/** An app that cannot run here, and one with objects that an import lacks. */
const ABSENT = {
    none: t.context("label")`Cannot run here`,
    objects: t.context("label")`Cannot run here · ${argument("count")} not imported`,
} as const;

/** The most objects below an app, so that five apps fit on a screen. */
const SHOWN_OBJECTS = 3;

/** The styles of the apps of a file. */
const styles = style.create({
    // line the names up with the title of the page
    row: { paddingInline: 0, paddingBlock: space[2], flexWrap: "nowrap" },
    content: { minInlineSize: 0 },
    count: { flexShrink: 0, color: color.mutedForeground, fontVariantNumeric: "tabular-nums" },
    app: { paddingBlockEnd: space[3] },
    // line the objects up with the name of their app
    objects: { marginInlineStart: `calc(${size[2]} + ${space[3]})` },
    absent: { opacity: 0.55 },
    mark: {
        display: "inline-flex",
        alignItems: "center",
        gap: space[1],
        fontWeight: weight.regular,
        color: swatch.warningText,
    },
    access: { display: "flex", flexWrap: "wrap", columnGap: space[4], rowGap: space[1] },
});

/** Render the apps that a file brings, and what it changes in a space with objects. */
export function ImportContents(properties: {
    /** The changes. */
    readonly comparison: BackupComparison;
    /** What the file lacks. */
    readonly omissions: readonly BackupOmission[];
    /** Whether the space has nothing yet, so that nothing of it changes. */
    readonly isNew: boolean;
}): JSX.Element {
    // leave the types of new apps to their rows
    const installations = () => properties.comparison.file?.installations ?? [];
    const changes = useBackupChanges(() => properties.comparison);
    const omissions = () => [
        ...(properties.comparison.file?.omitted ?? []),
        ...properties.omissions.filter(({ kind }) => kind === "file"),
    ];
    const others = () => {
        // list the types with a row
        const types = installations().flatMap((each) => each.types);
        const listed = new Set(types.map((type) => ObjectTypeReference.key(type)));

        return changes().filter(
            ({ type }) => type === undefined || !listed.has(ObjectTypeReference.key(type)),
        );
    };

    return (
        <>
            <BackupInstallations
                installations={installations()}
                omissions={omissions()}
                changes={properties.comparison.changes}
            />
            <Show when={!properties.isNew}>
                <BackupChanges changes={others()} />
            </Show>
        </>
    );
}

/** Render the apps that a file brings as rows, those with an unverified publisher first. */
function BackupInstallations(properties: {
    /** The apps. */
    readonly installations: readonly BackupInstallation[];
    /** What the import lacks. */
    readonly omissions: readonly BackupOmission[];
    /** The objects that come with them, by type. */
    readonly changes: BackupComparison["changes"];
}): JSX.Element {
    // list the unverified apps first
    const locale = useLocale();
    const listed = () =>
        properties.installations.toSorted(
            (one, other) => Number(isUnverified(other)) - Number(isUnverified(one)),
        );

    // count the objects of an app by type, and list the latest
    const changesOf = ({ types }: BackupInstallation) =>
        types.flatMap((type) => {
            const change = properties.changes.find(
                (each) => ObjectTypeReference.key(each) === ObjectTypeReference.key(type),
            );

            return change === undefined || change.added === 0 ? [] : [{ type, change }];
        });
    const countOf = (each: BackupInstallation) =>
        changesOf(each)
            .map(({ type, change: { added: count } }) => {
                const title = locale().render({ ...type.title, values: { count } });

                return `${locale().number(count)} ${title}`;
            })
            .join(", ");
    const latestOf = (each: BackupInstallation) =>
        changesOf(each)
            .flatMap(({ type, change }) => change.objects.map((object) => ({ type, object })))
            .slice(0, SHOWN_OBJECTS);

    return (
        <ItemGroup data-slot="backup-installations">
            {/* Apps that come along */}
            <For each={listed()}>
                {(each) => (
                    <section {...style.attrs(styles.app)}>
                        <Item size="sm" xstyle={styles.row}>
                            <ItemMedia variant="icon" color={each.color}>
                                <Emblem icon={each.icon ?? "layout-grid"} />
                            </ItemMedia>
                            <ItemContent xstyle={styles.content}>
                                <ItemTitle>
                                    {titleOf(each, locale())}
                                    <Show when={isUnverified(each)}>
                                        <span {...style.attrs(styles.mark)}>
                                            <Icon icon="shield-alert" />
                                            {locale().render(t.context("label")`Not verified`)}
                                        </span>
                                    </Show>
                                </ItemTitle>
                                <Show when={isUnverified(each) && each.access.length > 0}>
                                    <ItemDescription xstyle={styles.access}>
                                        {locale().render(t.context("title")`Access`)}
                                        <For each={each.access}>
                                            {(access) => <AccessMark access={access} />}
                                        </For>
                                    </ItemDescription>
                                </Show>
                            </ItemContent>
                            <span {...style.attrs(styles.count)}>{countOf(each)}</span>
                        </Item>
                        <div {...style.attrs(styles.objects)}>
                            <For each={latestOf(each)}>
                                {({ type, object }) => <BackupObject object={object} type={type} />}
                            </For>
                        </div>
                    </section>
                )}
            </For>

            {/* Apps that cannot run here */}
            <BackupOmissions omissions={properties.omissions} />
        </ItemGroup>
    );
}

/** Render the apps that cannot run here, and the number of missing files. */
export function BackupOmissions(properties: {
    /** What the import lacks. */
    readonly omissions: readonly BackupOmission[];
}): JSX.Element {
    // find the apps, and count the files of every table
    const locale = useLocale();
    const absent = () => properties.omissions.filter(({ kind }) => ABSENT_KINDS.has(kind));
    const files = () =>
        properties.omissions
            .filter(({ kind }) => kind === "file")
            .reduce((sum, { count }) => sum + count, 0);

    return (
        <>
            {/* Apps */}
            <For each={absent()}>
                {(each) => (
                    <OmissionItem
                        icon="layout-grid"
                        title={each.title}
                        reason={locale().render(reasonOf(each))}
                    />
                )}
            </For>

            {/* Files */}
            <Show when={files() > 0}>
                <OmissionItem
                    icon="file"
                    title={locale().render(BACKUP_OMISSIONS.file.amount, { count: files() })}
                    reason={locale().render(BACKUP_OMISSIONS.file.reason)}
                />
            </Show>
        </>
    );
}

/** Render something that an import lacks, with the reason at the end. */
function OmissionItem(properties: {
    /** The icon. */
    readonly icon: IconName;
    /** The title. */
    readonly title: string;
    /** Why it is missing. */
    readonly reason: string;
}): JSX.Element {
    return (
        <Item size="sm" data-slot="backup-omission" xstyle={[styles.row, styles.absent]}>
            <ItemMedia variant="icon">
                <Icon icon={properties.icon} />
            </ItemMedia>
            <ItemContent xstyle={styles.content}>
                <ItemTitle>{properties.title}</ItemTitle>
            </ItemContent>
            <span {...style.attrs(styles.count)}>{properties.reason}</span>
        </Item>
    );
}

/** Write that an app cannot run here, with the number of its objects. */
function reasonOf({ count }: BackupOmission): Message {
    return { ...(count > 0 ? ABSENT.objects : ABSENT.none), values: { count } };
}

/** Report whether the publisher of an app is not verified. */
function isUnverified({ trust }: BackupInstallation): boolean {
    return trust === "untrusted";
}

/** Write the title of an app of a file. */
function titleOf({ title }: BackupInstallation, locale: Localization): string {
    return typeof title === "string" ? title : locale.render(title);
}
