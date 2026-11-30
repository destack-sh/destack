import type { BuildStore } from "@destack/build/store";
import type { Environment } from "@destack/environment";
import { Digest, present, schema } from "@destack/schema";
import { RegistryError } from "../error/index.ts";

/** The public npm registry a mirror fetches from. */
export const NPM_UPSTREAM = "https://registry.npmjs.org";

/** The upstream fetches a mirror runs at once: 4, where 48 stalled on npmjs for up to 67 s. */
const UPSTREAM_FETCHES = 4;

/** The packages whose tarballs a mirror notes: 256, as TypeScript's 3k versions take ~300 KB. */
const LISTED_PACKAGES = 256;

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

/** A tarball a listing names: where upstream serves it and its integrity, which never change. */
interface NpmListingEntry {
    /** The tarball's URL upstream. */
    readonly url: string;
    /** The tarball's subresource integrity, such as `sha512-…`. */
    readonly integrity: string;
}

/** A pull-through mirror of the public npm registry: listings as asked, tarballs once, verified. */
export class NpmMirror {
    /** The bytes of the tarballs fetched so far, by their integrity. */
    readonly #cache: BuildStore["cache"];
    /** The fetch reaching upstream. */
    readonly #fetch: (request: Request) => Promise<Response>;
    /** The crypto the mirror verifies tarballs with. */
    readonly #environment: Pick<Environment, "crypto">;
    /** Each package's tarballs by file name, its least recent first, as npm never changes them. */
    readonly #listings = new Map<string, ReadonlyMap<string, NpmListingEntry>>();
    /** The upstream fetches running. */
    #running = 0;
    /** The upstream fetches waiting for one to end. */
    readonly #waiting: (() => void)[] = [];

    /** Mirror npmjs through a fetch, keeping tarballs in a cache. */
    constructor(
        cache: BuildStore["cache"],
        fetch: (request: Request) => Promise<Response>,
        environment: Pick<Environment, "crypto">,
    ) {
        this.#cache = cache;
        this.#fetch = fetch;
        this.#environment = environment;
    }

    /** Answer a package's listing, its tarballs addressed below the mirror's address. */
    async listing(name: string, address: string): Promise<Response> {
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
    async tarball(name: string, file: string): Promise<Response> {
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

    /** Read a package's listing from upstream and note its tarballs, none for an unknown one. */
    async #listing(name: string): Promise<{
        readonly listing: NpmListing | undefined;
        readonly entries: ReadonlyMap<string, NpmListingEntry> | undefined;
    }> {
        // read it from upstream
        const url = `${NPM_UPSTREAM}/${name.replace("/", "%2f")}`;
        const request = new Request(url, { headers: { accept: ABBREVIATED } });
        const listing = await this.#upstream(request, async (response) =>
            response.status === 404 ? undefined : NpmListing.parse(await response.json()),
        );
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
        // wait for a free fetch
        if (this.#running >= UPSTREAM_FETCHES) {
            await new Promise<void>((resolve) => {
                this.#waiting.push(resolve);
            });
        }
        this.#running += 1;

        // fetch and read it, handing the fetch on once it ends
        try {
            const response = await this.#fetch(request);
            if (response.status !== 200 && response.status !== 404) {
                await response.body?.cancel();
                throw RegistryError.of(
                    "REMOTE_UNREACHABLE",
                    `could not read '${request.url}' from npm: HTTP ${response.status}`,
                );
            }

            return await read(response);
        } finally {
            this.#running -= 1;
            this.#waiting.shift()?.();
        }
    }

    /** Read a tarball URL's file name, such as `typescript-7.0.2.tgz`. */
    static #file(tarball: string): string {
        return present(new URL(tarball).pathname.split("/").at(-1), `the file of '${tarball}'`);
    }
}
