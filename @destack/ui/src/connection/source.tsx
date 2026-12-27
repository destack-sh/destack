import type { SourceType } from "@destack/bridge/declare";
import {
    type ProviderAppearance,
    source,
    SourceProblem,
    SYNCED_CONDITION,
} from "@destack/bridge/object";
import { argument, type Message, plural, t } from "@destack/locale";
import type { Action, FindResult, ObjectAppearance } from "@destack/object";
import type { JsonObject } from "@destack/schema";
import {
    type JSX,
    Show,
    untrack,
    useClient,
    useLocale,
    useObjectAppearance,
    useView,
} from "@destack/view";
import { ActionButton } from "../action/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { Button } from "../button/index.ts";
import { useConnectionRequest } from "./request.ts";

/** A source as the app reads it. */
export type SourceRow = FindResult<typeof source, typeof source>;

/** The problem of an account that needs a new sign-in. */
const UNAUTHORIZED: SourceProblem = "Unauthorized";

/** The problems of an account or its provider. */
const ACCOUNT_PROBLEMS: ReadonlySet<SourceProblem> = new Set([
    "Unreachable",
    "Unauthorized",
    "Uninstalled",
]);

/** The text of the first listing, with how much arrived. */
const READING = t`Reading ${argument("title")}: ${plural(argument("count"), { one: "# item", other: "# items" })} so far`;

/** The text of each problem, with the action that solves it here. */
const PROBLEMS: Readonly<
    Record<SourceProblem, { readonly text: Message<"title">; readonly action?: Action }>
> = {
    Unreachable: {
        text: t`Cannot reach ${argument("title")}.`,
        action: source.action("refresh"),
    },
    Invalid: {
        text: t`${argument("title")} sent something Destack cannot read.`,
        action: source.action("refresh"),
    },
    Unauthorized: { text: t`${argument("title")} needs a new sign-in.` },
    Forbidden: {
        text: t`The person who connected ${argument("title")} can no longer change it here.`,
    },
    Missing: {
        text: t`${argument("title")} no longer exists.`,
        action: source.action("unfollow"),
    },
    Emptied: {
        text: t`Most of ${argument("title")} was deleted at its source. Nothing was deleted here.`,
        action: source.action("prune"),
    },
    Uninstalled: { text: t`${argument("title")} needs an app that is not installed.` },
};

/** Read the problem of a source, absent for none. */
export function problemOf({ conditions }: SourceRow): SourceProblem | undefined {
    return SourceProblem.safeParse(conditions[SYNCED_CONDITION]?.reason).data;
}

/** Read the action that solves the problem of a source, absent for none. */
export function solutionOf(row: SourceRow): Action | undefined {
    const problem = problemOf(row);

    return problem === undefined ? undefined : PROBLEMS[problem].action;
}

/** Report whether a source waits for its account. */
function isAccountWide(row: SourceRow): boolean {
    const problem = problemOf(row);

    return problem === undefined ? row.readAt === null : ACCOUNT_PROBLEMS.has(problem);
}

/** Report whether a source waits for the provider of its account. */
function isProviderWide(row: SourceRow): boolean {
    return problemOf(row) === "Unreachable" && row.loan !== null;
}

/** Key what a source waits for: its provider, its account or itself. */
export function waitOf(row: SourceRow): string {
    const { collection, delegator, id, title } = row;
    const problem = problemOf(row);

    // group by the provider, the account or the source
    if (isProviderWide(row)) {
        return [problem, collection.packageId].join();
    } else if (isAccountWide(row)) {
        return [problem, collection.packageId, delegator.id, title].join();
    } else {
        return id;
    }
}

