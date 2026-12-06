import type { BuildStore } from "@destack/build/store";
import { type Clock, type Environment, type FetchOptions, Pipe } from "@destack/environment";
import { Digest, present, schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { RegistryError } from "../error/index.ts";

/** The public npm registry a mirror fetches from. */
export const NPM_UPSTREAM = "https://registry.npmjs.org";

/** The upstream fetches a mirror runs at once on HTTP/2: Home's 470 took 1.6 s at 64. */
const UPSTREAM_FETCHES = 64;

/** The milliseconds npm may send nothing: 8x the slowest headers of 1410 on HTTP/2, 1.2 s. */
const UPSTREAM_TIMEOUT = 10_000;

/** The packages whose tarballs a mirror notes: 256, as TypeScript's 3k versions take ~300 KB. */
const LISTED_PACKAGES = 256;

/** The milliseconds in a second, which `max-age` and `age` count in. */
const MILLISECONDS_PER_SECOND = 1000;

/** The media type of npm's abbreviated metadata, which installing clients ask for. */
const ABBREVIATED = "application/vnd.npm.install-v1+json";

/** A listing's fields the mirror reads: each version's tarball and its integrity. */
const NpmListing = schema.looseObject({
    /** Each version, by its version. */
    versions: schema.record(
        schema.string(),
        schema.looseObject({
            /** Where the version's tarball lies and its digest. */
            dist: schema.looseObject({
                /** The tarball's URL. */
                tarball: schema.string(),
                /** The tarball's subresource integrity, such as `sha512-…`. */
                integrity: schema.string(),
            }),
        }),
    ),
});
/** A listing's fields the mirror reads. */
type NpmListing = schema.Infer<typeof NpmListing>;

/** A listing the mirror keeps: upstream's answer and when it goes stale, in epoch milliseconds. */
const NpmKeptListing = schema.object({
    /** The listing upstream answered. */
    listing: NpmListing,
    /** When the listing goes stale, by upstream's `max-age` less its `age`, as RFC 9111 counts. */
    expires: schema.number(),
});

/** A tarball a listing names: where upstream serves it and its integrity, which never change. */
interface NpmListingEntry {
    /** The tarball's URL upstream. */
    readonly url: string;
    /** The tarball's subresource integrity, such as `sha512-…`. */
    readonly integrity: string;
}

/** A pull-through mirror of npmjs: listings while fresh, tarballs once and verified. */
export class NpmMirror {
    /** The tarballs fetched so far by their integrity, and the listings by their package. */
    readonly #cache: BuildStore["cache"];
    /** The fetch reaching upstream. */
    readonly #fetch: (request: Request, options: FetchOptions) => Promise<Response>;
    /** The crypto the mirror verifies tarballs with, and the clock listings go stale by. */
    readonly #environment: Pick<Environment, "crypto" | "clock">;
    /** The scope timing the mirror's answers and upstream fetches. */
    readonly #scope: TelemetryScope;
    /** Each package's tarballs by file name, its least recent first, as npm never changes them. */
    readonly #listings = new Map<string, ReadonlyMap<string, NpmListingEntry>>();
    /** The upstream fetches running. */
    #running = 0;
    /** The upstream fetches waiting for one to end. */
    readonly #waiting: (() => void)[] = [];

    /** Mirror npmjs through a fetch, keeping tarballs and listings in a cache. */
    constructor(
        cache: BuildStore["cache"],
        fetch: (request: Request, options: FetchOptions) => Promise<Response>,
        environment: Pick<Environment, "crypto" | "clock" | "telemetry">,
    ) {
        // set the cache, the fetch and the environment, and the scope timing them
        this.#cache = cache;
        this.#fetch = fetch;
        this.#environment = environment;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Answer a package's listing, its tarballs addressed below the mirror's address. */
    listing(name: string, address: string): Promise<Response> {
        return this.#scope.span("destack.npm.listing", { "destack.npm.package": name }, () =>
            this.#answerListing(name, address),
        );
    }

    /** Read a package's listing and address its tarballs below the mirror. */
    async #answerListing(name: string, address: string): Promise<Response> {
        // answer 404 for a package upstream lacks, as npm clients expect
        const { listing } = await this.#listing(name);
        if (listing === undefined) {
            return new Response(null, { status: 404 });
        }

        // address each tarball below the mirror
        const versions = Object.fromEntries(
            Object.entries(listing.versions).map(([version, release]) => {
                const tarball = `${address}/${name}/-/${NpmMirror.#file(release.dist.tarball)}`;

                return [version, { ...release, dist: { ...release.dist, tarball } }];
            }),
        );

        return Response.json(
            { ...listing, versions },
            { headers: { "content-type": ABBREVIATED } },
        );
    }

    /** Answer a release's tarball, fetched from upstream once and stored under its integrity. */
    tarball(name: string, file: string): Promise<Response> {
        return this.#scope.span("destack.npm.tarball", { "destack.npm.package": name }, () =>
            this.#answerTarball(name, file),
        );
    }

    /** Read a release's tarball from the cache, else upstream, in the tarball's span. */
    async #answerTarball(name: string, file: string): Promise<Response> {
        // find the file's entry, reading the listing again once it left the cache, 404 for one upstream lacks
        const known = this.#listings.get(name)?.get(file);
        const entry = known ?? (await this.#listing(name)).entries?.get(file);
        if (entry === undefined) {
            return new Response(null, { status: 404 });
        }

        // answer it from the cache, else fetch, verify and store it
        const { crypto } = this.#environment;
        const key = await Digest.json({ npm: entry.integrity }, crypto);
        const hit = await this.#cache.read(key);
        const bytes = hit ?? (await this.#download(entry.url, entry.integrity));
        if (hit === undefined) {
            await this.#cache.write(key, bytes);
        }

        return new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
    }

    /** Read a package's listing, kept while fresh, and note its tarballs. */
    async #listing(name: string): Promise<{
        readonly listing: NpmListing | undefined;
        readonly entries: ReadonlyMap<string, NpmListingEntry> | undefined;
    }> {
        // take the kept listing while fresh, else read it from upstream
        const { crypto, clock } = this.#environment;
        const key = await Digest.json({ npm: name, kind: "listing" }, crypto);
        const stored = await this.#cache.read(key);
        const kept =
            stored === undefined
                ? undefined
                : NpmKeptListing.parse(JSON.parse(new TextDecoder().decode(stored)));
        const listing =
            kept !== undefined && clock.now() < kept.expires
                ? kept.listing
                : await this.#refresh(name, key);
        if (listing === undefined) {
            return { listing, entries: undefined };
        }

        // note its tarballs as the most recent, dropping the least recent package past the limit
        const entries = new Map(
            Object.values(listing.versions).map((release) => [
                NpmMirror.#file(release.dist.tarball),
                { url: release.dist.tarball, integrity: release.dist.integrity },
            ]),
        );
        this.#listings.delete(name);
        this.#listings.set(name, entries);
        const [oldest] = this.#listings.keys();
        if (this.#listings.size > LISTED_PACKAGES && oldest !== undefined) {
            this.#listings.delete(oldest);
        }

        return { listing, entries };
    }

    /** Read a package's listing from upstream again, keeping it while it stays fresh. */
    async #refresh(name: string, key: Digest): Promise<NpmListing | undefined> {
        // read it, absent for a package upstream lacks
        const url = `${NPM_UPSTREAM}/${name.replace("/", "%2f")}`;
        const request = new Request(url, { headers: { accept: ABBREVIATED } });
        const read = await this.#upstream(request, async (response) =>
            response.status === 404
                ? undefined
                : {
                      listing: NpmListing.parse(await response.json()),
                      lifetime: NpmMirror.#lifetime(response.headers),
                  },
        );
        if (read === undefined) {
            return undefined;
        }

        // keep it until it goes stale
        const { listing, lifetime } = read;
        if (lifetime > 0) {
            const expires = this.#environment.clock.now() + lifetime;
            const kept = new TextEncoder().encode(JSON.stringify({ listing, expires }));
            await this.#cache.write(key, kept);
        }

        return listing;
    }

    /** Download a tarball from upstream, refusing bytes that do not match its integrity. */
    async #download(url: string, integrity: string): Promise<Uint8Array<ArrayBuffer>> {
        // read the bytes, refusing a tarball upstream lacks
        const bytes = await this.#upstream(new Request(url), async (response) => {
            if (response.status === 404) {
                throw RegistryError.of(
                    "REMOTE_UNREACHABLE",
                    `could not read '${url}' from npm: HTTP 404`,
                );
            }

            return new Uint8Array(await response.arrayBuffer());
        });

        // refuse bytes whose SHA-512 differs from the listing's
        const digest = new Uint8Array(await this.#environment.crypto.digest("SHA-512", bytes));
        if (`sha512-${digest.toBase64()}` !== integrity) {
            throw RegistryError.of(
                "TARBALL_INVALID",
                `tarball '${url}' is invalid: its bytes do not match its integrity`,
            );
        }

        return bytes;
    }

    /** Fetch from upstream and read the answer, a few at once, refusing one but 200 or 404. */
    async #upstream<Read>(
        request: Request,
        read: (response: Response) => Promise<Read>,
    ): Promise<Read> {
        // note the fetch as asked, with the fetches running and waiting before it
        const { clock } = this.#environment;
        const asked = clock.now();
        const counted = {
            "url.full": request.url,
            "destack.npm.fetch.running": this.#running,
            "destack.npm.fetch.waiting": this.#waiting.length,
        };
        this.#scope.log.debug("destack.npm.fetch.asked", counted);

        // wait for a free fetch
        if (this.#running >= UPSTREAM_FETCHES) {
            await new Promise<void>((resolve) => {
                this.#waiting.push(resolve);
            });
        }
        this.#running += 1;

        // fetch and read it in its span, handing the fetch on once it ends
        const started = clock.now();
        const waited = { ...counted, "destack.npm.fetch.wait_ms": started - asked };
        try {
            return await this.#scope.span("destack.npm.fetch", waited, async (span) => {
                // send it over HTTP/2, all fetches sharing one connection, failing once npm stays silent
                using idle = new IdleTimeout(clock, UPSTREAM_TIMEOUT);
                const { signal } = idle;
                const timed = new Request(request, { signal });
                const response = await this.#fetch(timed, { protocol: "http2" }).catch(
                    (error: unknown) => {
                        throw NpmMirror.#unreachable(request, signal, error);
                    },
                );

                // time its headers, which restart the timeout
                idle.restart();
                span.setAttributes({
                    "http.response.status_code": response.status,
                    "destack.npm.fetch.headers_ms": clock.now() - started,
                });

                // refuse an answer but 200 or 404
                if (response.status !== 200 && response.status !== 404) {
                    await response.body?.cancel();
                    throw RegistryError.of(
                        "REMOTE_UNREACHABLE",
                        `could not read '${request.url}' from npm: HTTP ${response.status}`,
                    );
                }

                // read the answer, each chunk restarting the timeout, as a slow link sends a large tarball for long
                return await read(idle.watch(response)).catch((error: unknown) => {
                    throw NpmMirror.#unreachable(request, signal, error);
                });
            });
        } finally {
            this.#running -= 1;
            this.#waiting.shift()?.();
        }
    }

    /** Report a fetch that timed out as npm unreachable, and any other failure as it is. */
    static #unreachable(request: Request, signal: AbortSignal, error: unknown): unknown {
        return signal.aborted
            ? RegistryError.of(
                  "REMOTE_UNREACHABLE",
                  `could not read '${request.url}' from npm: nothing arrived for ${UPSTREAM_TIMEOUT} ms`,
                  { cause: error },
              )
            : error;
    }

    /** Read how long a response stays fresh in milliseconds: its `max-age` less its `age`. */
    static #lifetime(headers: Headers): number {
        // keep nothing upstream forbids keeping or gives no max-age
        const control = headers.get("cache-control") ?? "";
        const maxAge = /(?:^|,)\s*max-age=(\d+)/u.exec(control)?.[1];
        if (maxAge === undefined || /no-store|no-cache/u.test(control)) {
            return 0;
        }

        // subtract the age the response already has in shared caches
        const age = Number(headers.get("age") ?? "0");

        return Math.max(0, Number(maxAge) - age) * MILLISECONDS_PER_SECOND;
    }

    /** Read a tarball URL's file name, such as `typescript-7.0.2.tgz`. */
    static #file(tarball: string): string {
        return present(new URL(tarball).pathname.split("/").at(-1), `the file of '${tarball}'`);
    }
}

