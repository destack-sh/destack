import { source } from "@destack/bridge/object";
import { argument, plural, t } from "@destack/locale";
import type { IconName } from "@destack/icon";
import { AsyncBoundary } from "../boundary/index.ts";
import { creating, type ObjectRow, type ObjectType, Place } from "@destack/object";
import {
    type JSX,
    Match,
    type LayoutQuery,
    onCleanup,
    place,
    Show,
    Switch,
    untrack,
    useActionContext,
    useActions,
    useClient,
    useLocale,
    useMount,
    useQuery,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { Button } from "../button/index.ts";
import {
    Empty,
    EmptyContent,
    EmptyDescription,
    EmptyHeader,
    EmptyMedia,
    EmptyTitle,
} from "../empty/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Loader } from "../loader/index.ts";
import { problemOf } from "../connection/index.ts";
import { Spinner } from "../spinner/index.ts";
import { useIsSection } from "../section/index.ts";
import { ViewErrored } from "../view-state/index.ts";
import { LAYOUT_PHASES } from "./phase.tsx";

/** The text of a first listing, with how much arrived. */
const PROGRESS = t`${plural(argument("count"), { one: "# item", other: "# items" })} so far`;

/** The properties of a layout's content. */
export interface ObjectLayoutContentProperties<Row extends ObjectRow> {
    /** The query whose objects the children show. */
    readonly query: LayoutQuery<Row>;
    /** What shows the objects, such as a list or a board. */
    readonly children: JSX.Element;
}

/**
 * Render a query's objects, else why there are none: loading, failed, offline or empty.
 *
 * Outside a section, the objects are the list of the page, which the inspector shows.
 */
export function ObjectLayoutContent<Row extends ObjectRow>(
    properties: ObjectLayoutContentProperties<Row>,
): JSX.Element {
    // show what the layout shows once there is any, else what the query's status says
    const query = () => properties.query;

    // list its objects as the page's own, unless a section of the page shows them
    if (!useIsSection()) {
        untrack(query).register();
    }

    // offer creating the layout's objects with the values it shows
    const actions = useActions();
    const context = useActionContext();
    onCleanup(
        actions.place(() => {
            const type = query().catalog.type;

            return new Place().with(creating(type), () =>
                type.defaults(query().layout(), context()),
            );
        }),
    );

    return (
        <AsyncBoundary fallback={<Loader />} failure={ViewErrored}>
            {/* Rows, or the empty groups the layout keeps */}
            <Show when={!query().isEmpty()} fallback={<ObjectLayoutEmpty query={query()} />}>
                {properties.children}
            </Show>
        </AsyncBoundary>
    );
}

/** Render why a query shows nothing, once the sources of its package were read. */
export function ObjectLayoutEmpty<Row extends ObjectRow>(properties: {
    /** The query. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    const mount = useMount();
    const isSourced = () => mount().relations.objects.some((type) => type.same(source));

    return (
        <Show when={isSourced()} fallback={<ObjectLayoutReason query={properties.query} />}>
            <ObjectLayoutSources
                type={properties.query.catalog.type}
                icon={properties.query.layout().icon}
            >
                <ObjectLayoutReason query={properties.query} />
            </ObjectLayoutSources>
        </Show>
    );
}

/** Render what is inside once each source of a type's package was read. */
function ObjectLayoutSources(properties: {
    /** The type. */
    readonly type: ObjectType;
    /** The icon of the layout, the type's by default. */
    readonly icon: IconName | undefined;
    /** What shows once they were read. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the sources without a complete listing
    const client = useClient({ source });
    const unread = useQuery(() =>
        client.source.findMany({
            where: {
                readAt: { isNull: true },
                endedAt: { isNull: true },
                suspendedAt: { isNull: true },
            },
        }),
    );
    const own = () =>
        unread().filter(({ definition }) => definition.packageId === properties.type.package.id);
    const running = () => own().filter((row) => problemOf(row) === undefined);
    const count = () => running().reduce((sum, row) => sum + (row.count ?? 0), 0);

    // leave the text to the problem where every listing failed
    return (
        <Show when={unread.status() !== "pending"} fallback={<Loader />}>
            <Show
                when={running().length > 0}
                fallback={<Show when={own().length === 0}>{properties.children}</Show>}
            >
                <ObjectLayoutImport type={properties.type} icon={properties.icon} count={count()} />
            </Show>
        </Show>
    );
}

/** Render that the first objects of a type come in, with how much arrived. */
function ObjectLayoutImport(properties: {
    /** The type. */
    readonly type: ObjectType;
    /** The icon of the layout, the type's by default. */
    readonly icon: IconName | undefined;
    /** The number of records that arrived. */
    readonly count: number;
}): JSX.Element {
    // title it by the type's objects
    const locale = useLocale();
    const declared = () => properties.type.declared;
    const title = () =>
        locale().render(t.context("title")`Getting your ${argument("objects")}`, {
            objects: { ...declared().title, values: { count: 2 } },
        });

    return (
        <Empty status="complete" role="status">
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon={properties.icon ?? declared().icon ?? "inbox"} look="bare" />
                </EmptyMedia>
                <EmptyTitle>{title()}</EmptyTitle>
                <EmptyDescription>
                    <Show when={properties.count > 0} fallback={<Spinner />}>
                        {locale().render(PROGRESS, { count: properties.count })}
                    </Show>
                </EmptyDescription>
            </EmptyHeader>
        </Empty>
    );
}

/** Render the reason: no objects, none matching the filter, or a narrow layout. */
function ObjectLayoutReason<Row extends ObjectRow>(properties: {
    /** The query. */
    readonly query: LayoutQuery<Row>;
}): JSX.Element {
    // read the type, the person's filter, and another layout that hides less
    const locale = useLocale();
    const context = useActionContext();
    const query = () => properties.query;
    const type = () => query().catalog.type;
    const isFiltered = () => Object.keys(query().filter()).length > 0;
    const all = () =>
        query()
            .catalog.layouts()
            .find((layout) => layout.where === undefined && layout.name !== query().name());

    // find the parent that objects need, for a type that people cannot create
    const parent = () => {
        const { parent: declared } = type();
        const isNeeded =
            type().creation() === undefined && declared !== undefined && !declared.optional;

        return !isNeeded || declared.object === "any" ? undefined : declared.object;
    };

    // offer the creation with the values of the layout
    const creation = () => (
        <ObjectLayoutNone type={type()}>
            <Show when={type().creation()}>
                {(action) => (
                    <EmptyContent
                        ref={place(() =>
                            new Place().with(creating(type()), () =>
                                type().defaults(query().layout(), context()),
                            ),
                        )}
                    >
                        <ActionButton action={action()} variant="outline" />
                    </EmptyContent>
                )}
            </Show>
        </ObjectLayoutNone>
    );

    return (
        <Empty status={query().groups.status()} role="status">
            <Switch>
                {/* None in the trash, archive or templates the layout shows */}
                <Match when={query().phase()}>
                    {(phase) => (
                        <EmptyHeader>
                            <EmptyMedia>
                                <Emblem icon={LAYOUT_PHASES[phase()].icon} look="bare" />
                            </EmptyMedia>
                            <EmptyTitle>{locale().render(LAYOUT_PHASES[phase()].empty)}</EmptyTitle>
                        </EmptyHeader>
                    )}
                </Match>

                {/* None at all: the type, what it is, and its creation with the layout's values */}
                <Match when={query().isNone()}>
                    <Show when={parent()} fallback={creation()}>
                        {(needed) => (
                            <ObjectLayoutParent parent={needed()}>{creation()}</ObjectLayoutParent>
                        )}
                    </Show>
                </Match>

                {/* None the person's filter matches */}
                <Match when={isFiltered()}>
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="search" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>{locale().render(type().empty("filter"))}</EmptyTitle>
                    </EmptyHeader>
                    <EmptyContent>
                        <Button variant="outline" onClick={() => query().setFilter({})}>
                            {locale().render(t.context("action")`Clear filter`)}
                        </Button>
                    </EmptyContent>
                </Match>

                {/* None the layout shows, and a layout that hides less */}
                <Match when={true}>
                    <EmptyHeader>
                        <EmptyMedia>
                            <Emblem icon="funnel" look="bare" />
                        </EmptyMedia>
                        <EmptyTitle>
                            {locale().render(t.context("title")`Nothing in ${argument("layout")}`, {
                                layout: locale().render(query().layout().title),
                            })}
                        </EmptyTitle>
                    </EmptyHeader>
                    <Show when={all()}>
                        {(layout) => (
                            <EmptyContent>
                                <Button
                                    variant="outline"
                                    onClick={() => query().pick(layout().name)}
                                >
                                    {locale().render(layout().title)}
                                </Button>
                            </EmptyContent>
                        )}
                    </Show>
                </Match>
            </Switch>
        </Empty>
    );
}

/** Render that there are no objects of a type: its icon, its title and what it is. */
function ObjectLayoutNone(properties: {
    /** The type. */
    readonly type: ObjectType;
    /** What a person can do about it. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();
    const declared = () => properties.type.declared;

    return (
        <>
            <EmptyHeader>
                <EmptyMedia>
                    <Emblem icon={declared().icon ?? "inbox"} look="bare" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(properties.type.empty("none"))}</EmptyTitle>
                <Show when={declared().description}>
                    {(description) => (
                        <EmptyDescription>{locale().render(description())}</EmptyDescription>
                    )}
                </Show>
            </EmptyHeader>
            {properties.children}
        </>
    );
}

/** Render that the parent which objects need is missing, else what is inside. */
function ObjectLayoutParent(properties: {
    /** The type of the parent. */
    readonly parent: ObjectType;
    /** What shows once there is a parent. */
    readonly children: JSX.Element;
}): JSX.Element {
    // look for one parent
    const type = untrack(() => properties.parent);
    const client = useClient({ parent: type });
    const parents = useQuery(() => client.parent.findMany({ limit: 1 }));

    return (
        <Show
            when={parents().length === 0 ? type.creation() : undefined}
            fallback={properties.children}
        >
            {(action) => (
                <ObjectLayoutNone type={type}>
                    <EmptyContent>
                        <ActionButton action={action()} />
                    </EmptyContent>
                </ObjectLayoutNone>
            )}
        </Show>
    );
}
