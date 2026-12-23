import { schema } from "@destack/schema";
import type { CDPSession, Page } from "playwright";

/** The kinds of worker a page runs its device in. */
const WORKER_TYPES: ReadonlySet<string> = new Set(["shared_worker", "worker"]);

/** A message a worker sends its debugger: a piece of its snapshot, or the answer to a command. */
const WorkerMessage = schema.looseObject({
    method: schema.string().exactOptional(),
    params: schema.looseObject({ chunk: schema.string().exactOptional() }).exactOptional(),
    id: schema.number().exactOptional(),
    error: schema.looseObject({ message: schema.string() }).exactOptional(),
});

/** The heap of a page or a worker, as DevTools' memory panel opens it. */
export class HeapSnapshot {
    /** What it is of, such as `page` or `worker-1`. */
    readonly name: string;
    /** The JSON text of its `.heapsnapshot` file. */
    readonly text: string;

    /** Describe the heap of a page or a worker. */
    private constructor(name: string, text: string) {
        this.name = name;
        this.text = text;
    }

    /** Take the heaps of a page and of its browser context's workers, one at a time. */
    static async *take(page: Page, session: CDPSession): AsyncGenerator<HeapSnapshot> {
        // take the page's own
        const chunks: string[] = [];
        const take = ({ chunk }: { readonly chunk: string }) => chunks.push(chunk);
        session.on("HeapProfiler.addHeapSnapshotChunk", take);
        await session.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
        session.off("HeapProfiler.addHeapSnapshotChunk", take);
        yield new HeapSnapshot("page", chunks.join(""));

        // take each worker's of the page's context
        const { targetInfo } = await session.send("Target.getTargetInfo");
        const browser = page.context().browser();
        if (browser === null) {
            throw new TypeError("a page outside a browser has no workers to take");
        }
        const root = await browser.newBrowserCDPSession();
        const { targetInfos } = await root.send("Target.getTargets");
        const workers = targetInfos.filter(
            ({ type, browserContextId }) =>
                WORKER_TYPES.has(type) && browserContextId === targetInfo.browserContextId,
        );
        for (const [index, { targetId }] of workers.entries()) {
            yield new HeapSnapshot(
                `worker-${String(index + 1)}`,
                await HeapSnapshot.#worker(root, targetId),
            );
        }
        await root.detach();
    }

    /** Take a worker's heap through the browser's session, which relays its messages. */
    static async #worker(root: CDPSession, targetId: string): Promise<string> {
        // attach to the worker and collect its pieces until it answers
        const { sessionId } = await root.send("Target.attachToTarget", {
            targetId,
            flatten: false,
        });
        const chunks: string[] = [];
        const taken = Promise.withResolvers<void>();
        const read = (event: { readonly sessionId: string; readonly message: string }) => {
            if (event.sessionId !== sessionId) {
                return;
            }
            const { params, id, error } = WorkerMessage.parse(JSON.parse(event.message));
            if (params?.chunk !== undefined) {
                chunks.push(params.chunk);
            } else if (error !== undefined) {
                taken.reject(new Error(`the worker gives no heap snapshot: ${error.message}`));
            } else if (id !== undefined) {
                taken.resolve();
            }
        };
        root.on("Target.receivedMessageFromTarget", read);

        // ask for the snapshot, then let the worker go
        const command = {
            id: 1,
            method: "HeapProfiler.takeHeapSnapshot",
            params: { reportProgress: false },
        };
        await root.send("Target.sendMessageToTarget", {
            sessionId,
            message: JSON.stringify(command),
        });
        await taken.promise;
        root.off("Target.receivedMessageFromTarget", read);
        await root.send("Target.detachFromTarget", { sessionId });

        return chunks.join("");
    }
}
