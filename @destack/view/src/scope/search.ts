import { type Localization, t } from "@destack/locale";
import { Choice, type ObjectType } from "@destack/object";
import {
    Subscription,
    type ObjectReplica,
    Observable,
    type SearchOptions,
    type SearchResult,
} from "@destack/object/client";
import { type JsonCondition, Search } from "@destack/db";
import { zip } from "@destack/schema";
import { useContext } from "solid-js";
import { ActionRegistryContext } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import {
    type Accessor,
    createDeferred,
    createEffect,
    createSignal,
    isPending,
    onCleanup,
} from "../solid/reactive.ts";

/** How long typing pauses before a remote server search follows it, in milliseconds. */
const REMOTE_PAUSE = 100;

/** What a search finds now, which lists and palettes draw. */
export interface SearchState {
    /** The text it found the choices by: the one typed, else what that most likely meant. */
    readonly text: Accessor<string | undefined>;
    /** Whether that is another text than the one typed. */
    readonly isCorrected: Accessor<boolean>;
    /** The heading of what a corrected text found, such as Results for “Ada”, none otherwise. */
    readonly title: Accessor<string | undefined>;
    /** The objects found, pending until the first answer and undefined without a text. */
    readonly choices: Accessor<readonly Choice[] | undefined>;
    /** Whether a newer text's answer is on its way, the last one shown meanwhile. */
    readonly isPending: Accessor<boolean>;
}

/** Search objects as a person types, of one scope or all of the view, correcting typos. */
export function useSearch(
    text: Accessor<string | undefined>,
    options: Omit<SearchOptions, "where" | "types"> & {
        /** The types it finds, or every one each scope searches when absent. */
        readonly types?: readonly ObjectType[] | undefined;
        /** The condition the objects meet, any when absent. */
        readonly where?: Accessor<JsonCondition> | undefined;
        /** The scope the objects are in, any of the view when absent. */
        readonly scope?: Accessor<string> | undefined;
    },
): SearchState {
    // run local search immediately on every keystroke, debouncing only the remote server RPC
    const actions = useContext(ActionRegistryContext);
    const locale = useLocale();
    const [active, setActive] = createSignal<
        { readonly text: string; readonly remoteDelay: number } | undefined
    >(undefined, {
        ownedWrite: true,
    });
    let isLeading = true;
    let isDisposed = false;
    let generation = 0;
    onCleanup(() => {
        isDisposed = true;
    });
    createEffect(text, (typed) => {
        const current = ++generation;
        // reset to leading when the text clears
        if (typed === undefined) {
            isLeading = true;
        }
        // settle the leading text on a microtask so mount effects complete first
        else if (isLeading) {
            isLeading = false;
            queueMicrotask(() => {
                if (!isDisposed && generation === current) {
                    setActive({ text: typed, remoteDelay: 0 });
                }
            });
        }
        // run local search immediately on subsequent keystrokes, debouncing only the remote RPC
        else {
            const remoteDelay = typed.trim() === "" ? 0 : REMOTE_PAUSE;
            setActive({ text: typed, remoteDelay });
        }
    });
    const settled = () => (text() === undefined ? undefined : active());

    // the choices listed last, reused while they look the same
    let shown: readonly Choice[] = [];

    // follow the active text in the scopes it searches until either changes, its options with them
    const searched = () => {
        // read the text and the options now, as a caller's getters may change them
        const current = settled();
        const { scope, types, where, ...rest } = options;
        const replicas = actions
            .clients()
            .filter((replica) => scope === undefined || replica.$scope === scope());

        return current === undefined
            ? undefined
            : {
                  typed: current.text,
                  remoteDelay: rest.remoteDelay ?? current.remoteDelay,
                  replicas,
                  types,
                  rest,
                  where: where?.(),
              };
    };
    const result = createDeferred(() => {
        // find nothing without a text
        const search = searched();
        if (search === undefined) {
            return undefined;
        }

        // search each scope for the given types it has, else for the types it searches
        const { typed, remoteDelay, replicas, types, rest, where: condition } = search;
        const searches = replicas.map((replica) => ({
            replica,
            live: replica.$search(typed, {
                typos: "correct",
                ...rest,
                remoteDelay,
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

        return follow(searches, stopping.signal, (results) => {
            // keep each choice that looks the same, so its row stays mounted
            const listed = listing(typed, results, options.limit, locale());
            shown = Choice.reuse(shown, listed.choices);

            return { ...listed, choices: shown };
        });
    });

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
        isPending: () => isPending(() => result()),
    };
}

/** Choices, and the text they were found by. */
interface Listing {
    /** The text typed, which the choices answer. */
    readonly typed: string;
    /** The text it found the choices by: the one typed, else what that most likely meant. */
    readonly text: string;
    /** Whether that is another text than the one typed. */
    readonly isCorrected: boolean;
    /** The choices. */
    readonly choices: readonly Choice[];
}

/** A search followed on one replica. */
interface Searched {
    /** The replica it runs on. */
    readonly replica: ObjectReplica;
    /** The search. */
    readonly live: Subscription<SearchResult>;
}

/** Follow searches together until the signal aborts, listing each change, then close them. */
async function* follow(
    searches: readonly Searched[],
    signal: AbortSignal,
    list: (results: readonly (SearchResult & Searched)[]) => Listing,
): AsyncGenerator<Listing> {
    try {
        // read every search's latest result at each change
        const watched = Observable.latest(
            searches.map(({ live }) => Subscription.values(live, signal)),
            (results) =>
                zip(results, searches).map(([result, search]) => ({ ...result, ...search })),
        );
        for await (const results of watched) {
            yield list(results);
        }
    } finally {
        await Promise.all(searches.map(({ live }) => live.close()));
    }
}

/** List the best of every replica first, of those found by what is typed when there are any. */
function listing(
    typed: string,
    results: readonly (SearchResult & Searched)[],
    limit: number,
    locale: Localization,
): Listing {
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

    return { typed, text: best?.text ?? typed, isCorrected: best?.isCorrected ?? false, choices };
}
