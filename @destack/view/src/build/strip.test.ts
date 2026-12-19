import { expect, test } from "@destack/test";
import { stripView } from "./strip.ts";

/** The refusal replacing stripped component thunks on workerd. */
const UNAVAILABLE = `() => Promise.reject(new Error("view components cannot load on workerd"))`;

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
    expect(stripView(code, "view.ts", "browser")?.code.split("\n")).toEqual([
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
            "browser",
        ),
    ).toBe(undefined);
});

test("strip view, panel, route, and phase route components on workerd", () => {
    // declare a view with panels, inspector, routes, phase route, and static render
    const code = [
        `import { definePhaseRoute, defineRoute, defineRoutes, defineView } from "@destack/view/declare";`,
        `export const noteRoutes = defineRoutes(note, { list: () => import("./list.tsx"), object: () => import("./note.tsx") });`,
        `export const main = defineView({`,
        `    name: "main",`,
        `    routes: [`,
        `        defineRoute("/", { title: "Home", component: () => import("./home.tsx") }),`,
        `        definePhaseRoute(() => import("./phase.tsx")),`,
        `    ],`,
        `    panels: [{ name: "nav", title: "Nav", region: "start", component: () => import("./nav.tsx") }],`,
        `    inspector: () => import("./inspector.tsx"),`,
        `    component: () => import("./root.tsx"),`,
        `    render: {`,
        `        mode: "static",`,
        `        origin: "https://example.test",`,
        `        document: () => import("./document.tsx"),`,
        `        pages: () => import("./pages.ts"),`,
        `    },`,
        `});`,
    ].join("\n");

    // replace every lazy component thunk with a refusal and remove static pages modules
    expect(stripView(code, "view.ts", "workerd")?.code.split("\n")).toEqual([
        `import { definePhaseRoute, defineRoute, defineRoutes, defineView } from "@destack/view/declare";`,
        `export const noteRoutes = defineRoutes(note, { list: ${UNAVAILABLE}, object: ${UNAVAILABLE} });`,
        `export const main = defineView({`,
        `    name: "main",`,
        `    routes: [`,
        `        defineRoute("/", { title: "Home", component: ${UNAVAILABLE} }),`,
        `        definePhaseRoute(${UNAVAILABLE}),`,
        `    ],`,
        `    panels: [{ name: "nav", title: "Nav", region: "start", component: ${UNAVAILABLE} }],`,
        `    inspector: ${UNAVAILABLE},`,
        `    component: ${UNAVAILABLE},`,
        `    render: {`,
        `        mode: "static",`,
        `        `,
        `        document: ${UNAVAILABLE},`,
        `        `,
        `    },`,
        `});`,
    ]);
});

test("expand shorthand component properties on workerd", () => {
    const code = `export const main = defineView({ name: "main", component });`;

    expect(stripView(code, "view.ts", "workerd")?.code).toBe(
        `export const main = defineView({ name: "main", component: ${UNAVAILABLE} });`,
    );
});

test("skip modules without view declarations on workerd", () => {
    expect(stripView(`export const value = 1;`, "plain.ts", "workerd")).toBe(undefined);
});

test("refuse static .tsx imports in declaration modules on workerd", () => {
    // static default import from a route declaration
    const route = [
        `import StartRoute from "./start.tsx";`,
        `import { defineRoute } from "@destack/view/declare";`,
        `export const start = defineRoute("/", { title: "Start", component: () => Promise.resolve({ default: StartRoute }) });`,
    ].join("\n");
    expect(() => stripView(route, "src/view/main/route.ts", "workerd")).toThrow(
        "module 'src/view/main/route.ts' is invalid: static import './start.tsx' pulls a view module into workerd",
    );

    // static named import from a package declaration
    const packageSource = [
        `import { definePackage } from "@destack/object";`,
        `import { HOME_ICON } from "./view/installation/icon.tsx";`,
        `export default definePackage({ name: "home", icon: HOME_ICON });`,
    ].join("\n");
    expect(() => stripView(packageSource, "src/package.ts", "workerd")).toThrow(
        "module 'src/package.ts' is invalid: static import './view/installation/icon.tsx' pulls a view module into workerd",
    );

    // allow type-only imports from .tsx modules, both whole-declaration and inline
    const typed = [
        `import type { StartProps } from "./start.tsx";`,
        `import { type OtherProps } from "./other.tsx";`,
        `export { type StartProps } from "./start.tsx";`,
        `import { defineRoute } from "@destack/view/declare";`,
        `export const start = defineRoute("/", { title: "Start", component: () => import("./start.tsx") });`,
        `export type Props = StartProps & OtherProps;`,
    ].join("\n");
    expect(stripView(typed, "src/view/main/route.ts", "workerd")?.code.split("\n")).toEqual([
        `import type { StartProps } from "./start.tsx";`,
        `import { type OtherProps } from "./other.tsx";`,
        `export { type StartProps } from "./start.tsx";`,
        `import { defineRoute } from "@destack/view/declare";`,
        `export const start = defineRoute("/", { title: "Start", component: ${UNAVAILABLE} });`,
        `export type Props = StartProps & OtherProps;`,
    ]);

    // allow library barrels without declaration calls to re-export .tsx modules
    const barrel = [
        `export * from "./asset.ts";`,
        `export * from "./image.tsx";`,
        `export * from "./preview.ts";`,
        `export * from "./capture.tsx";`,
    ].join("\n");
    expect(stripView(barrel, "src/media/index.ts", "workerd")).toBe(undefined);
});
