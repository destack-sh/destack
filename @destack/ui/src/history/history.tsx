import type { LogPosition } from "@destack/db";
import type { ViewErroredProperties } from "@destack/view/declare";
import { AsyncShow, BoundaryFailure } from "../boundary/index.ts";
import { type Localization, t } from "@destack/locale";
import {
    checkpoint,
    type Field,
    type FindResult,
    ObjectAppearance,
    ObjectRow,
    type ObjectType,
    Period,
    Place,
    Revision,
    revision,
} from "@destack/object";
import { canonicalize, JsonValue, TimeZone } from "@destack/schema";
import * as style from "@destack/style";
import * as typography from "@destack/theme/text";
import {
    color,
    icon,
    size,
    space,
    stroke,
    text,
    weight,
    width,
} from "@destack/theme/tokens.stylex";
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
    LayoutCatalog,
    Loading,
    omit,
    onSettled,
    place,
    Show,
    untrack,
    useActionContext,
    useActions,
    useClient,
    useEnvironment,
    useContext,
    useLocale,
    useOutlet,
    usePageWindow,
    useQuery,
} from "@destack/view";
import type { ActivitySessionRow } from "../activity/index.ts";
import { ObjectAvatar, ObjectTitle } from "../avatar/index.ts";
import { EntryScrollContext } from "../scroll-area/anchor.ts";
import {
    ObjectFieldLabel,
    ObjectPropertiesValues,
    ObjectPropertyLabel,
    ObjectPropertyItem,
} from "../object-properties/index.ts";
import { ObjectFieldValue } from "../value-field/value.tsx";
import { Emblem } from "../emblem/index.ts";
import { Icon } from "../icon/index.ts";
import { Loader } from "../loader/index.ts";
import { touch, touchLines } from "../position/index.ts";
import { inset } from "../position/inset.stylex.ts";
import { bleed } from "../page/bleed.stylex.ts";
import { blockMargin } from "../page/margin.ts";
import { bar, pane, safeArea } from "../shell/bands.stylex.ts";
import { SkeletonText } from "../skeleton/index.ts";
import { Banner, BannerAction, BannerDescription, BannerTitle } from "../banner/index.ts";
import { Button } from "../button/index.ts";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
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
import { RevisionChange } from "../revision/index.ts";

/** The styles of a history and its parts. */
const styles = style.create({
    history: {
        display: "contents",
    },
    // set the preview beside the sidebar, each as tall as the dialog
    content: {
        display: { default: "none", ":is([open])": "grid" },
        gridTemplateColumns: `minmax(0, 1fr) ${width.sidebar}`,
        gridTemplateRows: "auto minmax(0, 1fr)",
        gap: 0,
        width: `min(100% - 2 * ${space[8]}, ${width.page} + ${width.sidebar} + 2 * ${space[9]})`,
        height: `calc(100dvh - 2 * ${space[8]})`,
        maxHeight: "none",
        marginBlock: "auto",
        padding: 0,
        overflow: "hidden",
        containerType: "inline-size",
    },
    // stand beside the close button
    maximize: {
        position: "absolute",
        top: `calc(${space.surfaceInset} + ${text.lgFontSize} * ${text.lgLineHeight} / 2 - ${size[2]} / 2)`,
        insetInlineEnd: `calc(${inset.size} - (${size[2]} - ${icon.base}) / 2 - ${icon.base} / 4 + ${size[2]})`,
    },
    // show the preview or the versions
    compact: {
        gridTemplateColumns: "minmax(0, 1fr)",
    },
    // fill the window
    full: {
        width: "100%",
        maxWidth: "100%",
        height: "100dvh",
        marginInline: 0,
        borderWidth: 0,
        borderRadius: 0,
    },
    // add a row for the bar
    barred: {
        gridTemplateRows: "auto auto minmax(0, 1fr)",
    },
    // start below the status bar
    bar: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlockStart: `calc(${safeArea.top} + ${space[2]})`,
        paddingBlockEnd: space[2],
        paddingInline: space[2],
    },
    name: {
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        fontWeight: weight.medium,
    },
    // align the title with the versions
    heading: {
        paddingInlineStart: space[2],
    },
    // stand above the preview
    banner: {
        gridColumn: "1",
        gridRow: "-3 / -2",
        flexWrap: "nowrap",
    },
    bannerTitle: {
        flexShrink: 0,
    },
    hidden: {
        display: "none",
    },
    preview: {
        gridColumn: "1",
        gridRow: "-2 / -1",
        overflowY: "auto",
        overscrollBehavior: "contain",
        paddingBlock: bleed.block,
        paddingInline: { default: bar.inset, [pane.medium]: space[6], [pane.wide]: space[6] },
    },
    // end above the home indicator
    lifted: {
        paddingBlockEnd: `calc(${safeArea.bottom} + ${bleed.block})`,
    },
    sidebar: {
        gridColumn: "-2 / -1",
        gridRow: "1 / -1",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        borderInlineStartWidth: stroke.border,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: color.border,
    },
    // remove the border
    alone: {
        borderInlineStartWidth: 0,
    },
    title: {
        // stand on the line of the buttons
        paddingBlockStart: space.surfaceInset,
        paddingBlockEnd: space[4],
        paddingInlineStart: space[4],
        paddingInlineEnd: `calc(${inset.size} + 2 * ${size[2]})`,
    },
    list: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        overscrollBehavior: "contain",
        paddingInline: space[2],
    },
    item: {
        paddingBlock: space[2],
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
    /** The session of changes that reached it, none for a named point. */
    readonly change: ActivitySessionRow | undefined;
}

