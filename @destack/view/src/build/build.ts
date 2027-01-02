import { join, relative, sep } from "node:path";
import { type FileSystem, FileSystemError } from "@destack/environment";
import type {
    BuildExtension,
    Compilation,
    Bundle,
    DeclarationModule,
    DefinitionModule,
    Plugin,
    PrerenderContext,
} from "@destack/package/build";
import {
    BROWSER_SANDBOX,
    ComputeDefinition,
    type DeclarationDescription,
    OriginPath,
    PackageModule,
    Sandbox,
} from "@destack/package";
import {
    DEVICE_ENTRYPOINT,
    type PackageOutput,
    ViewDescription,
    ViewRender,
    WorkloadDescription,
} from "@destack/package/manifest";
import { WorkloadModule } from "@destack/object/workload";
import { ACTION_KIND, ActionDescription, OBJECT_KIND, PACKAGE_KIND } from "@destack/object";
import { OBJECTS_ENTRYPOINT, OBJECTS_MODULE } from "@destack/object/build";
import { present } from "@destack/schema";
import { DEFAULT_DISPLAY, ThemeDescription } from "@destack/theme";
import { THEME_KIND, themeOf } from "@destack/theme/declare";
import { ICON_KIND, IconDescription } from "@destack/icon/declare";
import { fontPlugin } from "./font.ts";
import { imagePlugin } from "./image.ts";
import { islandPlugin } from "./island.ts";
import { prerender } from "./prerender/index.ts";
import { stripPlugin } from "./strip.ts";
import { VIEW_PACKAGE, viewPlugins } from "./plugin.ts";
import { ViewError } from "../error/error.ts";
import { CONTEXT_ELEMENT } from "../declare/context.ts";
import { VIEW_EXPORT, VIEW_WORKLOAD, ViewEntry } from "../declare/render.ts";
import { VIEW_KIND, ViewDeclaration } from "../declare/view.ts";

/** The prefix of the modules the view build generates. */
const GENERATED = "virtual:@destack/view/";

/** The generated module serving the object types the package's client views open on its device. */
const DEVICE_MODULE = `${GENERATED}device`;

/** The generated module running a server output's view workload. */
const WORKLOAD_MODULE = `${GENERATED}workload`;

/** The generated module of a browser output's scenario page, showing one scenario. */
const SCENARIO_MODULE = `${GENERATED}scenario`;

/** The entrypoint of a browser output's scenario page, which the scenario view mounts. */
const SCENARIO_ENTRYPOINT = "./scenario";

/** The directory of the assets an output emits, as the build names them. */
const ASSET_DIRECTORY = "asset/";

/** The island modules below a package's sources that an islands page loads, as Vite globs them. */
const ISLAND_MODULES = ["/src/**/islands/*.{tsx,jsx}"];

/** The build's StyleX rules, which each view's page links after its runtime's base styles. */
const STYLEX = "virtual:stylex.css";

/** A view's render as its declaration describes it. */
type DeclaredRender = ReturnType<typeof ViewRender.declaration.parse>;

/** What a view build reads: the package, its declarations, scenarios and modules. */
export type ViewPackage = Pick<
    Compilation,
    | "package"
    | "packages"
    | "fixtures"
    | "directory"
    | "declarations"
    | "locate"
    | "definitions"
    | "runtime"
    | "mode"
>;

/** A static view's render as its declaration describes it. */
export type StaticRender = Extract<DeclaredRender, { readonly mode: "static" }>;

