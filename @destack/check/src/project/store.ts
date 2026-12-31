import type { Bucket } from "@destack/bucket";
import type { Environment } from "@destack/environment";
import { schema } from "@destack/schema";

/** The variable naming the shared bucket's S3 URL: R2's endpoint, then the bucket's path. */
const URL_VARIABLE = "DESTACK_CI_STORE";

/** The variable holding the bucket's S3 access key identifier, the R2 token's identifier. */
const KEY_VARIABLE = "DESTACK_CI_STORE_KEY_ID";

/** The variable holding the R2 token, whose SHA-256 is the S3 secret key. */
const TOKEN_VARIABLE = "DESTACK_CI_STORE_TOKEN";

/** The region R2 signs every request for. */
const R2_REGION = "auto";

/** The end of each record's key. */
const RECORD_SUFFIX = ".json";

/** A test file's latest duration in milliseconds, one record for each file so writes never race. */
const FileRecord = schema.object({
    file: schema.number().nonnegative(),
});

/** A package's latest check duration in milliseconds. */
const CheckRecord = schema.object({
    check: schema.number().nonnegative(),
});

/** A package's latest test setup duration in milliseconds. */
const SetupRecord = schema.object({
    setup: schema.number().nonnegative(),
});

/** The recorded check and test outcomes for one package input digest. */
export interface TestOutcome {
    /** Whether the package's check already succeeded for this input digest. */
    readonly check: "pass" | undefined;
    /** The test files that already succeeded for this input digest. */
    readonly files: ReadonlySet<string>;
}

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

    /** Record how long a passing test file took, plus its outcome for an input digest. */
    async record(name: string, file: string, milliseconds: number, digest?: string): Promise<void> {
        await Promise.all([
            this.#put(TestStore.#fileKey(name, file), { file: Math.round(milliseconds) }),
            digest === undefined
                ? undefined
                : this.#put(TestStore.#outcomeFileKey(name, digest, file), {}),
        ]);
    }

    /** Record how long a package's test setup took. */
    async setup(name: string, milliseconds: number): Promise<void> {
        await this.#put(TestStore.#setupKey(name), { setup: Math.round(milliseconds) });
    }

    /** Record how long a package's check took, plus its outcome for an input digest. */
    async check(name: string, milliseconds: number, digest?: string): Promise<void> {
        await Promise.all([
            this.#put(TestStore.#checkKey(name), { check: Math.round(milliseconds) }),
            digest === undefined
                ? undefined
                : this.#put(TestStore.#outcomeCheckKey(name, digest), {}),
        ]);
    }

    /** Read a package's latest durations and cached outcome in one parallel fetch. */
    async read(name: string, digest?: string): Promise<PackageDurations> {
        // return empty durations and outcome when no bucket is configured
        const bucket = this.bucket;
        const empty: TestOutcome = { check: undefined, files: new Set() };
        if (bucket === undefined) {
            return { files: new Map(), check: undefined, setup: undefined, outcome: empty };
        }
        const [files, checked, prepared, outcome] = await Promise.all([
            TestStore.#files(bucket, name),
            TestStore.#read(bucket, TestStore.#checkKey(name), CheckRecord),
            TestStore.#read(bucket, TestStore.#setupKey(name), SetupRecord),
            digest === undefined
                ? Promise.resolve(empty)
                : TestStore.#outcome(bucket, name, digest),
        ]);

        return {
            files,
            check: checked?.check,
            setup: prepared?.setup,
            outcome,
        };
    }

    /** Read each test file's latest duration. */
    static async #files(bucket: Bucket, name: string): Promise<Map<string, number>> {
        const files = await TestStore.#list(bucket, TestStore.#filePrefix(name));
        const read = await Promise.all(
            files.map(async (file) => {
                const key = TestStore.#fileKey(name, file);
                const record = await TestStore.#read(bucket, key, FileRecord);

                return record === undefined ? [] : [[file, record.file] as const];
            }),
        );

        return new Map(read.flat());
    }

    /** Read the cached check and test file outcomes for one package input digest. */
    static async #outcome(bucket: Bucket, name: string, digest: string): Promise<TestOutcome> {
        const [checks, files] = await Promise.all([
            bucket.list({ prefix: TestStore.#outcomeCheckKey(name, digest) }),
            TestStore.#list(bucket, TestStore.#outcomeFilePrefix(name, digest)),
        ]);

        return { check: checks.files.length > 0 ? "pass" : undefined, files: new Set(files) };
    }

    /** List the test files with a record under a prefix. */
    static async #list(bucket: Bucket, prefix: string): Promise<string[]> {
        // read every page
        const files: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await bucket.list({ prefix, ...(cursor === undefined ? {} : { cursor }) });
            files.push(
                ...page.files.map(({ key }) => key.slice(prefix.length, -RECORD_SUFFIX.length)),
            );
            cursor = page.cursor;
        } while (cursor !== undefined);

        return files;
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
    async #put(key: string, record: object): Promise<void> {
        // write it when the process names a bucket, reporting a refusal on standard error
        try {
            await this.bucket?.put(key, JSON.stringify(record));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.environment.process.stderr.writeSync(`cannot record '${key}': ${message}\n`);
        }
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

    /** Write the prefix of a package's latest test file durations. */
    static #filePrefix(name: string): string {
        return `tests/${name}/files/`;
    }

    /** Write the key of a test file's latest duration. */
    static #fileKey(name: string, file: string): string {
        return `${TestStore.#filePrefix(name)}${file}${RECORD_SUFFIX}`;
    }

    /** Write the key of a package's latest test setup duration. */
    static #setupKey(name: string): string {
        return `tests/${name}/setup${RECORD_SUFFIX}`;
    }

    /** Write the key of a package's latest check duration. */
    static #checkKey(name: string): string {
        return `tests/${name}/check${RECORD_SUFFIX}`;
    }

    /** Write the prefix of a package's cached outcomes for one input digest. */
    static #outcomePrefix(name: string, digest: string): string {
        return `outcomes/v2/${name}/${digest}/`;
    }

    /** Write the key of a package's check outcome for one input digest. */
    static #outcomeCheckKey(name: string, digest: string): string {
        return `${TestStore.#outcomePrefix(name, digest)}check${RECORD_SUFFIX}`;
    }

    /** Write the prefix of a package's test file outcomes for one input digest. */
    static #outcomeFilePrefix(name: string, digest: string): string {
        return `${TestStore.#outcomePrefix(name, digest)}files/`;
    }

    /** Write the key of a test file's outcome for one input digest. */
    static #outcomeFileKey(name: string, digest: string, file: string): string {
        return `${TestStore.#outcomeFilePrefix(name, digest)}${file}${RECORD_SUFFIX}`;
    }
}
