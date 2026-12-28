import { principal } from "@destack/access";
import { user } from "@destack/account/object";
import { Backoff, type Environment, OUTAGE_RETRY, RetryPolicy } from "@destack/environment";
import { Failure } from "@destack/error";
import { Catalog, Locale, type LocaleTag, Localization, SOURCE_LOCALE } from "@destack/locale";
import type { ObjectReplica } from "@destack/object/client";
import type { PackageId } from "@destack/package";
import type { Digest } from "@destack/schema";
import { type Accessor, createMemo, createRoot, createSignal } from "solid-js";
import { CatalogSet, type ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { Language } from "../page/locale.ts";

/** The catalogs of one language at one address, and how far the page has them. */
interface CatalogEntry {
    /** The address. */
    readonly url: string;
    /** The package of catalogs without a package in their path. */
    readonly owner: PackageId;
    /** The build these catalogs belong to. */
    readonly build: Digest;
    /** The catalog paths registered by this entry. */
    readonly paths: readonly string[];
    /** The language. */
    readonly locale: LocaleTag;
    /** The catalogs, null while they load and none after a failure. */
    readonly catalogs: Accessor<readonly Catalog[] | null>;
    /** Publish the catalogs. */
    readonly set: (next: readonly Catalog[]) => void;
    /** The settlement of the first attempt, once started. */
    first: Promise<void> | undefined;
}

/** The catalogs a page fetches, each language's together, and the entries its views know. */
export class CatalogCache {
    /** The entries by owner and address. */
    readonly #known = new Map<string, CatalogEntry>();
    /** The catalogs of the entries, by build and path. */
    readonly #paths = new Set<string>();
    /** The responses that preload started before the owner is known, by address. */
    readonly #prefetched = new Map<string, Promise<Response>>();
    /** The entries as a reactive list. */
    readonly entries: Accessor<readonly CatalogEntry[]>;
    /** Publish the entries. */
    readonly #setEntries: (next: readonly CatalogEntry[]) => void;
    /** The clock and network used to fetch and retry catalogs. */
    readonly #environment: Pick<Environment, "clock" | "network">;

    /** Start without catalogs. */
    constructor(environment: Pick<Environment, "clock" | "network">) {
        // initialize the reactive entry list and keep the environment for fetches
        const [entries, setEntries] = createSignal<readonly CatalogEntry[]>([]);
        this.entries = entries;
        this.#setEntries = (next) => void setEntries(next);
        this.#environment = environment;
    }

    /** List the sets of a build with an unknown catalog. */
    missing<Set extends Pick<CatalogSet, "paths">>(sets: readonly Set[], build: Digest): Set[] {
        return sets.filter(({ paths }) =>
            paths.some((path) => !this.#paths.has(`${build} ${path}`)),
        );
    }

    /** Register catalogs of an owner's build and drop earlier builds. */
    register(
        sets: readonly (Omit<CatalogSet, "digest"> & Partial<CatalogSet>)[],
        owner: PackageId,
        build: Digest,
        root: string,
    ): void {
        // drop earlier builds of the same owner
        let isChanged = false;
        for (const [key, entry] of this.#known) {
            if (entry.owner === owner && entry.build !== build) {
                this.#known.delete(key);
                for (const path of entry.paths) {
                    const isUsed = [...this.#known.values()].some(
                        (other) => other.build === entry.build && other.paths.includes(path),
                    );
                    if (!isUsed) {
                        this.#paths.delete(`${entry.build} ${path}`);
                    }
                }
                isChanged = true;
            }
        }

        // leave out sets whose catalogs are all known
        const added = this.missing(sets, build);
        for (const each of added) {
            const url = CatalogSet.url(root, each);
            const [catalogs, set] = createSignal<readonly Catalog[] | null>(null);
            this.#known.set(`${owner} ${url}`, {
                url,
                owner,
                build,
                paths: each.paths,
                locale: each.locale,
                catalogs,
                set: (next) => void set(next),
                first: undefined,
            });
            for (const path of each.paths) {
                this.#paths.add(`${build} ${path}`);
            }
            isChanged = true;
        }
        if (isChanged) {
            this.#setEntries([...this.#known.values()]);
        }
    }

    /** Start fetching an address early while the view's code loads. */
    prefetch(url: string): void {
        // cache one response in flight per URL
        if (!this.#prefetched.has(url)) {
            const request = this.#environment.network.fetch(new Request(url));
            request.catch(() => undefined);
            this.#prefetched.set(url, request);
        }
    }

    /** Read an entry's catalogs, starting its fetch the first time it is asked for. */
    read(entry: CatalogEntry): readonly Catalog[] | null {
        this.ready(entry).catch(() => undefined);

        return entry.catalogs();
    }

    /** Wait for an entry's first fetch attempt to finish or fail. */
    ready(entry: CatalogEntry): Promise<void> {
        // start the background read once and return its first-attempt settlement
        if (entry.first === undefined) {
            const { promise, resolve } = Promise.withResolvers<void>();
            entry.first = promise;
            this.#read(entry, resolve).catch(() => undefined);
        }

        return entry.first;
    }

    /** Fetch an entry once, settling the first attempt and retrying transient failures. */
    async #read(entry: CatalogEntry, settle: () => void): Promise<void> {
        // retry network and server errors in the background
        const { clock, network } = this.#environment;
        const backoff = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
            RetryPolicy.draw(`${entry.url} ${failures}`),
        );
        while (true) {
            let failure: unknown;
            let isRetryable = true;
            try {
                const prefetched = this.#prefetched.get(entry.url);
                this.#prefetched.delete(entry.url);
                const response = await (prefetched ?? network.fetch(new Request(entry.url)));
                if (response.ok) {
                    entry.set(Catalog.array().parse(await response.json()));
                    settle();

                    return;
                }
                failure = ViewError.peer(
                    "CATALOG",
                    response.status,
                    `could not read the catalogs of '${entry.locale}': status ${response.status}`,
                );
                isRetryable = response.status >= 500;
            } catch (error) {
                failure = error;
                isRetryable = !Failure.isRefusal(error);
            }

            // go on without them after the first miss
            if (backoff.failures === 0) {
                globalThis.reportError(failure);
                entry.set([]);
                settle();
            }
            if (!isRetryable) {
                return;
            }
            backoff.fail();
            await backoff.wait();
        }
    }
}

