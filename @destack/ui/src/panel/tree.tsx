import { type Action, type ObjectRow, type ObjectType, TITLE_LINE } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, space, stroke, swatch } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    For,
    type JSX,
    onCleanup,
    Show,
    useActions,
    useAppearance,
    useEnvironment,
    useLocale,
    type Presence,
    untrack,
    useLocation,
    usePresencesOf,
    useSelection,
} from "@destack/view";
import { FrameBadge, useShell } from "@destack/view/frame";
import type { View } from "@destack/view/declare";
import { ActionButton } from "../action/action-button.tsx";
import { indentItems, moveItems, outdentItems } from "../action/action.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { INDENT } from "../disclosure/index.ts";
import { nest } from "../disclosure/nest.stylex.ts";
import { DragAnnouncer, Draggable, useDragManager } from "../drag/index.ts";
import { useObjectNavigation } from "../object-chip/index.ts";
import {
    Tree,
    TreeDroppable,
    TreeItem,
    TreeItemActions,
    TreeItemGroup,
    TreeItemIcon,
    TreeItemRow,
    TreeItemTitle,
    TreeItemToggle,
    type TreeMove,
    TreeProjection,
    type TreeNesting,
    type TreeRow,
} from "../tree/index.ts";
import { PanelMenuEnd } from "./end.tsx";
import { usePanelMenuListing } from "./listing.tsx";
import { LineText } from "../line-text/index.ts";

/** The identifiers of the rows open in a tree, as local storage stores them. */
const Expanded = schema.array(schema.string());

/** The styles of a listing's tree. */
const styles = style.create({
    tree: {
        position: "relative",
    },
    // color a row as the panel's other rows, muted until pointed at
    row: {
        color: {
            default: color.mutedForeground,
            ":hover": { default: null, [media.hover]: color.foreground },
        },
    },
    // color the shown object's row as the panel's active row
    shown: {
        color: color.foreground,
    },
    // draw the line a dragged row lands on, indented to its depth
    drop: (top: number, depth: number) => ({
        position: "absolute",
        top: `${String(top)}px`,
        insetInlineStart: `calc(${space.rowInset} + ${nest.inset} + ${String(depth)} * ${INDENT})`,
        insetInlineEnd: 0,
        height: stroke.ring,
        marginBlockStart: `calc(${stroke.ring} / -2)`,
        backgroundColor: swatch.accentMark,
        pointerEvents: "none",
    }),
});

/** Render the listing's objects as a tree under their parents, each opening its page. */
export function PanelMenuTree(properties: {
    /** The objects, each in its place among its siblings. */
    readonly rows: readonly ObjectRow[];
}): JSX.Element {
    // read the listing and the object shown
    const { view, type, own } = usePanelMenuListing();
    own(() => properties.rows.map(({ id }) => id));
    const route = present(view.showing(type), `the route showing a '${type.name}'`);
    const name = present(route.parameter(type), `the parameter taking a '${type.name}'`);
    const [location] = useLocation(view);
    const shown = () => (location().route === route ? location().objects[name]?.id : undefined);
    const navigation = useObjectNavigation();

    return (
        <ObjectTree
            view={view}
            type={type}
            rows={properties.rows}
            order="ascending"
            toggle="hover"
            creation={type.creation()}
            current={shown()}
            onPick={(row) => navigation.open(type.page(row), "here")}
        />
    );
}

/** Render the objects inside the open one as a tree, each selected in the open one by a press. */
export function PanelOutline(properties: {
    /** The view whose open object it outlines. */
    readonly view: View;
    /** The type of the objects. */
    readonly type: ObjectType;
    /** The objects, each in its place among its siblings. */
    readonly rows: readonly ObjectRow[];
    /** Whether the first object leads, or the last, as the front layer of a drawing does. */
    readonly order: ObjectTreeOrder;
}): JSX.Element {
    // share the selection with the open object and the inspector
    const selection = useSelection();
    const selected = () => {
        const [first, ...rest] = selection.items();

        return rest.length === 0 && first !== undefined && properties.type.isTypeOf(first)
            ? first.id
            : undefined;
    };

    return (
        <ObjectTree
            view={properties.view}
            type={properties.type}
            rows={properties.rows}
            order={properties.order}
            toggle="always"
            creation={undefined}
            current={selected()}
            onPick={(row) => selection.select([properties.type.reference(row.scope, row.id)])}
        />
    );
}

/** Whether a tree shows the first object at the top, or the last. */
export type ObjectTreeOrder = "ascending" | "descending";

