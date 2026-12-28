import { expect, refusal, test } from "@destack/test";
import { PACKAGE_KIND } from "@destack/object";
import { PackageVersion, type DeclarationDescription } from "@destack/package";
import { VIEW_KIND } from "../declare/view.ts";
import { locate, type ViewPackage } from "./build.ts";

/** The app of the views. */
const OWNER = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@example/app",
    version: "2026.9.0",
});

/** Make a view of the app that opens some of its object types. */
function view(name: string, opens: readonly string[] = []): DeclarationDescription {
    return {
        name,
        kind: "view",
        package: PackageVersion.parse({
            id: VIEW_KIND.packageId,
            name: "@destack/view",
            version: "2026.9.0",
        }),
        symbol: { package: OWNER, symbol: { module: "src/view.ts", name } },
        source: { file: "src/view.ts", line: 0, column: 0 },
        description: {
            routes: [],
            panels: [],
            actions: [],
            opens: opens.map((type) => ({ packageId: OWNER.id, type })),
            categories: [name === "main" ? "main" : "home"],
            audience: "person",
            packages: [],
            keys: {},
            render: { mode: "client" },
        },
    };
}

/** Make the app's package declaration with the given views. */
function offering(views: readonly string[]): DeclarationDescription {
    const message = (id: string) => ({ package: OWNER.id, id, source: id, values: {} });

    return {
        name: "default",
        kind: "package",
        package: PackageVersion.parse({
            id: PACKAGE_KIND.packageId,
            name: "@destack/object",
            version: "2026.9.0",
        }),
        symbol: { package: OWNER, symbol: { module: "src/package.ts", name: "default" } },
        source: { file: "src/package.ts", line: 0, column: 0 },
        description: {
            title: message("App"),
            description: message("Show the app."),
            icon: "planet",
            color: "blue",
            objects: {},
            protocols: [],
            mounts: {},
            views: [...views],
            capabilities: {},
            errors: [],
        },
    };
}

/** Make the app's compilation with the given declarations. */
function compilation(declarations: readonly DeclarationDescription[]): ViewPackage {
    return {
        package: OWNER,
        packages: new Map(),
        fixtures: new Set(),
        directory: "/package",
        declarations,
        locate: (declaration) => ({ file: "/package/src/view.ts", export: declaration.name }),
        definitions: async () => [],
        runtime: "browser",
        mode: "release",
    };
}

/** Locate the views of the app's compilation by name. */
function located(declarations: readonly DeclarationDescription[]): string[] {
    return locate(compilation(declarations)).map((each) => each.name);
}

test("locate only the views a package offers", async () => {
    // locate offered views and library views, and refuse an undeclared view
    const views = [view("main"), view("command")];
    expect([
        located([...views, offering(["main", "command"])]),
        located(views),
        await refusal(() => located([...views, offering(["main"])])),
    ]).toEqual([
        ["main", "command"],
        ["main", "command"],
        [
            "BAD_REQUEST",
            "VIEW_INVALID",
            "view 'command' is invalid: definePackage does not offer it",
        ],
    ]);
});

test("refuse a view of an object type the package does not export", async () => {
    expect(await refusal(() => located([view("main", ["wish"])]))).toEqual([
        "BAD_REQUEST",
        "VIEW_INVALID",
        "view 'main' is invalid: object wish has no export in package.json",
    ]);
});
