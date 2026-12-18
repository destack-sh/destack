import { principal } from "@destack/access";
import { t } from "@destack/locale";
import { Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { definePackage } from "../index.ts";
import objectPackage from "../package.ts";
import { TestObjectStore, testIdentity } from "../test/index.ts";
import { users } from "../../tests/fixture/user.ts";

/** Object's package, as this test module belongs to it. */
const viewsPackage = definePackage({
    ...testIdentity,
    objects: Object.values(objectPackage.objects),
});

test("save and read a layout", async () => {
    // serve alice's space with its saved layouts
    const objects = await TestObjectStore.open({
        packages: [viewsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(viewsPackage);
    const request = () => ({
        scope: objects.scope,
    });

    // save a board of tasks by status, then a board grouping nothing
    const board = {
        of: { packageId: viewsPackage.id, type: "task" },
        name: "by-status",
        title: t`By status`,
        layout: { display: { kind: "board" as const }, groupBy: ["status"] },
    };
    const saved = await client.layout.create({ ...request(), ...board });
    const ungrouped = await refusal(
        client.layout.create({
            ...request(),
            ...board,
            name: "ungrouped",
            title: t`Ungrouped`,
            layout: { display: { kind: "board" } },
        }),
    );

    expect({
        layout: { name: saved.name, title: saved.title, ...saved.layout },
        ungrouped,
    }).toEqual({
        layout: {
            name: "by-status",
            title: t`By status`,
            display: { kind: "board" },
            groupBy: ["status"],
        },
        ungrouped: [
            "BAD_REQUEST",
            "LAYOUT_INVALID",
            "layout 'ungrouped' is invalid: a board layout must group its objects by a field",
        ],
    });
});
