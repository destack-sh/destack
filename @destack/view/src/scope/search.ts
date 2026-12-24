import { type Localization, t } from "@destack/locale";
import {
    ActionInput,
    Choice,
    FilterField,
    ObjectConnectionState,
    type ObjectType,
    RECORD_TIMES,
} from "@destack/object";
import {
    Subscription,
    type ObjectReplica,
    Observable,
    type QuerySnapshot,
    type SearchFacets,
    type SearchOptions,
    type SearchResult,
} from "@destack/object/client";
import { Condition, type JsonCondition, Search } from "@destack/db";
import { Scope } from "@destack/sync";
import { canonicalize, JsonValue, nth } from "@destack/schema";
import type { Clock } from "@destack/environment";
import { useContext } from "solid-js";
import {
    ActionRegistryContext,
    useEnvironment,
    useRelations,
    useTelemetry,
} from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { QueryStatus } from "./query.ts";
import { debounce } from "../primitives/scheduled.ts";
import {
    type Accessor,
    createDeferred,
    createEffect,
    createMemo,
    createSignal,
    isPending,
    onCleanup,
} from "../solid/reactive.ts";

/** How long typing pauses before a search follows it, under the 100 ms a reply feels instant in. */
const SEARCH_PAUSE = 100;

/** How long a search waits for a silent scope: 1 s, as a longer wait breaks a train of thought. */
const SEARCH_TIMEOUT = 1000;

/** What a search finds now, which lists and palettes draw. */
export interface SearchState {
    /** The text it found the choices by: the one typed, else what that most likely meant. */
    readonly text: Accessor<string | undefined>;
    /** Whether that is another text than the one typed. */
    readonly isCorrected: Accessor<boolean>;
    /** The heading of what a corrected text found, such as Results for “Ada”, none otherwise. */
    readonly title: Accessor<string | undefined>;
    /** The objects found, undefined until the first answer and without a text. */
    readonly choices: Accessor<readonly Choice[] | undefined>;
    /** Whether every scope answered what is asked now, the last answer shown meanwhile. */
    readonly status: Accessor<QueryStatus>;
    /** Whether every scope answered, is offline or took too long. */
    readonly isComplete: Accessor<boolean>;
    /** The counts of what it found by dimension and value, summed over its scopes. */
    readonly facets: Accessor<SearchFacets | undefined>;
    /** The types it finds: the given ones, else every one its scopes search. */
    readonly types: Accessor<readonly ObjectType[]>;
    /** The filters a person narrows it by: app, type, author, times, and a lone type's own. */
    readonly filters: Accessor<readonly FilterField[]>;
    /** Count what it found with a filter's value. */
    readonly count: (name: string, value: JsonValue) => number | undefined;
}

/** The facet that counts each search column's values. */
const FACETS: Readonly<Record<string, string>> = {
    packageId: "app",
    type: "type",
    createdBy: "creator",
};