/** Compile Solid components wherever modules compile, and each view's entries and pages. */
export const viewExtension: BuildExtension = {
    transform(context) {
        // strip server-only static view modules on browser, wrap islands, and compile Solid components
        return [
            ...(context.runtime === "browser" ? [stripPlugin()] : []),
            islandPlugin(context.directory),
            ...viewPlugins(context.server, context.mode),
            imagePlugin(context.mode, context.environment, context.cache),
            fontPlugin(context.environment.files),
        ];
    },
    compile(compilation) {
        // emit each view's browser entry, and each static view's server entry on Bun
        const views = locate(compilation).filter(
            (view) =>
                compilation.runtime === "browser" ||
                (compilation.runtime === "bun" && view.render.mode === "static"),
        );
        for (const view of views) {
            compilation.entry(`./view/${view.name}`, ViewEntry.entrypoint(view.name));
        }

        // emit each client view's module
        for (const view of views.filter((each) => each.render.mode !== "static")) {
            compilation.entry(`./view/${view.name}/module`, ViewEntry.module(view.name));
        }

        // emit the device module of a browser output with client views, which its worker imports
        const isClientOutput =
            compilation.runtime === "browser" &&
            views.some((view) => view.render.mode !== "static");
        if (isClientOutput) {
            compilation.entry(DEVICE_ENTRYPOINT, DEVICE_MODULE);
        }

        // emit the scenario page of a browser development build whose package renders through this one
        const isServingScenarios =
            compilation.runtime === "browser" &&
            compilation.mode === "development" &&
            compilation.requires.has(VIEW_PACKAGE);
        if (isServingScenarios) {
            compilation.entry(SCENARIO_ENTRYPOINT, SCENARIO_MODULE);
        }

        // render the package's views as their visitors in a server output's view workload
        if (isRendering(compilation)) {
            compilation.entry(VIEW_EXPORT, WORKLOAD_MODULE);
        }

        // address a server output's assets where an origin publishes them, in a library too
        return [
            entryPlugin(views, compilation),
            ...(isServerOutput(compilation) ? [assetPlugin()] : []),
        ];
    },
    describeOutput(compilation, bundle) {
        // describe a server output's view workload: serving renders, with no packages, bindings or sandbox abilities
        if (compilation.runtime !== "browser") {
            const workload = WorkloadDescription.parse({
                kind: "view",
                entrypoint: VIEW_EXPORT,
                packages: [],
                resources: [],
                secrets: [],
                compute: ComputeDefinition.merge(),
                sandbox: Sandbox.select(compilation.sandbox, []),
            });

            return isRendering(compilation) ? { workloads: { [VIEW_WORKLOAD]: workload } } : {};
        }

        // describe each view of a browser output by its entry, stylesheets, browser abilities and presented types
        const declared = compilation.sandbox;
        const sandbox = Sandbox.select(
            declared,
            BROWSER_SANDBOX.filter((name) => declared[name] !== undefined),
        );
        const views: Record<string, ViewDescription> = {};
        const located = locate(compilation);
        requireOneTheme(compilation, located.length);
        for (const view of located) {
            views[view.name] = {
                entrypoint: present(
                    bundle.exports[`./view/${view.name}`],
                    `the entry of view '${view.name}'`,
                ),
                stylesheets: pageStylesheets(compilation, bundle, view),
                sandbox,
                routes: view.routes,
                panels: view.panels,
                actions: view.actions,
                opens: view.opens,
                categories: view.categories,
                audience: view.audience,
                packages: view.packages,
                render:
                    view.render.mode === "static"
                        ? { mode: "static" }
                        : {
                              mode: "client",
                              module: present(
                                  bundle.exports[`./view/${view.name}/module`],
                                  `the module of view '${view.name}'`,
                              ),
                          },
            };
        }

        // refuse a second main view and a route the origin cannot serve
        ViewDescription.validate(views);

        // describe the scenario page a development build emits, which its origin serves at its reserved path
        const entrypoint = bundle.exports[SCENARIO_ENTRYPOINT];
        if (entrypoint === undefined) {
            return { views };
        }

        return {
            views,
            scenario: {
                entrypoint,
                stylesheets: bundle.stylesheets(SCENARIO_ENTRYPOINT),
                fixtures: [...compilation.fixtures],
            },
        };
    },
    prerender: {
        isRendering: (declarations) =>
            declarations.some((declaration) => staticRender(declaration) !== undefined),
        render: prerenderViews,
    },
};

