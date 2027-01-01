import type { Message } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import { type Action, ObjectRow, type ObjectType, TITLE_LINE } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { isSameList, present, schema } from "@destack/schema";
import { state } from "@destack/theme/state";
import * as style from "@destack/style";
import { color, space, stroke, swatch } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    For,
    handle,
    type JSX,
    onCleanup,
    Show,
    useActions,
    useAppearance,
    useClient,
    useEnvironment,
    useLocale,
    type Presence,
    type QueryStatus,
    untrack,
    useLocation,
    usePresencesOf,
    useQuery,
    useSelection,
} from "@destack/view";
import { ObjectPath } from "@destack/view/declare";
import { FrameBadge, useShell } from "@destack/view/frame";
import { ActionButton } from "../action/action-button.tsx";
import { indentItems, moveItems, outdentItems } from "../action/action.ts";
import { ObjectRowIcon } from "../avatar/index.ts";
import {
    ObjectItemTitle,
    ObjectItemEditor,
    ObjectItemEditorContext,
} from "../object-header/index.ts";
import { INDENT, indentAt } from "../disclosure/index.ts";
import { nest } from "../disclosure/nest.stylex.ts";
import {
    DragAnnouncer,
    Draggable,
    useDragManager,
    useDragOpen,
    useObjectDraggable,
} from "../drag/index.ts";
import { useFrame } from "../frame/context.ts";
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
import { PanelGroupCollapsible } from "./group.tsx";
import { usePanelMenuListing, usePanelMenuObjects } from "./listing.tsx";

/** The identifiers of the rows open in a tree, as local storage stores them. */
const Expanded = schema.array(schema.string());

/** The styles of a listing's tree. */
const styles = style.create({
    tree: {
        position: "relative",
    },
    // color the shown object's row as the panel's active row
    shown: {
        color: color.foreground,
    },
    // draw the line a dragged row lands on, indented to its depth
    drop: (top: number, depth: number) => ({
        position: "absolute",
        top: `${String(top)}px`,
        insetInlineStart: `calc(${space.rowInset} + ${nest.inset} + ${indentAt(depth)})`,
        insetInlineEnd: 0,
        height: stroke.ring,
        marginBlockStart: `calc(${stroke.ring} / -2)`,
        backgroundColor: swatch.accentMark,
        pointerEvents: "none",
    }),
});

/** Render the listing's objects as a tree under their parents, each opening its page. */
export function PanelMenuTree(): JSX.Element {
    // read the listing's objects and the one shown
    const { type } = usePanelMenuListing();
    const view = useFrame();
    const rows = usePanelMenuObjects();
    const route = present(view.showing(type), `the route showing a '${type.name}'`);
    const name = present(route.parameter(type), `the parameter taking a '${type.name}'`);
    const [location] = useLocation(view);
    const shown = () => (location().route === route ? location().objects[name]?.id : undefined);
    const navigation = useObjectNavigation();

    return (
        <ObjectTree
            type={type}
            rows={rows()}
            status={rows.status()}
            order="ascending"
            toggle="hover"
            creation={type.creation()}
            current={shown()}
            isOpening
            onPick={(row) => navigation.open(type.page(row), "here")}
        />
    );
}

/** The properties of an outline of the open object. */
export interface PanelOutlineProperties {
    /** The type of the objects it outlines. */
    readonly type: ObjectType;
    /** The field referencing the open object from them. */
    readonly field: string;
    /** The title above them, as people call them here. */
    readonly title: Message;
    /** Whether the first object leads, or the last, as the front layer of a drawing does. */
    readonly order: ObjectTreeOrder;
}

/** Render the objects inside the open one as a tree, once there are any. */
export function PanelOutline(properties: PanelOutlineProperties): JSX.Element {
    // find the open object of the type the field references
    const { type, field } = untrack(() => properties);
    const target = present(type.fields[field]?.target, `the target of '${type.name}.${field}'`)();
    const [location] = useLocation(useFrame());
    const open = createMemo(() =>
        Object.values(location().objects).find((each) => target.isTypeOf(each)),
    );

    return (
        <For each={[open()].filter((each) => each !== undefined)} keyed={(each) => each.id}>
            {(object) => (
                <AsyncBoundary ungranted="show" fallback={null}>
                    <Outline {...properties} object={object()} />
                </AsyncBoundary>
            )}
        </For>
    );
}

/** Render the objects inside one object, each selected in it by a press. */
function Outline(
    properties: PanelOutlineProperties & {
        /** The object. */
        readonly object: ObjectReference;
    },
): JSX.Element {
    // follow the objects inside it
    const { type, field } = untrack(() => properties);
    const client = useClient({ objects: type });
    const found = useQuery(() =>
        client.objects.findMany({ where: { [field]: { id: properties.object.id } } }),
    );
    const rows = createMemo(() => found().map((row) => ObjectRow.of(row)));

    // share the selection with the open object and the inspector
    const selection = useSelection();
    const selected = () => {
        const [first, ...rest] = selection.items();

        return rest.length === 0 && first !== undefined && type.isTypeOf(first)
            ? first.id
            : undefined;
    };

    return (
        <Show when={rows().length > 0}>
            <PanelGroupCollapsible name={type.name} title={properties.title}>
                <ObjectTree
                    type={type}
                    rows={rows()}
                    status={found.status()}
                    order={properties.order}
                    toggle="always"
                    creation={undefined}
                    current={selected()}
                    isOpening={false}
                    onPick={(row) => selection.select([type.reference(row.scope, row.id)])}
                />
            </PanelGroupCollapsible>
        </Show>
    );
}

