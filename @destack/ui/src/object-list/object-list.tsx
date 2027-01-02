import { ObjectNavigationContext } from "../object-chip/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { EXCERPT_LENGTH } from "@destack/db";
import { argument, t } from "@destack/locale";
import {
    type Action,
    Choice,
    creating,
    ObjectGroup,
    type ObjectTotals,
    type ObjectRow,
    ObjectNesting,
    type ObjectType,
    type Layout,
    Place,
    TITLE_LINE,
} from "@destack/object";
import { present } from "@destack/schema";
import { useObjectDraggable } from "../drag/index.ts";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { transition } from "@destack/theme/motion";
import { ObjectReference } from "@destack/sync";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, icon, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { bar } from "../shell/bands.stylex.ts";
import {
    type ActionRun,
    type Accessor,
    createContext,
    createMemo,
    type JSX,
    merge,
    omit,
    onFlush,
    onCleanup,
    place,
    Show,
    createEffect,
    untrack,
    useActionContext,
    useActions,
    useAppearance,
    NEXT_LIMIT,
    useLocationState,
    useContext,
    useLocale,
    useSelection,
    createSignal,
    handle,
    PeekNavigation,
    useEnvironment,
    usePeek,
} from "@destack/view";
import {
    ActionBar,
    ActionButton,
    ActionSwipeMark,
    ObjectActions,
    nextItem,
    peekItem,
    previousItem,
    useActionSwipe,
} from "../action/index.ts";
import { Button } from "../button/index.ts";
import { Checkbox } from "../checkbox/index.ts";
import { indentAt } from "../disclosure/index.ts";
import { Excerpt } from "../excerpt/index.ts";
import {
    GridList,
    GridListCell,
    type GridListCellFrameProperties,
    GridListState,
    type GridListCellProperties,
    type GridListMove,
    GridListProvider,
    GridListGroupHeader,
    type GridListGroupHeaderProperties,
    GridListViewport,
} from "../grid-list/index.ts";
import { SearchContext } from "../highlight/index.ts";
import { Icon } from "../icon/index.ts";
import {
    ANCHOR_SCROLLER,
    AnchorContext,
    useEntryScroll,
    useEntryTop,
} from "../scroll-area/anchor.ts";
import type { Scroll } from "../scroll-area/scroller.ts";
import { ObjectListItemSubtitle } from "./end.tsx";
import { ObjectGroupTitle } from "../object-group/index.ts";
import { Value } from "../value-field/index.ts";
import { type ElementProperties, mergeProperties, renderElement } from "../render/index.ts";
import { bandMarker, contentMarker, controlMarker } from "./marker.stylex.ts";
import { cellMarker } from "../grid-list/marker.stylex.ts";
import type { TreeRow } from "../tree/index.ts";

/** The characters of a row's excerpt: one line, where an excerpt has two. */
const LINE_LENGTH = EXCERPT_LENGTH / 2;

/** The height a row is estimated at before it is measured: size 2 at regular density, in pixels. */
const ROW_HEIGHT = 32;

/** A row with a subtitle after its title. */
const SUBTITLE = ":has(> [data-slot=object-list-item-subtitle])";

/** A row with a byline before its title. */
const BYLINE = ":has(> [data-slot=object-list-item-byline])";

/** The list width at which values move below the title. */
const STACKED = "@container object-list (width <= 28rem)";

/** A list whose rows start with a column for a fold or a checkbox. */
const LED =
    ":has([data-slot=object-list-item-fold], :not([data-slot=object-list-item-control]) > [data-slot=object-list-item-check])";

/** What leads a row with an avatar. */
const AVATAR = ":has([data-slot=avatar])";

/** The width a nested object indents by: an icon and the gap after it. */
const LEVEL = `calc(${icon.base} + ${space.rowGap})`;

/** A group's checkbox, which takes its fold's place. */
const GROUP_CHECK = "[data-slot=object-list-group-check]";

/** A group's fold, which a click on the rest of its band presses. */
const GROUP_FOLD = "[data-slot=object-list-group-fold]";

/** The controls of a band that a click on the band leaves to themselves. */
const CONTROL = "button, [role=checkbox]";

/** A list whose type has unread objects. */
const UNREAD = ":is([data-unread] > *)";

