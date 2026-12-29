import type { Environment } from "@destack/environment";
import { Digest } from "@destack/schema";
import { ObjectFileClient, ObjectFileInput } from "../file/index.ts";

/** The address of the store a test's file client sends to. */
const STORE_URL = "https://space.test";

/** How long a test's store has a part: an hour. */
const PART_MILLISECONDS = 3_600_000;

/** A test's file client and the requests it sent, each as its method and path depth. */
export interface TestFileClient {
    /** The client. */
    readonly client: ObjectFileClient;
    /** The requests it sent, such as `PUT 4`. */
    readonly requests: readonly string[];
}

/** Make a file client whose store takes parts and makes files of them in memory. */
export function testFileClient(
    environment: Pick<Environment, "clock" | "crypto" | "scheduler">,
    answer: (request: Request, count: number) => Response | Error | undefined = () => undefined,
): TestFileClient {
    const requests: string[] = [];
    const client = new ObjectFileClient({
        url: STORE_URL,
        environment,
        fetch: async (request) => {
            // count the request, and answer as the test says where it says
            const { pathname } = new URL(request.url);
            requests.push(`${request.method} ${String(pathname.split("/").length)}`);
            const told = answer(request, requests.length);
            if (told instanceof Error) {
                throw told;
            } else if (told !== undefined) {
                return told;
            }

            // take a part at its digest
            request.signal.throwIfAborted();
            const bytes = new Uint8Array(await request.arrayBuffer());
            if (request.method === "PUT") {
                const digest = await Digest.of(bytes, environment.crypto);

                return pathname.endsWith(digest)
                    ? Response.json({
                          digest,
                          size: bytes.byteLength,
                          expiresAt: environment.clock.now() + PART_MILLISECONDS,
                          signature: "AAAA",
                      })
                    : Response.json({ message: "other bytes" }, { status: 400 });
            }

            // make a file of the parts sent
            const input = ObjectFileInput.parse(JSON.parse(new TextDecoder().decode(bytes)));
            const { parts, ...file } = input;

            return Response.json({
                ...file,
                parts: parts.map(({ digest }) => digest),
                size: parts.reduce((total, { size }) => total + size, 0),
                image: null,
                signature: "AAAA",
            });
        },
    });

    return { client, requests };
}
