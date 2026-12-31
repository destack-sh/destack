import { type Connector, ResourceBinding } from "@destack/resource";
import { Failure } from "@destack/error";
import { TelemetryScope } from "@destack/telemetry";
import {
    Backoff,
    type Clock,
    copyRequest,
    type Crypto,
    type Environment,
    type Network,
    Pipe,
    RetryPolicy,
} from "@destack/environment";
import {
    type Bucket,
    type BucketBody,
    type BucketCondition,
    type BucketFile,
    BucketFileBody,
    type BucketGetOptions,
    BucketHttpMetadata,
    BucketKey,
    BucketListing,
    type BucketListOptions,
    type BucketPutOptions,
    BucketRange,
    MAX_BATCH_FILES,
    type MultipartOptions,
    type MultipartUpload,
    UploadedPart,
    type UploadPartOptions,
} from "../bucket/index.ts";
import { BucketError, preconditionFailed } from "../error/index.ts";
import { S3Answer } from "./error.ts";
import { type BucketEndpoint, S3Location } from "./location.ts";
import { S3Signature } from "./signature.ts";
import {
    CHECKSUM_HEADERS,
    CHECKSUM_MODE_HEADER,
    CUSTOMER_KEY_HEADERS,
    customerKeyHeaders,
    S3_STORAGE_CLASSES,
    S3Headers,
} from "./headers.ts";
import { encodeUri } from "./uri.ts";
import { writeXml, XmlNode } from "./xml.ts";
import { S3Action } from "./operation.ts";

/** The provider code of buckets a workload calls over S3 at its host's egress. */
export const S3_PROVIDER = "s3";

/** The headers a write answers with, which describe the stored file beside what the client sent. */
const ANSWERED_HEADERS = ["etag", "x-amz-version-id", "last-modified"] as const;

/** The fetch options reading a body as stored, never decoded by its stored content encoding. */
const STORED = { decompress: false } as const;

/**
 * Retry policy for transient S3 failures.
 *
 * Four attempts with full jitter: waits up to 0.5, 1 and 2 s (3.5 s total).
 */
const S3_RETRY = RetryPolicy.of({
    initialInterval: 500,
    maximumInterval: 2000,
    maximumAttempts: 4,
    jitter: "full",
});

/** One S3 answer, any refusal already read from it, and the attempt count. */
interface S3Result {
    /** The HTTP response. */
    readonly response: Response;
    /** The failure read from a non-ok or in-body error response, absent on success. */
    readonly failure: Error | undefined;
    /** How many attempts were sent to obtain this answer. */
    readonly attempts: number;
}

/** One S3 request on the bucket. */
interface S3Call {
    /** The S3 action. */
    readonly action: S3Action;
    /** The HTTP method. */
    readonly method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
    /** The file key, absent for a request on the bucket. */
    readonly key?: string;
    /** The query parameters. */
    readonly query?: Readonly<Record<string, string | undefined>>;
    /** The request headers. */
    readonly headers?: Headers;
    /** The request body. */
    readonly body?:
        | Uint8Array<ArrayBuffer>
        | Blob
        | ArrayBuffer
        | ReadableStream<Uint8Array>
        | string;
}

/** A bucket reached over the path-style S3 API at its URL, as S3Server serves it. */
export class S3Client implements Bucket {
    /** The connector of buckets a host serves over S3 at its egress. */
    static readonly connector: Connector<Bucket> = {
        code: S3_PROVIDER,
        connect: async (binding, _declaration, environment) => {
            // require the credential the egress identifies the instance by
            const { credential } = ResourceBinding.lent(binding);

            // send every request with the credential
            const send = (request: Request) => {
                const headers = new Headers(request.headers);
                headers.set("authorization", `Bearer ${credential}`);

                return environment.network.fetch(copyRequest(request, { headers }), STORED);
            };

            return Object.assign(new S3Client(binding.reference, send, environment), {
                [Symbol.asyncDispose]: () => Promise.resolve(),
            });
        },
    };