/** Search objects as a person types, of one scope or all of the view, correcting typos. */
export function useSearch(
    text: Accessor<string | undefined>,
    options: Omit<SearchOptions, "where" | "types" | "permission"> & {
        /** The types it finds, or every one each scope searches when absent. */
        readonly types?: readonly ObjectType[] | undefined;
        /** The condition the objects meet, any when absent. */
        readonly where?: Accessor<JsonCondition> | undefined;
        /** The permission the person also has on them, only reading them when absent. */
        readonly permission?: string | undefined;
        /** The scope the scoped objects are in, any of the view when absent. */
        readonly scope?: Accessor<string> | undefined;
    },
): SearchState {
    // search the first text at once, and each later one once typing pauses
    //  the last choices narrow by the newer text meanwhile, so typing still answers at once
    const actions = useContext(ActionRegistryContext);
    const locale = useLocale();
    const telemetry = useTelemetry();
    const { clock } = useEnvironment();
    const relations = useRelations();
    const [active, setActive] = createSignal<string | undefined>(undefined, { ownedWrite: true });
    const paused = debounce(setActive, SEARCH_PAUSE, clock);
    let isLeading = true;
    let isDisposed = false;
    let generation = 0;
    onCleanup(() => {
        isDisposed = true;
    });
    createEffect(text, (typed) => {
        // settle on a microtask, after mount effects
        const current = ++generation;
        const settle = (value: string | undefined) =>
            queueMicrotask(() => {
                if (!isDisposed && generation === current) {
                    setActive(value);
                }
            });

        // settle a blank text at once
        if (typed === undefined || typed.trim() === "") {
            paused.clear();
            isLeading = true;
            settle(typed);
        }
        // settle the leading text at once
        else if (isLeading) {
            isLeading = false;
            settle(typed);
        }
        // search a later text once typing pauses
        else {
            paused(typed);
        }
    });
    // search again only on a new settled text
    const settled = createMemo(() => (text() === undefined ? undefined : active()));

    // the results listed last, whose choices a new search shows first and reuses
    let last: SearchResults | undefined;

    // follow the active text in the scopes it searches until either changes, its options with them
    const searched = () => {
        // read the text and the options now, as a caller's getters may change them
        const current = settled();
        const { scope, types, where, permission, ...rest } = options;

        // search the given scope, and the universe for universe objects
        const isGlobal = types?.some((type) => type.isGlobal) === true;
        const replicas = actions
            .clients()
            .filter(
                (replica) =>
                    scope === undefined ||
                    replica.$scope === scope() ||
                    (isGlobal && replica.$scope === Scope.universe.id),
            );

        // tell this question from others with the same text
        const condition = where?.();
        const asked = { ...rest, ...(permission === undefined ? {} : { permission }) };
        const question = canonicalize({
            ...asked,
            ...(scope === undefined ? {} : { scope: scope() }),
            ...(types === undefined ? {} : { types: types.map((type) => type.typeReference) }),
            ...(condition === undefined ? {} : { where: condition }),
        });

        return current === undefined
            ? undefined
            : { typed: current, question, replicas, types, rest: asked, where: condition };
    };
    const find = () => {
        // find nothing without a text
        const search = searched();
        if (search === undefined) {
            return undefined;
        }

        // log each run
        const { typed, question, replicas, types, rest, where: condition } = search;
        telemetry.log.debug("destack.view.search.ran", {
            "destack.search.length": typed.length,
            "destack.search.scopes": replicas.map((replica) => replica.$scope),
            "destack.search.clients": actions.clients().map((replica) => replica.$scope),
            "destack.search.where": Condition.mask(condition ?? {}),
            ...(types === undefined ? {} : { "destack.search.types": types.length }),
        });

        // search each scope for the given types it has, else for the types it searches
        const searches = replicas.map((replica) => ({
            replica,
            live: replica.$search(typed, {
                typos: "correct",
                ...rest,
                ...(types === undefined
                    ? {}
                    : {
                          types: types.filter((type) =>
                              replica.$objects.value.some((each) => each.same(type)),
                          ),
                      }),
                ...(condition === undefined ? {} : { where: condition }),
            }),
        }));

        // follow them together until the text or the scopes change
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return follow(searches, clock, stopping.signal, (results, status, isComplete) => {
            // keep each choice that looks the same, so its row stays mounted
            const found = merge(typed, results, options.limit, locale());
            const choices = Choice.reuse(last?.choices ?? [], found.choices);
            last = { ...found, question, choices, status, isComplete };

            return last;
        });
    };

    // read what is asked now beside the text
    const question = createDeferred(() => searched()?.question, { loadingValue: undefined });

    // answer nothing until the first results, so what else the reader shows never waits for them
    const results = createMemo(find, { equals: (one, other) => JsonValue.equals(one, other) });
    const result = createDeferred(results, { loadingValue: undefined });

    // read the types the searched scopes know
    const searchable = () => {
        const known = actions.clients().flatMap((replica) => replica.$objects.value);

        return (options.types ?? known).filter((type) => type.isSearchable);
    };

    return {
        text: () => result()?.text,
        isCorrected: () => result()?.isCorrected ?? false,
        title: () => {
            // title only what a correction found
            const found = result();

            return found?.isCorrected === true
                ? locale().render(t`Results for “${found.text}”`)
                : undefined;
        },
        choices: () => {
            // narrow the last choices by newer text until its own choices arrive,
            //  and show a text searched again what it found before
            const typed = text();
            const found = result() ?? (last?.typed === typed ? last : undefined);

            // answer nothing by another condition, scope or types
            const asked = question();
            if (found !== undefined && asked !== undefined && found.question !== asked) {
                return undefined;
            }
            if (found === undefined || typed === undefined || typed === found.typed) {
                return found?.choices;
            }
            const search = Search.of(typed);

            return found.choices.filter((choice) => search.score([choice.title]) !== undefined);
        },
        status: () => {
            // wait for the answer to the text typed and the question asked now
            const typed = text();
            const found = result();
            const isCurrent = found?.typed === typed && found?.question === question();

            return typed === undefined
                ? "complete"
                : found === undefined || !isCurrent || isPending(() => result())
                  ? "pending"
                  : found.status;
        },
        isComplete: () => result()?.isComplete === true,
        facets: () => result()?.facets,
        types: searchable,
        filters: () => {
            // read the searched types by app
            const apps = [...new Map(searchable().map((type) => [type.package.id, type])).values()];

            // filter by app, type and author, then by the times every record has
            const app = new ActionInput({
                name: "packageId",
                label: t.context("label")`app`,
                presence: "optional",
                type: {
                    kind: "choice",
                    choices: apps.map((type) => ({
                        value: type.package.id,
                        title: type.package.name,
                    })),
                    machine: undefined,
                },
            });
            const type = new ActionInput({
                name: "type",
                label: t.context("label")`type`,
                presence: "optional",
                type: {
                    kind: "choice",
                    choices: searchable().map((each) => ({
                        value: each.name,
                        title: locale().capitalize(locale().render(each.title, { count: 1 })),
                        ...(each.declared.icon === undefined ? {} : { icon: each.declared.icon }),
                    })),
                    machine: undefined,
                },
            });
            const author = searchable()
                .map((each) => each.fields["createdBy"]?.actionInput("createdBy", "optional"))
                .find((input) => input !== undefined);
            const shared = [
                app,
                type,
                ...(author === undefined ? [] : [author]),
                ...RECORD_TIMES,
            ].map((input) => new FilterField(input));

            // add a lone type's own filters
            const [lone, ...others] = searchable();
            const names = new Set(shared.map(({ input }) => input.name));

            return lone === undefined || others.length > 0
                ? shared
                : [
                      ...shared,
                      ...lone
                          .filters({}, relations())
                          .filter(({ input }) => !names.has(input.name)),
                  ];
        },
        count: (name, value) => {
            // count a subject by its identifier
            const facet = result()?.facets?.[FACETS[name] ?? name];
            const key =
                typeof value === "object" && value !== null && "id" in value ? value["id"] : value;

            return typeof key === "string" ? facet?.[key] : undefined;
        },
    };
}