/** Render each static view's pages and endpoints. */
async function prerenderViews(
    context: PrerenderContext,
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
    // render each static view's pages and endpoints
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const declaration of context.declarations) {
        // select static views
        const render = staticRender(declaration);
        if (render === undefined) {
            continue;
        }

        // find the browser output describing the view and the Bun module rendering it
        const { name } = declaration;
        const { output } = describedView(context.outputs, name);
        const server = Object.values(context.outputs).find(
            (each) => each.runtime === "bun" && each.exports[`./view/${name}`] !== undefined,
        );
        const module = server?.exports[`./view/${name}`]?.path;
        if (module === undefined) {
            throw new TypeError(`the build compiled no Bun output rendering view '${name}'`);
        }

        // render its routes with its tree's catalogs
        const rendered = await prerender(
            join(context.build, module),
            context.catalogs,
            context.environment,
        );
        const directory = ViewDescription.pages(output, name);
        for (const [path, bytes] of rendered) {
            publish(files, `${directory}/${path}`, bytes);
        }

        // refuse a page on the path of a public file, as both answer the same address
        const { files: system } = context.environment;
        const published = await system
            .readDirectory(join(context.build, ViewDescription.public(output)), {
                recursive: true,
            })
            .catch(FileSystemError.absent);
        for (const entry of (published ?? []).filter((each) => each.kind === "file")) {
            const path = entry.name.split(sep).join("/");
            if (rendered.has(path)) {
                throw ViewError.of(
                    "PAGE_INVALID",
                    `path '/${path}' is invalid: published by a page and a public file`,
                );
            }
        }

        // add the assets its pages load to the browser output's assets
        const assets = join(
            context.build,
            present(server, "the view's bun output").directory,
            ASSET_DIRECTORY,
        );
        for (const [path, bytes] of await filesBelow(assets, system)) {
            files.set(`${ViewDescription.assets(output)}/${path}`, bytes);
        }
    }

    return files;
}

/** Publish a static view's file, refusing a path another file took. */
function publish(
    files: Map<string, Uint8Array<ArrayBuffer>>,
    path: string,
    bytes: Uint8Array<ArrayBuffer>,
): void {
    if (files.has(path)) {
        throw ViewError.of("PAGE_INVALID", `path '${path}' is invalid: published by two files`);
    }
    files.set(path, bytes);
}

/** Address each asset a server output emits below the path origins publish assets at. */
function assetPlugin(): Plugin {
    return {
        name: `${VIEW_PACKAGE}/asset`,
        resolveFileUrl: ({ fileName }) =>
            fileName.startsWith(ASSET_DIRECTORY)
                ? JSON.stringify(`${OriginPath.asset}/${fileName.slice(ASSET_DIRECTORY.length)}`)
                : null,
    };
}

/** Read the files below a directory by path, none when it is absent. */
async function filesBelow(
    root: string,
    files: FileSystem,
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
    // list the directory's files
    const entries = await files
        .readDirectory(root, { recursive: true })
        .catch(FileSystemError.absent);
    const read = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const entry of (entries ?? []).filter((each) => each.kind === "file")) {
        read.set(entry.name.split(sep).join("/"), await files.readFile(join(root, entry.name)));
    }

    return read;
}

/** List a view's stylesheets: its entry's, then those of the module declaring it. */
function pageStylesheets(compilation: Compilation, bundle: Bundle, view: LocatedView): string[] {
    const declaring = Object.entries(compilation.exports).find(
        ([, source]) => source === view.file,
    );
    const own = declaring === undefined ? [] : bundle.stylesheets(declaring[0]);

    return [...new Set([...bundle.stylesheets(`./view/${view.name}`), ...own])];
}

/** Refuse a package with views that declares more than one theme. */
function requireOneTheme(compilation: Compilation, views: number): void {
    const themes = compilation.declarations.filter(
        (declaration) =>
            THEME_KIND.is(declaration.kind, declaration.package.id) &&
            declaration.symbol.package.id === compilation.package.id,
    );
    if (views > 0 && themes.length > 1) {
        throw ViewError.of(
            "MULTIPLE_THEMES_INVALID",
            `package theme set '${themes.map((theme) => theme.name).join(", ")}' is invalid: a package with views declares at most one theme`,
        );
    }
}