    /** Open a bucket at its S3 location, signing requests with static or dynamic credentials. */
    static of(
        endpoint: Omit<BucketEndpoint, "credentials"> & {
            readonly credentials:
                | BucketEndpoint["credentials"]
                | (() => Promise<BucketEndpoint["credentials"]>);
        },
        environment: Pick<Environment, "clock" | "crypto" | "network" | "telemetry">,
    ): S3Client {
        // sign each request for the bucket's region at the time it is sent
        const { location, credentials } = endpoint;
        const { clock, crypto, network } = environment;
        const signature = new S3Signature({ region: location.region, crypto });
        const send = async (request: Request) => {
            const resolved = typeof credentials === "function" ? await credentials() : credentials;

            return await network.fetch(
                await signature.sign(request, resolved, clock.now()),
                STORED,
            );
        };

        return new S3Client(S3Location.url(location).href, send, environment);
    }

    /** The bucket's URL, below which keys are addressed path-style. */
    readonly url: string;
    /** Send one request to the bucket. */
    readonly #fetch: (request: Request) => Promise<Response>;
    /** The clock pacing retries. */
    readonly #clock: Clock;
    /** The network waking retries when connectivity returns. */
    readonly #network: Pick<Network, "online">;
    /** The crypto checksumming request documents. */
    readonly #crypto: Pick<Crypto, "digest">;
    /** The spans and durations of the calls. */
    readonly #scope: TelemetryScope;

    /** Reach a bucket at its URL through a fetch, checksumming documents and tracing calls. */
    constructor(
        url: string,
        fetch: (request: Request) => Promise<Response>,
        environment: Pick<Environment, "clock" | "crypto" | "network" | "telemetry">,
    ) {
        // store the address, fetch, retry dependencies, crypto and scope
        this.url = url.replace(/\/$/u, "");
        this.#fetch = fetch;
        this.#clock = environment.clock;
        this.#network = environment.network;
        this.#crypto = environment.crypto;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Read metadata; return null when the key does not exist. */
    async head(key: string): Promise<BucketFile | null> {
        // read the file's headers with its checksums
        BucketKey.check(key);
        const headers = new Headers({ [CHECKSUM_MODE_HEADER]: "ENABLED" });
        const { response, failure } = await this.#send({
            action: "HeadObject",
            method: "HEAD",
            key,
            headers,
        });

        // answer nothing for a missing file, and refuse any other failure
        if (response.status === 404) {
            return null;
        } else if (failure !== undefined) {
            throw failure;
        }

