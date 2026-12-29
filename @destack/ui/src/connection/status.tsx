import type { SourceType } from "@destack/bridge/declare";
import { source } from "@destack/bridge/object";
import { Failure } from "@destack/error";
import { Place } from "@destack/object";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, size, space } from "@destack/theme/tokens.stylex";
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
    useQuery,
    useSync,
} from "@destack/view";
import { usePageVisibility } from "@destack/view/primitives/page-visibility";
import { makeTaskLoop } from "@destack/view/primitives/timer";
import { Icon } from "../icon/index.ts";
import { Spinner } from "../spinner/index.ts";
import {
    problemOf,
    type SourceRow,
    SourceSolution,
    useSourceMessage,
    useSourceRequest,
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
        color: color.mutedForeground,
    },
    text: { flexGrow: 1, minInlineSize: 0 },
    problem: { color: color.foreground },
});

/** Keep an app's sources up to date while it shows, and tell what they wait for. */
export function ConnectionStatus(properties: {
    /** The app's source declaration. */
    readonly definition: SourceType;
}): JSX.Element {
    // follow the sources that the app declares
    const client = useClient({ source }, { refusals: "caller" });
    const { packageId, name } = untrack(() => properties.definition.reference);
    const all = useQuery(() =>
        client.source.findMany({
            where: { endedAt: { isNull: true }, suspendedAt: { isNull: true } },
        }),
    );
    const sources = () =>
        all().filter(
            ({ definition }) => definition.packageId === packageId && definition.name === name,
        );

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

    // group the sources by what they wait for
    const waits = () => [...Map.groupBy(sources(), waitOf)];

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
                    />
                );
            }}
        </For>
    );
}

/** Render how far a first listing is, or a problem, and nothing for a source up to date. */
function ConnectionStatusRow(properties: {
    /** The sources with one wait. */
    readonly sources: readonly [SourceRow, ...SourceRow[]];
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The sign-in to an account. */
    readonly request: ReturnType<typeof useSourceRequest>;
}): JSX.Element {
    // read what they wait for
    const message = useSourceMessage(
        untrack(() => properties.definition),
        () => properties.sources,
    );
    const waiting = () => properties.sources[0];

    return (
        <Show when={message()}>
            {(shown) => (
                <div
                    role="status"
                    ref={place(() =>
                        Place.current(source.reference(waiting().scope, waiting().id)),
                    )}
                    {...style.attrs(text.sm, styles.notice)}
                >
                    <Show when={problemOf(waiting())} fallback={<Spinner />}>
                        <Icon icon="triangle-alert" />
                    </Show>
                    <span
                        {...style.attrs(
                            styles.text,
                            problemOf(waiting()) !== undefined && styles.problem,
                        )}
                    >
                        {shown()}
                    </span>
                    <SourceSolution
                        source={waiting()}
                        request={properties.request}
                        variant="outline"
                    />
                </div>
            )}
        </Show>
    );
}