/** A view the package declares, with the module exporting it. */
export interface LocatedView extends DeclarationModule {
    /** The view's name. */
    readonly name: string;
    /** The view's routes. */
    readonly routes: ViewDescription["routes"];
    /** The view's panels. */
    readonly panels: ViewDescription["panels"];
    /** The actions the view runs without a selection. */
    readonly actions: ViewDescription["actions"];
    /** The object types the view opens. */
    readonly opens: ViewDescription["opens"];
    /** The roles clients open the view in. */
    readonly categories: ViewDescription["categories"];
    /** Who the view serves. */
    readonly audience: ViewDescription["audience"];
    /** The packages the view calls. */
    readonly packages: ViewDescription["packages"];
    /** The keys the view binds to actions, by the action's declaration key. */
    readonly keys: ViewDeclaration["keys"];
    /** How the view renders. */
    readonly render: DeclaredRender;
}

/** Locate the views the package declares, refusing a server view. */
export function locate(compilation: ViewPackage): LocatedView[] {
    // collect each view the package declares
    const views: LocatedView[] = [];
    for (const declaration of compilation.declarations) {
        // select views this package declares
        if (!isView(declaration) || declaration.symbol.package.id !== compilation.package.id) {
            continue;
        }

        // refuse a name taken twice
        if (views.some((view) => view.name === declaration.name)) {
            throw ViewError.of(
                "VIEW_INVALID",
                `view '${declaration.name}' is invalid: declared twice`,
            );
        }

        // keep the module exporting the view, the types it presents, its roles, packages and render
        const { description } = declaration;
        const render = ViewRender.declaration.parse(description["render"]);
        views.push({
            name: declaration.name,
            ...compilation.locate(declaration),
            routes: ViewDescription.shape.routes.parse(description["routes"]),
            panels: ViewDescription.shape.panels.parse(description["panels"]),
            actions: ViewDeclaration.shape.actions
                .parse(description["actions"])
                .map((action) => ({ packageId: action.package.id, name: action.name })),
            opens: ViewDescription.shape.opens.parse(description["opens"]),
            categories: ViewDescription.shape.categories.parse(description["categories"]),
            audience: ViewDescription.shape.audience.parse(description["audience"]),
            packages: ViewDescription.shape.packages.parse(description["packages"]),
            keys: ViewDeclaration.shape.keys.parse(description["keys"]),
            render,
        });
    }

    // read the views definePackage offers, undefined for a library
    const declared = compilation.declarations.find(
        (each) =>
            PACKAGE_KIND.is(each.kind, each.package.id) &&
            each.symbol.package.id === compilation.package.id,
    );
    const offered =
        declared === undefined
            ? undefined
            : PACKAGE_KIND.description.parse(declared.description).views;

    // refuse a view definePackage does not offer
    const unoffered =
        offered === undefined ? undefined : views.find((view) => !offered.includes(view.name));
    if (unoffered !== undefined) {
        throw ViewError.of(
            "VIEW_INVALID",
            `view '${unoffered.name}' is invalid: definePackage does not offer it`,
        );
    }

    // refuse an object type of the package that no export declares, as a device imports each
    const { id } = compilation.package;
    const objects = new Set(
        compilation.declarations.flatMap((each) =>
            OBJECT_KIND.is(each.kind, each.package.id) && each.symbol.package.id === id
                ? [each.name]
                : [],
        ),
    );
    for (const { name, opens } of views) {
        const unexported = opens.find((each) => each.packageId === id && !objects.has(each.type));
        if (unexported !== undefined) {
            throw ViewError.of(
                "VIEW_INVALID",
                `view '${name}' is invalid: object ${unexported.type} has no export in package.json`,
            );
        }
    }

    return views;
}

/** Report whether a declaration is a view. */
function isView(declaration: DeclarationDescription): boolean {
    return VIEW_KIND.is(declaration.kind, declaration.package.id);
}