        return S3Headers.read(key, sizeOf(response.headers), response.headers);
    }

    /** Read a file, null when the key does not exist. */
    async get(key: string, options: BucketGetOptions = {}): Promise<BucketFileBody | null> {
        // ask for the range, under the conditions and customer key, with the file's checksums
        BucketKey.check(key);
        const headers = new Headers({ [CHECKSUM_MODE_HEADER]: "ENABLED" });
        if (options.range !== undefined) {
            BucketRange.check(options.range);
            headers.set("range", rangeHeader(options.range));
        }
        writeCondition(headers, options.onlyIf);
        writeCustomerKey(headers, options.ssecKey);
        const { response, failure } = await this.#send({
            action: "GetObject",
            method: "GET",
            key,
            headers,
        });

        // refuse a failed precondition with the current file, and answer nothing for a missing one
        if (response.status === 304 || response.status === 412) {
            throw preconditionFailed(await this.head(key));
        } else if (failure !== undefined) {
            if (BucketError.is(failure, "KEY_NOT_FOUND")) {
                return null;
            }
            throw failure;
        }

        // refuse a whole object as the answer to a range
        if (options.range !== undefined && response.status !== 206) {
            await response.body?.cancel();
            throw BucketError.of(
                "OPERATION_UNSUPPORTED",
                `range read of '${key}' is not supported: answered ${response.status} instead of 206`,
            );
        }

        // keep the body with the file and the range it returns
        const size = trySizeOf(response.headers) ?? (await this.head(key))?.size;
        if (size === undefined) {
            throw new TypeError("the response has no content length");
        }
        const file = S3Headers.read(key, size, response.headers);
        const body = response.body ?? new ReadableStream({ start: (empty) => empty.close() });

        return new BucketFileBody(file, body, rangeOf(response.headers));
    }

    /** Store a complete file, atomically replacing any previous one. */
    async put(
        key: string,
        body: BucketBody | null,
        options: BucketPutOptions = {},
    ): Promise<BucketFile> {
        // send the stored metadata, preconditions and expected digests with the body
        BucketKey.check(key);
        const headers = writtenHeaders(options);
        if (options.contentLength !== undefined) {
            headers.set("content-length", String(options.contentLength));
        }
        writeCondition(headers, options.onlyIf);
        if (options.md5 !== undefined) {
            headers.set("content-md5", base64(options.md5));
        }
        for (const [algorithm, name] of CHECKSUM_HEADERS) {
            const value = options[algorithm];
            if (value !== undefined) {
                headers.set(name, base64(value));
            }
        }
        const sent = counted(body);
        const isConditional =
            options.onlyIf !== undefined && !(sent.body instanceof ReadableStream);
        let expectedSha256: string | undefined;
        if (isConditional) {
            expectedSha256 = await bodySha256(sent.body, this.#crypto);
            if (!headers.has("x-amz-checksum-sha256")) {
                headers.set("x-amz-checksum-sha256", base64(expectedSha256));
            }
        }
        const { response, failure, attempts } = await this.#send({
            action: "PutObject",
            method: "PUT",
            key,
            headers,
            body: sent.body,
        });

        // reconcile a retried 412 when the stored object matches what we sent, else refuse
        if (response.status === 412) {
            const stored = await this.head(key);
            if (
                attempts > 1 &&
                expectedSha256 !== undefined &&
                stored?.digest.sha256 !== undefined &&
                new Uint8Array(stored.digest.sha256).toHex() === expectedSha256
            ) {
                return stored;
            }
            throw preconditionFailed(stored);
        } else if (failure !== undefined) {
            const isMissing = BucketError.is(failure, "KEY_NOT_FOUND");
            throw isMissing && options.onlyIf?.etagMatches !== undefined
                ? preconditionFailed(null)
                : failure;
        }

        // read the stored file from the answer, or with a HEAD where the answer has only the entity tag, as S3's does
        // NOTE #Robustness: a concurrent write of the key between the two requests answers that write's file
        if (response.headers.get("last-modified") === null) {
            const stored = await this.head(key);
            if (stored === null) {
                throw new TypeError(`the file '${key}' is missing right after its write`);
            }

            return stored;
        }

        return written(key, sent.size(), headers, response.headers);
    }

    /** Delete up to 1000 files; absent keys remain absent. */
    async delete(key: string | string[]): Promise<void> {
        // delete one file by its key
        if (typeof key === "string") {
            BucketKey.check(key);
            await this.#expect(
                await this.#send({ action: "DeleteObject", method: "DELETE", key }),
                key,
            );

            return;
        }

        // delete several files with one document, checking every key first
        if (key.length > MAX_BATCH_FILES) {
            throw BucketError.of(
                "ARGUMENT_INVALID",
                "delete is invalid: accepts at most 1000 files",
            );
        }
        for (const each of key) {
            BucketKey.check(each);
        }
        if (key.length === 0) {
            return;
        }
        const document = writeXml("Delete", {
            Quiet: true,
            Object: key.map((each) => ({ Key: each })),
        });
        const headers = new Headers({
            "x-amz-checksum-sha256": await sha256(document, this.#crypto),
        });
        const answer = await this.#send({
            action: "DeleteObjects",
            method: "POST",
            query: { delete: "" },
            headers,
            body: document,
        });

        // refuse the first key the bucket refused
        const [failed] = (await this.#document(answer)).all("Error");
        if (failed !== undefined) {
            throw readFailure(failed);
        }
    }

    /** List a page of entries. */
    async list(options: BucketListOptions = {}): Promise<BucketListing> {
        // check the prefix and page size as the hosts do
        const prefix = options.prefix ?? "";
        if (prefix !== "") {
            BucketKey.check(prefix);
        }
        const limit = options.limit ?? MAX_BATCH_FILES;
        BucketListing.checkLimit(limit);

        // list one page with version 2 of the listing API
        const answer = await this.#send({
            action: "ListObjectsV2",
            method: "GET",
            query: {
                "list-type": "2",
                prefix: options.prefix,
                delimiter: options.delimiter,
                "continuation-token": options.cursor,
                "start-after": options.startAfter,
                "max-keys": String(limit),
            },
        });
        const document = await this.#document(answer);

        // read the entries, the grouped prefixes and the continuation
        const files = document.all("Contents").map((entry) => ({
            key: required(entry, "Key"),
            size: Number(required(entry, "Size")),
            etag: required(entry, "ETag").replace(/^"(.*)"$/u, "$1"),
            uploaded: new Date(required(entry, "LastModified")),
            storageClass: S3Headers.storageClassNamed(required(entry, "StorageClass")),
        }));
        const delimitedPrefixes = document
            .all("CommonPrefixes")
            .map((group) => required(group, "Prefix"));
        const cursor = document.value("NextContinuationToken");

        return document.value("IsTruncated") === "true" && cursor !== undefined
            ? { files, delimitedPrefixes, truncated: true, cursor }
            : { files, delimitedPrefixes, truncated: false };
    }

    /** Create an incomplete file upload. */
    async createMultipartUpload(
        key: string,
        options: MultipartOptions = {},
    ): Promise<MultipartUpload> {
        // start the upload with the metadata its file receives
        BucketKey.check(key);
        const headers = writtenHeaders(options);
        const answer = await this.#send({
            action: "CreateMultipartUpload",
            method: "POST",
            key,
            query: { uploads: "" },
            headers,
        });
        const document = await this.#document(answer, key);

        return this.resumeMultipartUpload(key, required(document, "UploadId"));
    }

    /** Reference an existing upload; subsequent operations check its existence. */
    resumeMultipartUpload(key: string, uploadId: string): MultipartUpload {
        return {
            key,
            uploadId,
            uploadPart: (partNumber, body, options) =>
                this.#uploadPart(key, uploadId, partNumber, body, options),
            complete: (uploaded) => this.#complete(key, uploadId, uploaded),
            abort: async () => {
                const query = { uploadId };
                await this.#expect(
                    await this.#send({
                        action: "AbortMultipartUpload",
                        method: "DELETE",
                        key,
                        query,
                    }),
                    key,
                );
            },
        };
    }

    /** Store one numbered part of an upload. */
    async #uploadPart(
        key: string,
        uploadId: string,
        partNumber: number,
        body: BucketBody,
        options: UploadPartOptions = {},
    ): Promise<UploadedPart> {
        // send the part under the upload's customer key
        UploadedPart.checkNumber(partNumber);
        const headers = new Headers();
        writeCustomerKey(headers, options.ssecKey);
        const query = { partNumber: String(partNumber), uploadId };
        const sent = counted(body);
        const answer = await this.#send({
            action: "UploadPart",
            method: "PUT",
            key,
            query,
            headers,
            body: sent.body,
        });

        // read the part's entity tag
        const etag = (await this.#expect(answer, key)).headers.get("etag");
        if (etag === null) {
            throw new TypeError(`part ${partNumber} of upload '${uploadId}' has no entity tag`);
        }

        return { partNumber, etag: etag.replace(/^"(.*)"$/u, "$1") };
    }

    /** Assemble the selected parts of an upload into one file. */
    async #complete(key: string, uploadId: string, uploaded: UploadedPart[]): Promise<BucketFile> {
        // assemble the selected parts
        const document = writeXml("CompleteMultipartUpload", {
            Part: uploaded.map((part) => ({ PartNumber: part.partNumber, ETag: `"${part.etag}"` })),
        });
        const query = { uploadId };
        const answer = await this.#send({
            action: "CompleteMultipartUpload",
            method: "POST",
            key,
            query,
            body: document,
        });
        const version = (await this.#expect(answer, key)).headers.get("x-amz-version-id");

        // read the assembled file, whose metadata the upload's creation set, refusing a later version
        const file = await this.head(key);
        if (file === null || file.version !== version) {
            throw preconditionFailed(file);
        }

        return file;
    }

    /** Send one request to the bucket or one of its keys, retrying transient failures. */
    #send(call: S3Call): Promise<S3Result> {
        // address the key path-style below the bucket, with the query encoded as S3 signs it
        const path = call.key === undefined ? "" : `/${encodeUri(call.key, true)}`;
        const query = Object.entries(call.query ?? {}).flatMap(([name, value]) =>
            value === undefined ? [] : [`${encodeUri(name, false)}=${encodeUri(value, false)}`],
        );
        const url = `${this.url}${path}${query.length === 0 ? "" : `?${query.join("&")}`}`;
        const isReplayable = !(call.body instanceof ReadableStream);

        // send it in the action's span, its duration by the final status it answers
        const attributes = S3Action.attributes(call.action);
        const key = call.key === undefined ? {} : { "aws.s3.key": call.key };
        let status: number | undefined;
        const answered = () =>
            status === undefined
                ? attributes
                : { ...attributes, "http.response.status_code": status };

        return this.#scope.span(
            `S3/${call.action}`,
            { ...attributes, ...key },
            async (span) => {
                // retry transient failures on replayable bodies through Backoff
                const backoff = new Backoff(S3_RETRY, this.#clock, this.#network, (failures) =>
                    RetryPolicy.draw(`${call.action} ${call.key ?? ""} ${failures}`),
                );
                let attempts = 0;
                for (;;) {
                    attempts += 1;
                    const outcome = await this.#attempt(url, call, isReplayable);
                    if (outcome.kind === "error") {
                        if (
                            isReplayable &&
                            Failure.isTransient(Failure.of(outcome.error)) &&
                            backoff.fail()
                        ) {
                            await backoff.wait();
                            continue;
                        }
                        throw outcome.error;
                    }
                    status = outcome.response.status;
                    span.setAttribute("http.response.status_code", status);
                    if (
                        outcome.failure !== undefined &&
                        isReplayable &&
                        BucketError.is(outcome.failure, "BUCKET_UNAVAILABLE") &&
                        backoff.fail()
                    ) {
                        await backoff.wait();
                        continue;
                    }

                    return { response: outcome.response, failure: outcome.failure, attempts };
                }
            },
            {
                kind: "client",
                duration: { name: "rpc.client.call.duration", attributes: answered },
            },
        );
    }

    /** Send one S3 HTTP attempt and read any refusal without retrying. */
    async #attempt(
        url: string,
        call: S3Call,
        isReplayable: boolean,
    ): Promise<
        | {
              readonly kind: "response";
              readonly response: Response;
              readonly failure: Error | undefined;
          }
        | { readonly kind: "error"; readonly error: unknown }
    > {
        const request = new Request(url, {
            method: call.method,
            headers: new Headers(call.headers),
            body: call.body ?? null,
            ...(isReplayable ? {} : { duplex: "half" }),
        });
        try {
            const response = await this.#fetch(request);
            const failure = await refusal(response, call);

            return { kind: "response", response, failure };
        } catch (error) {
            return { kind: "error", error };
        }
    }

    /** Require a successful answer, refusing as the bucket or its host refused. */
    async #expect(result: S3Result, key?: string): Promise<Response> {
        // refuse a failed precondition with the file the key holds now
        if (result.response.status === 412 && key !== undefined) {
            await result.response.body?.cancel();
            throw preconditionFailed(await this.head(key));
        }
        // refuse any other failure as the bucket or its host refused
        else if (result.failure !== undefined) {
            throw result.failure;
        }

        return result.response;
    }

    /** Read the XML document of a successful answer. */
    async #document(result: S3Result, key?: string): Promise<XmlNode> {
        return XmlNode.parse(await (await this.#expect(result, key)).text());
    }
}