/** The verbs of versions. */
export const HistoryVersion = {
    /** The key of the object as it stands. */
    CURRENT: "current",

    /** Build the version of the object as it stands. */
    current(change: ActivitySessionRow | undefined): HistoryVersion {
        return {
            key: HistoryVersion.CURRENT,
            at: undefined,
            time: change?.endedAt ?? 0,
            author: change?.caller,
            title: undefined,
            change,
        };
    },

    /** Write a version's name, or its time. */
    title(version: HistoryVersion, locale: Localization): string {
        // use the version's name
        if (version.at === undefined) {
            return locale.render(t.context("title")`Current version`);
        }

        return version.title ?? locale.date(version.time, { timeStyle: "short" });
    },

    /** List the versions newest first: each session's end, and each named checkpoint. */
    list(
        revisions: readonly (ActivitySessionRow & { readonly from: LogPosition })[],
        checkpoints: readonly {
            readonly id: string;
            readonly createdAt: number;
            readonly position: LogPosition;
            readonly title: string;
        }[],
    ): HistoryVersion[] {
        // read each session before the latest where it ends
        const ends = Revision.ends(revisions);
        const ended = revisions.slice(0, -1).map((row) => ({
            key: row.id,
            at: ends.get(row.id),
            time: row.endedAt,
            author: row.caller,
            title: undefined,
            change: row,
        }));
        const current = HistoryVersion.current(revisions.at(-1));

        // add each named point
        const named = checkpoints.map((row) => ({
            key: row.id,
            at: row.position,
            time: row.createdAt,
            author: undefined,
            title: row.title,
            change: undefined,
        }));

        return [current, ...[...ended, ...named].toSorted((one, other) => other.time - one.time)];
    },
};

