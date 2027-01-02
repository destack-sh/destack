import type { SourceType } from "@destack/bridge/declare";
import { source } from "@destack/bridge/object";
import { Failure } from "@destack/error";
import { Place } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { size, space } from "@destack/theme/tokens.stylex";
import {
    createEffect,
    createMemo,
    For,
    type JSX,
    place,
    Show,
    untrack,
    useClient,
    useEnvironment,
    useSync,
} from "@destack/view";
import { usePageVisibility } from "@destack/view/primitives/page-visibility";
import { makeTaskLoop } from "@destack/view/primitives/timer";
import { Emblem } from "../emblem/index.ts";
import { Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle } from "../empty/index.ts";
import { Icon } from "../icon/index.ts";
import {
    problemOf,
    type SourceRow,
    SourceSolution,
    useSourceMessage,
    useSourceRequest,
    useSources,
    waitOf,
} from "./source.tsx";

/** The time between two updates of an open app, the shortest that the server allows. */
const POLL_MILLISECONDS = 30_000;

/** The styles of a notice. */
const styles = style.create({
    notice: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        minBlockSize: size[4],
        paddingInline: space[4],
        paddingBlock: space[1],
    },
    text: { flexGrow: 1, minInlineSize: 0 },
});

/** Keep an app's sources up to date while it shows, and tell their problems. */
export function ConnectionStatus(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** Whether the page shows none of their objects, false by default. */
    readonly isEmpty?: boolean;
}): JSX.Element {
    // follow the sources that the app declares
    const client = useClient({ source }, { refusals: "caller" });
    const sources = useSources(() => properties.definition, "read");

    // update them now and then while the person looks and the server answers
    const { clock } = useEnvironment();
    const isVisible = usePageVisibility();
    const { sync } = useSync();
    const isOnline = createMemo(() => sync().connection.status === "online");
    const poll = async (ids: readonly string[]) => {
        // wait for every answer, leaving a passing failure to the next round
        const polled = await Promise.allSettled(ids.map((id) => client.source.poll({ id })));
        for (const answer of polled) {
            if (answer.status === "rejected" && !Failure.isTransient(Failure.of(answer.reason))) {
                reportError(answer.reason);
            }
        }
    };
    createEffect(
        () =>
            isVisible() && isOnline()
                ? sources()
                      .map(({ id }) => id)
                      .join()
                : "",
        (ids) =>
            ids === ""
                ? undefined
                : makeTaskLoop(() => poll(ids.split(",")), POLL_MILLISECONDS, clock),
    );

    // group the sources with a problem by what they wait for
    const waits = () => [
        ...Map.groupBy(
            sources().filter((row) => problemOf(row) !== undefined),
            waitOf,
        ),
    ];

    // center the problem on a page without objects once every first listing failed
    const isCentered = () => {
        const unread = sources().filter(({ readAt }) => readAt === null);

        return (
            properties.isEmpty === true &&
            unread.length > 0 &&
            unread.every((row) => problemOf(row) !== undefined)
        );
    };

    // offer the sign-in for every refused source at once
    const request = useSourceRequest(
        untrack(() => properties.definition),
        sources,
    );

    return (
        <For each={waits()} keyed={([key]) => key}>
            {(each) => {
                const rows = (): readonly [SourceRow, ...SourceRow[]] => {
                    const [first, ...others] = each()[1];

                    return [present(first, "the first source of a wait"), ...others];
                };

                return (
                    <ConnectionStatusRow
                        sources={rows()}
                        definition={properties.definition}
                        request={request}
                        isCentered={isCentered() && rows()[0].readAt === null}
                    />
                );
            }}
        </For>
    );
}

/** Render the problem of sources with its solution. */
function ConnectionStatusRow(properties: {
    /** The sources with one wait. */
    readonly sources: readonly [SourceRow, ...SourceRow[]];
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The sign-in to an account. */
    readonly request: ReturnType<typeof useSourceRequest>;
    /** Whether it stands in the middle of the page, else in a line above the objects. */
    readonly isCentered: boolean;
}): JSX.Element {
    // read what they wait for
    const message = useSourceMessage(
        untrack(() => properties.definition),
        () => properties.sources,
    );
    const waiting = () => properties.sources[0];
    const mark = place(() => Place.current(source.reference(waiting().scope, waiting().id)));
    const solution = () => (
        <SourceSolution
            source={waiting()}
            request={properties.request}
            variant={properties.isCentered ? "default" : "outline"}
        />
    );

    return (
        <Show when={message()}>
            {(shown) => (
                <Show
                    when={properties.isCentered}
                    fallback={
                        <div role="status" ref={mark} {...style.attrs(text.sm, styles.notice)}>
                            <Icon icon="triangle-alert" />
                            <span {...style.attrs(styles.text)}>{shown()}</span>
                            {solution()}
                        </div>
                    }
                >
                    <Empty status="complete" role="status" ref={mark}>
                        <EmptyHeader>
                            <EmptyMedia>
                                <Emblem icon="triangle-alert" look="bare" />
                            </EmptyMedia>
                            <EmptyTitle>{shown()}</EmptyTitle>
                        </EmptyHeader>
                        <EmptyContent>{solution()}</EmptyContent>
                    </Empty>
                </Show>
            )}
        </Show>
    );
}