/** Read an answer's refusal, returning undefined for a good or precondition answer. */
async function refusal(answer: Response, call: S3Call): Promise<Error | undefined> {
    // check CompleteMultipartUpload 200 bodies for S3's in-body XML errors
    if (call.action === "CompleteMultipartUpload" && answer.ok) {
        const parsed = XmlNode.parse(await answer.text());

        return parsed.name === "Error" ? readFailure(parsed) : undefined;
    }
    // leave successful and precondition answers untouched
    else if (answer.ok || answer.status === 304 || answer.status === 412) {
        return undefined;
    }

    // read an S3 error document or the host's JSON failure
    const text = await answer.text();
    if (text.trim() === "") {
        const subject = call.key === undefined ? "request" : `reading ${call.key}`;

        return S3Answer.readStatus(answer.status, `${subject} answered ${answer.status}`);
    } else if (answer.headers.get("content-type")?.includes("application/xml") === true) {
        return readFailure(XmlNode.parse(text));
    } else {
        const refused = Failure.strip().parse(JSON.parse(text));

        return Failure.error(refused);
    }
}

/** Read the storage failure of an S3 error element, else the S3 error itself. */
function readFailure(element: XmlNode): Error {
    return S3Answer.read(required(element, "Code"), required(element, "Message"));
}

