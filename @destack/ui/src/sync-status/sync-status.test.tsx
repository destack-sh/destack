import { expect, test } from "@destack/test";
import { markup, render } from "@destack/view/test";
import { SyncStatus } from "./index.ts";

test("tell offline and connecting, and nothing online", () => {
    // draw each connection, offline with and without changes waiting
    const drawn = (
        [
            ["offline", 3],
            ["offline", 1],
            ["offline", 0],
            ["connecting", 0],
            ["online", 2],
        ] as const
    ).map(([connection, waiting]) => {
        const { container } = render(() => (
            <SyncStatus connection={connection} waiting={waiting} />
        ));

        return markup(container);
    });

    // say what waits while offline, the first answer while connecting, and nothing online
    expect(drawn).toEqual([
        '<span data-slot="sync-status" role="status" data-state="offline">Offline · 3 changes waiting</span>',
        '<span data-slot="sync-status" role="status" data-state="offline">Offline · 1 change waiting</span>',
        '<span data-slot="sync-status" role="status" data-state="offline">Offline</span>',
        '<span data-slot="sync-status" role="status" data-state="connecting">Connecting…</span>',
        '<span data-slot="sync-status" role="status" data-state="online"></span>',
    ]);
});
