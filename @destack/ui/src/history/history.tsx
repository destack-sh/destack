import type { LogPosition } from "@destack/db";
import { t } from "@destack/locale";
import { checkpoint, type ObjectType, Place, revision } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, stroke, weight, width } from "@destack/theme/tokens.stylex";
import type { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    Boundary,
    createContext,
    createMemo,
    createSignal,
    For,
    handle,
    type JSX,
    Loading,
    omit,
    place,
    Show,
    useActions,
    useClient,
    useContext,
    useLocale,
    useQuery,
} from "@destack/view";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { BoundaryFailure } from "../boundary/index.ts";
import { EntryScrollContext } from "../scroll-area/anchor.ts";
import { Loader } from "../loader/index.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Button } from "../button/index.ts";
import { Dialog, DialogContent, DialogTitle } from "../dialog/index.ts";
import {
    ListBox,
    ListBoxGroup,
    ListBoxGroupLabel,
    ListBoxItem,
    ListBoxItemDescription,
} from "../list-box/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { surface } from "@destack/theme/surface";

/** The styles of a history and its parts. */
const styles = style.create({
    history: {
        display: "contents",
    },
    // set the preview beside the sidebar, each as tall as the dialog
    content: {
        display: { default: "none", ":is([open])": "grid" },
        gridTemplateColumns: `minmax(0, 1fr) ${width.sidebar}`,
        gridTemplateRows: "minmax(0, 1fr)",
        gap: 0,
        width: `min(100% - 2 * ${space[8]}, ${width.page} + ${width.sidebar} + 2 * ${space[9]})`,
        height: `calc(100dvh - 2 * ${space[8]})`,
        maxHeight: "none",
        marginBlock: "auto",
        padding: 0,
        overflow: "hidden",
    },
    preview: {
        overflowY: "auto",
        overscrollBehavior: "contain",
        paddingBlock: space[8],
        paddingInline: space[9],
    },
    sidebar: {
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    title: {
        paddingBlock: space[4],
        paddingInlineStart: space[4],
        paddingInlineEnd: space[8],
    },
    list: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        overscrollBehavior: "contain",
        paddingInline: space[2],
    },
    item: {
        flexDirection: "column",
        alignItems: "stretch",
        gap: space[1],
    },
    when: {
        fontWeight: weight.medium,
    },
    author: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    footer: {
        display: "flex",
        justifyContent: "flex-end",
        gap: space[2],
        padding: space[4],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
});

/** A point in an object's history a person can read and restore. */
export interface HistoryVersion {
    /** The key the list selects it by. */
    readonly key: string;
    /** The log position it reads at, undefined for the object as it stands. */
    readonly at: LogPosition | undefined;
    /** When it was reached, in milliseconds since the epoch. */
    readonly time: number;
    /** Who made it, none for a named point. */
    readonly author: ObjectReference | undefined;
    /** Its name, where a checkpoint names it. */
    readonly title: string | undefined;
}

/** The verbs of versions. */
export const HistoryVersion = {
    /** The key of the object as it stands. */
    CURRENT: "current",

    /** Build the version of the object as it stands. */
    current(time: number, author: ObjectReference | undefined): HistoryVersion {
        return { key: HistoryVersion.CURRENT, at: undefined, time, author, title: undefined };
    },

    /** List the versions newest first: each session's end, and each named checkpoint. */
    list(
        revisions: readonly {
            readonly id: string;
            readonly endedAt: number;
            readonly from: LogPosition;
            readonly caller: ObjectReference;
        }[],
        checkpoints: readonly {
            readonly id: string;
            readonly createdAt: number;
            readonly position: LogPosition;
            readonly title: string;
        }[],
    ): HistoryVersion[] {
        // end each session where the next one starts, the latest at the object as it stands
        const ended = revisions.flatMap((row, index) => {
            const next = revisions[index + 1];

            return next === undefined
                ? []
                : [
                      {
                          key: row.id,
                          at: next.from,
                          time: row.endedAt,
                          author: row.caller,
                          title: undefined,
                      },
                  ];
        });
        const latest = revisions.at(-1);
        const current = HistoryVersion.current(latest?.endedAt ?? 0, latest?.caller);

        // add each named point
        const named = checkpoints.map((row) => ({
            key: row.id,
            at: row.position,
            time: row.createdAt,
            author: undefined,
            title: row.title,
        }));

        return [current, ...[...ended, ...named].toSorted((one, other) => other.time - one.time)];
    },
};

/** The state of an object's history: whether it shows, and the version selected. */
export class HistoryState {
    /** The object's type, which records its history. */
    readonly object: ObjectType;
    /** The object. */
    readonly reference: Accessor<ObjectReference>;
    /** Whether the history shows. */
    readonly isOpen: Accessor<boolean>;
    /** The selected version. */
    readonly version: Accessor<HistoryVersion>;
    /** Show or hide the history. */
    readonly #setOpen: (isOpen: boolean) => void;
    /** Select a version. */
    readonly #setVersion: (version: HistoryVersion) => void;

    /** Start closed, at the object as it stands. */
    constructor(object: ObjectType, reference: Accessor<ObjectReference>) {
        // start closed, at the object as it stands
        this.object = object;
        this.reference = reference;
        const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
        const [version, setVersion] = createSignal(HistoryVersion.current(0, undefined), {
            ownedWrite: true,
        });
        this.isOpen = isOpen;
        this.version = version;
        this.#setOpen = (next) => void setOpen(next);
        this.#setVersion = (next) => void setVersion(next);
    }

    /** Show the history at the object as it stands, or hide it. */
    open(isOpen: boolean): void {
        this.#setVersion(HistoryVersion.current(0, undefined));
        this.#setOpen(isOpen);
    }

    /** Select a version. */
    select(version: HistoryVersion): void {
        this.#setVersion(version);
    }
}

/** The nearest history, null outside one. */
const HistoryContext = createContext<HistoryState | null>(null);

/** Read the nearest history, refusing a part outside one. */
function useHistory(): HistoryState {
    const history = useContext(HistoryContext);
    if (history === null) {
        throw new TypeError("history parts need a history around them");
    }

    return history;
}

/** The properties of an element of a history, the native element's attributes included. */
export type HistoryElementProperties<Target extends HTMLElement = HTMLDivElement> = Omit<
    JSX.HTMLAttributes<Target>,
    "class"
> &
    ElementProperties;

/** The properties of an object's history. */
export type HistoryProperties = HistoryElementProperties & {
    /** The object's type, which records its history. */
    readonly object: ObjectType;
    /** The object. */
    readonly reference: ObjectReference;
};

/** Render the part of a page an object's history opens from, by its action anywhere inside. */
export function History(properties: HistoryProperties): JSX.Element {
    // open on the action from anywhere inside
    const history = new HistoryState(properties.object, () => properties.reference);
    const shows = handle(properties.object.history(), { run: () => history.open(true) });

    return (
        <HistoryContext value={history}>
            {renderElement(
                "div",
                "history",
                omit(properties, "object", "reference"),
                styles.history,
                {
                    ref: shows,
                },
            )}
        </HistoryContext>
    );
}

/** Render the history's dialog, the preview beside the sidebar of versions. */
export function HistoryContent(properties: HistoryElementProperties): JSX.Element {
    // run a restore on the object, as the dialog stands over the page
    const history = useHistory();
    const current = place(() => Place.current(history.reference()));

    return (
        <Dialog open={history.isOpen()} onOpenChange={(isOpen) => history.open(isOpen)}>
            <DialogContent
                placement="custom"
                ref={current}
                xstyle={[styles.content, properties.xstyle]}
            >
                {properties.children}
            </DialogContent>
        </Dialog>
    );
}

/** The properties of a history's preview. */
export type HistoryPreviewProperties = Omit<HistoryElementProperties, "children"> & {
    /** Render the object at a version's position, absent for the object as it stands. */
    readonly children: (at: LogPosition | undefined) => JSX.Element;
};

/** Render the object as the selected version left it, anew for each version. */
export function HistoryPreview(properties: HistoryPreviewProperties): JSX.Element {
    const history = useHistory();

    return renderElement("div", "history-preview", omit(properties, "children"), styles.preview, {
        get children() {
            return (
                <Show when={history.version()} keyed>
                    {(version) => (
                        <Boundary ungranted="ask" fallback={BoundaryFailure}>
                            <Loading fallback={<Loader />}>
                                <EntryScrollContext value={false}>
                                    {properties.children(version.at)}
                                </EntryScrollContext>
                            </Loading>
                        </Boundary>
                    )}
                </Show>
            );
        },
    });
}

/** Render the column beside the preview, with the title, the versions and the restore. */
export function HistorySidebar(properties: HistoryElementProperties<HTMLElement>): JSX.Element {
    return renderElement("aside", "history-sidebar", properties, [surface.sidebar, styles.sidebar]);
}

/** Render the history's title, Version history by default. */
export function HistoryTitle(
    properties: HistoryElementProperties<HTMLHeadingElement>,
): JSX.Element {
    const history = useHistory();
    const locale = useLocale();

    return (
        <DialogTitle {...properties} xstyle={[styles.title, properties.xstyle]}>
            {properties.children ?? locale().render(history.object.history().title)}
        </DialogTitle>
    );
}

/** Render the versions newest first by day, the arrows moving through them. */
export function HistoryList(properties: HistoryElementProperties): JSX.Element {
    // follow the object's sessions and named points while the list shows
    const history = useHistory();
    const locale = useLocale();
    const client = useClient({ revision, checkpoint });
    const ofObject = () => ({ parent: { id: history.reference().id } });
    const revisions = useQuery(() =>
        client.revision.findMany({ where: ofObject(), orderBy: { startedAt: "asc" } }),
    );
    const checkpoints = useQuery(() =>
        client.checkpoint.findMany({ where: ofObject(), orderBy: { createdAt: "asc" } }),
    );
    const versions = createMemo(() => HistoryVersion.list(revisions() ?? [], checkpoints() ?? []));

    // group them by the day they were reached
    const days = createMemo(() => [
        ...Map.groupBy(versions(), ({ time }) => locale().date(time, { dateStyle: "medium" })),
    ]);
    const select = (key: string | undefined) => {
        // select the version the list chose
        const version = versions().find((each) => each.key === key);
        if (version !== undefined) {
            history.select(version);
        }
    };

    return renderElement("div", "history-list", properties, styles.list, {
        children: (
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <Loading fallback={<SkeletonText lines={4} />}>
                    <ListBox
                        aria-label={locale().render(t.context("title")`Versions`)}
                        selectionBehavior="replace"
                        selection={{ value: history.version().key, onValueChange: select }}
                    >
                        <For each={days()}>
                            {([day, each]) => (
                                <ListBoxGroup>
                                    <ListBoxGroupLabel>{day}</ListBoxGroupLabel>
                                    <For each={each}>
                                        {(version) => <HistoryItem version={version} />}
                                    </For>
                                </ListBoxGroup>
                            )}
                        </For>
                    </ListBox>
                </Loading>
            </Boundary>
        ),
    });
}

/** Render one version, its name or time over who made it. */
export function HistoryItem(properties: {
    /** The version. */
    readonly version: HistoryVersion;
}): JSX.Element {
    const locale = useLocale();
    const when = () =>
        properties.version.at === undefined
            ? locale().render(t.context("title")`Current version`)
            : (properties.version.title ??
              locale().date(properties.version.time, { timeStyle: "short" }));

    return (
        <ListBoxItem value={properties.version.key} xstyle={styles.item}>
            {/* Name or time */}
            <span {...style.attrs(styles.when)}>{when()}</span>

            {/* Author */}
            <Show when={properties.version.author}>
                {(author) => (
                    <ListBoxItemDescription>
                        <span {...style.attrs(text.sm, styles.author)}>
                            <ObjectAvatar reference={author()} size="xs" />
                            <ObjectTitle reference={author()} />
                        </span>
                    </ListBoxItemDescription>
                )}
            </Show>
        </ListBoxItem>
    );
}

/** Render the foot of the sidebar with its buttons. */
export function HistoryFooter(properties: HistoryElementProperties): JSX.Element {
    return renderElement("div", "history-footer", properties, styles.footer);
}

/** Render the button that restores the selected version and closes, disabled at the current one. */
export function HistoryRestore(): JSX.Element {
    // restore the selected version through the object's revert
    const history = useHistory();
    const actions = useActions();
    const locale = useLocale();
    const action = history.object.reverter();
    const restore = async (event: MouseEvent & { readonly currentTarget: HTMLButtonElement }) => {
        // restore, then show the object as it stands
        const at = history.version().at;
        if (at !== undefined) {
            await actions.run(action, event.currentTarget, { at });
            history.open(false);
        }
    };

    return (
        <Button
            disabled={history.version().at === undefined}
            onClick={(event) => void restore(event)}
        >
            {locale().render(action.title)}
        </Button>
    );
}
