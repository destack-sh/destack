import { expect, test } from "@destack/test";
import { stripView } from "./strip.ts";

test("strip static view server modules on browser", () => {
    // declare a static view and a client view
    const code = [
        `import { defineView } from "@destack/view/declare";`,
        `export const site = defineView({`,
        `    name: "site",`,
        `    component: () => import("./app.tsx"),`,
        `    render: {`,
        `        mode: "static",`,
        `        origin: "https://example.test",`,
        `        document: () => import("./document.tsx"),`,
        `        pages: () => import("./pages.ts"),`,
        `    },`,
        `});`,
        `export const notes = defineView({ name: "notes", component: () => import("./notes.tsx"), render: { mode: "client" } });`,
    ].join("\n");

    // keep the static view's mode and shell, and leave the client view as it is
    expect(stripView(code, "view.ts")?.code.split("\n")).toEqual([
        `import { defineView } from "@destack/view/declare";`,
        `export const site = defineView({`,
        `    name: "site",`,
        `    component: () => import("./app.tsx"),`,
        `    render: {`,
        `        mode: "static",`,
        `        `,
        `        document: () => import("./document.tsx"),`,
        `        `,
        `    },`,
        `});`,
        `export const notes = defineView({ name: "notes", component: () => import("./notes.tsx"), render: { mode: "client" } });`,
    ]);
});

test("skip modules without static views on browser", () => {
    expect(
        stripView(
            `export const notes = defineView({ name: "notes", component: load });`,
            "view.ts",
        ),
    ).toBe(undefined);
});
