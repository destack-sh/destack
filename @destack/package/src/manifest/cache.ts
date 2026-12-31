import { Cache, type Telemetry } from "@destack/environment";
import type { Digest } from "@destack/schema";
import type { PackageFile } from "../file/file.ts";
import type { BuildManifest } from "./manifest.ts";

/**
 * The most file bytes of the values read from many builds: 4 MiB.
 *
 * A cloud layer has 3 MB of manifests and bundles.
 * Parsed JSON takes about 1.75 times its bytes in V8: 7 MB of an isolate's 128 MB when full.
 */
const FILE_CACHE_BYTES = 4 * 1024 * 1024;

/** A value read from a build's file, weighed by the file's bytes. */
type BuildFileEntry = {
    /** The bytes of the file. */
    readonly size: number;
} & (
    | {
          /** A build's parsed manifest. */
          readonly kind: "manifest";
          /** The manifest. */
          readonly manifest: BuildManifest;
      }
    | {
          /** A file read whole. */
          readonly kind: "bytes";
          /** The file's bytes. */
          readonly bytes: Uint8Array<ArrayBuffer>;
      }
    | {
          /** What a reader made of a file, such as a parsed list. */
          readonly kind: "derived";
          /** The name of the derivation, which fixes the value's type. */
          readonly name: string;
          /** The value. */
          readonly value: unknown;
      }
);

/**
 * The values one owner reads from builds' files, each read once while stored.
 *
 * Store only what was read, such as parsed fields, never an object that starts reads.
 */
export class BuildFileCache {
    /** The values: one build's in a map, many builds' in a cache. */
    readonly #values: Map<string, BuildFileEntry> | Cache<BuildFileEntry>;
    /** The owner's running reads. */
    readonly #reads = new Map<string, Promise<BuildFileEntry>>();

    /** Read one build's values, or many builds' into a cache. */
    constructor(values: Map<string, BuildFileEntry> | Cache<BuildFileEntry> = new Map()) {
        this.#values = values;
    }

    /** Read many builds' values, the least recently used dropped first. */
    static of(telemetry: Pick<Telemetry, "meters" | "finalizers">): BuildFileCache {
        return new BuildFileCache(
            new Cache({
                name: "build_file",
                capacity: FILE_CACHE_BYTES,
                weigh: (_key, value: BuildFileEntry) => value.size,
                telemetry,
            }),
        );
    }

    /** Read as another owner over the same values. */
    fork(): BuildFileCache {
        return new BuildFileCache(this.#values);
    }

    /** Read a build's manifest. */
    async manifest(
        file: Pick<PackageFile, "digest" | "size">,
        read: () => Promise<BuildManifest>,
    ): Promise<BuildManifest> {
        // read it under its own kind
        const { digest, size } = file;
        const value = await this.#read(`manifest ${digest}`, async () => ({
            kind: "manifest",
            size,
            manifest: await read(),
        }));
        if (value.kind !== "manifest") {
            throw BuildFileCache.#mismatch(value, "manifest", digest);
        }

        return value.manifest;
    }

    /** Read a file whole. */
    async bytes(
        file: Pick<PackageFile, "digest" | "size">,
        read: () => Promise<Uint8Array<ArrayBuffer>>,
    ): Promise<Uint8Array<ArrayBuffer>> {
        // read it under its own kind
        const { digest, size } = file;
        const value = await this.#read(`bytes ${digest}`, async () => ({
            kind: "bytes",
            size,
            bytes: await read(),
        }));
        if (value.kind !== "bytes") {
            throw BuildFileCache.#mismatch(value, "bytes", digest);
        }

        return value.bytes;
    }

    /** Report whether a derived value for a file is cached or currently being read. */
    hasDerived(digest: Digest, name: string): boolean {
        const key = `derived ${digest} ${name}`;

        return this.#values.get(key) !== undefined || this.#reads.has(key);
    }

    /** Derive a value from a file by a name, which must always derive the same type. */
    async derive<Value>(
        file: {
            /** The file's digest. */
            readonly digest: Digest;
            /** The bytes the value weighs: the file's, or read from the value. */
            readonly size: number | ((value: Value) => number);
        },
        name: string,
        derive: () => Promise<Value>,
    ): Promise<Value> {
        // read it under its own kind and name
        const { digest, size } = file;
        const derived = await this.#read(`derived ${digest} ${name}`, async () => {
            const value = await derive();
            const weight = typeof size === "number" ? size : size(value);

            return { kind: "derived", size: weight, name, value };
        });
        if (derived.kind !== "derived" || derived.name !== name) {
            throw BuildFileCache.#mismatch(derived, name, digest);
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the name fixes the value's type
        return derived.value as Value;
    }

    /** Take a stored value, else join the owner's running read of it or start one. */
    #read(key: string, read: () => Promise<BuildFileEntry>): Promise<BuildFileEntry> {
        // take the stored value
        const kept = this.#values.get(key);
        if (kept !== undefined) {
            this.#count("hit");

            return Promise.resolve(kept);
        }

        // join the owner's running read
        const running = this.#reads.get(key);
        if (running !== undefined) {
            this.#count("shared");

            return running;
        }

        // start one, taking the value another owner stored meanwhile
        this.#count("miss");
        const reading = read()
            .then((value) => {
                const stored = this.#values.get(key) ?? value;
                this.#values.set(key, stored);

                return stored;
            })
            .finally(() => this.#reads.delete(key));
        this.#reads.set(key, reading);

        return reading;
    }

    /** Count an answer of a cache. */
    #count(result: "hit" | "shared" | "miss"): void {
        if (this.#values instanceof Cache) {
            this.#values.count(result);
        }
    }

    /** Refuse a value of another kind or name than its key asks. */
    static #mismatch(value: BuildFileEntry, asked: string, digest: Digest): TypeError {
        const found = value.kind === "derived" ? value.name : value.kind;

        return new TypeError(`the value '${asked}' of file '${digest}' is '${found}'`);
    }
}
