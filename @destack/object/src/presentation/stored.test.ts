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

test("save and read a view", async () => {
    // serve alice's space with its saved views
    const objects = await TestObjectStore.open({
        packages: [viewsPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const client = objects.as(users.alice).client(viewsPackage);
    const request = () => ({
        scope: objects.scope,
    });

    // save a board of tasks by status, then a board grouping nothing and a tree grouping by status
    const board = {
        of: { packageId: viewsPackage.id, type: "task" },
        name: "by-status",
        view: { title: t`By status`, layout: { kind: "board" as const }, groupBy: ["status"] },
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
    const grouped = await refusal(
        client.objectView.create({
            ...request(),
            ...board,
            name: "grouped-tree",
            view: {
                title: t`Grouped tree`,
                layout: { kind: "list" },
                groupBy: ["status"],
                children: "tree",
            },
        }),
    );

    expect({ view: { name: saved.name, ...saved.view }, ungrouped, grouped }).toEqual({
        view: {
            name: "by-status",
            title: t`By status`,
            layout: { kind: "board" },
            groupBy: ["status"],
        },
        ungrouped: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'ungrouped' is invalid: a board view must group its objects by a field",
        ],
        grouped: [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'grouped-tree' is invalid: a tree view must not group its objects",
        ],
    });
});