/** Read the text of a child an S3 document requires. */
function required(element: XmlNode, name: string): string {
    const value = element.value(name);
    if (value === undefined) {
        throw new TypeError(`the S3 element '${element.name}' has no '${name}'`);
    }

    return value;
}

/** Read a file's whole size: the total of a returned range, else the body's length. */
function sizeOf(headers: Headers): number {
    const size = trySizeOf(headers);
    if (size === undefined) {
        throw new TypeError("the response has no content length");
    }

    return size;
}

/** Read a file's whole size when the response headers carry one. */
function trySizeOf(headers: Headers): number | undefined {
    // take the total of a range
    const range = headers.get("content-range");
    if (range !== null) {
        return Number(range.slice(range.lastIndexOf("/") + 1));
    }

    // take the length of the whole body
    const length = headers.get("content-length");
    if (length === null) {
        return undefined;
    }

    return Number(length);
}

/** Read the returned range of a partial answer, absent for a whole body. */
function rangeOf(headers: Headers): { offset: number; length: number } | undefined {
    // read the first and last byte of a partial answer
    const match = /^bytes (\d+)-(\d+)\/\d+$/u.exec(headers.get("content-range") ?? "");
    if (match === null) {
        return undefined;
    }
    const offset = Number(match[1]);

    return { offset, length: Number(match[2]) - offset + 1 };
}