/** The state of an object's history dialog. */
export class HistoryState {
    /** The object's type, which records its history. */
    readonly object: ObjectType;
    /** The object. */
    readonly reference: Accessor<ObjectReference>;
    /** Whether the history shows. */
    readonly isOpen: Accessor<boolean>;
    /** The versions, newest first, absent until they are read. */
    readonly versions: Accessor<readonly HistoryVersion[] | undefined>;
    /** The version the address selects, absent until it is read and for one that is gone. */
    readonly version: Accessor<HistoryVersion | undefined>;
    /** Whether the version the address selects is gone. */
    readonly isMissing: Accessor<boolean>;
    /** Whether the log no longer reaches the version. */
    readonly isUnreachable: Accessor<boolean>;
    /** Whether the window is compact. */
    readonly isCompact: Accessor<boolean>;
    /** Whether a compact window shows the preview. */
    readonly isPreviewing: Accessor<boolean>;
    /** Whether the history covers the window. */
    readonly isFull: Accessor<boolean>;
    /** Set the key of the version that the log no longer reaches. */
    readonly #setUnreachable: (key: string | undefined) => void;
    /** Set whether the history covers the window. */
    readonly #setFull: (isFull: boolean) => void;
    /** Set whether a compact window shows the preview. */
    readonly #setPreviewing: (isPreviewing: boolean) => void;
    /** Write the key of the version in the address, none to close. */
    readonly #navigate: (version: string | undefined) => void;

    /** Follow the version in the address of the nearest outlet. */
    constructor(object: ObjectType, reference: Accessor<ObjectReference>) {
        // read and write the version in the address
        this.object = object;
        this.reference = reference;
        const [location, navigate] = useOutlet();
        const key = createMemo(() => location().query.version);
        this.isOpen = createMemo(() => key() !== undefined);
        this.#navigate = (version) => navigate({ query: { version } });

        // follow the object's sessions and named points while it shows
        const client = useClient({ revision, checkpoint });
        const read = createMemo(() => {
            if (!this.isOpen()) {
                return undefined;
            }
            const where = { parent: { id: reference().id } };

            return {
                revisions: useQuery(() =>
                    client.revision.findMany({ where, orderBy: { startedAt: "asc" } }),
                ),
                checkpoints: useQuery(() =>
                    client.checkpoint.findMany({ where, orderBy: { createdAt: "asc" } }),
                ),
            };
        });
        this.versions = createMemo(() => {
            const queries = read();
            const isRead =
                queries !== undefined &&
                queries.revisions.status() !== "pending" &&
                queries.checkpoints.status() !== "pending";

            return isRead
                ? HistoryVersion.list(queries.revisions(), queries.checkpoints())
                : undefined;
        });

        // find the version, the latest session being the object as it stands
        this.version = createMemo(() =>
            key() === HistoryVersion.CURRENT
                ? HistoryVersion.current(undefined)
                : this.versions()?.find((each) => each.key === key() || each.change?.id === key()),
        );
        this.isMissing = () => this.versions() !== undefined && this.version() === undefined;

        // leave out the restore of a version that failed to open
        const [unreachable, setUnreachable] = createSignal<string>();
        this.isUnreachable = () =>
            unreachable() !== undefined && unreachable() === this.version()?.key;
        this.#setUnreachable = (next) => void setUnreachable(next);

        // start at the preview of a version an address opens
        const pageWindow = usePageWindow();
        const [isPreviewing, setPreviewing] = createSignal(true, { ownedWrite: true });
        this.isCompact = () => pageWindow.size() === "compact";
        this.isPreviewing = () => this.isCompact() && isPreviewing();
        this.#setPreviewing = (next) => void setPreviewing(next);

        // cover a compact window, and another one as the person chooses
        const [isMaximized, setMaximized] = createSignal(false, { ownedWrite: true });
        this.isFull = () => this.isCompact() || isMaximized();
        this.#setFull = (next) => void setMaximized(next);
    }

    /** Show the history at the object as it stands, or hide it. */
    open(isOpen: boolean): void {
        this.#setPreviewing(!isOpen);
        this.#navigate(isOpen ? HistoryVersion.CURRENT : undefined);
    }

    /** Show the preview or the versions in a compact window. */
    preview(isPreviewing: boolean): void {
        this.#setPreviewing(isPreviewing);
    }

    /** Cover the window, or stand over the page. */
    maximize(isFull: boolean): void {
        this.#setFull(isFull);
    }

    /** Mark the selected version as one that the log no longer reaches. */
    refuse(): void {
        this.#setUnreachable(untrack(this.version)?.key);
    }

