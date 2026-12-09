import { expect, test, refusal, onTestFinished } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Payload } from "./payload.ts";
import { S3Signature } from "./signature.ts";
import { modulePlugin } from "@destack/package/vite";
import { ModuleTransformer } from "@destack/package/transform";
import { Resolver } from "@destack/package/resolver";
import { rolldown } from "rolldown";
import { WORKERD_COMPATIBILITY_DATE } from "@destack/package/runtime";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";

/** The example credentials of the AWS Signature Version 4 documentation. */
const CREDENTIALS = {
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};
/** The signing time of the documentation's examples, 20130524T000000Z. */
const NOW = Date.parse("2013-05-24T00:00:00Z");
/** The signer of the documentation's examples. */
const SIGNER = new S3Signature({ region: "us-east-1", crypto: testHost().crypto });

test("presign the documented GET example", async () => {
    // sign the example URL for 86400 seconds
    const presigned = await SIGNER.presign(
        new Request("https://examplebucket.s3.amazonaws.com/test.txt"),
        CREDENTIALS,
        86400,
        NOW,
    );
    const url = new URL(presigned.url);
    expect(url.href).toBe(
        "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );

    // accept it until it expires
    const lookup = async () => CREDENTIALS;
    expect(
        (await SIGNER.authenticate(new Request(url.href), lookup, NOW + 86400 * 1000)).accessKeyId,
    ).toBe(CREDENTIALS.accessKeyId);
    expect(
        await refusal(SIGNER.authenticate(new Request(url.href), lookup, NOW + 86401 * 1000)),
    ).toEqual(["FORBIDDEN", "ACCESS_DENIED", "request is forbidden: has expired"]);
});

test("sign the documented ranged GET example", async () => {
    // sign the example request with its range and empty payload hash
    const request = await SIGNER.sign(
        new Request("https://examplebucket.s3.amazonaws.com/test.txt", {
            headers: {
                range: "bytes=0-9",
                "x-amz-content-sha256":
                    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            },
        }),
        CREDENTIALS,
        NOW,
    );
    expect(request.headers.get("authorization")).toBe(
        "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );

    // accept it within the clock skew and refuse it after
    const lookup = async () => CREDENTIALS;
    expect((await SIGNER.authenticate(request, lookup, NOW + 15 * 60 * 1000)).accessKeyId).toBe(
        CREDENTIALS.accessKeyId,
    );
    expect(await refusal(SIGNER.authenticate(request, lookup, NOW + 15 * 60 * 1000 + 1))).toEqual([
        "FORBIDDEN",
        "REQUEST_TIME_DENIED",
        "request is forbidden: the request time differs too much from the server time",
    ]);
});

test("decode the documented signed aws-chunked upload", async () => {
    // build the example body of 65536 and 1024 bytes and its chunk signatures
    const body = [
        chunk(65536, "ad80c730a21e5b8d04586a2213dd63b9a0e99e0e2307b0ade35a65485a288648"),
        chunk(1024, "0055627c9e194cb4542bae2aa5492e3c1575bbb81b612b7d234b86a503ef5497"),
        chunk(0, "b6c6ea8a5354eaf15b3cb7646744f4275b71ea724fed81ceb9323e279d449df9"),
    ].join("");

    // verify the seed signature, then every chunk signature while decoding
    const signed = chunkedRequest(body);
    const authorization = await SIGNER.authenticate(signed, async () => CREDENTIALS, NOW);
    const decoded = await new Response(Payload.open(signed, signed.headers, authorization)).text();
    expect(decoded).toBe("a".repeat(66560));

    // refuse a changed chunk
    const changed = chunkedRequest(body.replace("aaaa\r\n400", "aaab\r\n400"));
    const stream = Payload.open(changed, changed.headers, authorization);
    expect(await refusal(new Response(stream).text())).toEqual([
        "FORBIDDEN",
        "SIGNATURE_DENIED",
        "aws-chunked chunk is forbidden: its signature does not match",
    ]);
});

/** Write one signed aws-chunked chunk of a size. */
function chunk(size: number, signature: string): string {
    return `${size.toString(16)};chunk-signature=${signature}\r\n${"a".repeat(size)}\r\n`;
}

/** Build the documented chunked upload request with a body. */
function chunkedRequest(content: string): Request {
    return new Request("https://s3.amazonaws.com/examplebucket/chunkObject.txt", {
        method: "PUT",
        headers: {
            host: "s3.amazonaws.com",
            "x-amz-date": "20130524T000000Z",
            "x-amz-storage-class": "REDUCED_REDUNDANCY",
            authorization:
                "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=content-encoding;content-length;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length;x-amz-storage-class,Signature=4f232c4386841ef735655705268965c44a0e4690baa4adea153f7db9fa80a0a9",
            "x-amz-content-sha256": "STREAMING-AWS4-HMAC-SHA256-PAYLOAD",
            "content-encoding": "aws-chunked",
            "x-amz-decoded-content-length": "66560",
            "content-length": "66824",
        },
        body: content,
    });
}

test("sign S3 examples on workerd", async () => {
    // bundle the worker as Wrangler resolves workerd modules
    const bundle = await rolldown({
        input: fileURLToPath(new URL("./test/worker.ts", import.meta.url)),
        platform: "browser",
        resolve: { conditionNames: ["workerd", "worker", "browser"] },
        plugins: [
            modulePlugin(
                new ModuleTransformer({
                    resolver: new Resolver(testHost().files, {
                        source: import.meta.destack.package.version,
                    }),
                }),
            ),
        ],
    });
    const { output } = await bundle.generate({ format: "esm" });
    await bundle.close();
    const [bundled] = output;

    // run it without nodejs_compat
    const worker = new Miniflare({
        modules: true,
        script: bundled.code,
        compatibilityDate: WORKERD_COMPATIBILITY_DATE,
    });
    onTestFinished(() => worker.dispose());
    const response = await worker.dispatchFetch("https://sign.test/");

    // answer the documentation's signature and presigned URL, both verified
    expect([response.status, await response.json()]).toEqual([
        200,
        {
            authorization:
                "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
            url: "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
            verified: ["AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
        },
    ]);
});