/** Write a range as a Range header. */
function rangeHeader(range: BucketRange): string {
    // select the trailing bytes
    if ("suffix" in range) {
        return `bytes=-${range.suffix}`;
    }

    // select from the offset to its length, else to the end
    const offset = range.offset ?? 0;

    return range.length === undefined
        ? `bytes=${offset}-`
        : `bytes=${offset}-${offset + range.length - 1}`;
}

/** Write preconditions as conditional headers, which compare upload times in whole seconds. */
function writeCondition(headers: Headers, condition: BucketCondition | undefined): void {
    // refuse a time HTTP dates cannot express, unless the caller compares whole seconds
    if (condition === undefined) {
        return;
    }
    const times = [condition.uploadedBefore, condition.uploadedAfter];
    const isWhole = times.every((time) => time === undefined || time.getTime() % 1000 === 0);
    if (!isWhole && condition.secondsGranularity !== true) {
        throw BucketError.of(
            "OPERATION_UNSUPPORTED",
            "a condition over S3 with sub-second times is not supported",
        );
    }

    // write each condition the caller sets
    if (condition.etagMatches !== undefined) {
        headers.set("if-match", entityTag(condition.etagMatches));
    }
    if (condition.etagDoesNotMatch !== undefined) {
        headers.set("if-none-match", entityTag(condition.etagDoesNotMatch));
    }
    if (condition.uploadedBefore !== undefined) {
        headers.set("if-unmodified-since", condition.uploadedBefore.toUTCString());
    }
    if (condition.uploadedAfter !== undefined) {
        headers.set("if-modified-since", condition.uploadedAfter.toUTCString());
    }
}

/** Quote an entity tag, keeping the asterisk. */
function entityTag(etag: string): string {
    return etag === "*" ? "*" : `"${etag}"`;
}

