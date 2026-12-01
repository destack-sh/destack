import { schema } from "@destack/schema";
import { users } from "../../tests/fixture/user.ts";
import { expect, refusal, test } from "@destack/test";
import { serveNotes, spaceId } from "../../tests/fixture/device.ts";
import { notebook } from "../test/note.ts";

test("read through read-only methods", async () => {
    const { connection, openDevice } = await serveNotes();
    const alice = connection(users.alice);
    const device = await openDevice(users.alice);
    device.online();

    // read a confirmed notebook as the server has it
    const created = device.client.notebook.create({ name: "Travel" });
    const { id } = await created.predicted;
    await created;
    const read = schema
        .looseObject({ name: schema.string() })
        .parse(await device.client.$ask(notebook, "get", { id }));

    // refuse a mutation sent as a read
    const refused = alice.store.call({
        scope: spaceId,
        call: {
            type: notebook.typeReference,
            method: "create",
            release: notebook.package.version,
            edition: 1,
            input: { spaceId, name: "Ideas" },
        },
    });
    expect(await refusal(refused)).toEqual([
        "BAD_REQUEST",
        "PUSH_REQUIRED",
        "client push of 'notebook.create' is required: changes objects",
    ]);
    expect([read.name, device.errors]).toEqual(["Travel", []]);
});