    /** Select a version by its key. */
    select(key: string): void {
        this.#navigate(key);
    }
}

/** The row a version left, null outside a preview. */
const HistoryRowContext = createContext<Accessor<ObjectRow> | null>(null);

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
    const locale = useLocale();
    const current = place(() => Place.current(history.reference()));

    return (
        <Dialog open={history.isOpen()} onOpenChange={(isOpen) => history.open(isOpen)}>
            <DialogContent
                placement="custom"
                showCloseButton={!history.isCompact()}
                ref={current}
                xstyle={[
                    styles.content,
                    history.isFull() && styles.full,
                    history.isCompact() && [touch, styles.compact],
                    history.isPreviewing() && styles.barred,
                    properties.xstyle,
                ]}
            >
                {properties.children}
                <Show when={!history.isCompact()}>
                    <Button
                        isIconOnly
                        variant="ghost"
                        aria-label={locale().render(
                            history.isFull()
                                ? t.context("action")`Exit full screen`
                                : t.context("action")`Full screen`,
                        )}
                        onClick={() => history.maximize(!history.isFull())}
                        xstyle={styles.maximize}
                    >
                        <Icon icon={history.isFull() ? "minimize" : "maximize"} />
                    </Button>
                </Show>
            </DialogContent>
        </Dialog>
    );
}

/** The properties of a history's preview. */
export type HistoryPreviewProperties<Type extends ObjectType> = Omit<
    HistoryElementProperties,
    "children"
> & {
    /** The object's type, the history's own. */
    readonly object: Type;
    /** Render the object's row at a version, and the version's position, absent for the latest. */
    readonly children: (
        row: Accessor<FindResult<Type, Type>>,
        at: LogPosition | undefined,
    ) => JSX.Element;
};

/** Render the object as the selected version left it, anew for each version. */
export function HistoryPreview<const Type extends ObjectType>(
    properties: HistoryPreviewProperties<Type>,
): JSX.Element {
    // read a version again only where it stands elsewhere, as the list of versions grows
    const history = useHistory();
    const [preview, setPreview] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const selected = createMemo(
        () => {
            const version = history.version();

            return version === undefined ? undefined : { key: version.key, at: version.at };
        },
        { equals: (one, other) => canonicalize(one ?? null) === canonicalize(other ?? null) },
    );

    return (
        <>
            <Show when={history.isPreviewing()}>
                <HistoryBar />
            </Show>
            <Show when={!history.isCompact() || history.isPreviewing()}>
                <HistoryBanner />
            </Show>
            {renderElement(
                "div",
                "history-preview",
                omit(properties, "object", "children"),
                () => [
                    blockMargin.pane,
                    styles.preview,
                    history.isPreviewing() && styles.lifted,
                    history.isCompact() && !history.isPreviewing() && styles.hidden,
                ],
                {
                    ref: setPreview,
                    get children() {
                        return (
                            <AsyncShow when={selected()} fallback={<Loader />}>
                                {(version) =>
                                    version === undefined ? (
                                        <HistoryMissing />
                                    ) : (
                                        <EntryScrollContext value={false}>
                                            <Boundary ungranted="ask" fallback={HistoryFailure}>
                                                <HistoryObject
                                                    object={properties.object}
                                                    at={version.at}
                                                    onShow={() => preview()?.scrollTo({ top: 0 })}
                                                >
                                                    {properties.children}
                                                </HistoryObject>
                                            </Boundary>
                                        </EntryScrollContext>
                                    )
                                }
                            </AsyncShow>
                        );
                    },
                },
            )}
        </>
    );
}

