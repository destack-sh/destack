import {
    type BackupChange,
    installation,
    type ObjectDifference,
} from "@destack/installation/object";
import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";
import { text } from "@destack/theme/text";
import { color, space, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Match,
    Show,
    Switch,
    useClient,
    useLocale,
    useQuery,
} from "@destack/view";
import { ObjectTitle } from "../avatar/index.ts";
import { Button } from "../button/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Item, ItemButton, ItemContent, ItemMedia, ItemTitle } from "../item/index.ts";
import { BackupObject, MORE } from "./object.tsx";

/** The start of the identifier of each type's section. */
const SECTION = "backup-";

/** The most objects of a type before the button that shows the others. */
const SHOWN_OBJECTS = 5;

/** The sign, the words and the color of each change. */
const MARKS = {
    added: { sign: "+", words: t`${argument("count")} added`, ink: swatch.successText },
    changed: { sign: "~", words: t`${argument("count")} changed`, ink: swatch.warningText },
    deleted: { sign: "−", words: t`${argument("count")} removed`, ink: swatch.destructiveText },
} as const;

/** The styles of what a restore changes. */
const styles = style.create({
    // set the changes on one line where the rows of a list are
    group: { display: "grid", containerName: "object-list", containerType: "inline-size" },
    heading: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        margin: 0,
        paddingBlock: space[1],
        fontWeight: weight.medium,
    },
    end: { marginInlineStart: "auto" },
    packages: { display: "flex", flexWrap: "wrap", gap: space[2] },
    package: { inlineSize: "auto", paddingInlineStart: space[2] },
    sign: { display: "inline-grid", placeItems: "center", inlineSize: "1.25em" },
    more: { justifySelf: "start", marginInlineStart: space[4], color: color.mutedForeground },
    change: { display: "inline-flex", gap: space[2], fontVariantNumeric: "tabular-nums" },
    ink: (ink: string) => ({ color: ink }),
});

/** Render what a restore changes: each type with its counts, and its objects changed last. */
export function BackupChanges(properties: {
    /** The changes. */
    readonly changes: readonly BackupChange[];
}): JSX.Element {
    return (
        <For each={properties.changes.filter(({ isOther }) => !isOther)}>
            {(change) => <BackupChangeGroup change={change} />}
        </For>
    );
}

/** Render the apps that a restore changes, where several do, each a button to its section. */
export function BackupPackages(properties: {
    /** The changes. */
    readonly changes: readonly BackupChange[];
}): JSX.Element {
    // add up the changes of each app that the space has, in the order of the sections
    const client = useClient({ installation });
    const installations = useQuery(() => client.installation.findMany());
    const listed = createMemo(() => {
        const packages = new Set(properties.changes.flatMap(({ type }) => type?.packageId ?? []));

        return [...packages].flatMap((id) => {
            // count its changes of each kind
            const row = installations().find(({ packageId }) => packageId === id);
            const own = properties.changes.filter((each) => each.type?.packageId === id);
            const type = own[0]?.type;
            const sum = (kind: ObjectDifference["kind"]) =>
                own.reduce((total, { count }) => total + count[kind], 0);
            const count = {
                added: sum("added"),
                changed: sum("changed"),
                deleted: sum("deleted"),
            };

            return row === undefined || type === undefined
                ? []
                : [
                      {
                          reference: installation.reference(row.scope, row.id),
                          icon:
                              row.icon !== null && "icon" in row.icon
                                  ? row.icon.icon
                                  : ("layout-grid" as const),
                          color: row.color ?? undefined,
                          section: SECTION + ObjectTypeReference.key(type),
                          count,
                      },
                  ];
        });
    });

    return (
        <Show when={listed().length > 1}>
            <div data-slot="backup-packages" {...style.attrs(styles.packages)}>
                <For each={listed()}>
                    {(each) => (
                        <Item size="xs" variant="outline" xstyle={styles.package}>
                            <ItemMedia
                                variant="icon"
                                {...(each.color === undefined ? {} : { color: each.color })}
                            >
                                <Emblem icon={each.icon} />
                            </ItemMedia>
                            <ItemContent>
                                <ItemButton onClick={() => scrollTo(each.section)}>
                                    <ItemTitle>
                                        <ObjectTitle reference={each.reference} />
                                    </ItemTitle>
                                </ItemButton>
                            </ItemContent>
                            <BackupMarks count={each.count} />
                        </Item>
                    )}
                </For>
            </div>
        </Show>
    );
}

