import { type Localization, t } from "@destack/locale";
import { Choice } from "@destack/object";
import {
    Subscription,
    type ObjectReplica,
    Observable,
    type SearchOptions,
    type SearchResult,
} from "@destack/object/client";
import type { JsonCondition } from "@destack/db";
import { zip } from "@destack/schema";
import { useContext } from "solid-js";
import { ActionRegistryContext, useEnvironment, useMount } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";
import { debounce, leadingAndTrailing } from "../primitives/scheduled.ts";
import {
    type Accessor,
    createDeferred,
    createEffect,
    createSignal,
    isPending,
    onCleanup,
} from "../solid/reactive.ts";
import { firstOnServer } from "./query.ts";

/** How long typing pauses before a search follows it, in milliseconds: a fast typist's gap. */
const PAUSE = 150;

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
        /** The types it finds, or every searchable one of each scope. */
        readonly types: SearchOptions["types"] | "any";
        /** The condition the objects meet, any when absent. */
        readonly where?: Accessor<JsonCondition> | undefined;
        /** The scope the objects are in, any of the view when absent. */
        readonly scope?: Accessor<string> | undefined;
    },
): SearchState {
    // start with nothing found
    const actions = useContext(ActionRegistryContext);
    const locale = useLocale();
    const { clock } = useEnvironment();
    const [settled, setSettled] = createSignal<string | undefined>(undefined, { ownedWrite: true });

    // settle the first text at once and the next once typing pauses, and clear it at once
    const settle = leadingAndTrailing(debounce, (typed: string) => setSettled(typed), PAUSE, clock);
    createEffect(text, (typed) => {
        // drop the text at once
        if (typed === undefined) {
            settle.clear();
            setSettled(undefined);
        }
        // wait out the typing
        else {
            settle(typed);
        }
    });

    // follow the settled text in the scopes it searches until either changes
    const { scope, types, where, ...rest } = options;
    const searched = () => {
        const typed = settled();
        const replicas = actions
            .clients()
            .filter((replica) => scope === undefined || replica.$scope === scope());

        return typed === undefined ? undefined : { typed, replicas, where: where?.() };
    };
    const mounted = useMount();
    const result = createDeferred(() => {
        // find nothing without a text
        const search = searched();
        if (search === undefined) {
            return undefined;
        }

        // search each scope for the types it has
        const { typed, replicas, where: condition } = search;
        const searches = replicas.map((replica) => {
            const held =
                types === "any"
                    ? actions.searchable("any", replica)
                    : types.filter((type) =>
                          replica.$objects.value.some((each) => each.same(type)),
                      );

            return {
                replica,
                live: replica.$search(typed, {
                    typos: "correct",
                    ...rest,
                    types: held,
                    ...(condition === undefined ? {} : { where: condition }),
                }),
            };
        });

        // follow them together until the text or the scopes change
        const stopping = new AbortController();
        onCleanup(() => stopping.abort());

        return firstOnServer(
            follow(searches, stopping.signal, (results) =>
                listing(typed, results, options.limit, locale()),
            ),
            mounted,
            { kind: "search", name: typed },
        );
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
        choices: () => result()?.choices,
        isPending: () => isPending(() => result()),
    };
}

/** Choices, and the text they were found by. */
interface Listing {
    /** The text. */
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
        .flatMap(({ hits, replica }) => hits.map((hit) => ({ hit, context: replica.$context() })))
        .toSorted((left, right) => right.hit.relevance - left.hit.relevance)
        .slice(0, limit)
        .map(({ hit, context }) => Choice.hit(hit, context, locale));

    return { text: best?.text ?? typed, isCorrected: best?.isCorrected ?? false, choices };
}
