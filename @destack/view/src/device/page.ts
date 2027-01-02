import { principal } from "@destack/access";
import type { Subject } from "@destack/sync";
import {
    Backoff,
    type Environment,
    NetworkError,
    OUTAGE_RETRY,
    RetryPolicy,
} from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { Failure } from "@destack/error";
import { DeviceCache } from "@destack/object/device/cache";
import { OriginPath } from "@destack/package";
import { ViewDescription } from "@destack/package/manifest";
import { type Digest, present } from "@destack/schema";
import { OfflinePageSet, PageHead } from "../declare/render.ts";
import { FailurePage } from "../static/failure.ts";
import { PageStorage } from "./storage.ts";

/** The lock of the tab that stores the pages. */
const LOCK_NAME = "destack.page";

/** How many files a device loads at once: the connections HTTP/1.1 allows an origin, minus two. */
const LOADS = 4;

/** The browser's storage, network, clock and locks. */
type PageEnvironment = Pick<
    Environment<BrowserCapability>,
    "clock" | "locks" | "network" | "storage"
>;

/** The build an installation runs for a person. */
export interface PageBuild {
    /** The name of the installation. */
    readonly installation: string;
    /** The build's image as its machine links it to the platform. */
    readonly link: Digest;
    /** The person signed in, or the visitor. */
    readonly user: Subject;
}

/** The pages a device opens offline, with the files in `DeviceCache`. */
export class PageCache {
    /** Where the browser stores the pages. */
    readonly #store: PageStorage;
    /** The files of the pages, which stay past the cache's limit. */
    readonly #cache: DeviceCache;
    /** The browser. */
    readonly #environment: PageEnvironment;

    /** Read and store the pages below an address. */
    constructor(root: string, environment: PageEnvironment) {
        this.#environment = environment;
        this.#store = new PageStorage(root, environment.storage);
        this.#cache = new DeviceCache(environment, () => this.#store.files());
    }

    /** Find the head of an installation's view at a path, for a page mounting it. */
    async head(installation: string, pathname: string): Promise<PageHead | undefined> {
        // find the view by the start of the path
        const set = await this.#read();
        const page = set?.pages.find((each) => each.installation === installation);
        const views = Object.fromEntries(
            Object.entries(page?.views ?? {}).filter(([, view]) => view.mode === "mount"),
        );
        const name = ViewDescription.find(views, pathname);

        return name === undefined ? undefined : views[name]?.head;
    }

    /** Store the pages of a person once the server answers, or fail past a timeout while online. */
    async follow(user: Subject, signal: AbortSignal, timeout?: number): Promise<void> {
        // remove the pages of another person at once
        const stored = await this.#read();
        if (stored !== undefined && stored.user.id !== user.id) {
            await this.remove();
        }

        // store the pages, waiting while the server gives no answer
        const { clock, locks, network } = this.#environment;
        const losses = new Backoff(OUTAGE_RETRY, clock, network, (failures) =>
            RetryPolicy.draw(`${this.#store.root} ${failures}`),
        );
        const passed = timeout === undefined ? undefined : clock.timeout(timeout);
        const isRetried = (error: unknown): boolean => {
            // go on while the link is down, or for a lost request until the timeout
            signal.throwIfAborted();
            const isLost = NetworkError.is(error, "FETCH_UNAVAILABLE");

            return passed === undefined
                ? Failure.isOutage(Failure.of(error))
                : !network.isOnline || (isLost && !passed.aborted);
        };
        for (;;) {
            const ending =
                timeout === undefined ? signal : AbortSignal.any([signal, clock.timeout(timeout)]);
            // ask from one tab at once, which waits before the next one asks
            const isStored = await locks
                .request(LOCK_NAME, { signal: ending }, async () => {
                    try {
                        await this.#update(ending);

                        return true;
                    } catch (error) {
                        // fail where no retry helps
                        if (!isRetried(error)) {
                            throw error;
                        }
                        losses.fail();
                        await losses.wait(signal);

                        return false;
                    }
                })
                .catch((error: unknown) => {
                    // wait for the lock again after a timeout without a link
                    if (!isRetried(error)) {
                        throw error;
                    }

                    return false;
                });
            if (isStored) {
                return;
            }
        }
    }

