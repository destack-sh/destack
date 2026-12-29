import { argument, type Message, t } from "@destack/locale";
import { type Action, type ObjectRow, type ObjectType, Place } from "@destack/object";
import { present } from "@destack/schema";
import type * as style from "@destack/style";
import {
    createContext,
    createUniqueId,
    type JSX,
    place,
    type QueryStatus,
    Show,
    untrack,
    useAction,
    useActions,
    useAppearance,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { LineText } from "../line-text/index.ts";
import { LinkList, LinkListItem, LinkListItemTitle } from "../link-list/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectCompletion } from "../object-completion/index.ts";
import { ObjectItemFields } from "../object-item/index.ts";
import { mergeProperties } from "../render/index.ts";
import {
    Section,
    SectionActions,
    SectionCount,
    SectionHeader,
    SectionTitle,
} from "../section/index.ts";
import { Sortable, SortableContainer, SortableItem, type SortableMove } from "../sortable/index.ts";

/** The object the nearest children are in. */
interface ObjectChildrenState {
    /** The object's type, nested in itself. */
    readonly object: ObjectType;
    /** What an object inside another is called. */
    readonly title: Message;
    /** Read the object. */
    readonly parent: () => ObjectRow;
    /** Read the action adding one, none where the person may not. */
    readonly addition: () => Action | undefined;
    /** The kind of item a list of them sorts. */
    readonly sorting: string;
}

/** The object the nearest children are in, none outside any. */
const ObjectChildrenContext = createContext<ObjectChildrenState | undefined>(undefined);

/** Read the object the nearest children are in. */
function useObjectChildren(): ObjectChildrenState {
    return present(useContext(ObjectChildrenContext), "the object the children are in");
}

/** The properties of the section of the objects inside one. */
export interface ObjectChildrenProperties {
    /** The object's type, nested in itself. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The heading and the objects, else the button adding the first. */
    readonly children: JSX.Element;
}

/** Render the section of the objects directly inside one of their type. */
export function ObjectChildren(properties: ObjectChildrenProperties): JSX.Element {
    // refuse a type not nested in itself
    const { object } = untrack(() => properties);
    const { parent } = object;
    if (parent === undefined || parent.object === "any" || !parent.object.same(object)) {
        throw new TypeError(`object '${object.name}' is invalid: not nested in itself`);
    }

    // offer to add one unless refused or locked
    const { clock } = useEnvironment();
    const creation = object.creation();
    const creating = useAction(() =>
        creation === undefined
            ? undefined
            : {
                  action: creation,
                  given: { parent: object.reference(properties.row.scope, properties.row.id) },
                  isFollowed: false,
              },
    );
    const state: ObjectChildrenState = {
        object,
        title: parent.title,
        sorting: createUniqueId(),
        parent: () => properties.row,
        addition: () =>
            creating.isPermitted() === false ||
            object.lifecycle.isLocked(properties.row, clock.now())
                ? undefined
                : creation,
    };

    return (
        <ObjectChildrenContext value={state}>
            <AsyncBoundary>
                <Section>{properties.children}</Section>
            </AsyncBoundary>
        </ObjectChildrenContext>
    );
}

/** Render the heading: what the objects are called, how many there are and a button to add one. */
export function ObjectChildrenHeader(properties: {
    /** The objects. */
    readonly rows: readonly ObjectRow[];
    /** Whether the objects are whole, which their number waits for. */
    readonly status: QueryStatus;
    /** The styles of the heading's title, those of a section's by default. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    const { title } = useObjectChildren();
    const locale = useLocale();

    return (
        <SectionHeader>
            <SectionTitle xstyle={properties.xstyle}>
                {locale().capitalize(locale().render(title, { count: 2 }))}
            </SectionTitle>
            <Show when={properties.status !== "pending"}>
                <ObjectChildrenCount rows={properties.rows} />
            </Show>
            <SectionActions data-edge="end">
                <ObjectChildrenAdd isIconOnly />
            </SectionActions>
        </SectionHeader>
    );
}

/** Render how many objects there are, with the completed ones where the type completes any. */
function ObjectChildrenCount(properties: {
    /** The objects. */
    readonly rows: readonly ObjectRow[];
}): JSX.Element {
    // leave out those ended without completing, such as canceled ones
    const { object } = useObjectChildren();
    const locale = useLocale();
    const completed = () => properties.rows.filter((row) => object.isCompleted(row));
    const open = () => properties.rows.filter((row) => !object.isFinished(row));
    const total = () => completed().length + open().length;

    return (
        <SectionCount>
            <ObjectCompletion
                completed={completed().length}
                total={object.isCompletable ? total() : 0}
            >
                {locale().number(properties.rows.length)}
            </ObjectCompletion>
        </SectionCount>
    );
}

/** Render the button adding an object, nothing where the person may not add one. */
export function ObjectChildrenAdd(properties: {
    /** Whether it shows only its icon, as in the heading. */
    readonly isIconOnly?: boolean;
}): JSX.Element {
    // add it inside the object
    const { object, title, parent, addition } = useObjectChildren();
    const locale = useLocale();
    const given = () => ({ parent: object.reference(parent().scope, parent().id) });
    const label = () =>
        locale().render(t.context("action")`Add ${argument("type")}`, {
            type: locale().render(title, { count: 1 }),
        });

    return (
        <Show when={addition()}>
            {(action) => (
                <Show
                    when={properties.isIconOnly}
                    fallback={
                        <ActionButton action={action()} given={given()} variant="quiet" icon="plus">
                            {label()}
                        </ActionButton>
                    }
                >
                    <ActionButton
                        action={action()}
                        given={given()}
                        icon="plus"
                        isIconOnly
                        variant="ghost"
                        size="sm"
                        aria-label={label()}
                    />
                </Show>
            )}
        </Show>
    );
}

/** Render the objects as a list, each dragged to another place where the type orders them. */
export function ObjectChildrenList(properties: {
    /** The objects. */
    readonly children: JSX.Element;
}): JSX.Element {
    // move a dragged object after its new sibling by the type's move
    const { object, parent, sorting } = useObjectChildren();
    const actions = useActions();
    let element: HTMLElement | undefined;
    const reorder = (moved: SortableMove) => {
        const action = present(object.movement(), `the move of '${object.name}'`);
        const { scope, id } = parent();
        actions.start(action, element ?? null, {
            ...action.on([object.reference(scope, moved.id)]),
            parent: object.reference(scope, id),
            ...action.pick({ after: moved.previous ?? null }),
        });
    };

    return (
        <Sortable onMove={reorder}>
            <SortableContainer
                id={sorting}
                accepts={[sorting]}
                render={(attributes) => (
                    <LinkList
                        {...mergeProperties(attributes, {
                            ref: (each: HTMLElement) => (element = each),
                        })}
                    />
                )}
            >
                {properties.children}
            </SortableContainer>
        </Sortable>
    );
}

/** The properties of one object inside another. */
export interface ObjectChildrenItemProperties {
    /** The object. */
    readonly row: ObjectRow;
    /** What shows after its title, such as its fields, nothing by default. */
    readonly children?: JSX.Element;
    /** The styles of its row, those of a list by default. */
    readonly xstyle?: style.Styles;
}

/** Render one object: its icon and title, linking its page. */
export function ObjectChildrenItem(properties: ObjectChildrenItemProperties): JSX.Element {
    // open the object where a frame around opens objects
    const { object, addition, sorting } = useObjectChildren();
    const isOrdered = object.order !== undefined && object.movement() !== undefined;
    const appearance = useAppearance(object);
    const navigation = useContext(ObjectNavigationContext);
    const reference = () => object.reference(properties.row.scope, properties.row.id);

    return (
        <SortableItem
            id={properties.row.id}
            type={sorting}
            disabled={!isOrdered || addition() === undefined}
            activator="item"
            sensors={["pointer"]}
        >
            <LinkListItem
                ref={place(() => Place.current(reference()))}
                choice={{ value: properties.row.id, ...appearance(properties.row) }}
                xstyle={properties.xstyle}
            >
                <LinkListItemTitle link={navigation?.link(reference())}>
                    <LineText text={appearance(properties.row).title} />
                </LinkListItemTitle>
                {properties.children}
            </LinkListItem>
        </SortableItem>
    );
}

/** Render the fields of an object's card that tell something its parent does not. */
export function ObjectChildrenItemFields(properties: {
    /** The object. */
    readonly row: ObjectRow;
}): JSX.Element {
    const { object, parent } = useObjectChildren();

    return <ObjectItemFields object={object} row={properties.row} parent={parent()} />;
}
