import * as S3 from "@destack/bucket/s3";
import type { Bucket } from "@destack/bucket";
import { S3Client } from "bun";
import type { Environment } from "@destack/environment";
import { FileResponse } from "@destack/package/file";
import { BLOBS, PACKS } from "@destack/update/publish";
import { RepositoryConfiguration } from "./configuration.ts";

/** The Cloudflare account keeping the release buckets. */
const ACCOUNT = "27c0d00fb3a27a4ccbf46a3cceab9301";

/** The bucket keeping the feed's releases. */
const BUCKET = "destack-releases";

/** Maximum duration of a streamed release upload, in milliseconds. */
const UPLOAD_TIMEOUT_MILLISECONDS = 15 * 60 * 1000;

/** Maximum duration of a read from storage, in milliseconds. */
const READ_TIMEOUT_MILLISECONDS = 15_000;

/** Ask for an object's stored bytes, whose strong validator a conditional replacement matches. */
const STORED_BYTES = { "accept-encoding": "identity" } as const;

/** The first digits of the digests, whose blobs a listing reads side by side. */
const DIGITS = "0123456789abcdef".split("");

/** Bucket-scoped release transport with conditional object replacement. */
export class R2ReleaseBucket {
    /** Native S3 signer configured for one bucket. */
    readonly client: S3Client;
    /** The bucket's listing, which runs on the environment's network. */
    readonly #objects: Pick<Bucket, "list">;
    /** The host the transfers run on. */
    readonly environment: Environment<"files" | "process">;

