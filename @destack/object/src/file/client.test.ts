import { Digest } from "@destack/schema";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { CallError } from "../error/index.ts";
import { testFileClient } from "../test/file.ts";
import { PART_BYTES, type Upload } from "./index.ts";

/** A server that takes parts and makes files of them, unless told to answer otherwise. */
function serve(
    answer: (request: Request, count: number) => Response | Error | undefined = () => undefined,
) {
    const simulation = testSimulation();
    const environment = simulation.environment("client");
    const { client, requests } = testFileClient(environment, answer);

    return { simulation, environment, requests, client };
}

/** Watch how far an upload is at each change. */
function progressOf(upload: Upload): string[] {
    const seen: string[] = [];
    upload.watch(() => void seen.push(`${upload.status} ${String(upload.loaded)}`));

    return seen;
}

/** What the uploads are called and are. */
const INPUT = { name: "a.bin", type: "application/octet-stream" };

test("upload parts in order", async () => {
    const { client, environment, requests } = serve();
    const body = new Blob([new Uint8Array(PART_BYTES).fill(1), "end"]);
    const upload = client.upload(body, INPUT);
    const seen = progressOf(upload);
    const file = await upload.done;
    const digests = [
        await Digest.of(new Uint8Array(PART_BYTES).fill(1), environment.crypto),
        await Digest.of(new TextEncoder().encode("end"), environment.crypto),
    ];

    expect({
        file,
        seen: seen.slice(1),
        requests: requests.toSorted(),
        size: upload.size,
    }).toEqual({
        file: { ...INPUT, parts: digests, size: PART_BYTES + 3, image: null, signature: "AAAA" },
        seen: [`sending ${String(PART_BYTES + 3)}`, `done ${String(PART_BYTES + 3)}`],
        requests: ["POST 3", "PUT 4", "PUT 4"],
        size: PART_BYTES + 3,
    });
});

test("retry parts on failure", async () => {
    const { client, requests, simulation } = serve((_, count) =>
        count === 1
            ? new TypeError("connection lost")
            : count === 2
              ? new Response(null, { status: 503 })
              : undefined,
    );
    const upload = client.upload(new Blob(["hello"]), INPUT);
    await simulation.sleep(5000);
    const file = await upload.done;
    const refusing = serve(() =>
        Response.json(CallError.http("BAD_REQUEST", { message: "part is invalid" }).toJSON(), {
            status: 400,
        }),
    );
    const refused = refusing.client.upload(new Blob(["hello"]), INPUT);
    const failure = await refused.done.catch((error: unknown) => String(error));

    const lost = serve(() => new TypeError("connection lost"));
    const dropped = lost.client.upload(new Blob(["hello"]), INPUT);
    await lost.simulation.sleep(10_000);
    const loss = await dropped.done.catch((error: unknown) => String(error));

    expect({
        size: file.size,
        requests,
        failure,
        status: refused.status,
        loss,
        reasons: [upload.reason, refused.reason, dropped.reason],
    }).toEqual({
        size: 5,
        requests: ["PUT 4", "PUT 4", "PUT 4", "POST 3"],
        failure: "Error: part is invalid",
        status: "failed",
        loss: "FamilyError: server is unavailable: the file did not arrive",
        reasons: [undefined, "refusal", "connection"],
    });
});

test("wait as the server asks", async () => {
    const { client, requests, simulation } = serve((_, count) =>
        count <= 6
            ? new Response(null, { status: 429, headers: { "retry-after": "60" } })
            : undefined,
    );
    const upload = client.upload(new Blob(["hello"]), INPUT);
    await simulation.sleep(6 * 60_000 - 1);
    const before = [upload.status, requests.length];
    await simulation.sleep(1);
    const file = await upload.done;

    expect({ before, size: file.size, requests: requests.length }).toEqual({
        before: ["sending", 6],
        size: 5,
        requests: 8,
    });
});

test("continue an interrupted upload", async () => {
    // lose the connection after the first of two parts
    const body = new Blob([new Uint8Array(PART_BYTES).fill(1), "end"]);
    const lost = serve((_, count) => (count === 1 ? undefined : new TypeError("connection lost")));
    const dropped = lost.client.upload(body, INPUT);
    await lost.simulation.sleep(10_000);
    const loss = await dropped.done.catch((error: unknown) => String(error));

    // send the missing part alone, and both once the store deleted the first
    const { client, requests, simulation } = serve();
    const file = await client.upload(body, INPUT, dropped.parts).done;
    const first = requests.length;
    await simulation.sleep(3_600_000);
    await client.upload(body, INPUT, dropped.parts).done;
    expect({
        loss,
        size: file.size,
        first: requests.slice(0, first),
        later: requests.slice(first),
    }).toEqual({
        loss: "FamilyError: server is unavailable: the file did not arrive",
        size: PART_BYTES + 3,
        first: ["PUT 4", "POST 3"],
        later: ["PUT 4", "PUT 4", "POST 3"],
    });
});

test("pause and cancel uploads", async () => {
    const { client, requests } = serve();
    const paused = client.upload(new Blob(["hello"]), { ...INPUT, type: "" });
    paused.pause();
    const before = [paused.status, requests.length];
    paused.resume();
    await paused.done;
    const cancelled = client.upload(new Blob(["hello"]), INPUT);
    cancelled.cancel();
    const failure = await cancelled.done.catch((error: unknown) => String(error));

    expect({
        type: (await paused.done).type,
        before,
        after: paused.status,
        failure,
        status: cancelled.status,
    }).toEqual({
        type: "application/octet-stream",
        before: ["paused", 0],
        after: "done",
        failure: "AbortError: the upload was cancelled",
        status: "cancelled",
    });
});