/** The styles of a list of objects and its group headings. */
const styles = style.create({
    // lay an object's row out as its leading parts, its title, then its trailing values
    item: {
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-start",
        gap: space.rowGap,
        width: "100%",
        height: { default: size[2], [STACKED]: "auto" },
        minHeight: { default: size[2], [STACKED]: size[3] },
        paddingInline: space.rowInset,
        cursor: "default",
    },
    // cover the values at the row's end
    rowActions: {
        position: "absolute",
        // show the row's focus ring
        insetInlineEnd: stroke.ring,
        // align with the last line
        insetBlockStart: { default: stroke.ring, [STACKED]: "auto" },
        insetBlockEnd: { default: stroke.ring, [STACKED]: space[1] },
        display: { default: "inline-flex", ":empty": "none" },
        alignItems: "center",
        paddingInline: space[2],
        backgroundColor: color.background,
        backgroundImage: {
            default: "none",
            ":is(:hover > *, :focus-within > *)": `linear-gradient(${color.hover}, ${color.hover})`,
            ":is([aria-current=true] > *)": `linear-gradient(${color.selected}, ${color.selected})`,
        },
    },
    // indent a nested object's icon under the title of the object it is under
    itemIcon: (depth: number) => ({
        display: "inline-grid",
        gridTemplate: `${icon.base} / ${icon.base}`,
        placeItems: "unsafe center",
        flexShrink: 0,
        marginInlineStart: indentAt(depth, LEVEL),
    }),
    // keep an icon's place before the icon, empty on objects without others under them
    itemFold: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        inlineSize: icon.base,
    },
    // shrink before the values do, down to a least width
    itemTitle: {
        flexGrow: {
            default: 1,
            // leave the rest of the line to the subtitle
            [style.when.ancestor(SUBTITLE, contentMarker)]: 0,
        },
        flexShrink: 999,
        // fill the first line, or the line below a byline with the subtitle
        flexBasis: {
            default: "auto",
            [STACKED]: "100%",
            [style.when.ancestor(BYLINE, contentMarker)]: { default: null, [STACKED]: "auto" },
        },
        minWidth: {
            default: "min(12rem, 30%)",
            // put the subtitle right after a short title
            [style.when.ancestor(SUBTITLE, contentMarker)]: 0,
        },
        overflow: "hidden",
        textOverflow: "ellipsis",
        unicodeBidi: "plaintext",
        whiteSpace: "nowrap",
    },
    // set the values a step below the title, as dense lists do
    itemMeta: {
        // leave the title the room in the narrowest lists
        display: { default: null, "@container object-list (max-width: 20rem)": "none" },
        flexShrink: 0,
        color: color.mutedForeground,
    },
    // stack the value over its column's widest, leaving the title the room on a phone
    column: {
        display: {
            default: "inline-grid",
            [STACKED]: "none",
        },
    },
    columnValue: {
        gridArea: "1 / 1",
    },
    // keep the widest value's room without showing it
    columnRoom: {
        gridArea: "1 / 1",
        visibility: "hidden",
    },
    list: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        minHeight: 0,
        position: "relative",
    },
    // leave room for the unread mark before a row's first icon
    unread: { "--destack-space-row-inset": space[4] },
    // line up each row's first icon with the header's
    viewport: {
        containerType: "inline-size",
        containerName: "object-list",
        // cut a row a finger swipes at the list's edges
        overflowX: { default: null, ":has([data-swiping])": "clip" },
        flexGrow: 1,
        minHeight: 0,
        height: "auto",
        paddingInline: {
            default: `calc(${bar.inset} - ${space.rowInset})`,
            [UNREAD]: space[1],
        },
        paddingBlockEnd: space[8],
        // scroll the room above the rows away with them, as a heading sticks below a padding
        "::before": { content: "''", display: "block", flexShrink: 0, height: space[2] },
    },
    // sit in the page's flow, hanging the inset and a first column so icons line up with the text
    flow: {
        flexGrow: 0,
        paddingInline: 0,
        paddingBlockEnd: 0,
        "::before": { display: "none" },
        marginInlineStart: {
            default: `calc(-1 * ${space.rowInset})`,
            [LED]: {
                default: `calc(-1 * (${space.rowInset} + ${icon.base} + ${space.rowGap}))`,
                [media.pointerCoarse]: `calc(-1 * ${space.rowInset})`,
            },
        },
        marginInlineEnd: `calc(-1 * ${space.rowInset})`,
    },
    // stand lower than a row, as a label over the rows
    heading: {
        display: "flex",
        alignItems: "stretch",
        boxSizing: "border-box",
        height: size[2],
        paddingInline: 0,
    },
    // cover the rows that scroll under it, a shade off the page
    band: {
        position: "relative",
        display: "flex",
        alignItems: "center",
        flexGrow: 1,
        gap: space.rowGap,
        paddingInline: space.rowInset,
        borderRadius: radius[4],
        backgroundColor: `color-mix(in oklab, ${color.muted} 60%, transparent)`,
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // show a row's checkbox while its row is pointed at or focused, and once selected
    check: {
        display: "inline-flex",
        justifyContent: "center",
        flexShrink: 0,
        width: icon.base,
        opacity: {
            default: 0,
            [style.when.ancestor(":hover", cellMarker)]: 1,
            [style.when.ancestor(":focus", cellMarker)]: 1,
        },
    },
    // stack the checkbox over what leads the row
    control: {
        display: "inline-grid",
        flexShrink: 0,
        // stand beside the first line of a row of several
        alignSelf: { default: null, [AVATAR]: { default: null, [STACKED]: "flex-start" } },
        marginBlockStart: { default: null, [AVATAR]: { default: null, [STACKED]: space[2] } },
    },
    lead: {
        gridArea: "1 / 1",
        display: "inline-flex",
        opacity: {
            default: 1,
            [style.when.ancestor(":hover", cellMarker)]: { default: null, [media.hover]: 0 },
        },
    },
    covered: {
        opacity: 0,
    },
    // draw a checkbox as round and as large as the avatar in the same place
    box: {
        width: { default: icon.base, [style.when.ancestor(AVATAR, controlMarker)]: size[1] },
        height: { default: icon.base, [style.when.ancestor(AVATAR, controlMarker)]: size[1] },
        borderRadius: {
            default: radius[2],
            [style.when.ancestor(AVATAR, controlMarker)]: radius.full,
        },
    },
    // center the checkbox on the icon, past the indent
    covering: (depth: number) => ({
        gridArea: "1 / 1",
        alignItems: "center",
        width: "auto",
        marginInlineStart: indentAt(depth, LEVEL),
        opacity: {
            default: 0,
            [style.when.ancestor(":hover", cellMarker)]: { default: null, [media.hover]: 1 },
        },
    }),
    // leave the rows the checkbox's room under a finger, which selects from the menu
    idle: {
        display: { default: "inline-flex", [media.pointerCoarse]: "none" },
    },
    // show a group's checkbox over its fold once some of it is selected
    groupCheck: {
        position: "absolute",
        insetBlock: 0,
        insetInlineStart: space.rowInset,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: icon.base,
        opacity: 0,
        pointerEvents: "none",
    },
    shown: {
        opacity: 1,
        pointerEvents: "auto",
    },
    // set a group inside another in from its outer group's band, on the page
    inner: {
        marginInlineStart: space[6],
        backgroundColor: "transparent",
    },
    // draw a label without a band
    label: {
        backgroundColor: "transparent",
        color: color.mutedForeground,
    },
    count: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // center the fold on the control slot, hidden under a shown checkbox
    fold: {
        marginInline: `calc((${icon.base} - ${size[1]}) / 2)`,
        opacity: {
            default: 1,
            [style.when.ancestor(`:has(${GROUP_CHECK}[data-picked])`, bandMarker)]: 0,
        },
        pointerEvents: {
            default: "auto",
            [style.when.ancestor(`:has(${GROUP_CHECK}[data-picked])`, bandMarker)]: "none",
        },
    },
    caret: {
        color: color.mutedForeground,
    },
    folded: {
        transform: "rotate(-90deg)",
    },
    // push the button to the band's end
    create: {
        marginInlineStart: "auto",
    },
});

