import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { Manager } from "./manager.ts";

/** What every manager here has. */
const MANAGING = {
    installationId: schema
        .identifier("installation")
        .parse("installation-01996ab0-0000-7000-8000-000000000002"),
    packageId: PackageId.parse("package-01996ab0-0000-7000-8000-000000000003"),
    name: "installations/notes",
};

/** An object that decides one field of a record. */
const SOURCE = { id: "source-1", fields: ["title"], isDeletable: true };

test("write and read a declaration and an object as managers", () => {
    // write each into the columns, and read it back
    const managers: readonly Manager[] = [
        MANAGING,
        { ...MANAGING, object: SOURCE },
        { ...MANAGING, object: { ...SOURCE, isDeletable: false } },
    ];
    const columns = [...managers.map((manager) => Manager.values(manager)), Manager.values(null)];
    expect({
        objects: columns.map(({ managerObject }) => managerObject),
        read: columns.map((each) => Manager.read(each)),
        isDeletable: columns.map((each) => Manager.isDeletable(each)),
    }).toEqual({
        objects: [null, SOURCE, { ...SOURCE, isDeletable: false }, null],
        read: [...managers, null],
        isDeletable: [false, true, false, true],
    });
});
