import { ObjectPermalink } from "@destack/object";
import { SimulatedClock } from "@destack/environment/simulation";
import { ObjectReference } from "@destack/sync";
import { expect, test } from "@destack/test";
import { notify, type PressEvent, type PushEvent, type PushScope } from "./push.ts";

/** The origin of the pages. */
const ORIGIN = "https://florian.example";

/** The document a push is about. */
const DOCUMENT = ObjectReference.parse({
    packageId: "package-01980000-0000-7000-8000-000000000003",
    type: "document",
    scope: "space-01980000-0000-7000-8000-000000000001",
    id: "document-01980000-0000-7000-8000-000000000002",
});

/** A page of a test: its frame, and whether the page opens an object, fails to or is closed. */
type Page = { readonly frameType: string; readonly isOpening: boolean };

/** Run the worker with some open pages, and log each command. */
function run(pages: readonly Page[]) {
    const clock = new SimulatedClock(0);
    const log: unknown[] = [];
    const listeners = new Map<string, (event: PushEvent & PressEvent) => void>();
    const scope: PushScope = {
        location: { origin: ORIGIN },
        registration: {
            showNotification: async (title, options) => void log.push({ show: title, ...options }),
        },
        clients: {
            matchAll: async () =>
                pages.map(({ frameType, isOpening }, index) => ({
                    frameType,
                    postMessage: (object, [port]) => {
                        log.push({ page: index, object });

                        // answer, or let the time pass
                        if (!isOpening) {
                            clock.advance(500);
                        } else if (port instanceof MessagePort) {
                            port.postMessage(null);
                        }
                    },
                    focus: async () => void log.push({ focus: index }),
                })),
            openWindow: async (url) => void log.push({ open: url }),
        },
        addEventListener: (type: string, listener: (event: PushEvent & PressEvent) => void) =>
            void listeners.set(type, listener),
    };
    notify(scope, clock);

    return {
        log,
        /** Dispatch an event of a push, and wait for its work. */
        dispatch: async (type: string, push: unknown) => {
            const works: Promise<unknown>[] = [];
            listeners.get(type)?.({
                data: { json: () => push },
                notification: { data: push, close: () => void log.push("close") },
                waitUntil: (work) => void works.push(work),
            });
            await Promise.all(works);
        },
    };
}

test("show a push", async () => {
    const { log, dispatch } = run([]);
    await dispatch("push", {
        id: "notification-one",
        object: DOCUMENT,
        title: "Ada mentioned you",
        subtitle: "Launch plan",
        body: "can you check the intro?",
        interruption: "active",
    });

    expect(log).toEqual([
        {
            show: "Ada mentioned you",
            body: "Launch plan\ncan you check the intro?",
            tag: "notification-one",
            renotify: true,
            data: DOCUMENT,
        },
    ]);
});

test("open the object of a pressed notification", async () => {
    // press without a page, with a page past a frame, and with a page that does not answer
    const url = `${ORIGIN}/home${ObjectPermalink.of(DOCUMENT)}`;
    const frame = { frameType: "nested", isOpening: true };
    const page = { frameType: "top-level", isOpening: true };
    const logs = [];
    for (const pages of [[], [frame, page, page], [{ ...page, isOpening: false }]]) {
        const { log, dispatch } = run(pages);
        await dispatch("notificationclick", DOCUMENT);
        logs.push(log);
    }

    expect(logs).toEqual([
        ["close", { open: url }],
        ["close", { page: 1, object: DOCUMENT }, { focus: 1 }],
        ["close", { page: 0, object: DOCUMENT }, { open: url }],
    ]);
});