/** Whether a tree shows the first object at the top, or the last. */
export type ObjectTreeOrder = "ascending" | "descending";

/** Render objects as a tree under their parents, moved by drag and by keys. */
export function ObjectTree(properties: {
    /** The objects' type. */
    readonly type: ObjectType;
    /** The objects, each in its place among its siblings. */
    readonly rows: readonly ObjectRow[];
    /** Whether the rows are complete: a row without its parent shows only then. */
    readonly status: QueryStatus;
    /** Whether the first object is at the top, or the last. */
    readonly order: ObjectTreeOrder;
    /** Whether a parent's caret shows beside its icon, or in its place on hover. */
    readonly toggle: "always" | "hover";
    /** The action creating an object inside a row, none for no button. */
    readonly creation: Action | undefined;
    /** The marked object, none for none. */
    readonly current: string | undefined;
    /** Whether a press on a row opens a place, as a drag waiting over the row does too. */
    readonly isOpening: boolean;
    /** Handle a press on a row. */
    readonly onPick: (row: ObjectRow) => void;
}): JSX.Element {
    // read the marked row, and the type's move
    const { type, order } = untrack(() => properties);
    const view = useFrame();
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
    const isOrdered = nesting === "tree" && type.ordering?.within.includes("parentId") === true;

    // group the rows by identifier, in their order
    const byId = createMemo(() => new Map(listed().map((row) => [row.id, row])));

    // show a row at the top if its parent is absent once all rows are here
    const isPending = createMemo(() => properties.status === "pending");
    const parentOf = (row: ObjectRow) => {
        const parent = nesting === "tree" ? parentRowOf(row) : null;

        return parent === null || isPending() || byId().has(parent) ? parent : null;
    };
    const isOrphan = (row: ObjectRow) => parentOf(row) !== parentRowOf(row);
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
                row = parent === null ? undefined : byId().get(parent);
            }

            return found;
        },
        { equals: isSameList },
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
                flat.push({
                    kind: "item",
                    key: row.id,
                    depth,
                    lastChild,
                    isOrderedInParent: isOrdered && parentRowOf(row) !== null,
                });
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
        const siblings = (byParent().get(target.parent ?? null) ?? []).filter(
            (each) => each.id !== target.key && !(isOrdered && isOrphan(each)),
        );
        const above = siblings.findIndex((each) => each.id === target.previous);
        const after = order === "ascending" ? target.previous : (siblings[above + 1]?.id ?? null);

        // move the row under its parent, after its sibling
        actions.start(action, element ?? null, {
            ...action.on([type.reference(row.scope, row.id)]),
            ...action.pick({
                after,
                // give the parent, unless it stays under its own
                ...(target.parent === undefined
                    ? {}
                    : {
                          parent:
                              target.parent === null
                                  ? null
                                  : type.reference(row.scope, target.parent),
                      }),
            }),
        });

        // open the new parent, so the moved row stays in view
        if (typeof target.parent === "string") {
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
    const moving = handle(moveItems, {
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
    });

    // edit an item in place
    const editor = new ObjectItemEditor((target) => {
        const each = keyAt(target);
        const row = each === undefined ? undefined : byId().get(each);

        return row === undefined ? undefined : { object: type, row };
    });

    // indent and outdent the focused row by tab and shift+tab
    const nestings = (
        [
            [indentItems, 1],
            [outdentItems, -1],
        ] as const
    ).map(([action, direction]) => {
        const nested = (target: Element | null) => {
            const each = keyAt(target);

            return move === undefined || each === undefined
                ? undefined
                : projection.nest(each, direction);
        };

        return handle(action, {
            isEnabled: (target) => nested(target) !== undefined,
            run: ({ element: target }) => place(present(nested(target), "the place it nests to")),
        });
    });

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
                const opening = untrack(() => properties.isOpening) ? useDragOpen() : {};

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
                            {...{
                                [ObjectPath.attribute]: ObjectPath.of(
                                    type.reference(row().scope, row().id),
                                ),
                            }}
                            {...useObjectDraggable()}
                            {...opening}
                            ref={(created: HTMLElement) => void elements.set(identifier, created)}
                            xstyle={[state.hoverText, shown() === row().id && styles.shown]}
                        >
                            <Show
                                when={properties.toggle === "always"}
                                fallback={
                                    <TreeItemIcon>
                                        <ObjectRowIcon object={type} row={row()} />
                                    </TreeItemIcon>
                                }
                            >
                                <TreeItemToggle />
                                <ObjectRowIcon object={type} row={row()} />
                            </Show>
                            <TreeItemTitle
                                onDblClick={({ currentTarget }) => editor.start(currentTarget)}
                            >
                                <ObjectItemTitle object={type} row={row()} />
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
        <ObjectItemEditorContext value={editor}>
            {/* Rows */}
            <Tree
                aria-label={locale().capitalize(locale().render(type.declared.title, { count: 2 }))}
                value={shown()}
                ref={[
                    (created: HTMLElement) => (element = created),
                    moving,
                    editor.reference,
                    ...nestings,
                ]}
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
        </ObjectItemEditorContext>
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