/** Write the headers of a file's stored metadata, storage class, lock and customer key. */
function writtenHeaders(options: MultipartOptions): Headers {
    // write the HTTP metadata and user metadata
    const headers = new Headers();
    BucketHttpMetadata.write(options.httpMetadata ?? {}, headers);
    for (const [name, value] of Object.entries(options.customMetadata ?? {})) {
        headers.set(`x-amz-meta-${name}`, value);
    }

    // write the storage class, the compliance lock and the customer key
    if (options.storageClass !== undefined) {
        headers.set("x-amz-storage-class", S3_STORAGE_CLASSES[options.storageClass]);
    }
    if (options.retainUntil !== undefined) {
        headers.set("x-amz-object-lock-mode", "COMPLIANCE");
        headers.set("x-amz-object-lock-retain-until-date", options.retainUntil.toISOString());
    }
    writeCustomerKey(headers, options.ssecKey);

    return headers;
}

/** Write the SSE-C headers of a customer key given as raw bytes or hexadecimal. */
function writeCustomerKey(headers: Headers, key: ArrayBuffer | string | undefined): void {
    // pass over a request without a key
    if (key === undefined) {
        return;
    }

    // send the key as base64 with its digest
    const bytes = typeof key === "string" ? Uint8Array.fromHex(key) : new Uint8Array(key);
    for (const [name, value] of Object.entries(customerKeyHeaders(bytes.toBase64()))) {
        headers.set(name, value);
    }
}

/** Describe a written file from what the client sent. */
function written(key: string, size: number, sent: Headers, answered: Headers): BucketFile {
    // keep the sent metadata without the customer key and the expected digests
    const headers = new Headers(sent);
    headers.delete(CUSTOMER_KEY_HEADERS.key);
    headers.delete("content-md5");
    for (const [, name] of CHECKSUM_HEADERS) {
        headers.delete(name);
    }

    // add the entity tag, version, upload time and stored checksums the bucket answered
    for (const name of [...ANSWERED_HEADERS, ...CHECKSUM_HEADERS.map(([, header]) => header)]) {
        const value = answered.get(name);
        if (value !== null) {
            headers.set(name, value);
        }
    }

    return S3Headers.read(key, size, headers);
}

/** Send a body as fetch takes it, counting the bytes a stream sends. */
function counted(body: BucketBody | null): {
    readonly body: Exclude<S3Call["body"], undefined>;
    readonly size: () => number;
} {
    // count a stream's bytes as they pass
    if (body instanceof ReadableStream) {
        let size = 0;
        const counting = new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, controller) => {
                size += chunk.byteLength;
                controller.enqueue(chunk);
            },
        });

        return { body: Pipe.through(body, counting), size: () => size };
    }

    // measure a body of known length
    const bytes =
        body === null
            ? new Uint8Array()
            : typeof body === "string"
              ? new TextEncoder().encode(body)
              : ArrayBuffer.isView(body)
                ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
                : body;

    return { body: bytes, size: () => (bytes instanceof Blob ? bytes.size : bytes.byteLength) };
}

/** Encode a digest given as hexadecimal text or raw bytes as base64. */
function base64(value: string | ArrayBuffer | ArrayBufferView): string {
    // decode hexadecimal text
    if (typeof value === "string") {
        return Uint8Array.fromHex(value).toBase64();
    }

    // encode the bytes
    const bytes = ArrayBuffer.isView(value)
        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
        : new Uint8Array(value);

    return bytes.toBase64();
}

/** Compute the base64 SHA-256 checksum of a request document. */
async function sha256(document: string, crypto: Pick<Crypto, "digest">): Promise<string> {
    const digest = await crypto.digest("SHA-256", new TextEncoder().encode(document));

    return new Uint8Array(digest).toBase64();
}

/** Compute the lowercase hex SHA-256 checksum of a replayable request body. */
async function bodySha256(
    body: Exclude<S3Call["body"], ReadableStream<Uint8Array> | undefined>,
    crypto: Pick<Crypto, "digest">,
): Promise<string> {
    // normalize the replayable body to bytes
    const bytes =
        typeof body === "string"
            ? new TextEncoder().encode(body)
            : body instanceof Blob
              ? new Uint8Array(await body.arrayBuffer())
              : ArrayBuffer.isView(body)
                ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
                : new Uint8Array(body);

    return new Uint8Array(await crypto.digest("SHA-256", bytes)).toHex();
}