/** Read a declaration's static render, absent for any other declaration. */
function staticRender(declaration: DeclarationDescription): StaticRender | undefined {
    // select views
    if (!isView(declaration)) {
        return undefined;
    }

    // select static views
    const render = ViewRender.declaration.parse(declaration.description["render"]);

    return render.mode === "static" ? render : undefined;
}

/** Find the browser output describing a view, with its description. */
function describedView(
    outputs: Readonly<Record<string, PackageOutput>>,
    name: string,
): { readonly output: PackageOutput; readonly view: PackageOutput["views"][string] } {
    for (const output of Object.values(outputs)) {
        const view = output.views[name];
        if (view !== undefined) {
            return { output, view };
        }
    }

    throw ViewError.of(
        "RUNTIME_REQUIRED",
        `browser runtime is required: static view '${name}' hydrates its islands in the browser, so add browser to the package's runtimes`,
    );
}

/** Load each view's generated entry with the package's theme, method actions and declared icons. */
export function entryPlugin(views: readonly LocatedView[], compilation: ViewPackage): Plugin {
    // read the theme and the actions calling methods, with their key combinations, the package declares
    const own = compilation.declarations.filter(
        (declaration) => declaration.symbol.package.id === compilation.package.id,
    );
    const theme = own.find((declaration) =>
        THEME_KIND.is(declaration.kind, declaration.package.id),
    )?.description;
    const actions = own
        .filter((declaration) => ACTION_KIND.is(declaration.kind, declaration.package.id))
        .flatMap((declaration) => {
            const description = ActionDescription.parse(declaration.description);

            return description.call === undefined
                ? []
                : [
                      {
                          packageId: compilation.package.id,
                          name: declaration.name,
                          description,
                      },
                  ];
        });

    // read how the package presents itself, null for a library
    const presented = own.find((declaration) =>
        PACKAGE_KIND.is(declaration.kind, declaration.package.id),
    );
    const description =
        presented === undefined ? undefined : PACKAGE_KIND.description.parse(presented.description);
    const presentation =
        description === undefined
            ? null
            : { title: description.title, icon: description.icon, color: description.color };

    // read the icons the package and its dependencies declare
    const icons = compilation.declarations
        .filter((declaration) => ICON_KIND.is(declaration.kind, declaration.package.id))
        .map((declaration) => IconDescription.parse(declaration.description));
    const declared = PackageModule.write(
        { package: presentation, actions, icons, ...(theme === undefined ? {} : { theme }) },
        compilation.package,
    );
    const generated = new RegExp(`^\\0${RegExp.escape(GENERATED)}`, "u");

    // the theme sheet the last build linked, which a warm rebuild replaces
    let added: string | undefined;

    // bind `worker` to the URL of the device module, beside the page's own
    let worker = `const worker = new URL("${DEVICE_ENTRYPOINT}.js", import.meta.url);`;

    return {
        name: VIEW_PACKAGE,
        configResolved({ command, base }) {
            // take its address on a development server, which Vite reads as a file unless told
            if (command === "serve") {
                const path = JSON.stringify(`${base}@id/${DEVICE_MODULE}`);
                worker = `const worker = new URL(/* @vite-ignore */ ${path}, import.meta.url);`;
            }
        },
        config: () => ({
            // build the package's device worker with the views' framework and entries
            worker: {
                format: "es",
                plugins: () => [
                    ...viewPlugins(false, compilation.mode),
                    entryPlugin(views, compilation),
                ],
            },
        }),
        generateBundle(_options, bundle) {
            // find the entry chunks of the client views
            const entries = new Set(
                views
                    .filter((view) => view.render.mode !== "static")
                    .map((view) => `\0${ViewEntry.entrypoint(view.name)}`),
            );
            const pages = Object.values(bundle).filter(
                (output) =>
                    output.type === "chunk" &&
                    output.facadeModuleId !== null &&
                    entries.has(output.facadeModuleId),
            );
            if (pages.length === 0) {
                return;
            }

            // link the package's theme in the default display as each page's stylesheet
            const shown = theme === undefined ? undefined : ThemeDescription.parse(theme);
            const source = themeOf(shown).stylesheet(DEFAULT_DISPLAY);
            const sheet = this.getFileName(
                this.emitFile({ type: "asset", name: "theme.css", source }),
            );
            for (const page of pages) {
                // replace the sheet of an earlier warm build
                const { importedCss } = present(
                    page.viteMetadata,
                    `the stylesheets of chunk '${page.fileName}'`,
                );
                if (added !== undefined) {
                    importedCss.delete(added);
                }
                importedCss.add(sheet);
            }
            added = sheet;
        },
        resolveId: {
            filter: {
                id: new RegExp(`^\0?${RegExp.escape(GENERATED)}`, "u"),
            },
            handler(source) {
                // resolve a generated module once
                return source.startsWith(GENERATED) ? `\0${source}` : source;
            },
        },
        load: {
            filter: { id: generated },
            async handler(id, options) {
                // write the generated module
                const view = views.find((entry) => `\0${ViewEntry.entrypoint(entry.name)}` === id);
                const moduleView = views.find(
                    (entry) => `\0${ViewEntry.module(entry.name)}` === id,
                );
                const isServer = options?.ssr === true;
                if (id === `\0${WORKLOAD_MODULE}`) {
                    return workloadModule(
                        locate(compilation).filter((entry) => isServed(entry, compilation)),
                        compilation,
                        declared,
                    );
                } else if (id === `\0${DEVICE_MODULE}`) {
                    return deviceModule(
                        views.filter((entry) => entry.render.mode !== "static"),
                        compilation,
                    );
                } else if (id === `\0${SCENARIO_MODULE}`) {
                    const definitions = await compilation.definitions();
                    for (const definition of definitions) {
                        this.addWatchFile(definition.file);
                    }

                    return scenarioModule(
                        definitions,
                        views,
                        packageObjects(views, compilation),
                        compilation,
                        declared,
                    );
                } else if (moduleView !== undefined) {
                    return viewModule(moduleView, compilation, declared, worker);
                }

                return view && entryModule(view, isServer, compilation, declared, worker);
            },
        },
    };
}