/** Render objects as a tree under their parents, moved by drag and by keys. */
function ObjectTree(properties: {
    /** The view that stores the open rows. */
    readonly view: View;
    /** The objects' type. */
    readonly type: ObjectType;
    /** The objects, each in its place among its siblings. */
    readonly rows: readonly ObjectRow[];
    /** Whether the first object is at the top, or the last. */
    readonly order: ObjectTreeOrder;
    /** Whether a parent's caret shows beside its icon, or in its place on hover. */
    readonly toggle: "always" | "hover";
    /** The action creating an object inside a row, none for no button. */
    readonly creation: Action | undefined;
    /** The marked object, none for none. */
    readonly current: string | undefined;
    /** Handle a press on a row. */
    readonly onPick: (row: ObjectRow) => void;
}): JSX.Element {
    // read the marked row, and the type's move
    const { view, type, order } = untrack(() => properties);
    const shown = () => properties.current;
    const listed = createMemo(() =>
        order === "ascending" ? properties.rows : properties.rows.toReversed(),
    );
    const locale = useLocale();
    const actions = useActions();
    const appearance = useAppearance(type);
    const move = type.methods["move"] === undefined ? undefined : type.action("move");

    // nest the rows when the type nests in itself, else keep them all at the top
    const owner = type.parent?.object;
    const nesting: TreeNesting =
        owner !== undefined && owner !== "any" && owner.same(type) ? "tree" : "flat";
    const parentOf = (row: ObjectRow) => (nesting === "tree" ? parentRowOf(row) : null);

    // group the rows by identifier and by parent, in their order
    const byId = createMemo(() => new Map(listed().map((row) => [row.id, row])));
    const byParent = createMemo(() => Map.groupBy(listed(), parentOf));
    const rowOf = (id: string) => present(byId().get(id), `the '${type.name}' '${id}'`);

    // list the shown row and the rows above it
    const path = createMemo(
        (): string[] => {
            // walk up from the shown row
            const found: string[] = [];
            const id = shown();
            let row = id === undefined ? undefined : byId().get(id);
            while (row !== undefined) {
                found.push(row.id);
                const parent = parentOf(row);
                row = parent === null ? undefined : rowOf(parent);
            }

            return found;
        },
        {
            // keep the path while it has the same rows
            equals: (one, other) =>
                one.length === other.length && one.every((id, at) => id === other[at]),
        },
    );

    // store the rows a person opens in this view, and open those above each row shown
    const { storage } = useEnvironment();
    const key = `${view.name}.${type.name}.tree.expanded`;
    const stored = storage.local.getItem(key);
    const initial = stored === null ? [] : Expanded.parse(JSON.parse(stored));
    const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(
        (previous) => {
            // open the closed rows above the shown one
            const opened = previous ?? new Set(initial);
            const [, ...ancestors] = path();
            const closed = ancestors.filter((id) => !opened.has(id));

            return closed.length === 0 ? opened : new Set([...opened, ...closed]);
        },
        { ownedWrite: true },
    );
    const expand = (id: string, isExpanded: boolean) => {
        // add or remove the row
        setExpanded((previous) => {
            if (previous.has(id) === isExpanded) {
                return previous;
            }
            const next = new Set(previous);
            if (isExpanded) {
                next.add(id);
            } else {
                next.delete(id);
            }

            return next;
        });
    };
    createEffect(expanded, (next) => storage.local.setItem(key, JSON.stringify([...next])));

    // lay the shown rows out flat
    const rows = createMemo(() => {
        // walk each expanded row's children after it, depth first
        const flat: TreeRow[] = [];
        const walk = (parent: string | null, depth: number): void => {
            for (const row of byParent().get(parent) ?? []) {
                const children = byParent().get(row.id);
                const isExpanded = expanded().has(row.id);
                const lastChild = isExpanded ? null : (children?.at(-1)?.id ?? null);
                flat.push({ kind: "item", key: row.id, depth, lastChild });
                if (children !== undefined && isExpanded) {
                    walk(row.id, depth + 1);
                }
            }
        };
        walk(null, 0);

        return flat;
    });
    const projection = new TreeProjection(rows, nesting);

    // list the rows a closed row hides
    const below = (each: string): readonly string[] =>
        (byParent().get(each) ?? []).flatMap((row) => [row.id, ...below(row.id)]);
    const hiddenIn = (each: string) => (expanded().has(each) ? [] : below(each));

    // read who is on a row and its hidden rows, and its badge
    const presences = usePresencesOf(type);
    const shell = useShell();
    const presencesOn = (each: string): readonly Presence[] =>
        [each, ...hiddenIn(each)].flatMap((id) => presences().get(id) ?? []);
    const badgeOn = (each: string): FrameBadge | undefined =>
        FrameBadge.join([each, ...hiddenIn(each)].map((id) => shell?.badges()[id]));

    // move a row by the type's move
    let element: HTMLElement | undefined;
    const elements = new Map<string, HTMLElement>();
    const place = (target: TreeMove): void => {
        // read the type's move and the row
        const action = present(move, `the move of '${type.name}'`);
        const row = rowOf(target.key);

        // follow the sibling above it, or below it where the last object is at the top
        const siblings = (byParent().get(target.parent) ?? []).filter(
            (each) => each.id !== target.key,
        );
        const above = siblings.findIndex((each) => each.id === target.previous);
        const after = order === "ascending" ? target.previous : (siblings[above + 1]?.id ?? null);

        // move the row under its parent, after its sibling
        actions.start(action, element ?? null, {
            ...action.on([type.reference(row.scope, row.id)]),
            ...action.pick({
                parent: target.parent === null ? null : type.reference(row.scope, target.parent),
                after,
            }),
        });

        // open the new parent, so the moved row stays in view
        if (target.parent !== null) {
            expand(target.parent, true);
        }
    };

    // take dragged rows in the gaps between rows, where the type moves its objects
    const drags = useDragManager();
    const id = createUniqueId();
    const droppable =
        move === undefined
            ? undefined
            : new TreeDroppable(
                  {
                      id,
                      type: id,
                      projection,
                      element: () => element,
                      indent: INDENT,
                      gapAt: (offset) => gapAt(rows(), elements, element, offset),
                      label: (each) => TITLE_LINE.plain(appearance(rowOf(each)).title),
                      onMove: place,
                  },
                  drags.manager,
                  locale,
              );

    // move the focused row by the move keys
    onCleanup(
        actions.handle(moveItems, {
            isEnabled: (target) => move !== undefined && keyAt(target) !== undefined,
            accepts: ({ direction }, target) => {
                const each = keyAt(target);

                return (
                    each !== undefined &&
                    direction !== undefined &&
                    projection.move(each, direction, locale().direction) !== undefined
                );
            },
            run: ({ element: target, values }) => {
                const each = present(keyAt(target), "the row it moves");
                place(
                    present(
                        projection.move(each, values.direction, locale().direction),
                        "the place it moves to",
                    ),
                );
            },
        }),
    );

    // indent and outdent the focused row by tab and shift+tab
    for (const [action, direction] of [
        [indentItems, 1],
        [outdentItems, -1],
    ] as const) {
        const nested = (target: Element | null) => {
            const each = keyAt(target);

            return move === undefined || each === undefined
                ? undefined
                : projection.nest(each, direction);
        };
        onCleanup(
            actions.handle(action, {
                isEnabled: (target) => nested(target) !== undefined,
                run: ({ element: target }) =>
                    place(present(nested(target), "the place it nests to")),
            }),
        );
    }

    // place the line a drag lands on at its gap's top, past the last row at the end
    const line = createMemo(() => {
        const gap = droppable?.gap();
        if (gap === undefined || element === undefined) {
            return undefined;
        }

        return { top: gapTop(rows(), elements, element, gap.index), depth: gap.depth };
    });

    // render a row and, while open, the rows under it
    const Items = (each: { readonly parent: string | null }): JSX.Element => (
        <For each={byParent().get(each.parent) ?? []} keyed={(row) => row.id}>
            {(row) => {
                // drag the row by its identifier
                const identifier = untrack(() => row().id);
                onCleanup(() => elements.delete(identifier));
                const draggable =
                    droppable === undefined
                        ? undefined
                        : new Draggable(
                              {
                                  id: JSON.stringify([id, identifier]),
                                  item: identifier,
                                  type: id,
                                  kind: "move",
                                  label: () => TITLE_LINE.plain(appearance(row()).title),
                                  element: () =>
                                      elements.get(identifier)?.closest("li") ?? undefined,
                                  home: () => droppable.home(identifier),
                              },
                              drags.manager,
                          );
                const lifting = draggable?.attributes([" "]);

                return (
                    <TreeItem
                        value={row().id}
                        expanded={expanded().has(row().id)}
                        onExpandedChange={(isExpanded) => expand(row().id, isExpanded)}
                        {...(draggable === undefined || lifting === undefined
                            ? {}
                            : {
                                  ...draggable.pointerAttributes(),
                                  onKeyDown: lifting.onKeyDown,
                                  onBlur: lifting.onBlur,
                              })}
                    >
                        <TreeItemRow
                            ref={(created: HTMLElement) => void elements.set(identifier, created)}
                            xstyle={[styles.row, shown() === row().id && styles.shown]}
                        >
                            <Show
                                when={properties.toggle === "always"}
                                fallback={
                                    <TreeItemIcon>
                                        <ChoiceIcon
                                            choice={{ value: row().id, ...appearance(row()) }}
                                        />
                                    </TreeItemIcon>
                                }
                            >
                                <TreeItemToggle />
                                <ChoiceIcon choice={{ value: row().id, ...appearance(row()) }} />
                            </Show>
                            <TreeItemTitle>
                                <LineText text={appearance(row()).title} />
                            </TreeItemTitle>
                            <PanelMenuEnd
                                presences={presencesOn(row().id)}
                                badge={badgeOn(row().id)}
                            />
                            {/* New object inside, where the rows nest */}
                            <Show when={nesting === "tree" ? properties.creation : undefined}>
                                {(creation) => (
                                    <TreeItemActions>
                                        <ActionButton
                                            action={creation()}
                                            given={{
                                                parent: type.reference(row().scope, row().id),
                                            }}
                                            icon="plus"
                                            isIconOnly
                                            variant="ghost"
                                            size="sm"
                                        />
                                    </TreeItemActions>
                                )}
                            </Show>
                        </TreeItemRow>
                        <Show when={byParent().has(row().id)}>
                            <TreeItemGroup>
                                <Items parent={row().id} />
                            </TreeItemGroup>
                        </Show>
                    </TreeItem>
                );
            }}
        </For>
    );

    return (
        <>
            {/* Rows */}
            <Tree
                aria-label={locale().capitalize(locale().render(type.declared.title, { count: 2 }))}
                value={shown()}
                ref={(created: HTMLElement) => (element = created)}
                xstyle={styles.tree}
                onValueChange={(each) => properties.onPick(rowOf(each))}
                reference={(each) => {
                    const row = byId().get(each);

                    return row === undefined ? undefined : type.reference(row.scope, row.id);
                }}
            >
                <Items parent={null} />

                {/* Line a dragged row lands on */}
                <Show when={line()}>
                    {(at) => (
                        <li
                            data-slot="panel-menu-tree-drop"
                            aria-hidden="true"
                            {...style.attrs(styles.drop(at().top, at().depth))}
                        />
                    )}
                </Show>
            </Tree>

            {/* Announcements of drags */}
            <Show when={droppable !== undefined && !drags.isShared}>
                <DragAnnouncer manager={drags.manager} />
            </Show>
        </>
    );
}