/** A timeout that each sign of progress restarts, as an idle socket's does. */
class IdleTimeout implements Disposable {
    /** The signal aborted once no progress comes within the timeout. */
    readonly signal: AbortSignal;
    /** The controller aborting the signal. */
    readonly #controller = new AbortController();
    /** The clock the timer runs on. */
    readonly #clock: Pick<Clock, "setTimeout" | "clearTimeout">;
    /** The milliseconds without progress before the signal aborts. */
    readonly #milliseconds: number;
    /** The running timer's handle. */
    #timer: number;

    /** Start the timeout on a clock. */
    constructor(clock: Pick<Clock, "setTimeout" | "clearTimeout">, milliseconds: number) {
        // keep the clock and the timeout, and start the timer
        this.#clock = clock;
        this.#milliseconds = milliseconds;
        this.signal = this.#controller.signal;
        this.#timer = this.#start();
    }

    /** Restart the timeout on progress. */
    restart(): void {
        this.#clock.clearTimeout(this.#timer);
        this.#timer = this.#start();
    }

    /** Pass a response on, restarting the timeout at each chunk of its body. */
    watch(response: Response): Response {
        // pass a response without a body as it is
        if (response.body === null) {
            return response;
        }

        // restart at each chunk, keeping the status and headers
        const progress = new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, controller) => {
                this.restart();
                controller.enqueue(chunk);
            },
        });

        return new Response(Pipe.through(response.body, progress), response);
    }

    /** Stop the timer. */
    [Symbol.dispose](): void {
        this.#clock.clearTimeout(this.#timer);
    }

    /** Start a timer aborting the signal as a timeout does. */
    #start(): number {
        return this.#clock.setTimeout(() => {
            const error = new DOMException("the operation timed out", "TimeoutError");
            this.#controller.abort(error);
        }, this.#milliseconds);
    }
}
