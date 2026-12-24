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
import { type JsonValue, nth } from "@destack/schema";
import type { Clock } from "@destack/environment";
import { useContext } from "solid-js";
import {
    ActionRegistryContext,
    useEnvironment,
    useRelations,
    useTelemetry,
} from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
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

/** How long changes rest before a search nobody sees reads again: 3 s, past a pause in typing. */
const CHANGE_PAUSE = 3000;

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
    /** Whether an answer is on its way, the last one shown meanwhile. */
    readonly isPending: Accessor<boolean>;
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
        /** Whether a person sees it, which follows each change instead of reading after a pause. */
        readonly isSeen?: Accessor<boolean> | undefined;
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

    // count the pauses after the device's changes while nobody sees the search
    const isSeen = createMemo(() => options.isSeen?.() ?? true);
    const [pauses, setPauses] = createSignal(0, { ownedWrite: true });
    const pause = debounce(() => setPauses((count) => count + 1), CHANGE_PAUSE, clock);
    createEffect(
        () => (isSeen() ? [] : actions.clients().map((replica) => replica.$sync)),
        (syncs) => {
            // wait for a pause after each change
            const stopping = new AbortController();
            const wait = async (sync: ObjectReplica["$sync"]) => {
                const first = sync.value;
                for await (const next of sync.watch(stopping.signal)) {
                    if (next !== first) {
                        pause();
                    }
                }
            };
            for (const sync of syncs) {
                wait(sync).catch((error: unknown) => {
                    if (!stopping.signal.aborted) {
                        reportError(error);
                    }
                });
            }

            return () => {
                stopping.abort();
                pause.clear();
            };
        },
    );

    // the choices listed last, reused while they look the same
    let shown: readonly Choice[] = [];

    // follow the active text in the scopes it searches until either changes, its options with them
    const searched = () => {
        // read the text and the options now, as a caller's getters may change them
        const current = settled();
        const { scope, types, where, permission, isSeen: _isSeen, ...rest } = options;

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

        return current === undefined
            ? undefined
            : {
                  typed: current,
                  replicas,
                  types,
                  rest: { ...rest, ...(permission === undefined ? {} : { permission }) },
                  where: where?.(),
                  isFollowing: isSeen(),
                  pauses: isSeen() ? 0 : pauses(),
              };
    };
    const find = () => {
        // find nothing without a text
        const search = searched();
        if (search === undefined) {
            return undefined;
        }

        // log each run
        const { typed, replicas, types, rest, where: condition, isFollowing } = search;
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

        return follow(searches, clock, isFollowing, stopping.signal, (results, isComplete) => {
            // keep each choice that looks the same, so its row stays mounted
            const found = merge(typed, results, options.limit, locale());
            shown = Choice.reuse(shown, found.choices);

            return { ...found, choices: shown, isComplete };
        });
    };

    // answer nothing until the first results, so what else the reader shows never waits for them
    const result = createDeferred<SearchResults | undefined>(find, { loadingValue: undefined });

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
            // narrow the last choices by newer text until its own choices arrive
            const found = result();
            const typed = text();
            if (found === undefined || typed === undefined || typed === found.typed) {
                return found?.choices;
            }
            const search = Search.of(typed);

            return found.choices.filter((choice) => search.score([choice.title]) !== undefined);
        },
        isPending: () =>
            (settled() !== undefined && result() === undefined) || isPending(() => result()),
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
                        ...(each.definition.icon === undefined
                            ? {}
                            : { icon: each.definition.icon }),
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
    /** The text it found the choices by: the one typed, else what that most likely meant. */
    readonly text: string;
    /** Whether that is another text than the one typed. */
    readonly isCorrected: boolean;
    /** The choices. */
    readonly choices: readonly Choice[];
    /** The counts of what it found by dimension and value, summed over its scopes. */
    readonly facets: SearchFacets | undefined;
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

/** List what searches find together until the signal aborts, or once complete, then close them. */
async function* follow(
    searches: readonly ReplicaSearch[],
    clock: Clock,
    isFollowing: boolean,
    signal: AbortSignal,
    combine: (
        results: readonly (SearchResult & ReplicaSearch)[],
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

            return {
                results: answers.flatMap(({ search, latest }) =>
                    latest === null ? [] : [{ ...latest.value, ...search }],
                ),
                isComplete:
                    isLate ||
                    answers.every(
                        ({ search, latest }) =>
                            latest !== null &&
                            (latest.isComplete ||
                                ObjectConnectionState.isOffline(
                                    search.replica.$source.connection.value,
                                )),
                    ),
            };
        });

        // list what is found so far, or that nothing is once complete, where one read ends
        for await (const { results, isComplete } of watched) {
            if (isComplete || results.some(({ hits }) => hits.length > 0)) {
                yield combine(results, isComplete);
            }
            if (isComplete && !isFollowing) {
                return;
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
): Omit<SearchResults, "isComplete"> {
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
