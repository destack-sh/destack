import { expect, test } from "@destack/test";
import { PackageModule } from "./metadata.ts";
import { PackageId } from "./package.ts";

test("write each copy of a package as its module's binding", () => {
    // describe an action of the package, beside another package and the package's bare id
    const own = {
        id: PackageId.parse("package-00000000-0000-7000-8000-00000000a001"),
        name: "@example/own",
        version: "2026.9.0",
    };
    const other = { ...own, id: PackageId.parse("package-00000000-0000-7000-8000-00000000a002") };
    const value = {
        actions: [{ package: own, title: { package: own.id } }],
        theme: { package: other },
    };

    // write the package's copies as the binding, and the rest as JSON
    expect(PackageModule.write(value, own, "destackPackage")).toEqual(
        `{"actions":[{"package":destackPackage,"title":{"package":"${own.id}"}}],"theme":{"package":${JSON.stringify(other)}}}`,
    );
});
