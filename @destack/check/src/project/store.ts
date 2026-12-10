import type { Bucket } from "@destack/bucket";
import type { Environment } from "@destack/environment";
import type { Digest } from "@destack/schema";
import { schema } from "@destack/schema";

/** The variable naming the shared bucket's S3 URL: R2's endpoint, then the bucket's path. */
const URL_VARIABLE = "DESTACK_CI_STORE";

/** The variable holding the bucket's S3 access key identifier, the R2 token's identifier. */
const KEY_VARIABLE = "DESTACK_CI_STORE_KEY_ID";

/** The variable holding the R2 token, whose SHA-256 is the S3 secret key. */
const TOKEN_VARIABLE = "DESTACK_CI_STORE_TOKEN";

/** The region R2 signs every request for. */
const R2_REGION = "auto";

/** A package's latest durations: each test file's last, and its last check's, in milliseconds. */
const LatestRecord = schema.object({
    files: schema.record(schema.string(), schema.number().nonnegative()),
    check: schema.number().nonnegative().nullable(),
});

/** A package's latest durations. */
type LatestRecord = schema.Infer<typeof LatestRecord>;

/** The effects the store reads and writes with. */
export type TestStoreEnvironment = Environment<"files" | "process">;

/** How long packages' test files and checks last took, and their build outputs, in a bucket. */
export class TestStore {
    /** The shared bucket, absent when the process names none. */
    readonly bucket: Bucket | undefined;
    /** The files the store reads and writes. */
    readonly environment: TestStoreEnvironment;

    /** Keep records on this computer and in a shared bucket. */
    constructor(bucket: Bucket | undefined, environment: TestStoreEnvironment) {
        this.bucket = bucket;
        this.environment = environment;
    }

    /** Open the store the process names, with the shared bucket when its variables are set. */
    static async open(environment: TestStoreEnvironment): Promise<TestStore> {
        // read the bucket's address and credentials
        const variables = environment.process.variables;
        const url = variables[URL_VARIABLE] ?? "";
        const key = variables[KEY_VARIABLE] ?? "";
        const token = variables[TOKEN_VARIABLE] ?? "";

        // keep records on this computer alone
        if (url === "" && key === "" && token === "") {
            return new TestStore(undefined, environment);
        }
        // refuse a store named in part
        else if (url === "" || key === "" || token === "") {
            throw new Error(
                `the test store needs ${URL_VARIABLE}, ${KEY_VARIABLE} and ${TOKEN_VARIABLE} together`,
            );
        }
        // reach the bucket over S3, signing with the token's identifier and its SHA-256, as R2 derives them
        else {
            const { S3Client } = await import("@destack/bucket/s3");
            const address = new URL(url);
            const digest = await environment.crypto.digest(
                "SHA-256",
                new TextEncoder().encode(token),
            );
            const bucket = S3Client.of(
                {
                    location: {
                        endpoint: new URL("/", address),
                        bucket: address.pathname.replace(/^\/|\/$/gu, ""),
                        region: R2_REGION,
                    },
                    credentials: {
                        accessKeyId: key,
                        secretAccessKey: new Uint8Array(digest).toHex(),
                    },
                },
                environment,
            );

            return new TestStore(bucket, environment);
        }
    }

    /** Record how long test files took, in the bucket. */
    async record(name: string, durations: ReadonlyMap<string, number>): Promise<void> {
        // merge them into the package's latest durations, when the process names a bucket
        const bucket = this.bucket;
        if (bucket !== undefined && durations.size > 0) {
            const rounded = Object.fromEntries(
                [...durations].map(([file, value]) => [file, Math.round(value)]),
            );
            const latest = await this.#latest(bucket, name);
            await this.#put(bucket, TestStore.#latestKey(name), {
                ...latest,
                files: { ...latest.files, ...rounded },
            });
        }
    }

    /** Record how long a package's check took, in the bucket. */
    async check(name: string, milliseconds: number): Promise<void> {
        // write the duration into the package's latest durations, when the process names a bucket
        const bucket = this.bucket;
        if (bucket !== undefined) {
            const latest = await this.#latest(bucket, name);
            await this.#put(bucket, TestStore.#latestKey(name), {
                ...latest,
                check: Math.round(milliseconds),
            });
        }
    }

    /** Read how long a package's test files last took. */
    async durations(name: string): Promise<Map<string, number>> {
        const bucket = this.bucket;
        const latest = bucket === undefined ? undefined : await this.#latest(bucket, name);

        return new Map(Object.entries(latest?.files ?? {}));
    }

    /** Read how long a package's check last took, absent when it never ran with the bucket. */
    async checked(name: string): Promise<number | undefined> {
        const bucket = this.bucket;
        const latest = bucket === undefined ? undefined : await this.#latest(bucket, name);

        return latest?.check ?? undefined;
    }

    /** Read a package's build outputs of a key into a file, answering false on a miss. */
    async restore(name: string, key: Digest, file: string): Promise<boolean> {
        // read them, when the process names a bucket that has them
        const bucket = this.bucket;
        const cached =
            bucket === undefined ? null : await bucket.get(TestStore.#cacheKey(name, key));
        if (cached === null) {
            return false;
        }

        // write them to the file
        await this.environment.files.writeFile(file, await cached.bytes());

        return true;
    }

    /** Save a package's build outputs of a key from a file, when the process names a bucket. */
    async save(name: string, key: Digest, file: string): Promise<void> {
        const bucket = this.bucket;
        if (bucket !== undefined) {
            await bucket.put(
                TestStore.#cacheKey(name, key),
                await this.environment.files.readFile(file),
            );
        }
    }

    /** Write a record to the bucket, reporting a refusal, since a record only saves later work. */
    async #put(bucket: Bucket, key: string, record: object): Promise<void> {
        // report a refusal on standard error
        try {
            await bucket.put(key, JSON.stringify(record));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.environment.process.stderr.writeSync(`cannot record '${key}': ${message}\n`);
        }
    }

    /** Read a package's latest durations, empty before its first run with the bucket. */
    async #latest(bucket: Bucket, name: string): Promise<LatestRecord> {
        const latest = await TestStore.#read(bucket, TestStore.#latestKey(name), LatestRecord);

        return latest ?? { files: {}, check: null };
    }

    /** Read one record by its key, absent when the bucket has none. */
    static async #read<Record>(
        bucket: Bucket,
        key: string,
        shape: schema.Schema<Record>,
    ): Promise<Record | undefined> {
        const file = await bucket.get(key);

        return file === null ? undefined : shape.parse(await file.json());
    }

    /** Write the bucket key of a package's build outputs of a key. */
    static #cacheKey(name: string, key: Digest): string {
        return `caches/${name}/${key}.tar.zst`;
    }

    /** Write the key of a package's latest durations. */
    static #latestKey(name: string): string {
        return `tests/${name}/latest.json`;
    }
}