/** Render the object's row as a version left it, in any phase. */
function HistoryObject<const Type extends ObjectType>(
    properties: Pick<HistoryPreviewProperties<Type>, "object" | "children"> & {
        /** The version's position, absent for the object as it stands. */
        readonly at: LogPosition | undefined;
        /** Run once the version shows. */
        readonly onShow: () => void;
    },
): JSX.Element {
    // refuse another type than the history's
    const history = useHistory();
    const { object, at } = untrack(() => ({ object: properties.object, at: properties.at }));
    if (!object.same(history.object)) {
        throw new TypeError(
            `the history of '${history.object.name}' cannot preview '${object.name}'`,
        );
    }

    // read the object at the version's position, in any phase
    const client = useClient(
        { object },
        { scope: () => history.reference().scope, ...(at === undefined ? {} : { at }) },
    );
    const found = useQuery(() => client.object.get(history.reference()));
    onSettled(() => {
        properties.onShow();
    });

    // draw it once found
    const content = () => (
        <Show when={found()}>
            {(row) => (
                <HistoryRowContext value={() => ObjectRow.of(row())}>
                    {properties.children(row, at)}
                </HistoryRowContext>
            )}
        </Show>
    );

    // say in its place that a version is not on the device while it is offline
    return (
        <Show when={found.status() === "offline"} fallback={content()}>
            <Loading fallback={<Empty status="offline" />}>{content()}</Loading>
        </Show>
    );
}

/** Render the fields with a value in the version or today, to read only. */
export function HistoryFields(properties: HistoryElementProperties): JSX.Element {
    // read the version's row, and the object as it stands today
    const { object, reference } = useHistory();
    const version = useContext(HistoryRowContext);
    if (version === null) {
        throw new TypeError("history fields need a preview around them");
    }
    const client = useClient({ object }, { scope: () => reference().scope });
    const today = useQuery(() => client.object.get(reference()));

    // list the type's own fields, then those people added
    const catalog = new LayoutCatalog(object);
    const context = useActionContext();
    const isShown = (name: string, row: ObjectRow) =>
        !JsonValue.isEmpty(object.value(row, name)) &&
        ObjectAppearance.isShown(object, name, row, context());
    const names = createMemo(() => {
        // start with the version's own fields until today's row is there
        const current = today.status() === "complete" ? today() : undefined;

        return [...object.properties, ...Object.keys(catalog.properties())].filter(
            (name) =>
                isShown(name, version()) ||
                (current !== undefined && isShown(name, ObjectRow.of(current))),
        );
    });

    return (
        <Show when={names().length > 0}>
            <ObjectPropertiesValues
                {...omit(properties, "xstyle")}
                data-slot="history-fields"
                xstyle={[typography.text.sm, touch, touchLines, properties.xstyle]}
            >
                <For each={names()}>
                    {(name) => (
                        <ObjectPropertyItem>
                            <ObjectPropertyLabel>
                                <HistoryFieldLabel name={name} field={catalog.properties()[name]} />
                            </ObjectPropertyLabel>
                            <ObjectFieldValue
                                object={object}
                                row={version()}
                                name={name}
                                properties={catalog.properties()}
                            />
                        </ObjectPropertyItem>
                    )}
                </For>
            </ObjectPropertiesValues>
        </Show>
    );
}

/** Render the label of a field, or of a property people added. */
function HistoryFieldLabel(properties: {
    /** The field's name. */
    readonly name: string;
    /** The property people added, absent for a field of the type. */
    readonly field: Field | undefined;
}): JSX.Element {
    const history = useHistory();
    const locale = useLocale();

    return (
        <Show
            when={properties.field?.label}
            fallback={<ObjectFieldLabel object={history.object} name={properties.name} />}
        >
            {(label) => locale().capitalize(locale().render(label()))}
        </Show>
    );
}

/** Render the preview of a version that is gone, its loading until that is known. */
function HistoryMissing(): JSX.Element {
    const history = useHistory();
    const locale = useLocale();

    return (
        <Show when={history.isMissing()} fallback={<Loader />}>
            <Empty status="complete">
                <EmptyHeader>
                    <EmptyMedia>
                        <Emblem icon="hourglass" look="bare" />
                    </EmptyMedia>
                    <EmptyTitle>
                        {locale().render(t.context("title")`This version no longer exists`)}
                    </EmptyTitle>
                </EmptyHeader>
            </Empty>
        </Show>
    );
}

