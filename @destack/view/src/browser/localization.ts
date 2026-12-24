import { principal } from "@destack/access";
import { user } from "@destack/account/object";
import type { Environment } from "@destack/environment";
import { Failure } from "@destack/error";
import { Catalog, Locale, type LocaleTag, Localization, SOURCE_LOCALE } from "@destack/locale";
import type { ObjectReplica } from "@destack/object/client";
import type { PackageId } from "@destack/package";
import { type Accessor, createSignal } from "solid-js";
import type { ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { Language } from "../page/locale.ts";

/** The catalogs a page fetches, each once. */
export class CatalogCache {
    /** The JSON bodies fetched, by URL. */
    readonly #catalogs = new Map<string, Promise<unknown>>();
    /** The network the page fetches over. */
    readonly #network: Pick<Environment["network"], "fetch">;

    /** Start without catalogs. */
    constructor(network: Pick<Environment["network"], "fetch">) {
        this.#network = network;
    }

    /** Fetch the JSON body of a catalog once, forgetting a failure. */
    fetch(url: string, path: string): Promise<unknown> {
        // reuse an in-flight or resolved catalog body, evicting on failure
        let pending = this.#catalogs.get(url);
        if (pending === undefined) {
            pending = this.#network
                .fetch(new Request(url))
                .then(async (response) => {
                    if (!response.ok) {
                        throw ViewError.peer(
                            "CATALOG",
                            response.status,
                            `could not read the catalog at '${path}': status ${response.status}`,
                        );
                    }

                    const parsed: unknown = await response.json();

                    return parsed;
                })
                .catch((error: unknown) => {
                    if (this.#catalogs.get(url) === pending) {
                        this.#catalogs.delete(url);
                    }
                    throw error;
                });
            this.#catalogs.set(url, pending);
        }

        return pending;
    }
}

/** The localization of a page: its own catalogs, and those of each app it shows. */
export class PageLocalization {
    /** The localization the page renders in now. */
    readonly localization: Accessor<Localization>;
    /** Render the page in another localization. */
    readonly #set: (next: Localization) => void;
    /** The page's root, which serves the catalogs of its build and of the space's apps. */
    readonly #root: string;
    /** The package whose view the page shows. */
    readonly #owner: PackageId;
    /** The page's cache, which read each catalog once. */
    readonly #cache: Pick<CatalogCache, "fetch">;
    /** The packages of the page's cache, whose catalogs its context lists. */
    readonly #packages: ReadonlySet<PackageId>;
    /** The page's context, which lists its own catalogs. */
    readonly #context: ViewContext;
    /** The person's language. */
    #language: Language;
    /** The catalogs read in the person's language. */
    #catalogs: readonly Catalog[];
    /** The apps loaded in the person's language, with or without a catalog. */
    #loaded = new Set<PackageId>();

    /** Localize a page in its context's language with its own catalogs. */
    private constructor(
        context: ViewContext,
        catalogs: readonly Catalog[],
        root: string,
        owner: PackageId,
        cache: Pick<CatalogCache, "fetch">,
    ) {
        // keep the language and where catalogs come from, rendering in it at once
        const { locale, timeZone } = context;
        this.#context = context;
        this.#language = { locale, timeZone };
        this.#packages = new Set([
            owner,
            ...context.catalogs.flatMap((path) => Catalog.at(path)?.dependency ?? []),
        ]);
        this.#catalogs = catalogs;
        this.#root = root;
        this.#owner = owner;
        this.#cache = cache;
        const [localization, setLocalization] = createSignal(this.#localized());
        this.localization = localization;
        this.#set = (next) => void setLocalization(next);
    }

    /** Read a page's own catalogs in its context's language. */
    static async open(
        context: ViewContext,
        root: string,
        owner: PackageId,
        cache: Pick<CatalogCache, "fetch">,
    ): Promise<PageLocalization> {
        const catalogs = await PageLocalization.#own(context, context.locale, root, owner, cache);

        return new PageLocalization(context, catalogs, root, owner, cache);
    }

    /** Follow the language of the page's person until aborted, none for a visitor. */
    async follow(
        open: (scope: string) => Promise<ObjectReplica>,
        signal: AbortSignal,
    ): Promise<void> {
        // leave a visitor's page in the language it rendered in
        const { user: person } = this.#context;
        if (!principal.user.is(person)) {
            return;
        }

        // localize the page in each language they change to
        const id = user.identifier(person.id);
        const replica = await open(id);
        for await (const language of Language.follow(replica, id, this.#context, signal)) {
            await this.change(language);
        }
    }

    /** Localize the page and the apps shown so far in another language, all at once. */
    async change(language: Language): Promise<void> {
        // read their catalogs in it
        const { locale } = language;
        const loaded = new Set(this.#loaded);
        const [own, ...apps] = await Promise.all([
            PageLocalization.#own(this.#context, locale, this.#root, this.#owner, this.#cache),
            ...[...loaded].map(async (app) => {
                try {
                    return await this.#read(app, locale);
                } catch (error) {
                    // report a failed app, which its next message loads again
                    loaded.delete(app);
                    globalThis.reportError(error);

                    return [];
                }
            }),
        ]);

        // render in it once
        this.#catalogs = [...own, ...apps.flat()];
        this.#language = language;
        this.#loaded = loaded;
        this.#set(this.#localized());
    }

    /** Localize in the person's language with the catalogs read so far. */
    #localized(): Localization {
        const { locale, timeZone } = this.#language;

        return Localization.of(locale, this.#catalogs, {
            timeZone,
            onMissing: (packageId) => this.#load(packageId),
        });
    }

    /** Load the catalogs of an app at its first message on the page. */
    #load(packageId: PackageId): void {
        // load it once per language, and none of the page's cache, read as it opened
        if (this.#packages.has(packageId) || this.#loaded.has(packageId)) {
            return;
        }
        this.#loaded.add(packageId);

        // localize the page with them, unless the person changed language meanwhile
        const loaded = this.#loaded;
        this.#read(packageId, this.#language.locale)
            .then((catalogs) => {
                if (loaded === this.#loaded && catalogs.length > 0) {
                    this.#catalogs = [...this.#catalogs, ...catalogs];
                    this.#set(this.#localized());
                }
            })
            .catch((error: unknown) => globalThis.reportError(error));
    }

    /** Read a package's catalogs in a language and its fallbacks. */
    async #read(packageId: PackageId, locale: LocaleTag): Promise<Catalog[]> {
        const read = await Promise.all(
            Locale.fallback(locale, SOURCE_LOCALE)
                .filter((each) => each !== SOURCE_LOCALE)
                .map(async (each) => {
                    const path = Catalog.path({ package: packageId, locale: each }, this.#owner);
                    try {
                        const body = await this.#cache.fetch(`${this.#root}/${path}`, path);

                        return [Catalog.of(path, body, this.#owner)];
                    } catch (error) {
                        // leave a package without this language in its source language
                        if (Failure.of(error).code === "NOT_FOUND") {
                            return [];
                        }
                        throw error;
                    }
                }),
        );

        return read.flat();
    }

    /** Fetch a page's own catalogs early, while its code loads. */
    static preload(context: ViewContext, root: string, cache: Pick<CatalogCache, "fetch">): void {
        for (const path of PageLocalization.#paths(context, context.locale)) {
            cache.fetch(`${root}/${path}`, path).catch(() => undefined);
        }
    }

    /** List the paths of a page's own catalogs in a language and its fallbacks. */
    static #paths(context: ViewContext, locale: LocaleTag): readonly string[] {
        const chain = Locale.fallback(locale, SOURCE_LOCALE);

        return context.catalogs.filter((path) => {
            const at = Catalog.at(path);
            if (at === undefined) {
                throw new TypeError(`page context is invalid: '${path}' is not a catalog's path`);
            }

            return chain.includes(at.locale);
        });
    }

    /** Read the page's own catalogs in a language and its fallbacks. */
    static async #own(
        context: ViewContext,
        locale: LocaleTag,
        root: string,
        owner: PackageId,
        cache: Pick<CatalogCache, "fetch">,
    ): Promise<Catalog[]> {
        const paths = PageLocalization.#paths(context, locale);

        return await Promise.all(
            paths.map(async (path) =>
                Catalog.of(path, await cache.fetch(`${root}/${path}`, path), owner),
            ),
        );
    }
}