/** What a list of objects lists: a layout's objects in their groups, and what people do. */
export interface ObjectListOptions<Row extends ObjectRow> {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The layout it draws them by. */
    readonly layout: Accessor<Layout>;
    /** The objects in the layout's groups. */
    readonly groups: Accessor<readonly ObjectGroup<Row>[]>;
    /** Count the objects of a group, absent for one not measured, those listed by default. */
    readonly count?: (group: ObjectGroup<Row>) => number | undefined;
    /** Change the layout, such as folding a group. */
    readonly onLayoutChange: (layout: Layout) => void;
}

/** List the rows after one, then the rows before it from the nearest. */
function following(ids: readonly string[], at: number): string[] {
    return [...ids.slice(at + 1), ...ids.slice(0, at).toReversed()];
}

/** A list of objects: its groups, how deep each object nests, what is folded and selected. */
export class ObjectListState<Row extends ObjectRow> {
    /** The type of the objects. */
    readonly object: ObjectType;
    /** The grid the rows and headings are laid out in. */
    readonly grid: GridListState<Row>;
    /** Move objects into a group after one of them, undefined where the type moves none. */
    readonly move: ((move: GridListMove) => void) | undefined;
    /** Show an object beside the list, or close the one shown, undefined outside a frame. */
    readonly peek: ((row: Row) => void) | undefined;
    /** The object beside the list, null for none. */
    readonly #peeked: Accessor<ObjectReference | null>;
    /** What it lists. */
    readonly #options: ObjectListOptions<Row>;
    /** How deep each object nests under others of its group, by identifier. */
    readonly #depths: Accessor<ReadonlyMap<string, number>>;
    /** The identifiers of the objects others nest under. */
    readonly #parents: Accessor<ReadonlySet<string>>;
    /** The objects by identifier. */
    readonly #rows: Accessor<ReadonlyMap<string, Row>>;
    /** Every group, each before the groups inside it. */
    readonly #groups: Accessor<readonly ObjectGroup<Row>[]>;
    /** The identifiers of each group's objects, by group key. */
    readonly #members: Accessor<ReadonlyMap<string, ReadonlySet<string>>>;

