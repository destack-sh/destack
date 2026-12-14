import { Failure } from "@destack/error";
import { argument, t } from "@destack/locale";
import { creating, type ObjectRow, Place } from "@destack/object";
import * as style from "@destack/style";
import { motion, space } from "@destack/theme/tokens.stylex";
import {
    Errored,
    type JSX,
    Loading,
    Match,
    type ObjectViewQuery,
    place,
    Show,
    Switch,
    useLocale,
    useActionContext,
} from "@destack/view";
import { ViewState } from "@destack/view/declare";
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
import { Icon } from "../icon/index.ts";
import { Spinner } from "../spinner/index.ts";

/** The wait before a loading indicator shows: a response within 100 ms reads as instant. */
const LOADING_DELAY = "100ms";

/** The loading indicator as it appears, from nothing. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The styles of a query's status: its indicator, shown only once loading takes a while. */
const styles = style.create({
    loading: {
        display: "grid",
        placeItems: "center",
        padding: space[6],
        opacity: 0,
        animationName: appear,
        animationDuration: motion.durationShort,
        animationTimingFunction: motion.easingStandard,
        animationDelay: LOADING_DELAY,
        animationFillMode: "forwards",
    },
});

/** The properties of a query's status. */
export interface ObjectViewStatusProperties<Row extends ObjectRow> {
    /** The query whose objects the children show. */
    readonly query: ObjectViewQuery<Row>;
    /** What shows the objects, such as a list or a board. */
    readonly children: JSX.Element;
}

/** Render a query's objects, else why there are none: loading, failed, offline or empty. */
export function ObjectViewStatus<Row extends ObjectRow>(
    properties: ObjectViewStatusProperties<Row>,
): JSX.Element {
    // show what the view shows once there is any, else what the query's status says
    const query = () => properties.query;

    return (
        <Errored
            fallback={(thrown: () => unknown, reset: () => void) => (
                <ObjectViewError failure={Failure.of(thrown())} onRetry={reset} />
            )}
        >
            <Loading fallback={<ObjectViewLoading />}>
                <Switch>
                    {/* Rows, or the empty groups the view keeps */}
                    <Match when={!query().isEmpty()}>{properties.children}</Match>

                    {/* Waiting for the server, which may still send rows */}
                    <Match when={query().groups.status() === "pending"}>
                        <ObjectViewLoading />
                    </Match>

                    {/* Offline before the server answered */}
                    <Match when={query().groups.status() === "offline"}>
                        <ObjectViewOffline />
                    </Match>

                    {/* None */}
                    <Match when={true}>
                        <ObjectViewEmpty query={query()} />
                    </Match>
                </Switch>
            </Loading>
        </Errored>
    );
}

/** Render the indicator of a query still loading, once it takes longer than reads as instant. */
export function ObjectViewLoading(): JSX.Element {
    return (
        <div {...style.attrs(styles.loading)}>
            <Spinner />
        </div>
    );
}

/** Render the state a failure left a query in, and a retry where it may pass. */
export function ObjectViewError(properties: {
    /** The failure. */
    readonly failure: Failure;
    /** Read the query again. */
    readonly onRetry: () => void;
}): JSX.Element {
    // read how the state the failure left reads
    const locale = useLocale();
    const described = () => ViewState.describe(ViewState.of(properties.failure));

    return (
        <Empty role="alert">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <Icon icon="triangle-alert" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(described().title)}</EmptyTitle>
                <EmptyDescription>{locale().render(described().description)}</EmptyDescription>
            </EmptyHeader>
            <Show when={Failure.isTransient(properties.failure)}>
                <EmptyContent>
                    <Button variant="outline" onClick={() => properties.onRetry()}>
                        {locale().render(t.context("action")`Try again`)}
                    </Button>
                </EmptyContent>
            </Show>
        </Empty>
    );
}

/** Render a query offline before its server answered. */
export function ObjectViewOffline(): JSX.Element {
    const locale = useLocale();

    return (
        <Empty role="status">
            <EmptyHeader>
                <EmptyMedia variant="icon">
                    <Icon icon="cloud-off" />
                </EmptyMedia>
                <EmptyTitle>{locale().render(t.context("title")`Offline`)}</EmptyTitle>
                <EmptyDescription>
                    {locale().render(t`This shows once you are back online.`)}
                </EmptyDescription>
            </EmptyHeader>
        </Empty>
    );
}

/** Render why a query shows nothing: no objects, none matching the filter, or a narrow view. */
export function ObjectViewEmpty<Row extends ObjectRow>(properties: {
    /** The query. */
    readonly query: ObjectViewQuery<Row>;
}): JSX.Element {
    // read the type, the person's filter, and another view that hides less
    const locale = useLocale();
    const context = useActionContext();
    const query = () => properties.query;
    const type = () => query().catalog.type;
    const isFiltered = () => Object.keys(query().filter()).length > 0;
    const all = () =>
        query()
            .catalog.views()
            .find((view) => view.where === undefined && view.name !== query().name());

    return (
        <Empty role="status">
            <Switch>
                {/* None at all: the type, what it is, and its creation with the view's values */}
                <Match when={query().isNone()}>
                    <EmptyHeader>
                        <EmptyMedia variant="icon">
                            <Icon icon="inbox" />
                        </EmptyMedia>
                        <EmptyTitle>
                            {locale().render(t.context("title")`No ${argument("type")}`, {
                                type: locale().render(type().declared.title, { count: 0 }),
                            })}
                        </EmptyTitle>
                        <Show when={type().declared.description}>
                            {(description) => (
                                <EmptyDescription>
                                    {locale().render(description())}
                                </EmptyDescription>
                            )}
                        </Show>
                    </EmptyHeader>
                    <Show when={type().creation()}>
                        {(action) => (
                            <EmptyContent
                                ref={place(() =>
                                    new Place().with(
                                        creating(type()),
                                        type().defaults(query().view(), context()),
                                    ),
                                )}
                            >
                                <ActionButton action={action()} variant="outline" />
                            </EmptyContent>
                        )}
                    </Show>
                </Match>

                {/* None the person's filter matches */}
                <Match when={isFiltered()}>
                    <EmptyHeader>
                        <EmptyMedia variant="icon">
                            <Icon icon="search-x" />
                        </EmptyMedia>
                        <EmptyTitle>{locale().render(t.context("title")`No matches`)}</EmptyTitle>
                        <EmptyDescription>
                            {locale().render(t`Nothing matches the filter.`)}
                        </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                        <Button variant="outline" onClick={() => query().setFilter({})}>
                            {locale().render(t.context("action")`Clear filter`)}
                        </Button>
                    </EmptyContent>
                </Match>

                {/* None the view shows, and a view that hides less */}
                <Match when={true}>
                    <EmptyHeader>
                        <EmptyMedia variant="icon">
                            <Icon icon="list-filter" />
                        </EmptyMedia>
                        <EmptyTitle>
                            {locale().render(t.context("title")`Nothing in ${argument("view")}`, {
                                view: locale().render(query().view().title),
                            })}
                        </EmptyTitle>
                    </EmptyHeader>
                    <Show when={all()}>
                        {(view) => (
                            <EmptyContent>
                                <Button variant="outline" onClick={() => query().pick(view().name)}>
                                    {locale().render(view().title)}
                                </Button>
                            </EmptyContent>
                        )}
                    </Show>
                </Match>
            </Switch>
        </Empty>
    );
}
