import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { users } from "../../tests/fixture/user.ts";
import { definePackage } from "../declare/package.ts";
import { defineObject } from "../object/object.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { PLACE_BYTES, presence, PresencePlace } from "./presence.ts";

/** Boards that show who is on them. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: [principal.space],
        attachments: [presence.attach({ by: "manage" })],
        access: { permissions: ["manage"] },
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** A package with the boards and who is on them. */
const boardPackage = definePackage({ ...testIdentity, objects: [board, presence] });

/** What a call answers of a presence. */
const Shown = schema.looseObject({
    id: schema.string(),
    status: schema.string(),
    place: PresencePlace,
});

test("replace where a person is on an object", async () => {
    // create a board in a space that alice owns
    await using objects = await TestObjectStore.open({
        packages: [boardPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const caller = objects.as(users.alice);
    const { id } = await caller.client(boardPackage).board.create({ scope });
    const parent = board.reference(scope, id);

    // show her on it twice, then refuse a place past its bytes
    const connection = caller.connect(boardPackage);
    onTestFinished(() => connection.close("the test finished"));
    const set = async (status: string, place: PresencePlace) => {
        const input = { writerId: "tab-1", parent, status, place };
        const shown = Shown.parse(await connection.run(presence, "set", input));

        return { id: shown.id, status: shown.status, place: shown.place };
    };
    const first = await set("viewing", { line: 1 });
    const second = await set("typing", { line: 2 });
    const refused = await refusal(set("idle", { text: "x".repeat(PLACE_BYTES) }));

    // expect one presence with her last place
    expect({ first, second, refused }).toEqual({
        first: { id: first.id, status: "viewing", place: { line: 1 } },
        second: { id: first.id, status: "typing", place: { line: 2 } },
        refused: [
            "BAD_REQUEST",
            "PRESENCE_INVALID",
            `presence place is invalid: must take at most ${PLACE_BYTES} bytes`,
        ],
    });
});