/** What the searches of every replica found together. */
interface SearchResults {
    /** The text typed, which the choices answer. */
    readonly typed: string;
    /** What it asked beside the text: the condition, scope, types and options. */
    readonly question: string;
    /** The text it found the choices by: the one typed, else what that most likely meant. */
    readonly text: string;
    /** Whether that is another text than the one typed. */
    readonly isCorrected: boolean;
    /** The choices. */
    readonly choices: readonly Choice[];
    /** The counts of what it found by dimension and value, summed over its scopes. */
    readonly facets: SearchFacets | undefined;
    /** Whether every replica answered. */
    readonly status: QueryStatus;
    /** Whether every replica answered, is offline or took too long. */
    readonly isComplete: boolean;
}

/** The search of one replica. */
interface ReplicaSearch {
    /** The replica it runs on. */
    readonly replica: ObjectReplica;
    /** The search. */
    readonly live: Subscription<SearchResult>;
}

/** Follow searches together until the signal aborts, listing each change, then close them. */
async function* follow(
    searches: readonly ReplicaSearch[],
    clock: Clock,
    signal: AbortSignal,
    combine: (
        results: readonly (SearchResult & ReplicaSearch)[],
        status: QueryStatus,
        isComplete: boolean,
    ) => SearchResults,
): AsyncGenerator<SearchResults> {
    // read each search from the start, so a silent scope delays no other
    type Snapshots = AsyncGenerator<QuerySnapshot<SearchResult> | null>;
    const watch = async function* ({ live }: ReplicaSearch): Snapshots {
        yield null;

        // follow its answers
        yield* Subscription.watch(live, signal);
    };

    // stop waiting for a silent scope after a while
    let isLate = false;

    // tell it as one more search
    const wait = async function* (): Snapshots {
        // start with the searches, then end the wait
        yield null;
        await clock.sleep(SEARCH_TIMEOUT, signal);
        isLate = true;
        yield null;
    };

    // follow them all, closing each at the end
    try {
        // read every search's latest result at each change
        const watched = Observable.latest([...searches.map(watch), wait()], (snapshots) => {
            const answers = searches.map((search, index) => ({
                search,
                latest: nth(snapshots, index),
            }));

            // join whether each scope answered, once it told what the device has
            const status = QueryStatus.join(
                answers.map(({ search, latest }) =>
                    latest === null
                        ? "pending"
                        : latest.isComplete
                          ? "complete"
                          : ObjectConnectionState.isOffline(search.replica.$source.connection.value)
                            ? "offline"
                            : "pending",
                ),
            );

            return {
                results: answers.flatMap(({ search, latest }) =>
                    latest === null ? [] : [{ ...latest.value, ...search }],
                ),
                status,
                isComplete: isLate || status !== "pending",
            };
        });

        // list what is found so far, or that nothing is once complete
        for await (const { results, status, isComplete } of watched) {
            if (isComplete || results.some(({ hits }) => hits.length > 0)) {
                yield combine(results, status, isComplete);
            }
        }
    } finally {
        await Promise.all(searches.map(({ live }) => live.close()));
    }
}