/** Render what a restore changes in one type. */
function BackupChangeGroup(properties: {
    /** The change. */
    readonly change: BackupChange;
}): JSX.Element {
    // show the first objects until a person opens the others
    const locale = useLocale();
    const [isOpen, setOpen] = createSignal(false);
    const objects = () => properties.change.objects;
    const shown = () => (isOpen() ? objects() : objects().slice(0, SHOWN_OBJECTS));
    const section = () => {
        const { type } = properties.change;

        return type && SECTION + ObjectTypeReference.key(type);
    };
    const total = () => {
        const { added, changed, deleted } = properties.change.count;

        return added + changed + deleted;
    };
    const more = () =>
        locale().render(MORE, {
            count: total() - shown().length,
        });

    return (
        <section id={section()} data-slot="backup-change" {...style.attrs(text.sm, styles.group)}>
            <h2 {...style.attrs(text.sm, styles.heading)}>
                {locale().capitalize(locale().render(properties.change.title))}
                <span {...style.attrs(styles.end)}>
                    <BackupMarks count={properties.change.count} />
                </span>
            </h2>
            <For each={shown()}>
                {(object) => (
                    <BackupObject object={object} type={properties.change.type}>
                        <BackupSign kind={object.kind} />
                    </BackupObject>
                )}
            </For>

            {/* Others, opened in place, and those past the most that a comparison lists */}
            <Show when={objects().length > 0 && total() > shown().length}>
                <Switch>
                    <Match when={shown().length < objects().length}>
                        <Button
                            size="sm"
                            variant="ghost"
                            xstyle={styles.more}
                            onClick={() => setOpen(true)}
                        >
                            {more()}
                        </Button>
                    </Match>
                    <Match when={isOpen()}>
                        <span {...style.attrs(styles.more)}>{more()}</span>
                    </Match>
                </Switch>
            </Show>
        </section>
    );
}

/** Scroll a section of the page to the top. */
function scrollTo(id: string): void {
    document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** Render the sign of a change in its color. */
export function BackupSign(properties: {
    /** What happens. */
    readonly kind: ObjectDifference["kind"];
}): JSX.Element {
    const locale = useLocale();
    const mark = () => MARKS[properties.kind];

    return (
        <span
            role="img"
            aria-label={locale().render(mark().words, { count: 1 })}
            {...style.attrs(styles.sign, styles.ink(mark().ink))}
        >
            {mark().sign}
        </span>
    );
}

/** Render how much is added, changed and removed, such as "+3 ~12 −1". */
function BackupMarks(properties: {
    /** The counts. */
    readonly count: BackupChange["count"];
}): JSX.Element {
    // read the changes, and write them in words for a screen reader
    const locale = useLocale();
    const shown = () =>
        (["added", "changed", "deleted"] as const).filter((each) => properties.count[each] > 0);
    const words = () =>
        locale().list(
            shown().map((each) =>
                locale().render(MARKS[each].words, { count: properties.count[each] }),
            ),
        );

    return (
        <span role="img" aria-label={words()} {...style.attrs(styles.change)}>
            <For each={shown()}>
                {(each) => (
                    <span {...style.attrs(styles.ink(MARKS[each].ink))}>
                        {MARKS[each].sign}
                        {locale().number(properties.count[each])}
                    </span>
                )}
            </For>
        </span>
    );
}