/** Read the problem or the first listing of sources with one wait. */
export function useSourceMessage(
    definition: SourceType,
    rows: () => readonly [SourceRow, ...SourceRow[]],
): () => string | undefined {
    // read the title of the object
    const locale = useLocale();
    const appearance = useObjectAppearance(() => rows()[0].parent);

    return () => {
        // title a wait by the provider, the account or the object
        const [row] = rows();
        const problem = problemOf(row);
        const { title: type } = definition.object.declared;
        const provider = isProviderWide(row) ? row.provider?.title : undefined;
        const own = isAccountWide(row) ? row.title : (appearance()?.title ?? row.title);
        const values = { title: provider ?? own ?? { ...type, values: { count: 1 } } };

        // tell the problem first
        if (problem !== undefined) {
            return locale().render(PROBLEMS[problem].text, values);
        }
        const count = rows().reduce((sum, each) => sum + (each.count ?? 0), 0);

        return row.readAt === null ? locale().render(READING, { ...values, count }) : undefined;
    };
}

/** Key the account that refuses a source by its person and title, absent for another problem. */
export function accountOf({
    collection,
    conditions,
    delegator,
    title,
}: SourceRow): string | undefined {
    return conditions[SYNCED_CONDITION]?.reason === UNAUTHORIZED
        ? [collection.packageId, delegator.id, title].join()
        : undefined;
}

/** Sign in to an account again and read its sources. */
export function useSourceRequest(
    definition: SourceType,
    sources: () => readonly SourceRow[],
): ReturnType<typeof useConnectionRequest> {
    const client = useClient({ source }, { refusals: "caller" });
    const refresh = async (isBack: boolean) => {
        if (isBack) {
            const refused = untrack(sources).filter((each) => accountOf(each) !== undefined);
            await Promise.all(refused.map(({ id }) => client.source.refresh({ id })));
        }
    };

    return useConnectionRequest(definition, refresh, reportError);
}

/** Read how providers appear. */
export function useProviderAppearance(): (provider: ProviderAppearance) => ObjectAppearance {
    const locale = useLocale();

    return ({ installation: _installation, title, ...look }) => ({
        ...look,
        title: locale().render(title),
        isUntitled: false,
        card: {},
    });
}

/** The properties of a solution. */
interface SourceSolutionProperties {
    /** The source. */
    readonly source: SourceRow;
    /** The sign-in to an account. */
    readonly request: ReturnType<typeof useSourceRequest>;
    /** The look of the button. */
    readonly variant: "ghost" | "outline";
}

/** Render the button that solves the problem of a source. */
export function SourceSolution(properties: SourceSolutionProperties): JSX.Element {
    // offer the sign-in to the person whose account it is
    const view = useView();
    const isOwn = () =>
        properties.source.delegator.id === view().user.id &&
        accountOf(properties.source) !== undefined;

    return (
        <>
            <Show when={solutionOf(properties.source)}>
                {(action) => <SourceButton action={action()} variant={properties.variant} />}
            </Show>
            <Show when={isOwn()}>
                <AsyncBoundary fallback={null}>
                    <SourceSignIn {...properties} />
                </AsyncBoundary>
            </Show>
        </>
    );
}

/** Render the button that signs in to the account of a source, nothing before its bridge. */
function SourceSignIn(properties: SourceSolutionProperties): JSX.Element {
    const locale = useLocale();

    return (
        <Show when={properties.source.provider?.installation.id}>
            {(id) => (
                <>
                    <Show when={properties.request.isBlocked(id())}>
                        <span role="alert">
                            {locale().render(t`Your browser blocked the window.`)}
                        </span>
                    </Show>
                    <Button
                        variant={properties.variant}
                        size="sm"
                        onClick={() => properties.request.ask(id())}
                    >
                        {locale().render(t.context("action")`Sign in`)}
                    </Button>
                </>
            )}
        </Show>
    );
}

/** Render the button of an action on a source, with the action's icon. */
export function SourceButton(properties: {
    /** The action. */
    readonly action: Action;
    /** The input that it starts with. */
    readonly given?: JsonObject;
    /** The look, without a frame by default. */
    readonly variant?: "ghost" | "outline";
}): JSX.Element {
    const { icon } = untrack(() => properties.action);

    return (
        <ActionButton
            action={properties.action}
            given={properties.given ?? {}}
            variant={properties.variant ?? "ghost"}
            size="sm"
            {...(icon === undefined ? {} : { icon })}
        />
    );
}