/** The localization of a page: its own catalogs, and those registered in its cache. */
export class PageLocalization {
    /** The localization the page renders in now. */
    readonly localization: Accessor<Localization>;
    /** Switch the page and its known apps to another language. */
    readonly change: (next: Language) => void;
    /** Dispose the reactive memo when the page leaves. */
    readonly #dispose: () => void;
    /** The page's context. */
    readonly #context: ViewContext;

    /** Localize a page from its language signal and its cache's entries. */
    private constructor(context: ViewContext, cache: CatalogCache) {
        // keep the context and the person's current language signal
        this.#context = context;
        const [language, setLanguage] = createSignal<Language>({
            locale: context.locale,
            timeZone: context.timeZone,
        });
        this.change = (next) => void setLanguage(next);

        // derive the localization of the language
        const { localization, dispose } = createRoot((stop) => {
            const derived = createMemo<Localization>((previous) => {
                // collect the loaded catalogs of the language
                const current = language();
                const chain = Locale.fallback(current.locale, SOURCE_LOCALE);
                const catalogs: Catalog[] = [];
                let isLoading = false;
                for (const entry of cache.entries()) {
                    if (chain.includes(entry.locale)) {
                        const read = cache.read(entry);
                        isLoading ||= read === null;
                        catalogs.push(...(read ?? []));
                    }
                }

                return isLoading && previous !== undefined
                    ? previous
                    : Localization.of(current.locale, catalogs, { timeZone: current.timeZone });
            });

            return { localization: derived, dispose: stop };
        });
        this.localization = localization;
        this.#dispose = dispose;
    }

    /** Read a page's own catalogs in its context's language. */
    static async open(
        context: ViewContext,
        root: string,
        owner: PackageId,
        cache: CatalogCache,
    ): Promise<PageLocalization> {
        // register the catalogs of the page
        cache.register(context.catalogs, owner, context.build, root);
        const chain = Locale.fallback(context.locale, SOURCE_LOCALE);
        await Promise.all(
            cache
                .entries()
                .filter((entry) => chain.includes(entry.locale))
                .map((entry) => cache.ready(entry)),
        );

        return new PageLocalization(context, cache);
    }

    /** Follow the person's language until aborted. */
    async follow(
        open: (scope: string) => Promise<ObjectReplica>,
        signal: AbortSignal,
    ): Promise<void> {
        // dispose the reactive memo when the page leaves
        signal.addEventListener("abort", () => this.#dispose(), { once: true });

        // leave a visitor's page in the language it rendered in
        const { user: person } = this.#context;
        if (!principal.user.is(person)) {
            return;
        }

        // localize the page in each language they change to
        const id = user.identifier(person.id);
        const replica = await open(id);
        for await (const language of Language.follow(replica, id, this.#context, signal)) {
            this.change(language);
        }
    }

    /** Fetch a page's own catalogs early, while its code loads. */
    static preload(
        context: ViewContext,
        root: string,
        cache: Pick<CatalogCache, "prefetch" | "missing">,
    ): void {
        // start fetching matching catalogs before the view module finishes loading
        const chain = Locale.fallback(context.locale, SOURCE_LOCALE);
        const missing = cache.missing(context.catalogs, context.build);
        for (const each of missing.filter(({ locale }) => chain.includes(locale))) {
            cache.prefetch(CatalogSet.url(root, each));
        }
    }
}