    /** Store the pages again when an installation runs another build than the stored page. */
    async renew(
        { installation, link, user }: PageBuild,
        signal: AbortSignal,
        timeout?: number,
    ): Promise<void> {
        // leave the pages for a visitor, and a device without pages
        if (!principal.user.is(user) || (await this.#store.description()) === undefined) {
            return;
        }

        // store the pages unless the build's page is stored
        const set = await this.#read();
        const page = set?.pages.find((each) => each.installation === installation);
        const isStored = Object.values(page?.views ?? {}).some(
            ({ head }) => head.context?.link === link,
        );
        if (!isStored) {
            await this.follow(user, signal, timeout);
        }
    }

    /** Remove the pages. */
    async remove(): Promise<void> {
        await this.#store.remove();
    }

    /** Store each page the server describes, after the files. */
    async #update(signal: AbortSignal): Promise<void> {
        // ask the server conditionally with the stored ETag
        const address = `${this.#store.root}${OriginPath.page}`;
        const tag = await this.#store.tag();
        const request = new Request(address, {
            signal,
            ...(tag === undefined ? {} : { headers: { "if-none-match": tag } }),
        });
        const answered = await this.#environment.network.fetch(request);
        if (answered.status === 304) {
            return;
        }
        if (!answered.ok) {
            throw Failure.error(await Failure.read(answered));
        }
        const etag = answered.headers.get("etag") ?? undefined;
        const set = OfflinePageSet.parse(await answered.json());

        // go on with the stored pages of the apps the server still has
        const stored = await this.#read();
        const described = set.pages.map(({ installation }) => installation);
        const names = new Set([...described, ...set.unavailable]);
        let pages = (stored?.pages ?? []).filter(({ installation }) => names.has(installation));

        // replace each page once every file is stored
        let failure: { readonly error: unknown } | undefined;
        for (const page of set.pages) {
            const before = pages.find(({ installation }) => installation === page.installation);
            try {
                if (before?.files.join() !== page.files.join()) {
                    await this.#load(page.files, signal);
                }
                pages = [...pages.filter((each) => each !== before), page];
                await this.#write({ ...set, pages });
            } catch (error) {
                // go on past an app whose files do not load
                signal.throwIfAborted();
                failure ??= { error };
            }
        }

        // fail with the first app that did not load, leaving out the ETag so a retry runs
        if (failure !== undefined) {
            throw failure.error;
        }

        // store the ETag once every app's files are loaded
        if (etag !== undefined) {
            await this.#store.writeTag(etag);
        }
    }

    /** Load files the device lacks, a few at once. */
    async #load(files: readonly string[], signal: AbortSignal): Promise<void> {
        const waiting = files.values();
        const load = async () => {
            for (const file of waiting) {
                await this.#cache.load(file, signal);
            }
        };
        await Promise.all(Array.from({ length: LOADS }, load));
    }

    /** Read the stored pages, undefined without any this build reads. */
    async #read(): Promise<OfflinePageSet | undefined> {
        return OfflinePageSet.safeParse(await this.#store.description()).data;
    }

    /** Replace the stored pages and documents. */
    async #write(set: OfflinePageSet): Promise<void> {
        // write each document as the server does
        const { origin } = new URL(this.#store.root);
        const heads = set.pages.flatMap((page) =>
            Object.values(page.views).flatMap(({ mode, head }) =>
                mode === "document" ? [head] : [],
            ),
        );
        const documents = heads.map(({ context, ...head }) => {
            // render the head in the person's language
            const shown = present(context, "the context of a stored view");
            const templates = FailurePage.templates(shown.locale);
            const written = PageHead.document(shown, head, templates, null);
            const headers = { ...Object.fromEntries(written.headers), ...set.headers };

            return [`${origin}${shown.root}/`, new Response(written.body, { headers })] as const;
        });

        // store the documents with the description and files
        const files = set.pages.flatMap((page) => page.files);
        await this.#store.write(set, new Map(documents), [...new Set(files)]);
    }
}