/** Report whether a compilation is a server output of a package with views its workload serves. */
function isRendering(compilation: ViewPackage): boolean {
    return (
        isServerOutput(compilation) &&
        locate(compilation).some((view) => isServed(view, compilation))
    );
}

/** Report whether a compilation is a server output. */
function isServerOutput(compilation: ViewPackage): boolean {
    return compilation.runtime !== "browser";
}

/** Report whether the view workload serves a view: a static view in development. */
function isServed(view: LocatedView, compilation: ViewPackage): boolean {
    return view.render.mode === "static" && compilation.mode === "development";
}

/** Write the module of a package's view workload, serving its static views live. */
function workloadModule(
    views: readonly LocatedView[],
    compilation: ViewPackage,
    declared: string,
): string {
    // host the workload on Bun, its views listed by local name
    const listed = views.map((_, index) => `view${index}`).join(", ");

    return WorkloadModule.write(
        [
            'import { defineWorkload } from "@destack/object/workload";',
            PackageModule.import(compilation.package.id),
            `import { ViewServer } from "${VIEW_PACKAGE}/static";`,
            ...views.map((view, index) => WorkloadModule.import(view, `view${index}`)),
            `const start = ViewServer.start([${listed}], ${declared});`,
            `const workload = defineWorkload({ name: ${JSON.stringify(VIEW_WORKLOAD)}, start }, { package: ${PackageModule.binding} });`,
            "export default workload;",
        ],
        "workload",
        [],
    );
}