/** Render the failure of a version, in words for one that the log no longer reaches. */
function HistoryFailure(properties: ViewErroredProperties): JSX.Element {
    // leave out its restore
    const history = useHistory();
    const locale = useLocale();
    const isUnreachable = () => properties.failure.reason === "EPOCH_CONFLICT";
    onSettled(() => {
        if (isUnreachable()) {
            history.refuse();
        }
    });

    return (
        <Show when={isUnreachable()} fallback={<BoundaryFailure {...properties} />}>
            <Empty status="complete">
                <EmptyHeader>
                    <EmptyMedia>
                        <Emblem icon="hourglass" look="bare" />
                    </EmptyMedia>
                    <EmptyTitle>
                        {locale().render(t.context("title")`This version cannot be opened`)}
                    </EmptyTitle>
                    <EmptyDescription>
                        {locale().render(t`This version is from before the space was imported.`)}
                    </EmptyDescription>
                </EmptyHeader>
            </Empty>
        </Show>
    );
}

/** Render the bar above a compact preview. */
function HistoryBar(): JSX.Element {
    const history = useHistory();
    const locale = useLocale();

    return (
        <div data-slot="history-bar" {...style.attrs(typography.text.sm, styles.bar)}>
            <Button
                isIconOnly
                variant="ghost"
                aria-label={locale().render(t.context("action")`Back`)}
                ref={(created: HTMLElement) => queueMicrotask(() => created.focus())}
                onClick={() => history.preview(false)}
            >
                <Icon icon={locale().direction === "rtl" ? "chevron-right" : "chevron-left"} />
            </Button>
            <span {...style.attrs(styles.name)}>
                {locale().render(history.object.history().title)}
            </span>
        </div>
    );
}

/** Render the banner of an old version, with the button that restores it. */
function HistoryBanner(): JSX.Element {
    // restore the selected version through the object's revert
    const history = useHistory();
    const actions = useActions();
    const locale = useLocale();
    const action = history.object.reverter();
    const restore = async (element: HTMLElement, at: LogPosition) => {
        // restore, then show the object as it stands
        const results = await actions.attempt(action, element, { at });
        if (results !== undefined) {
            history.open(false);
        }
    };

    // tell the time of an old version, nothing at the current one
    const old = () => {
        const version = history.version();
        const at = version?.at;

        return version === undefined || at === undefined ? undefined : { at, version };
    };

    // write its day and time in the words of the list
    const environment = useEnvironment();
    const time = (version: HistoryVersion) => {
        const { timeZone } = locale();
        const day = Period.title(
            "day",
            TimeZone.date(timeZone, version.time),
            { now: environment.clock.now(), timeZone },
            locale(),
        );

        return `${day}, ${HistoryVersion.title(version, locale())}`;
    };

    return (
        <Show when={old()}>
            {(shown) => (
                <Banner xstyle={styles.banner}>
                    <Icon icon="history" />
                    <BannerTitle xstyle={styles.bannerTitle}>
                        {locale().render(t.context("title")`Old version`)}
                    </BannerTitle>
                    <BannerDescription>{time(shown().version)}</BannerDescription>
                    <Show when={!history.isUnreachable()}>
                        <BannerAction>
                            <Button
                                variant="outline"
                                size="sm"
                                aria-label={locale().render(action.title)}
                                onClick={(event) => void restore(event.currentTarget, shown().at)}
                            >
                                {locale().render(
                                    history.isCompact()
                                        ? t.context("action")`Restore`
                                        : action.title,
                                )}
                            </Button>
                        </BannerAction>
                    </Show>
                </Banner>
            )}
        </Show>
    );
}

/** Render the column beside the preview, with the title and the versions. */
export function HistorySidebar(properties: HistoryElementProperties<HTMLElement>): JSX.Element {
    const history = useHistory();

    return renderElement("aside", "history-sidebar", properties, () => [
        surface.sidebar,
        styles.sidebar,
        history.isCompact() && styles.alone,
        history.isPreviewing() && styles.hidden,
    ]);
}

