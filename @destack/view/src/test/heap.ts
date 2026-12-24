import { schema } from "@destack/schema";
import type { CDPSession, Page } from "playwright";

/** The kinds of worker a page runs its device in. */
const WORKER_TYPES: ReadonlySet<string> = new Set(["shared_worker", "worker"]);

/** The bytes between two sampled allocations on average, as DevTools samples. */
const SAMPLE_BYTES = 32_768;

/** A message a worker sends its debugger: an event, or the answer to a command. */
const WorkerMessage = schema.looseObject({
    method: schema.string().exactOptional(),
    params: schema.looseObject({ chunk: schema.string().exactOptional() }).exactOptional(),
    id: schema.number().exactOptional(),
    result: schema.unknown().exactOptional(),
    error: schema.looseObject({ message: schema.string() }).exactOptional(),
});

/** The answer to a stopped sampling. */
const Sampled = schema.looseObject({ profile: schema.unknown() });

/** The commands a heap takes from its profiler. */
type HeapCommand =
    | { readonly method: "HeapProfiler.takeHeapSnapshot" }
    | { readonly method: "HeapProfiler.stopSampling" }
    | {
          readonly method: "HeapProfiler.startSampling";
          readonly parameters: {
              readonly samplingInterval: number;
              readonly includeObjectsCollectedByMajorGC: boolean;
              readonly includeObjectsCollectedByMinorGC: boolean;
          };
      };

/** The heap of a page or of one of its workers, which a profiled scenario records. */
export class Heap {
    /** What it is of, such as `page` or `worker-1`. */
    readonly name: string;
    /** Send it a command, passing each piece of a snapshot on, and answer its result. */
    readonly #send: (command: HeapCommand, take: (chunk: string) => void) => Promise<unknown>;

    /** Reach the heap of a page or a worker. */
    private constructor(
        name: string,
        send: (command: HeapCommand, take: (chunk: string) => void) => Promise<unknown>,
    ) {
        this.name = name;
        this.#send = send;
    }

    /** Open the heaps of a page and of the workers in its browser context. */
    static async open(page: Page, session: CDPSession): Promise<Heap[]> {
        // reach the page through its own session
        const own = new Heap("page", async ({ method, ...rest }, take) => {
            const read = ({ chunk }: { readonly chunk: string }) => take(chunk);
            session.on("HeapProfiler.addHeapSnapshotChunk", read);
            try {
                return await session.send(
                    method,
                    "parameters" in rest ? rest.parameters : undefined,
                );
            } finally {
                session.off("HeapProfiler.addHeapSnapshotChunk", read);
            }
        });

        // find the workers of its context
        const browser = page.context().browser();
        if (browser === null) {
            throw new TypeError("a page without a browser has no workers to profile");
        }
        const root = await browser.newBrowserCDPSession();
        const { targetInfo } = await session.send("Target.getTargetInfo");
        const { targetInfos } = await root.send("Target.getTargets");
        const workers = targetInfos.filter(
            ({ type, browserContextId }) =>
                WORKER_TYPES.has(type) && browserContextId === targetInfo.browserContextId,
        );

        return [
            own,
            ...(await Promise.all(
                workers.map(({ targetId }, index) =>
                    Heap.#worker(`worker-${String(index + 1)}`, root, targetId),
                ),
            )),
        ];
    }

    /** Start sampling what allocates, the collected garbage included. */
    async start(): Promise<void> {
        const parameters = {
            samplingInterval: SAMPLE_BYTES,
            includeObjectsCollectedByMajorGC: true,
            includeObjectsCollectedByMinorGC: true,
        };
        await this.#send({ method: "HeapProfiler.startSampling", parameters }, () => {});
    }

    /** Stop sampling, answering the JSON text of a `.heapprofile` file. */
    async stop(): Promise<string> {
        const answer = await this.#send({ method: "HeapProfiler.stopSampling" }, () => {});

        return JSON.stringify(Sampled.parse(answer).profile);
    }

    /** Take what it retains, answering the JSON text of a `.heapsnapshot` file. */
    async snapshot(): Promise<string> {
        const chunks: string[] = [];
        await this.#send({ method: "HeapProfiler.takeHeapSnapshot" }, (chunk) =>
            chunks.push(chunk),
        );

        return chunks.join("");
    }

    /** Reach a worker through the browser's session, which relays its messages. */
    static async #worker(name: string, root: CDPSession, targetId: string): Promise<Heap> {
        // attach to the worker
        const attached = await root.send("Target.attachToTarget", { targetId, flatten: false });
        const { sessionId } = attached;
        let commands = 0;

        return new Heap(name, async ({ method, ...rest }, take) => {
            // read the pieces and the answer of this command
            const id = (commands += 1);
            const answered = Promise.withResolvers<unknown>();
            const read = (event: { readonly sessionId: string; readonly message: string }) => {
                if (event.sessionId !== sessionId) {
                    return;
                }
                const message = WorkerMessage.parse(JSON.parse(event.message));
                if (message.params?.chunk !== undefined) {
                    take(message.params.chunk);
                } else if (message.id === id && message.error !== undefined) {
                    answered.reject(new Error(`heap '${name}' refuses: ${message.error.message}`));
                } else if (message.id === id) {
                    answered.resolve(message.result);
                }
            };
            root.on("Target.receivedMessageFromTarget", read);

            // send it, then stop reading once answered
            try {
                const sent = "parameters" in rest ? { params: rest.parameters } : {};
                const message = JSON.stringify({ id, method, ...sent });
                await root.send("Target.sendMessageToTarget", { sessionId, message });

                return await answered.promise;
            } finally {
                root.off("Target.receivedMessageFromTarget", read);
            }
        });
    }
}
