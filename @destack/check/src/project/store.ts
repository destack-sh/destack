import type { Bucket } from "@destack/bucket";
import type { Environment } from "@destack/environment";
import { Digest, schema } from "@destack/schema";

/** The variable naming the shared bucket's S3 URL: R2's endpoint, then the bucket's path. */
const URL_VARIABLE = "DESTACK_CI_STORE";

/** The variable holding the bucket's S3 access key identifier, the R2 token's identifier. */
const KEY_VARIABLE = "DESTACK_CI_STORE_KEY_ID";

/** The variable holding the R2 token, whose SHA-256 is the S3 secret key. */
const TOKEN_VARIABLE = "DESTACK_CI_STORE_TOKEN";

/** The region R2 signs every request for. */
const R2_REGION = "auto";

/** A package's latest test durations: each test file's last, and its last setup's, in ms. */
const LatestRecord = schema.object({
    files: schema.record(schema.string(), schema.number().nonnegative()),
    check: schema.number().nonnegative().nullable().exactOptional(),
    setup: schema.number().nonnegative().nullable().exactOptional(),
});

/** A package's latest check duration, stored apart from test shards so writes never race. */
const CheckRecord = schema.object({
    check: schema.number().nonnegative(),
});

/** A shard's passing test files for one package input digest. */
const FilesOutcomeRecord = schema.object({
    files: schema.array(schema.string()),
});

/** The recorded check and test outcomes for one package input digest. */
export interface TestOutcome {
    /** Whether the package's check already succeeded for this input digest. */
    readonly check: "pass" | undefined;
    /** The test files that already succeeded for this input digest. */
    readonly files: ReadonlySet<string>;
}

/** A package's latest durations. */
type LatestRecord = schema.Infer<typeof LatestRecord>;

/** A package's recorded durations and optional cached outcome for one input digest. */
export interface PackageDurations {
    /** Each test file's last duration in milliseconds. */
    readonly files: Map<string, number>;
    /** The last check duration in milliseconds, absent before its first recorded check. */
    readonly check: number | undefined;
    /** The last test setup duration in milliseconds, absent before its first recorded run. */
    readonly setup: number | undefined;
    /** The cached check and test file outcomes for the requested input digest, if any. */
    readonly outcome: TestOutcome;
}

/** The effects the store reads and writes with. */
export type TestStoreEnvironment = Environment<"files" | "process">;

/** How long each package's test files and check last took, in a shared bucket. */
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

    /** Record how long test files and their setup took, plus their outcome for an input digest. */
    async record(
        name: string,
        durations: ReadonlyMap<string, number>,
        setup?: number,
        digest?: string,
    ): Promise<void> {
        // merge them into the package's latest durations, when the process names a bucket
        const bucket = this.bucket;
        if (bucket !== undefined && durations.size > 0) {
            const rounded = Object.fromEntries(
                [...durations].map(([file, value]) => [file, Math.round(value)]),
            );
            const latest = await this.#latest(bucket, name);
            const sorted = [...durations.keys()].toSorted();
            const writeOutcome = async () => {
                // skip writing an outcome shard when no input digest was given
                if (digest === undefined) {
                    return;
                }
                const shard = await Digest.json(sorted, this.environment.crypto);
                await this.#put(bucket, TestStore.#outcomeFilesKey(name, digest, shard), {
                    files: sorted,
                });
            };
            await Promise.all([
                this.#put(bucket, TestStore.#latestKey(name), {
                    ...latest,
                    files: { ...latest.files, ...rounded },
                    ...(setup === undefined ? {} : { setup: Math.round(setup) }),
                }),
                writeOutcome(),
            ]);
        }
    }

    /** Record how long a package's check took, plus its outcome for an input digest. */
    async check(name: string, milliseconds: number, digest?: string): Promise<void> {
        // write the check duration and optional input outcome when the process names a bucket
        const bucket = this.bucket;
        if (bucket !== undefined) {
            await Promise.all([
                this.#put(bucket, TestStore.#checkKey(name), {
                    check: Math.round(milliseconds),
                }),
                ...(digest === undefined
                    ? []
                    : [
                          this.#put(bucket, TestStore.#outcomeCheckKey(name, digest), {
                              check: "pass",
                          }),
                      ]),
            ]);
        }
    }

    /** Read a package's latest durations and cached outcome in one parallel fetch. */
    async read(name: string, digest?: string): Promise<PackageDurations> {
        // return empty durations and outcome when no bucket is configured
        const bucket = this.bucket;
        const empty: TestOutcome = { check: undefined, files: new Set() };
        if (bucket === undefined) {
            return { files: new Map(), check: undefined, setup: undefined, outcome: empty };
        }
        const [latest, checked, outcome] = await Promise.all([
            this.#latest(bucket, name),
            TestStore.#read(bucket, TestStore.#checkKey(name), CheckRecord),
            digest === undefined ? Promise.resolve(empty) : this.#outcome(bucket, name, digest),
        ]);

        return {
            files: new Map(Object.entries(latest.files)),
            check: checked?.check ?? latest.check ?? undefined,
            setup: latest.setup ?? undefined,
            outcome,
        };
    }

    /** Read the cached check and test file outcomes for one package input digest. */
    async #outcome(bucket: Bucket, name: string, digest: string): Promise<TestOutcome> {
        // list all outcome records under the package's digest prefix
        const prefix = TestStore.#outcomePrefix(name, digest);
        const checkKey = TestStore.#outcomeCheckKey(name, digest);
        const listed = await bucket.list({ prefix });
        const check = listed.files.some((entry) => entry.key === checkKey) ? "pass" : undefined;
        const shardKeys = listed.files.map((entry) => entry.key).filter((key) => key !== checkKey);
        const shards = await Promise.all(
            shardKeys.map((key) => TestStore.#read(bucket, key, FilesOutcomeRecord)),
        );
        const files = new Set(shards.flatMap((record) => record?.files ?? []));

        return { check, files };
    }

    /** Read how long a package's test files last took. */
    async durations(name: string): Promise<Map<string, number>> {
        return (await this.read(name)).files;
    }

    /** Read how long a package's check last took, absent when it never ran with the bucket. */
    async checked(name: string): Promise<number | undefined> {
        return (await this.read(name)).check;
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

    /** Write the key of a package's latest test durations. */
    static #latestKey(name: string): string {
        return `tests/${name}/latest.json`;
    }

    /** Write the key of a package's latest check duration. */
    static #checkKey(name: string): string {
        return `tests/${name}/check.json`;
    }

    /** Write the prefix of a package's cached outcomes for one input digest. */
    static #outcomePrefix(name: string, digest: string): string {
        return `outcomes/v1/${name}/${digest}/`;
    }

    /** Write the key of a package's check outcome for one input digest. */
    static #outcomeCheckKey(name: string, digest: string): string {
        return `${TestStore.#outcomePrefix(name, digest)}check.json`;
    }

    /** Write the key of a shard's test file outcomes for one input digest. */
    static #outcomeFilesKey(name: string, digest: string, shard: string): string {
        return `${TestStore.#outcomePrefix(name, digest)}files/${shard}.json`;
    }
}