/** Write a browser output's scenario page module, showing what its address gives. */
function scenarioModule(
    definitions: readonly DefinitionModule[],
    views: readonly LocatedView[],
    objects: { readonly imports: readonly string[]; readonly types: readonly string[] },
    compilation: ViewPackage,
    declared: string,
): string {
    // load each scenario and view by name
    const loader = ({ name, file, export: symbol }: DefinitionModule) => {
        const path = `/${relative(compilation.directory, file).split(sep).join("/")}`;
        const load = `async () => (await import(${JSON.stringify(path)}))[${JSON.stringify(symbol)}]`;

        return `    ${JSON.stringify(name)}: { load: ${load} },`;
    };
    const loaders = definitions.map(loader);
    const viewLoaders = views.map(loader);

    // import the object types of each fixture app, by package
    const ids = new Map([...compilation.packages].map(([id, name]) => [name, id]));
    const fixtureImports = [...compilation.fixtures].map(
        (name, index) =>
            `import { objects as fixture${String(index)} } from ${JSON.stringify(`${name}${OBJECTS_ENTRYPOINT.slice(1)}`)};`,
    );
    const fixtures = [...compilation.fixtures].map((name, index) => {
        const id = present(ids.get(name), `the package of fixture app '${name}'`);

        return `[${JSON.stringify(id)}, Object.values(fixture${String(index)})]`;
    });

    return [
        `import "${VIEW_PACKAGE}/baseline";`,
        `import ${JSON.stringify(STYLEX)};`,
        `import { BrowserEnvironment } from "${VIEW_PACKAGE}/browser";`,
        `import { appendFaces, destackFonts } from "${VIEW_PACKAGE}/document";`,
        `import { ScenarioPage } from "${VIEW_PACKAGE}/scenario/page";`,
        PackageModule.import(compilation.package.id),
        ...objects.imports,
        ...fixtureImports,
        ``,
        `appendFaces(document, destackFonts);`,
        `const library = {`,
        ...loaders,
        `};`,
        `const views = {`,
        ...viewLoaders,
        `};`,
        `const objects = [${objects.types.join(", ")}];`,
        `const fixtures = new Map([${fixtures.join(", ")}]);`,
        `await ScenarioPage.host(document.body, library, views, objects, fixtures, ${declared}, ${JSON.stringify(compilation.package.id)}, BrowserEnvironment.system);`,
        ``,
    ].join("\n");
}

/** Write the package's device module, serving every object type of the packages its views open. */
function deviceModule(views: readonly LocatedView[], compilation: ViewPackage): string {
    const { imports, types } = packageObjects(views, compilation);

    return [
        `import "${VIEW_PACKAGE}/baseline";`,
        `import { BrowserEnvironment, preloadDevice, serveDevice } from "${VIEW_PACKAGE}/device/browser";`,
        PackageModule.import(compilation.package.id),
        ...imports,
        ``,
        `const loaded = performance.timeOrigin + performance.now();`,
        ``,
        `export function serve(scope, request, loading) {`,
        `    return serveDevice([${types.join(", ")}], scope, request, ${PackageModule.binding}, loading, BrowserEnvironment.system);`,
        `}`,
        ``,
        `if (typeof self !== "undefined" && typeof document === "undefined" && "addEventListener" in self) {`,
        `    preloadDevice(BrowserEnvironment.system);`,
        `    self.addEventListener("message", (event) => void serve(self, event.data, { start: performance.timeOrigin, end: loaded }), { once: true });`,
        `}`,
        ``,
    ].join("\n");
}

/** Import every object type of the packages some views open, and the expressions reading each. */
function packageObjects(
    views: readonly LocatedView[],
    compilation: ViewPackage,
): { readonly imports: readonly string[]; readonly types: readonly string[] } {
    // take each package the views open types of once, its own from its generated module
    const packages = new Set(views.flatMap((view) => view.opens).map((object) => object.packageId));
    const modules = [...packages].map((packageId) =>
        packageId === compilation.package.id
            ? OBJECTS_MODULE
            : `${present(
                  compilation.packages.get(packageId),
                  `the package declaring object types '${packageId}'`,
              )}${OBJECTS_ENTRYPOINT.slice(1)}`,
    );

    return {
        imports: modules.map(
            (module, index) =>
                `import { objects as module${String(index)} } from ${JSON.stringify(module)};`,
        ),
        types: modules.map((_, index) => `...Object.values(module${String(index)})`),
    };
}