    /** Create a list of objects. */
    constructor(options: ObjectListOptions<Row>) {
        // read the person's language, the time, how the objects present themselves and the tab's selection
        const locale = useLocale();
        const context = useActionContext();
        const actions = useActions();
        const appearance = useAppearance(options.object);
        const selection = useSelection();
        const navigation = useContext(ObjectNavigationContext);
        this.object = options.object;
        this.#options = options;

        // show an object beside the list, or close the one shown
        const peeked = usePeek();
        const environment = useEnvironment();
        this.#peeked = peeked;
        this.peek =
            navigation === null
                ? undefined
                : (row) => {
                      if (this.isPeeked(row.id)) {
                          PeekNavigation.close(environment.navigation);
                      } else {
                          navigation.open(options.object.page(row), "peek");
                      }
                  };

        // list every group, each before the groups inside it
        const groups = createMemo(() => options.groups().flatMap((each) => each.walk()));
        this.#groups = groups;

        // nest each innermost group's objects under their parents, where the layout shows a tree
        const nesting = () =>
            options.layout().children === "tree" ? options.object.nesting : undefined;
        const nested = createMemo(
            () =>
                new Map(
                    groups().flatMap((group) => {
                        if (group.groups.length > 0) {
                            return [];
                        }
                        const each = nesting();
                        const rows =
                            each === undefined
                                ? group.rows.map((row) => ({ row, isLast: [] }))
                                : ObjectNesting.nest(each, group.rows);

                        return [[group.key, rows] as const];
                    }),
                ),
        );
        this.#parents = createMemo(() => {
            // take each object the next one in its group nests under
            const parents = new Set<string>();
            for (const rows of nested().values()) {
                rows.forEach((each, index) => {
                    const next = rows[index + 1];
                    if (next !== undefined && next.isLast.length > each.isLast.length) {
                        parents.add(each.row.id);
                    }
                });
            }

            return parents;
        });
        this.#depths = createMemo(() => {
            const depths = new Map<string, number>();
            for (const rows of nested().values()) {
                for (const each of rows) {
                    depths.set(each.row.id, each.isLast.length);
                }
            }

            return depths;
        });
        this.#members = createMemo(() => {
            const members = new Map<string, ReadonlySet<string>>();
            for (const group of groups()) {
                const ids = new Set<string>();
                for (const row of group.rows) {
                    ids.add(row.id);
                }
                members.set(group.key, ids);
            }

            return members;
        });
        this.#rows = createMemo(() => {
            const rows = new Map<string, Row>();
            for (const group of options.groups()) {
                for (const row of group.rows) {
                    rows.set(row.id, row);
                }
            }

            return rows;
        });

        // move objects into a group by the type's move action, where the type moves its objects
        const action =
            options.object.methods["move"] === undefined
                ? undefined
                : options.object.action("move");
        this.move =
            action === undefined
                ? undefined
                : ({ ids, section, previous, parent }: GridListMove) => {
                      // read the group's values, and the object the moved ones go after
                      const values = options.object.defaults(
                          options.layout(),
                          context(),
                          this.group(section),
                      );
                      const placed = action.pick({ ...values, after: previous ?? null });

                      // give those the move takes, and the moved objects
                      actions.start(action, this.grid.element ?? null, {
                          ...placed,
                          ...action.on(ids.map((id) => this.reference(id))),
                          // give the object they go under, unless they stay under their own
                          ...(parent === undefined
                              ? {}
                              : { parent: parent === null ? null : this.reference(parent) }),
                      });

                      // unfold the new parent, so the moved objects stay in view
                      if (typeof parent === "string" && this.isCollapsed(parent)) {
                          this.toggle(parent);
                      }
                  };

        // show the next object once a command takes the one beside the list away
        if (navigation !== null) {
            let before: readonly string[] = [];
            let handled: ActionRun | null = null;
            const entry = useLocationState();
            createEffect(
                () => ({ shown: peeked(), ids: [...this.#rows().keys()] }),
                ({ shown, ids }) => {
                    // read what changed since the last rows
                    const earlier = before;
                    const run = untrack(() => actions.undo().newest());
                    const isNew = run !== null && run !== handled;
                    before = ids;
                    handled = run;

                    // write the objects that follow the open one
                    const at = shown === null ? -1 : ids.indexOf(shown.id);
                    const index = shown === null ? -1 : earlier.indexOf(shown.id);
                    const isCommand = isNew && run.action.call?.field === undefined;
                    if (at >= 0) {
                        this.#writeNext(entry, following(ids, at));
                    }
                    // open the nearest object once a command took the open one away
                    else if (index >= 0 && isCommand) {
                        const next = following(earlier, index).find((id) => ids.includes(id));
                        onFlush(() => {
                            if (next === undefined) {
                                PeekNavigation.close(environment.navigation);
                            } else {
                                const row = untrack(() => this.row(next));
                                navigation.open(options.object.page(row), "peek");
                            }
                        });
                    }

                    // open the one after it, else the one before it, else none
                    const isListed = (id: string) => ids.includes(id);
                    const next =
                        earlier.slice(index + 1).find(isListed) ??
                        earlier.slice(0, index).findLast(isListed);
                    if (next === undefined) {
                        PeekNavigation.close(environment.navigation);
                    } else {
                        navigation.open(options.object.page(untrack(() => this.row(next))), "peek");
                    }
                },
            );
        }

        // list the headings and the open groups' rows
        const isHidden = (group: ObjectGroup<Row>): boolean =>
            group.outer !== undefined &&
            (this.isCollapsed(group.outer.key) || isHidden(group.outer));
        const listed = this.#rows;
        this.grid = new GridListState<Row>({
            sections: () =>
                groups()
                    .filter((group) => !isHidden(group))
                    .map((group) => ({
                        key: group.key,
                        ...(group.field === null
                            ? {}
                            : {
                                  label: Choice.group(
                                      options.object,
                                      options.layout(),
                                      group,
                                      context(),
                                      locale(),
                                  ).title,
                              }),
                        items: this.isCollapsed(group.key)
                            ? []
                            : this.#unfolded(nested().get(group.key) ?? []),
                    })),
            key: (row) => row.id,
            text: (row) => TITLE_LINE.plain(appearance(row).title),
            // select several, as the tab's selection of the listed objects holds them
            selection: {
                multiple: true,
                behavior: "replace",
                get value() {
                    return selection
                        .items()
                        .flatMap((each) => (listed().has(each.id) ? [each.id] : []));
                },
                onValueChange: (ids) => selection.select(ids.map((id) => this.reference(id))),
            },
            rowHeight: ROW_HEIGHT,
            initialOffset: useEntryTop(),
            hasEmptySections: true,
            hasStickyHeadings: true,
            shouldFocusOnHover: true,
            get order() {
                return Object.keys(options.layout().orderBy ?? {}).length === 0
                    ? "manual"
                    : "sorted";
            },
            reference: (id) => this.reference(id),
            // show the objects as a tree's rows, where the layout shows a tree
            tree: {
                rows: () => (nesting() === undefined ? undefined : this.#treeRows(nested())),
                indent: LEVEL,
            },
            // open a row's page through the frame, none outside one
            ...(navigation === null
                ? {}
                : { onAction: (row: Row) => navigation.open(options.object.page(row), "here") }),
            onStep: (row) => {
                // show the object a key press moves to in place of the one beside the list
                const shown = untrack(peeked);
                if (shown !== null && options.object.is(shown) && shown.id !== row.id) {
                    navigation?.open(options.object.page(row), "peek");
                }
            },
            onMove: this.move,
            // require a group that accepts the object
            isAllowed: (id, section) => {
                const group = this.group(section);

                return (
                    options.object.isAssignable(options.layout(), group, context()) &&
                    options.object.allows(
                        this.row(id),
                        options.object.defaults(options.layout(), context(), group),
                    )
                );
            },
        });
    }

    /** The layout it draws the objects by. */
    get layout(): Layout {
        return this.#options.layout();
    }

    /** Find a group by its key. */
    group(key: string): ObjectGroup<Row> {
        return present(
            this.#groups().find((group) => group.key === key),
            `the group '${key}'`,
        );
    }

    /** Count the objects of a group, absent for one not measured. */
    count(group: ObjectGroup<Row>): number | undefined {
        const { count } = this.#options;

        return count === undefined ? group.rows.length : count(group);
    }

    /** List the groups by first letter. */
    letters(): readonly ObjectGroup<Row>[] {
        return this.#groups().filter((group) => group.outer === undefined && this.isLetter(group));
    }

    /** Report whether a group is a label. */
    isLabel(group: ObjectGroup<Row>): boolean {
        const { object, layout } = this;

        return group.field !== null && object.grouping(layout, group.field).by !== "value";
    }

    /** Report whether a group is a letter. */
    isLetter(group: ObjectGroup<Row>): boolean {
        const { object, layout } = this;

        return group.field !== null && object.grouping(layout, group.field).by === "initial";
    }

    /** Find an object by its identifier. */
    row(id: string): Row {
        return present(this.#rows().get(id), `the object '${id}'`);
    }

    /** Read how deep an object nests under others of its group, zero at the top. */
    depth(id: string): number {
        return present(this.#depths().get(id), `the depth of '${id}'`);
    }

    /** Write the objects to open after the one beside the list. */
    #writeNext(entry: ReturnType<typeof useLocationState>, ids: readonly string[]): void {
        // refer to the first objects that follow
        const { peek } = untrack(entry.state);
        const next = ids.slice(0, NEXT_LIMIT).map((id) => untrack(() => this.reference(id)));

        // write them once they differ from those of the entry
        const before = peek?.next ?? [];
        const isSame =
            before.length === next.length &&
            before.every((each, index) => ObjectReference.isSame(each, next[index]));
        if (peek !== undefined && !isSame) {
            entry.changeOnFlush({ peek: { ...peek, next } });
        }
    }

    /** Refer to an object by its identifier. */
    reference(id: string): ObjectReference {
        const row = this.row(id);

        return this.object.reference(row.scope, row.id);
    }

    /** Report whether the objects in a group or under an object are hidden, by its key. */
    isCollapsed(key: string): boolean {
        return (this.layout.collapsed ?? []).includes(key);
    }

    /** Report whether an object shows beside the list. */
    isPeeked(id: string): boolean {
        const peeked = this.#peeked();

        return peeked !== null && ObjectReference.isSame(peeked, this.reference(id));
    }

    /** Whether any object nests under another. */
    get isNested(): boolean {
        return this.#parents().size > 0;
    }

    /** Report whether other objects nest under an object. */
    isParent(id: string): boolean {
        return this.#parents().has(id);
    }

    /** Take the rows outside the objects folded over those under them. */
    #unfolded(rows: readonly { readonly row: Row; readonly isLast: readonly boolean[] }[]): Row[] {
        // leave out each row deeper than the last folded one above it
        const shown: Row[] = [];
        let folded: number | undefined;
        for (const { row, isLast } of rows) {
            // keep a row at or above the folded depth, and fold below it when it is folded
            const depth = isLast.length;
            if (folded === undefined || depth <= folded) {
                folded = this.isCollapsed(row.id) ? depth : undefined;
                shown.push(row);
            }
        }

        return shown;
    }

    /** Read the innermost groups' shown objects as tree rows. */
    #treeRows(
        nested: ReadonlyMap<
            string,
            readonly { readonly row: Row; readonly isLast: readonly boolean[] }[]
        >,
    ): TreeRow[] {
        return this.#groups()
            .filter((group) => group.groups.length === 0 && !this.isCollapsed(group.key))
            .flatMap((group) => {
                // find each object's last child in the group, walking the rows depth first
                const rows = nested.get(group.key) ?? [];
                const lastChildren = new Map<string, string>();
                const above: string[] = [];
                for (const { row, isLast } of rows) {
                    above.length = isLast.length;
                    const parent = above.at(-1);
                    if (parent !== undefined) {
                        lastChildren.set(parent, row.id);
                    }
                    above.push(row.id);
                }

                // find the objects their parent orders
                const { nesting, ordering } = this.object;
                const isOrdered = ordering?.within.includes("parentId") === true;
                const isChild = (row: Row) =>
                    nesting !== undefined && (row[nesting.parent] ?? null) !== null;

                // lay the shown rows out, with the last child of each folded one
                return this.#unfolded(rows).map((row) => ({
                    kind: "item" as const,
                    key: row.id,
                    depth: this.depth(row.id),
                    lastChild: this.isCollapsed(row.id) ? (lastChildren.get(row.id) ?? null) : null,
                    isOrderedInParent: isOrdered && isChild(row),
                }));
            });
    }

    /** Hide the objects in a group or under an object, or show them, as a change of the layout. */
    toggle(key: string): void {
        const collapsed = this.layout.collapsed ?? [];
        this.#options.onLayoutChange({
            ...this.layout,
            collapsed: this.isCollapsed(key)
                ? collapsed.filter((each) => each !== key)
                : [...collapsed, key],
        });
    }

    /** Read how many of a group's objects are selected: none, some or all. */
    picked(key: string): "none" | "some" | "all" {
        // count the selected objects in the group, reading the selection once and no row
        const selection = present(this.grid.selection, "the list's selection");
        const members = present(this.#members().get(key), `the group '${key}'`);
        const count = selection.values().filter((id) => members.has(id)).length;

        return count === 0 ? "none" : count === members.size ? "all" : "some";
    }

    /** Select every object of a group, or none of them where all are selected. */
    pickGroup(key: string): void {
        // drop the group's objects where all are selected, else add them to the selection
        const selection = present(this.grid.selection, "the list's selection");
        const ids = present(this.#members().get(key), `the group '${key}'`);
        const others = selection.values().filter((id) => !ids.has(id));
        selection.replace(this.picked(key) === "all" ? others : [...others, ...ids]);
    }

    /** Select an object, or the range up to it. */
    pick(id: string, isRange: boolean): void {
        this.grid.selection?.select(
            id,
            { shiftKey: isRange, metaKey: true, ctrlKey: false },
            this.grid.collection,
        );
    }
}

/** The properties of a part of a list of objects, its native element's attributes included. */
export type ObjectListElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The properties of a list of objects. */
export type ObjectListProperties<Row extends ObjectRow> =
    ObjectListElementProperties<HTMLDivElement> & {
        /** The list. */
        readonly state: ObjectListState<Row>;
    };

/** Render a list of objects: the place that creates them, and its parts. */
export function ObjectList<Row extends ObjectRow>(
    properties: ObjectListProperties<Row>,
): JSX.Element {
    // move into the list with j and k from anywhere on the page, while it has rows
    const actions = useActions();
    const grid = properties.state.grid;
    const hasRows = () => untrack(() => grid.collection.size()) > 0;
    onCleanup(actions.handle(nextItem, { isEnabled: hasRows, run: () => grid.enter(1) }));
    onCleanup(actions.handle(previousItem, { isEnabled: hasRows, run: () => grid.enter(-1) }));

    // show the object the person is on beside the list
    const active = () => {
        const key = grid.focus.active();

        return key === undefined ? undefined : grid.collection.item(key);
    };

    // create the list's objects with the values its layout shows, from the list
    const context = useActionContext();
    const starting = () => {
        const { object, layout } = properties.state;

        return new Place().with(creating(object), () => object.defaults(layout, context()));
    };

    // leave room where the type marks unread objects
    const isMarked = () => properties.state.object.presentation.unread !== undefined;

    return (
        <GridListProvider state={properties.state.grid}>
            {renderElement(
                "div",
                "object-list",
                omit(properties, "state"),
                [text.sm, styles.list, isMarked() && styles.unread],
                {
                    get "data-unread"() {
                        return isMarked() ? "" : undefined;
                    },
                    ref: [
                        place(starting),
                        handle(peekItem, {
                            isEnabled: () =>
                                properties.state.peek !== undefined && active() !== undefined,
                            run: () => {
                                const row = active();
                                if (row !== undefined) {
                                    properties.state.peek?.(row);
                                }
                            },
                        }),
                    ],
                },
            )}
        </GridListProvider>
    );
}

/** The properties of a list's viewport. */
export type ObjectListViewportProperties = ObjectListElementProperties<HTMLDivElement> & {
    /** What scrolls the rows: the viewport itself, by default, or the page around it. */
    readonly scroll?: Scroll;
};

/** Render the area of a list that scrolls its rows, or that a page around it scrolls. */
export function ObjectListViewport(properties: ObjectListViewportProperties): JSX.Element {
    // keep where the list is scrolled to in its entry, unless the page scrolls it
    const [scroller, setScroller] = createSignal<HTMLElement>();
    if (untrack(() => properties.scroll) === "page") {
        return (
            <GridListViewport
                {...properties}
                xstyle={[styles.viewport, styles.flow, properties.xstyle]}
            />
        );
    }
    const reveals = useEntryScroll(scroller);

    return (
        <AnchorContext value={reveals}>
            <GridListViewport
                {...mergeProperties(properties, { ref: setScroller, [ANCHOR_SCROLLER]: "" })}
                xstyle={[styles.viewport, properties.xstyle]}
            />
        </AnchorContext>
    );
}

/** One object a list draws, with how deep it nests under others of its group. */
export interface ObjectListItemProperties<
    Row extends ObjectRow,
> extends GridListCellProperties<Row> {
    /** How deep it nests under other objects of its group, zero at the top. */
    readonly depth: number;
    /** Whether other objects nest under it. */
    readonly isParent: boolean;
    /** Whether any object of the list is selected. */
    readonly isSelecting: boolean;
    /** Whether any object of the list nests under another. */
    readonly isNested: boolean;
    /** Whether the objects under it are hidden. */
    readonly isFolded: boolean;
    /** Whether the object shows beside the list. */
    readonly isPeeked: boolean;
    /** Hide the objects under it, or show them. */
    readonly onFold: () => void;
    /** The object's title, as people read it. */
    readonly label: string;
    /** Select the object, or the range up to it. */
    readonly onPick: (isRange: boolean) => void;
}

/** A group's heading as a list draws it: the heading's attributes and the group. */
export type ObjectListGroupHeaderCell<Row extends ObjectRow> = GridListGroupHeaderProperties & {
    /** The group. */
    readonly group: ObjectGroup<Row>;
};

/** The properties of the rows of a list of objects. */
export interface ObjectListRowsProperties<Row extends ObjectRow> {
    /** The list. */
    readonly state: ObjectListState<Row>;
    /** Draw a group's heading. */
    readonly heading: (section: ObjectListGroupHeaderCell<Row>) => JSX.Element;
    /** Draw an object. */
    readonly children: (item: ObjectListItemProperties<Row>) => JSX.Element;
}

/** Render a list's objects as rows under their groups, nested under those they are under. */
export function ObjectListRows<Row extends ObjectRow>(
    properties: ObjectListRowsProperties<Row>,
): JSX.Element {
    // label the rows by the objects' titles, and the grid by the layout's
    const locale = useLocale();
    const appearance = useAppearance(properties.state.object);
    const list = () => properties.state;
    const isSelecting = createMemo(() => (list().grid.selection?.values().length ?? 0) > 0);

    return (
        <GridList
            state={list().grid}
            aria-label={locale().render(list().layout.title)}
            label={(row) => TITLE_LINE.plain(appearance(row).title)}
            groupHeader={(heading) =>
                properties.heading(
                    merge(heading, {
                        get group() {
                            return list().group(heading.section);
                        },
                    }),
                )
            }
        >
            {(cell) => {
                const item = merge(cell, {
                    get depth() {
                        return list().depth(cell.item.id);
                    },
                    get isParent() {
                        return list().isParent(cell.item.id);
                    },
                    get isSelecting() {
                        return isSelecting();
                    },
                    get isNested() {
                        return list().isNested;
                    },
                    get isFolded() {
                        return list().isCollapsed(cell.item.id);
                    },
                    get isPeeked() {
                        return list().isPeeked(cell.item.id);
                    },
                    onFold: () => list().toggle(cell.item.id),
                    get label() {
                        return TITLE_LINE.plain(appearance(cell.item).title);
                    },
                    onPick: (isRange: boolean) => list().pick(cell.item.id, isRange),
                });

                const context = merge(item, {
                    get object() {
                        return list().object;
                    },
                });

                return <ItemContext value={context}>{properties.children(item)}</ItemContext>;
            }}
        </GridList>
    );
}

/** The properties of the bar acting on a list's selected objects. */
export interface ObjectListActionBarProperties<Row extends ObjectRow> {
    /** The list. */
    readonly state: ObjectListState<Row>;
    /** The actions it offers, such as setters. */
    readonly children: JSX.Element;
}

/** Render the bar acting on the objects selected in a list. */
export function ObjectListActionBar<Row extends ObjectRow>(
    properties: ObjectListActionBarProperties<Row>,
): JSX.Element {
    const grid = () => properties.state.grid;

    return (
        <ActionBar
            items={grid().selection?.values() ?? []}
            reference={(id) => properties.state.reference(id)}
            onClear={() => grid().selection?.clear()}
        >
            {properties.children}
        </ActionBar>
    );
}

/** An object's row as its parts read it: what the list passes the row, and the object's type. */
interface ItemContextValue extends ObjectListItemProperties<ObjectRow> {
    /** The object's type. */
    readonly object: ObjectType;
}

/** The object around a part of its row, null outside one. */
const ItemContext = createContext<ItemContextValue | null>(null);

/** The properties of an object's row: the cell a list draws it in, and its parts. */
export type ObjectListItemCellProperties = GridListCellFrameProperties & {
    /** The row's parts, such as its check, icon, title and values. */
    readonly children: JSX.Element;
};

/** Render an object's row: its leading parts, its title, then its values at the end. */
export function ObjectListItem(properties: ObjectListItemCellProperties): JSX.Element {
    // run the object's main actions as a finger swipes the row
    const swipe = useActionSwipe();
    const rest = mergeProperties(omit(properties, "xstyle", "children"), swipe.attributes());
    const item = useContext(ItemContext);
    const isPeeked = () => item?.isPeeked === true;

    return (
        <GridListCell
            {...rest}
            {...useObjectDraggable()}
            aria-current={isPeeked() ? "true" : undefined}
            xstyle={[styles.item, isPeeked() && state.selected, swipe.style(), properties.xstyle]}
        >
            <ActionSwipeMark swipe={swipe} />
            {properties.children}
        </GridListCell>
    );
}

/** The most actions a row shows, the first ones of its type. */
const ROW_ACTIONS = 3;

/** Render the first actions of a hovered or focused row. */
export function ObjectListItemActions(properties: {
    /** The most actions shown, three by default. */
    readonly limit?: number;
    /** Render one action, an icon button by default. */
    readonly children?: (action: Action) => JSX.Element;
}): JSX.Element {
    // read the row around them
    const item = present(useContext(ItemContext), "a list's row around its actions");
    const actions = useActions();
    const [own, setOwn] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
    const [isHovered, setHovered] = createSignal(false, { ownedWrite: true });
    const [isFocused, setFocused] = createSignal(false, { ownedWrite: true });

    // show them on a hovered, focused or busy row
    const element = createMemo(() => {
        const at = own();

        return at !== null && (isHovered() || isFocused() || actions.isRunning(at)) ? at : null;
    });
    const attach = (at: HTMLElement) =>
        onFlush(() => {
            // follow the row around them
            const row = at.parentElement;
            setOwn(at);
            row?.addEventListener("pointerenter", ({ pointerType }) =>
                setHovered(pointerType !== "touch"),
            );
            row?.addEventListener("pointerleave", () => setHovered(false));
            row?.addEventListener("focusin", ({ target }) =>
                setFocused(target instanceof Element && target.matches(":focus-visible")),
            );
            row?.addEventListener("focusout", () => setFocused(false));
        });

    return (
        <span ref={attach} data-slot="object-list-item-actions" {...style.attrs(styles.rowActions)}>
            <Show when={element() !== null}>
                <ObjectActions
                    row={item.item}
                    element={element()}
                    limit={properties.limit ?? ROW_ACTIONS}
                >
                    {properties.children}
                </ObjectActions>
            </Show>
        </span>
    );
}

/** Render an object's icon in its row, indented under the object it is under. */
export function ObjectListItemIcon(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    const item = present(useContext(ItemContext), "a list's row around the icon");

    return renderElement("span", "object-list-item-icon", properties, () =>
        styles.itemIcon(item.depth),
    );
}

/** Render the fold of the objects under an object in its row, its place kept where none are. */
export function ObjectListItemFold(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    const item = present(useContext(ItemContext), "a list's row around the fold");
    const children = (
        <Show when={item.isParent}>
            <Button
                isIconOnly
                size="sm"
                variant="ghost"
                tabindex={-1}
                aria-label={item.label}
                aria-expanded={item.isFolded ? "false" : "true"}
                onClick={(event) => {
                    // fold without opening the row
                    event.stopPropagation();
                    item.onFold();
                }}
            >
                <Icon icon="chevron-down" xstyle={[styles.caret, item.isFolded && styles.folded]} />
            </Button>
        </Show>
    );

    return (
        <Show when={item.isNested}>
            {renderElement(
                "span",
                "object-list-item-fold",
                merge(omit(properties, "children"), { children }),
                styles.itemFold,
            )}
        </Show>
    );
}

/** Render an object's title in its row, taking the room its values leave. */
export function ObjectListItemTitle(
    properties: ElementProperties & JSX.HTMLAttributes<HTMLSpanElement>,
): JSX.Element {
    return renderElement("span", "object-list-item-title", properties, styles.itemTitle);
}

/** Render the passage a search matches where the title does not match, else the children. */
export function ObjectListItemExcerpt(properties: {
    /** What shows without a passage, such as the subtitle. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // read the row and the search around
    const item = present(useContext(ItemContext), "a list's row around the excerpt");
    const context = useContext(SearchContext);

    // cut the passage only where the title does not say why the object is found
    const excerpt = createMemo(() => {
        const search = context?.();
        const isTitled = search === undefined || search.score([item.label]) !== undefined;

        return isTitled ? undefined : item.object.excerpt(item.item, search, LINE_LENGTH);
    });

    return (
        <Show when={excerpt()} fallback={properties.children}>
            {(spans) => (
                <ObjectListItemSubtitle>
                    <Excerpt spans={spans()} />
                </ObjectListItemSubtitle>
            )}
        </Show>
    );
}

/** The properties of a value of an object in its row. */
export type ObjectListItemMetaProperties = ElementProperties &
    JSX.HTMLAttributes<HTMLSpanElement> & {
        /** The longest value of its column, which it keeps room for so the rows line up. */
        readonly widest?: string;
    };

/** Render a value of an object in its row, such as a key, a date or a count. */
export function ObjectListItemMeta(properties: ObjectListItemMetaProperties): JSX.Element {
    return renderElement(
        "span",
        "object-list-item-meta",
        omit(properties, "widest", "children"),
        () => [text.sm, styles.itemMeta, properties.widest !== undefined && styles.column],
        {
            get children() {
                return (
                    <Show when={properties.widest} fallback={properties.children}>
                        {(widest) => (
                            <>
                                {/* Value, over room as wide as the column's widest */}
                                <span {...style.attrs(styles.columnValue)}>
                                    {properties.children}
                                </span>
                                <span aria-hidden="true" {...style.attrs(styles.columnRoom)}>
                                    {widest()}
                                </span>
                            </>
                        )}
                    </Show>
                );
            },
        },
    );
}

/** Render a row's fold, then its icon or avatar with the checkbox in the same place. */
export function ObjectListItemControl(properties: {
    /** The icon or avatar. */
    readonly children: JSX.Element;
}): JSX.Element {
    const item = present(useContext(ItemContext), "a list's row around the control");

    return (
        <>
            <ObjectListItemFold />
            <span
                data-slot="object-list-item-control"
                {...style.attrs(controlMarker, styles.control)}
            >
                <span
                    data-slot="object-list-item-lead"
                    {...style.attrs(
                        styles.lead,
                        transition.reveal,
                        item.isSelected && styles.covered,
                    )}
                >
                    {properties.children}
                </span>
                <ObjectListItemCheck xstyle={styles.covering(item.depth)} />
            </span>
        </>
    );
}

/** Render the checkbox that selects the object of the row around it. */
export function ObjectListItemCheck(properties: {
    /** The place, a column of its own by default. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    const item = useContext(ItemContext);
    if (item === null) {
        throw new TypeError("an item check needs a list's row around it");
    }

    return (
        <span
            data-slot="object-list-item-check"
            {...style.attrs(
                styles.check,
                transition.reveal,
                properties.xstyle,
                item.isSelected && styles.shown,
                !item.isSelecting && styles.idle,
            )}
        >
            <Checkbox
                tabindex={-1}
                aria-label={item.label}
                checked={item.isSelected}
                onClick={(event) => item.onPick(event.shiftKey)}
                xstyle={styles.box}
            />
        </span>
    );
}

/** A group's heading the parts inside it read: its list and its group. */
interface ObjectListGroupHeaderValue {
    /** The list, as its heading reads it. */
    readonly state: Pick<
        ObjectListState<ObjectRow>,
        | "object"
        | "layout"
        | "count"
        | "isLabel"
        | "isCollapsed"
        | "toggle"
        | "picked"
        | "pickGroup"
    >;
    /** The group. */
    readonly group: ObjectGroup;
    /** The heading as people read it. */
    readonly label: string;
}

/** The heading around a part, null outside one. */
const HeadingContext = createContext<ObjectListGroupHeaderValue | null>(null);

/** The properties of a group's heading in a list of objects. */
export type ObjectListGroupHeaderProperties<Row extends ObjectRow> =
    ObjectListGroupHeaderCell<Row> & {
        /** The list. */
        readonly state: ObjectListState<Row>;
        /** The parts inside the heading's band, such as its fold, title and count. */
        readonly children: JSX.Element;
    };

/** Render a group's heading: a band over the rows that scroll under it, holding its parts. */
export function ObjectListGroupHeader<Row extends ObjectRow>(
    properties: ObjectListGroupHeaderProperties<Row>,
): JSX.Element {
    const rest = omit(properties, "state", "group", "children", "xstyle");

    return (
        <HeadingContext value={properties}>
            <GridListGroupHeader {...rest} xstyle={[text.sm, styles.heading, properties.xstyle]}>
                <div
                    data-slot="object-list-group-band"
                    onClick={(event) => {
                        // press the fold from anywhere on the band but its controls
                        const target = event.target;
                        if (target instanceof Element && target.closest(CONTROL) === null) {
                            event.currentTarget.querySelector<HTMLElement>(GROUP_FOLD)?.click();
                        }
                    }}
                    {...style.attrs(
                        bandMarker,
                        styles.band,
                        properties.group.outer !== undefined && styles.inner,
                        properties.state.isLabel(properties.group) && styles.label,
                    )}
                >
                    {properties.children}
                </div>
            </GridListGroupHeader>
        </HeadingContext>
    );
}

/** Render part of a group's heading. */
function GroupDetail(properties: { readonly children: JSX.Element }): JSX.Element {
    const heading = useHeading();

    return <Show when={!heading.state.isLabel(heading.group)}>{properties.children}</Show>;
}

/** Render the button that hides a group's objects or shows them. */
export function ObjectListGroupFold(): JSX.Element {
    const heading = useHeading();
    const isCollapsed = () => heading.state.isCollapsed(heading.group.key);

    return (
        <GroupDetail>
            <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={heading.label}
                aria-expanded={isCollapsed() ? "false" : "true"}
                data-slot="object-list-group-fold"
                xstyle={styles.fold}
                onClick={() => heading.state.toggle(heading.group.key)}
            >
                <Icon icon="chevron-down" xstyle={[styles.caret, isCollapsed() && styles.folded]} />
            </Button>
        </GroupDetail>
    );
}

/** Render the checkbox that selects every object of a group, or none of them. */
export function ObjectListGroupCheck(): JSX.Element {
    // check it where all are selected, and mark it where some are
    const locale = useLocale();
    const heading = useHeading();
    const picked = createMemo(() => heading.state.picked(heading.group.key));

    return (
        <GroupDetail>
            <span
                data-slot="object-list-group-check"
                data-picked={picked() === "none" ? undefined : ""}
                {...style.attrs(
                    styles.groupCheck,
                    transition.reveal,
                    picked() !== "none" && styles.shown,
                )}
            >
                <Checkbox
                    tabindex={-1}
                    aria-label={locale().render(t.context("action")`Select ${argument("group")}`, {
                        group: heading.label,
                    })}
                    checked={picked() === "all"}
                    indeterminate={picked() === "some"}
                    onCheckedChange={() => heading.state.pickGroup(heading.group.key)}
                />
            </span>
        </GroupDetail>
    );
}

/** Render a group's value, such as "In progress". */
export function ObjectListGroupTitle(): JSX.Element {
    const heading = useHeading();

    return (
        <span role="columnheader">
            <ObjectGroupTitle
                object={heading.state.object}
                layout={heading.state.layout}
                group={heading.group}
            />
        </span>
    );
}

/** Render how many objects a group has. */
export function ObjectListGroupCount(): JSX.Element {
    // write the count, nothing for a group not measured
    const heading = useHeading();
    const locale = useLocale();
    const count = () => {
        const objects = heading.state.count(heading.group);

        return objects === undefined ? undefined : locale().count(objects);
    };

    return (
        <GroupDetail>
            <AsyncBoundary fallback={null}>
                <span {...style.attrs(styles.count)}>{count()}</span>
            </AsyncBoundary>
        </GroupDetail>
    );
}

/** Render a total of a group's objects by its name in the layout's totals, none without a value. */
export function ObjectListGroupTotal(properties: {
    /** The layout's totals. */
    readonly totals: ObjectTotals;
    /** The total's name. */
    readonly name: string;
}): JSX.Element {
    // read the total of the heading's group as its field's value
    const heading = useHeading();
    const value = () => properties.totals.value(properties.name, heading.group);

    // load the total without holding back the rows, and leave out one the group has no value for
    return (
        <AsyncBoundary fallback={null}>
            <Show when={value() !== undefined}>
                <span data-slot="object-list-group-total" {...style.attrs(styles.count)}>
                    <Value type={properties.totals.type(properties.name)} value={value()} />
                </span>
            </Show>
        </AsyncBoundary>
    );
}

/** Render the button creating an object in a group, with the group's values. */
export function ObjectListGroupCreate(properties: {
    /** The action creating an object. */
    readonly action: Action;
}): JSX.Element {
    // start the object with the values the group gives
    const locale = useLocale();
    const context = useActionContext();
    const heading = useHeading();
    const defaults = () =>
        heading.state.object.defaults(heading.state.layout, context(), heading.group);
    const isAssignable = () =>
        heading.state.object.isAssignable(heading.state.layout, heading.group, context());

    return (
        <Show when={isAssignable()}>
            <span
                {...style.attrs(styles.create)}
                ref={place(() => new Place().with(creating(heading.state.object), defaults))}
            >
                <ActionButton
                    action={properties.action}
                    icon="plus"
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={locale().render(
                        t.context("action")`${argument("action")} in ${argument("group")}`,
                        { action: locale().render(properties.action.title), group: heading.label },
                    )}
                />
            </span>
        </Show>
    );
}

/** Read the group heading around a part. */
function useHeading(): ObjectListGroupHeaderValue {
    const heading = useContext(HeadingContext);
    if (heading === null) {
        throw new TypeError("a group heading part needs a group heading around it");
    }

    return heading;
}