/** Render the history's title, Version history by default. */
export function HistoryTitle(
    properties: HistoryElementProperties<HTMLHeadingElement>,
): JSX.Element {
    // use the app's title or the default
    const history = useHistory();
    const locale = useLocale();
    const title = () => properties.children ?? locale().render(history.object.history().title);

    return (
        <Show
            when={history.isCompact()}
            fallback={
                <DialogTitle {...properties} xstyle={[styles.title, properties.xstyle]}>
                    {title()}
                </DialogTitle>
            }
        >
            {/* The title and the close button */}
            <div data-slot="history-bar" {...style.attrs(styles.bar)}>
                <DialogTitle
                    {...properties}
                    xstyle={[styles.name, styles.heading, properties.xstyle]}
                >
                    {title()}
                </DialogTitle>
                <Button
                    isIconOnly
                    variant="ghost"
                    aria-label={locale().render(t.context("action")`Close`)}
                    onClick={() => history.open(false)}
                >
                    <Icon icon="x" />
                </Button>
            </div>
        </Show>
    );
}

/** Render the versions newest first by day, the arrows moving through them. */
export function HistoryList(properties: HistoryElementProperties): JSX.Element {
    // group the versions by the day they were reached
    const history = useHistory();
    const locale = useLocale();
    const environment = useEnvironment();
    const catalog = new LayoutCatalog(history.object);
    const moment = () => ({
        now: environment.clock.now(),
        timeZone: locale().timeZone,
    });
    const days = createMemo(() => [
        ...Map.groupBy(history.versions() ?? [], ({ time }) =>
            TimeZone.date(locale().timeZone, time),
        ),
    ]);
    const select = (key: string | undefined) => {
        // select the version the list chose
        if (key !== undefined) {
            history.select(key);
        }
    };

    return renderElement("div", "history-list", properties, styles.list, {
        children: (
            <Show when={history.versions()} fallback={<SkeletonText lines={4} />}>
                <ListBox
                    aria-label={locale().render(t.context("title")`Versions`)}
                    selectionBehavior="replace"
                    selection={{ value: history.version()?.key, onValueChange: select }}
                    onAction={() => history.preview(true)}
                >
                    <For each={days()}>
                        {([day, each]) => (
                            <ListBoxGroup>
                                <ListBoxGroupLabel>
                                    {Period.title("day", day, moment(), locale())}
                                </ListBoxGroupLabel>
                                <For each={each}>
                                    {(version) => (
                                        <HistoryItem
                                            version={version}
                                            properties={catalog.properties()}
                                        />
                                    )}
                                </For>
                            </ListBoxGroup>
                        )}
                    </For>
                </ListBox>
            </Show>
        ),
    });
}

/** Render one version: its name or time, who made it, and what they changed. */
export function HistoryItem(properties: {
    /** The version. */
    readonly version: HistoryVersion;
    /** The fields of the type's properties. */
    readonly properties: Readonly<Record<string, Field>>;
}): JSX.Element {
    const history = useHistory();
    const locale = useLocale();

    return (
        <ListBoxItem value={properties.version.key} xstyle={styles.item}>
            {/* Name or time */}
            <span {...style.attrs(styles.when)}>
                {HistoryVersion.title(properties.version, locale())}
            </span>

            {/* Author */}
            <Show when={properties.version.author}>
                {(author) => (
                    <ListBoxItemDescription>
                        <span {...style.attrs(typography.text.sm, styles.author)}>
                            <ObjectAvatar reference={author()} size="xs" />
                            <ObjectTitle reference={author()} />
                        </span>
                    </ListBoxItemDescription>
                )}
            </Show>

            {/* Change */}
            <Show when={properties.version.change}>
                {(change) => (
                    <ListBoxItemDescription>
                        <RevisionChange
                            object={history.object}
                            properties={properties.properties}
                            row={change()}
                        />
                    </ListBoxItemDescription>
                )}
            </Show>
        </ListBoxItem>
    );
}
