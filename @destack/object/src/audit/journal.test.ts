import { expect, test } from "@destack/test";
import { AuditStorage, documentRename, rename } from "../../tests/fixture/journal.ts";

test("append one event per ended call", async () => {
    let storage = await AuditStorage.open();
    try {
        // record an ended call
        const recorded = await storage.recorder.record(undefined, documentRename, {
            ...rename,
            outcome: { kind: "success" },
        });

        // record it again after a restart, with the one event
        storage = await storage.reopen();
        await storage.recorder.append(recorded);
        expect(await storage.calls("universe")).toEqual([recorded]);
    } finally {
        await storage.close();
    }
});
