import { principal } from "@destack/access";
import { t } from "@destack/locale";
import { RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { definePackage } from "../src/index.ts";
import objectPackage from "../src/package.ts";
import { TestObjectStore, testIdentity } from "../src/test/index.ts";
import { users } from "./fixture/user.ts";

/** Object's package, as this test module belongs to it. */
const viewsPackage = definePackage({
    ...testIdentity,
    objects: Object.values(objectPackage.objects),
});

test("save a view of a type in a space, read it back as the view, and refuse a board without groups", async () => {
    // serve alice's space with its saved views
    const objects = await TestObjectStore.open({
        packages: [viewsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(viewsPackage);
    const request = () => ({
        scope: objects.scope,
        requestId: RequestId.create(objects.environment),
    });

    // save a board of tasks by status, then a board grouping nothing
    const board = {
        packageId: viewsPackage.id,
        type: "task",
        name: "by-status",
        view: { title: t`By status`, layout: { kind: "board" as const }, groupBy: "status" },
    };
    const saved = await client.objectView.create({ ...request(), ...board });
    const ungrouped = await refusal(
        client.objectView.create({
            ...request(),
            ...board,
            name: "ungrouped",
            view: { title: t`Ungrouped`, layout: { kind: "board" } },
        }),
    );

    expect({ view: { name: saved.name, ...saved.view }, ungrouped }).toEqual({
        view: {
            name: "by-status",
            title: t`By status`,
            layout: { kind: "board" },
            groupBy: "status",
        },
        ungrouped: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'ungrouped' is invalid: a board view must group its objects by a field",
        ],
    });
});