/** Read the identifier of a row's parent, null at the top. */
function parentRowOf(row: ObjectRow): string | null {
    const parent = row["parent"];

    return parent === null ? null : ObjectReference.parse(parent).id;
}

/** Read the identifier of the row around an element, undefined outside one. */
function keyAt(element: Element | null): string | undefined {
    const item = element?.closest<HTMLElement>("[data-slot=tree-item]") ?? null;

    return item?.dataset["value"];
}

/** Read the gap nearest an offset from the tree's top: before the first row below it. */
function gapAt(
    rows: readonly TreeRow[],
    elements: ReadonlyMap<string, HTMLElement>,
    tree: HTMLElement | undefined,
    offset: number,
): number {
    // compare each shown row's middle with the offset
    const top = tree?.getBoundingClientRect().top ?? 0;
    const index = rows.findIndex((row) => {
        const bounds = elements.get(row.key)?.getBoundingClientRect();

        return bounds !== undefined && bounds.top - top + bounds.height / 2 > offset;
    });

    return index === -1 ? rows.length : index;
}

/** Read the top of a gap from the tree's top: its row's top, else the last row's bottom. */
function gapTop(
    rows: readonly TreeRow[],
    elements: ReadonlyMap<string, HTMLElement>,
    tree: HTMLElement,
    index: number,
): number {
    // measure the row after the gap, else the row before it
    const top = tree.getBoundingClientRect().top;
    const after = rows[index];
    const before = rows[index - 1];
    if (after !== undefined) {
        return (
            present(elements.get(after.key), "the row after a gap").getBoundingClientRect().top -
            top
        );
    } else if (before !== undefined) {
        return (
            present(elements.get(before.key), "the row before a gap").getBoundingClientRect()
                .bottom - top
        );
    }

    return 0;
}