/** List the best of every replica first, of those found by what is typed when there are any. */
function merge(
    typed: string,
    results: readonly (SearchResult & ReplicaSearch)[],
    limit: number,
    locale: Localization,
): Omit<SearchResults, "status" | "isComplete" | "question"> {
    // take the results by one text
    const found = results.filter(({ hits }) => hits.length > 0);
    const best = found.find((each) => !each.isCorrected) ?? found[0];
    const choices = found
        .filter((each) => each.text === best?.text)
        .flatMap(({ hits, replica }) => hits.map((hit) => ({ hit, replica })))
        .toSorted((left, right) => right.hit.relevance - left.hit.relevance)
        .slice(0, limit)
        .map(({ hit, replica }) =>
            Choice.hit(replica.$type(hit.reference), hit, replica.$context(), locale),
        );

    // sum the facet counts of the results by that text
    const counted = found.filter((each) => each.text === best?.text && each.facets !== undefined);
    const facets =
        counted.length === 0
            ? undefined
            : counted.reduce<Record<string, Record<string, number>>>((sum, { facets: each }) => {
                  for (const [dimension, values] of Object.entries(each ?? {})) {
                      const bucket = (sum[dimension] ??= {});
                      for (const [value, count] of Object.entries(values)) {
                          bucket[value] = (bucket[value] ?? 0) + count;
                      }
                  }

                  return sum;
              }, {});

    return {
        typed,
        text: best?.text ?? typed,
        isCorrected: best?.isCorrected ?? false,
        choices,
        facets,
    };
}