    /** Require the selected environment's bucket-scoped S3 credentials. */
    constructor(environment: Environment<"files" | "process">) {
        // select the feed's R2 bucket over an encrypted S3 endpoint
        const { variables } = environment.process;
        const account = variables["CLOUDFLARE_ACCOUNT_ID"] ?? ACCOUNT;
        const bucket = variables["DESTACK_RELEASE_BUCKET"] ?? BUCKET;
        const endpoint = new URL(
            variables["DESTACK_RELEASE_S3_URL"] ?? `https://${account}.r2.cloudflarestorage.com`,
        );
        if (!RepositoryConfiguration.isClean(endpoint) || endpoint.pathname !== "/") {
            throw new Error("release storage requires a clean HTTPS origin");
        }

        // keep publication credentials separate from Cloudflare administration tokens
        const accessKeyId = variables["CLOUDFLARE_RELEASE_ACCESS_KEY_ID"];
        const secretAccessKey = variables["CLOUDFLARE_RELEASE_SECRET_ACCESS_KEY"];
        if (
            accessKeyId === undefined ||
            accessKeyId === "" ||
            secretAccessKey === undefined ||
            secretAccessKey === ""
        ) {
            throw new Error("release bucket access key and secret access key are required");
        }
        this.client = new S3Client({
            accessKeyId,
            secretAccessKey,
            bucket,
            endpoint: endpoint.href,
            region: "auto",
        });
        this.#objects = S3.S3Client.of(
            {
                location: { endpoint, bucket, region: "auto" },
                credentials: { accessKeyId, secretAccessKey },
            },
            environment,
        );
        this.environment = environment;
    }

    /** Read directly from storage without using the public download cache. */
    async get(path: string): Promise<Response> {
        const url = this.client.presign(path, { method: "GET", expiresIn: 60 });
        const { clock, network } = this.environment;

        return await network.fetch(
            new Request(url, {
                headers: STORED_BYTES,
                redirect: "error",
                signal: clock.timeout(READ_TIMEOUT_MILLISECONDS),
            }),
        );
    }

    /** List the paths of the objects with a prefix. */
    async #list(prefix: string): Promise<string[]> {
        // read each page after the one before
        const paths: string[] = [];
        let cursor: string | undefined;
        do {
            const page = await this.#objects.list({
                prefix,
                ...(cursor === undefined ? {} : { cursor }),
            });
            paths.push(...page.files.map(({ key }) => key));
            cursor = page.truncated ? page.cursor : undefined;
        } while (cursor !== undefined);

        return paths;
    }

    /** List the paths of the blobs and packs in the bucket. */
    async list(): Promise<ReadonlySet<string>> {
        const prefixes = [...DIGITS.map((digit) => `${BLOBS}${digit}`), PACKS];
        const paths = await Promise.all(prefixes.map((prefix) => this.#list(prefix)));

        return new Set(paths.flat());
    }

    /** Refuse a bucket without some blobs, with their number and one of them. */
    async require(blobs: ReadonlySet<string>): Promise<void> {
        // leave a publication without a release alone
        if (blobs.size === 0) {
            return;
        }

        // compare them with the bucket's
        const paths = await this.list();
        const missing = [...blobs].filter((path) => !paths.has(path));
        const [first] = missing;
        if (first !== undefined) {
            throw new Error(
                `release storage lacks ${missing.length} of ${blobs.size} blobs, such as '${first}'`,
            );
        }
    }

    /** Read the authoritative object revision before a conditional replacement. */
    async revision(path: string): Promise<string | undefined> {
        // read directly from storage, bypassing public caches
        const url = this.client.presign(path, { method: "HEAD", expiresIn: 60 });
        const { clock, network } = this.environment;
        const response = await network.fetch(
            new Request(url, {
                method: "HEAD",
                headers: STORED_BYTES,
                redirect: "error",
                signal: clock.timeout(READ_TIMEOUT_MILLISECONDS),
            }),
        );
        if (response.status === 404) {
            return undefined;
        }
        const etag = response.headers.get("etag");
        if (!response.ok || etag === null || etag === "") {
            throw new Error(`cannot read release object revision: '${path}' (${response.status})`);
        }

        return etag;
    }

    /** Stream a file into a new object or replace the exact previously observed revision. */
    async put(
        path: string,
        file: string,
        type: string,
        name: string | undefined,
        immutable: boolean,
        revision?: string,
    ): Promise<void> {
        // apply the condition in storage so concurrent writes cannot replace observed content
        const { clock, files, network } = this.environment;
        await using source = await files.open(file, { read: true });
        const headers = new Headers({
            "content-type": type,
            "content-length": String((await source.stat()).size),
            "cache-control": immutable
                ? FileResponse.cacheControl("immutable", "public")
                : "no-store",
        });
        headers.set(revision === undefined ? "if-none-match" : "if-match", revision ?? "*");

        // set the file name a browser saves it as
        if (name !== undefined) {
            headers.set("content-disposition", `attachment; filename="${name}"`);
        }

        // stream the file into the presigned upload
        const url = this.client.presign(path, { method: "PUT", expiresIn: 900 });
        const response = await network.fetch(
            new Request(url, {
                method: "PUT",
                headers,
                body: source.readable(),
                redirect: "error",
                signal: clock.timeout(UPLOAD_TIMEOUT_MILLISECONDS),
            }),
        );
        await response.body?.cancel();

        // accept immutable retries only when every byte matches the existing object
        if (response.status === 412 && immutable) {
            const existing = await this.get(path);
            if (!existing.ok || existing.body === null) {
                throw new Error(`cannot read release object: '${path}' (${existing.status})`);
            }
            await using local = await files.open(file, { read: true });
            const { crypto } = this.environment;
            const [previous, next] = await Promise.all([
                crypto.digest("SHA-256", existing.body),
                crypto.digest("SHA-256", local.readable()),
            ]);
            if (new Uint8Array(previous).toHex() !== new Uint8Array(next).toHex()) {
                throw new Error(`refusing to overwrite immutable release file: '${path}'`);
            }
        }
        // report object paths without exposing signed URLs
        else if (!response.ok) {
            throw new Error(`could not upload release file '${path}': status ${response.status}`);
        }
    }
}
