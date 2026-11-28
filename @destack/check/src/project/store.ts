import { join } from "node:path";
import type { Bucket } from "@destack/bucket";
import type { Environment } from "@destack/environment";
import { schema } from "@destack/schema";

/** The directory below a package keeping its passed test files, one record per inputs digest. */
const LOCAL_DIRECTORY = "node_modules/.cache/destack/test";

/** The variable naming the shared bucket's S3 URL: R2's endpoint, then the bucket's path. */
const URL_VARIABLE = "DESTACK_CI_STORE";

/** The variable holding the bucket's S3 access key identifier, the R2 token's identifier. */
const KEY_VARIABLE = "DESTACK_CI_STORE_KEY_ID";

/** The variable holding the R2 token, whose SHA-256 is the S3 secret key. */
const TOKEN_VARIABLE = "DESTACK_CI_STORE_TOKEN";

/** The region R2 signs every request for. */
const R2_REGION = "auto";

/** The test files of one package's inputs that passed, with how long each took in milliseconds. */
const InputsRecord = schema.object({
    files: schema.record(schema.string(), schema.number().nonnegative()),
});

/** A package's latest durations: each test file's last, and its last check's, in milliseconds. */
const LatestRecord = schema.object({
    files: schema.record(schema.string(), schema.number().nonnegative()),
    check: schema.number().nonnegative().nullable(),
});

/** A package's latest durations. */
type LatestRecord = schema.Infer<typeof LatestRecord>;

/** The test files of one package's inputs that passed, as this computer keeps them. */
const LocalRecord = schema.object({ files: schema.array(schema.string()) });

/** The effects the store reads and writes with. */
export type TestStoreEnvironment = Environment<"files" | "process">;

/**
 * The test files that passed over each package's inputs, and how long each took.
 *
 * Records live in the package's directory, and in the shared bucket when the process names one.
 * An inputs digest covers everything a test run reads, so its records hold for any checkout.
 */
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

    /** List a package's test files that passed over the same inputs, here or in the bucket. */
    async passed(directory: string, name: string, inputs: string): Promise<Set<string>> {
        // read this computer's record, and the bucket's record of the inputs digest
        const passed = new Set(await this.#local(directory, inputs));
        const bucket = this.bucket;
        const record =
            bucket === undefined
                ? undefined
                : await TestStore.#read(bucket, TestStore.#inputsKey(name, inputs), InputsRecord);
        for (const file of Object.keys(record?.files ?? {})) {
            passed.add(file);
        }

        return passed;
    }

    /** Record test files that passed over inputs and their durations, here and in the bucket. */
    async pass(
        directory: string,
        name: string,
        inputs: string,
        durations: ReadonlyMap<string, number>,
    ): Promise<void> {
        // merge the passes into this computer's record
        const { files } = this.environment;
        const kept = await this.#local(directory, inputs);
        const passed = [...new Set([...kept, ...durations.keys()])].toSorted();
        await files.mkdir(join(directory, LOCAL_DIRECTORY), { recursive: true });
        await files.writeTextFile(
            join(directory, LOCAL_DIRECTORY, `${inputs}.json`),
            JSON.stringify({ files: passed }),
        );

        // merge them into the bucket's record of the inputs digest and the package's latest durations
        const bucket = this.bucket;
        if (bucket !== undefined && durations.size > 0) {
            const rounded = Object.fromEntries(
                [...durations].map(([file, value]) => [file, Math.round(value)]),
            );
            const key = TestStore.#inputsKey(name, inputs);
            const before = await TestStore.#read(bucket, key, InputsRecord);
            await this.#put(bucket, key, { files: { ...before?.files, ...rounded } });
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

    /** Write the key of a package's record of an inputs digest. */
    static #inputsKey(name: string, inputs: string): string {
        return `tests/${name}/inputs/${inputs}.json`;
    }

    /** Write the key of a package's latest durations. */
    static #latestKey(name: string): string {
        return `tests/${name}/latest.json`;
    }

    /** Read this computer's record of an inputs digest's passed files. */
    async #local(directory: string, inputs: string): Promise<readonly string[]> {
        const { files } = this.environment;
        const path = join(directory, LOCAL_DIRECTORY, `${inputs}.json`);

        return (await files.exists(path))
            ? LocalRecord.parse(JSON.parse(await files.readTextFile(path))).files
            : [];
    }
}