/** Write a client view's module. */
function viewModule(
    view: LocatedView,
    compilation: ViewPackage,
    declared: string,
    worker: string,
): string {
    return [
        `import { ViewModule } from "${VIEW_PACKAGE}/browser";`,
        `import { ${view.export} as defined } from ${JSON.stringify(view.file)};`,
        PackageModule.import(compilation.package.id),
        worker,
        `export const view = new ViewModule(defined, ${declared}, worker);`,
        ``,
    ].join("\n");
}

/** Write a view's entry: rendering its pages on the server, or mounting or hydrating it. */
function entryModule(
    view: LocatedView,
    isServer: boolean,
    compilation: ViewPackage,
    declared: string,
    worker: string,
): string {
    // import the view, its package and its stylesheets
    const imported = [
        `import { ${view.export} as view } from ${JSON.stringify(view.file)};`,
        PackageModule.import(compilation.package.id),
    ].join("\n");
    const stylesheets = [`import ${JSON.stringify(STYLEX)};`];

    // import the browser baseline first, so it runs before the other imports
    const baseline = `import "${VIEW_PACKAGE}/baseline";`;

    // render a static view's pages on the server, linking the page's assets each request names
    if (isServer) {
        return [
            `import { Environment, ViewServer } from "${VIEW_PACKAGE}/static";`,
            `import { BunEnvironment } from "${VIEW_PACKAGE}/static/bun";`,
            imported,
            ``,
            `const page = new ViewServer(view, ${declared}, Environment.system);`,
            ``,
            `if (import.meta.main) {`,
            `    await page.prerender(BunEnvironment.system);`,
            `}`,
            ``,
        ].join("\n");
    }
    // start a person's device worker, then load the view's modules in parallel
    else if (view.render.mode !== "static") {
        const module = JSON.stringify(ViewEntry.module(view.name));

        return [
            baseline,
            ...stylesheets,
            worker,
            ``,
            `const { user } = JSON.parse(document.getElementById("${CONTEXT_ELEMENT}").textContent);`,
            `const thread = user.type === "anonymous" ? undefined : new Worker(worker, { type: "module" });`,
            `const failure = thread && new Promise((resolve) => {`,
            `    thread.addEventListener("error", resolve, { once: true });`,
            `});`,
            `const device = import("${VIEW_PACKAGE}/browser/device").then(({ BrowserEnvironment, PageDevice }) => ({`,
            `    device: PageDevice.read(worker, BrowserEnvironment.system, thread, failure),`,
            `    environment: BrowserEnvironment.system,`,
            `}));`,
            `const [{ device: page, environment }, { mount }, { view }] = await Promise.all([`,
            `    device,`,
            `    import("${VIEW_PACKAGE}/browser"),`,
            `    import(${module}),`,
            `]);`,
            `await mount(view, page, environment);`,
            ``,
        ].join("\n");
    }
    // hydrate only the components of the package's islands directories, as Fresh does, linking the base styles itself
    else {
        const page = `{ name: ${JSON.stringify(view.name)}, package: ${PackageModule.binding}, keys: ${JSON.stringify(view.keys)} }`;

        return [
            baseline,
            `import "${VIEW_PACKAGE}/styles";`,
            ...stylesheets,
            `import { Display, IslandSchedule } from "${VIEW_PACKAGE}/static/schedule";`,
            PackageModule.import(compilation.package.id),
            ``,
            `const islands = import.meta.glob(${JSON.stringify(ISLAND_MODULES)}, { import: "default" });`,
            `const load = async () => {`,
            `    const { BrowserEnvironment, PageIslands } = await import("${VIEW_PACKAGE}/static/browser");`,
            ``,
            `    return await PageIslands.open(${page}, ${declared}, islands, BrowserEnvironment.system);`,
            `};`,
            `new IslandSchedule(load, Display.system).start(new AbortController().signal);`,
            ``,
        ].join("\n");
    }
}
