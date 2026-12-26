import type { SourceType } from "@destack/bridge/declare";
import { source, SourceProblem, SYNCED_CONDITION } from "@destack/bridge/object";
import { installation } from "@destack/installation/object";
import { argument, type Message, plural, t } from "@destack/locale";
import { type Action, type FindResult, Place } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space } from "@destack/theme/tokens.stylex";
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
    useLocale,
    useQuery,
    useSync,
    useView,
} from "@destack/view";
import { usePageVisibility } from "@destack/view/primitives/page-visibility";
import { ActionButton } from "../action/index.ts";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Spinner } from "../spinner/index.ts";
import { useConnectionRequest } from "./request.ts";

/** The time between two updates of an open app, the shortest that the server allows. */
const POLL_MILLISECONDS = 30_000;

/** The styles of a notice. */
const styles = style.create({
    notice: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
        paddingInline: space[4],
        paddingBlock: space[2],
        color: color.mutedForeground,
    },
    text: { flexGrow: 1, minInlineSize: 0 },
});

/** A source as the app reads it. */
type SourceRow = FindResult<typeof source, typeof source>;

/** The problem of an account that needs a new sign-in. */
const UNAUTHORIZED: SourceProblem = "Unauthorized";

/** The text of the first listing, with how much arrived. */
const READING = t`Reading ${argument("title")}: ${plural(argument("count"), { one: "# item", other: "# items" })} so far`;

/** The text of each problem, with the action that solves it here. */
const PROBLEMS: Readonly<
    Record<SourceProblem, { readonly text: Message<"title">; readonly action?: Action }>
> = {
    Unreachable: {
        text: t`${argument("title")} does not answer. Trying again…`,
        action: source.action("refresh"),
    },
    Invalid: {
        text: t`${argument("title")} gives an answer that cannot be read.`,
        action: source.action("refresh"),
    },
    Unauthorized: { text: t`${argument("title")} needs a new sign-in.` },
    Forbidden: {
        text: t`The person who connected ${argument("title")} can no longer change it here.`,
    },
    Missing: {
        text: t`${argument("title")} is not there any more.`,
        action: source.action("unfollow"),
    },
    Emptied: {
        text: t`Most of ${argument("title")} is gone at its provider. Nothing was removed here.`,
        action: source.action("prune"),
    },
    Uninstalled: { text: t`The app that reads ${argument("title")} is not installed.` },
};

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
    const poll = () => {
        for (const { id } of untrack(sources)) {
            client.source.poll({ id }).then(undefined, reportError);
        }
    };
    createEffect(
        () =>
            isVisible() && isOnline()
                ? sources()
                      .map(({ id }) => id)
                      .join()
                : "",
        (ids) => {
            if (ids === "") {
                return undefined;
            }
            poll();
            const timer = clock.setInterval(poll, POLL_MILLISECONDS);

            return () => clock.clearInterval(timer);
        },
    );

    // tell once that an account needs a new sign-in, however much it fills
    const shown = () =>
        sources().filter((each, index, others) => {
            const account = accountOf(each);

            return (
                account === undefined ||
                others.findIndex((other) => accountOf(other) === account) === index
            );
        });

    // sign in to it at the bridge, then read all that it fills at once
    const refresh = async (isBack: boolean) => {
        if (isBack) {
            const refused = untrack(sources).filter((each) => accountOf(each) !== undefined);
            await Promise.all(refused.map(({ id }) => client.source.refresh({ id })));
        }
    };
    const request = useConnectionRequest(
        untrack(() => properties.definition),
        refresh,
        reportError,
    );

    return (
        <For each={shown()} keyed={({ id }) => id}>
            {(each) => (
                <ConnectionStatusRow
                    source={each()}
                    definition={properties.definition}
                    request={request}
                />
            )}
        </For>
    );
}

/** Key the account that refuses a source by its person and title, absent for another problem. */
function accountOf({ collection, conditions, delegator, title }: SourceRow): string | undefined {
    return conditions[SYNCED_CONDITION]?.reason === UNAUTHORIZED
        ? [collection.packageId, delegator.id, title].join()
        : undefined;
}

/** Render how far a first listing is, or a problem, and nothing for a source up to date. */
function ConnectionStatusRow(properties: {
    /** The source. */
    readonly source: SourceRow;
    /** The app's source declaration. */
    readonly definition: SourceType;
    /** The sign-in to an account. */
    readonly request: ReturnType<typeof useConnectionRequest>;
}): JSX.Element {
    // read the problem, else the progress
    const locale = useLocale();
    const problem = () =>
        SourceProblem.safeParse(properties.source.conditions[SYNCED_CONDITION]?.reason).data;
    const message = () => {
        // read what the source waits for
        const { title, count, readAt } = properties.source;
        const found = problem();
        const { title: type } = properties.definition.object.declared;
        const values = { title: title ?? { ...type, values: { count: 1 } } };

        // tell the problem first
        if (found !== undefined) {
            return locale().render(PROBLEMS[found].text, values);
        }

        return readAt === null
            ? locale().render(READING, { ...values, count: count ?? 0 })
            : undefined;
    };
    const solution = () => {
        const found = problem();

        return found === undefined ? undefined : PROBLEMS[found].action;
    };

    // offer the sign-in to the person whose account it is
    const view = useView();
    const client = useClient({ installation });
    const bridges = useQuery(() =>
        client.installation.findMany({
            where: { packageId: properties.source.collection.packageId },
        }),
    );
    const bridge = () => {
        const isOwn = properties.source.delegator.id === view().user.id;

        return isOwn && accountOf(properties.source) !== undefined ? bridges()[0]?.id : undefined;
    };

    return (
        <Show when={message()}>
            {(shown) => (
                <div
                    role="status"
                    ref={place(() =>
                        Place.current(
                            source.reference(properties.source.scope, properties.source.id),
                        ),
                    )}
                    {...style.attrs(text.sm, styles.notice)}
                >
                    <Show when={problem()} fallback={<Spinner />}>
                        <Icon icon="triangle-alert" />
                    </Show>
                    <span {...style.attrs(styles.text)}>{shown()}</span>
                    <Show when={solution()}>
                        {(action) => <ActionButton action={action()} variant="ghost" size="sm" />}
                    </Show>
                    <Show when={bridge()}>
                        {(id) => (
                            <>
                                <Show when={properties.request.isBlocked(id())}>
                                    <span role="alert">
                                        {locale().render(t`Your browser blocked the window`)}
                                    </span>
                                </Show>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => properties.request.ask(id())}
                                >
                                    {locale().render(t.context("action")`Sign in`)}
                                </Button>
                            </>
                        )}
                    </Show>
                </div>
            )}
        </Show>
    );
}
