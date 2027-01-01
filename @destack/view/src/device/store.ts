import type { BrowserEnvironment } from "@destack/environment/browser";
import { OriginPath } from "@destack/package";

/** The name of the browser cache of the pages. */
const CACHE_NAME = "destack.page";

/** The path of the file list below a root. */
const FILES_PATH = `${OriginPath.page}/files`;

/** The stored pages below a root: the description, documents and files. */
export class PageStore {
    /** The address of the root: an origin and a base. */
    readonly root: string;
    /** The browser's storage. */
    readonly #storage: Pick<BrowserEnvironment["storage"], "cache">;

    /** Store the pages below an address in a browser's storage. */
    constructor(root: string, storage: Pick<BrowserEnvironment["storage"], "cache">) {
        this.root = root;
        this.#storage = storage;
    }

    /** Read the document of an address, else of the root. */
    async document(address: URL): Promise<Response | undefined> {
        // find the document of the path's first segment
        const cache = await this.#open();
        const [, segment = ""] = `${address.origin}${address.pathname}`
            .slice(this.root.length)
            .split("/");
        const named = segment === "" ? undefined : await cache.match(`${this.root}/${segment}/`);

        return named ?? (await cache.match(`${this.root}/`));
    }

    /** Read the description of the pages, undefined without one. */
    async description(): Promise<unknown> {
        const cache = await this.#open();
        const stored = await cache.match(`${this.root}${OriginPath.page}`);

        return await stored?.json();
    }

    /** List the files of the pages below every root of the origin. */
    async files(): Promise<string[]> {
        // read the list below each root
        const cache = await this.#open();
        const listed = (await cache.keys()).filter(({ url }) => url.endsWith(FILES_PATH));
        const texts = await Promise.all(
            listed.map(async ({ url }) => (await (await cache.match(url))?.text()) ?? ""),
        );

        return texts.flatMap((text) => text.split("\n"));
    }

    /** Replace the pages, with the documents by address. */
    async write(
        description: object,
        documents: ReadonlyMap<string, Response>,
        files: readonly string[],
    ): Promise<void> {
        // write the file list first, so every file stays
        const cache = await this.#open();
        const written = new Map([
            [`${this.root}${FILES_PATH}`, new Response(files.join("\n"))],
            ...documents,
            [`${this.root}${OriginPath.page}`, Response.json(description)],
        ]);
        for (const [address, response] of written) {
            await cache.put(address, response);
        }

        // remove the documents of removed views
        await this.#remove(new Set(written.keys()));
    }

    /** Remove the pages. */
    async remove(): Promise<void> {
        await this.#remove(new Set());
    }

    /** Remove the stored pages below the root, except some addresses. */
    async #remove(except: ReadonlySet<string>): Promise<void> {
        const cache = await this.#open();
        for (const { url } of await cache.keys()) {
            if (url.startsWith(`${this.root}/`) && !except.has(url)) {
                await cache.delete(url);
            }
        }
    }

    /** Open the browser cache. */
    async #open(): ReturnType<BrowserEnvironment["storage"]["cache"]> {
        return await this.#storage.cache(CACHE_NAME);
    }
}
