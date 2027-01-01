import { principal } from "@destack/access";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { definePackage } from "../../index.ts";
import objectPackage from "../../package.ts";
import { TestObjectStore, testIdentity } from "../../test/index.ts";
import { users } from "../../../tests/fixture/user.ts";
import type { ScreenWidget } from "../screen.ts";

/** The package of this test module. */
const screensPackage = definePackage({
    ...testIdentity,
    objects: Object.values(objectPackage.objects),
});

/** Create a widget at a column. */
function widgetAt(column: number): ScreenWidget {
    return {
        widget: { packageId: screensPackage.id, name: "recent" },
        place: { column, row: 0 },
        size: { columns: 3, rows: 2 },
        ground: "card",
        properties: {},
    };
}

test("create, change and delete a screen", async () => {
    // serve alice's space
    const objects = await TestObjectStore.open({
        packages: [screensPackage],
        owners: [principal.user.reference(Scope.universe.id, users.alice)],
    });
    const { scope } = objects;
    const client = objects.as(users.alice).client(screensPackage);

    // create a screen with a widget
    const { id } = await client.screen.create({
        scope,
        packageId: screensPackage.id,
        title: "Launch",
        widgets: { first: widgetAt(0) },
    });

    // change two widgets apart, each leaving the other
    await client.screen.update({ scope, id, widgets: { second: widgetAt(3) } });
    await client.screen.update({ scope, id, widgets: { first: { place: { column: 6 } } } });
    const changed = await client.screen.get({ scope, id });

    // delete the screen
    await client.screen.delete({ scope, id });
    const left = await client.screen.findMany({ scope });

    expect({ widgets: changed.widgets, left }).toEqual({
        widgets: { first: widgetAt(6), second: widgetAt(3) },
        left: [],
    });
});
