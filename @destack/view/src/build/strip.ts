import { RolldownMagicString } from "rolldown";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import type { Plugin } from "@destack/package/build";
import { ViewError } from "../error/error.ts";
import { VIEW_PACKAGE } from "./plugin.ts";

/** The runtimes whose view declarations drop runtime-foreign modules during compilation. */
export type StripRuntime = "browser" | "workerd";

/** The properties of a static view's render that only its server reads. */
const PAGES_PROPERTIES = new Set(["origin", "pages"]);

/** The lazy component properties of a view definition that only rendering runtimes load. */
const VIEW_COMPONENT_PROPERTIES = new Set(["component", "inspector"]);

/** The lazy component properties of a type's routes definition. */
const ROUTES_COMPONENT_PROPERTIES = new Set(["list", "object"]);

/** The refusal replacing a stripped view component thunk on runtimes that render no views. */
const UNAVAILABLE_COMPONENT = `() => Promise.reject(new Error("view components cannot load on workerd"))`;

/** A static import or re-export targeting a JSX/TSX view module. */
const VIEW_MODULE = /\.[jt]sx$/u;

/** One source span replacement produced by view stripping. */
interface Edit {
    /** Start offset in the source text. */
    readonly start: number;
    /** End offset in the source text. */
    readonly end: number;
    /** Replacement text, empty to delete the span. */
    readonly replacement: string;
}

/** Strip runtime-foreign modules from view and route declarations for a target runtime. */
export function stripPlugin(runtime: StripRuntime): Plugin {
    const code =
        runtime === "browser"
            ? /defineView/u
            : /define(?:View|Route|Routes|PhaseRoute)|\.[jt]sx["']/u;

    return {
        name: `${VIEW_PACKAGE}/strip`,
        transform: {
            filter: { id: /\.[cm]?[jt]sx?(?:\?|$)/u, code },
            handler(source, id, options) {
                // leave browser SSR modules, which render static pages
                const [path = id] = id.split("?");

                return runtime === "browser" && options?.ssr === true
                    ? undefined
                    : stripView(source, path, runtime);
            },
        },
    };
}

/** Strip runtime-foreign view properties and component thunks from a module, if any. */
export function stripView(
    code: string,
    path: string,
    runtime: StripRuntime,
): { readonly code: string; readonly map: string } | undefined {
    // parse the module
    const parsed = parseSync(path, code);
    if (parsed.errors.length) {
        throw ViewError.of("SOURCE_INVALID", `view source '${path}' is invalid: does not parse`);
    }

    // collect the edits for this runtime
    const edits = collectEdits(parsed.program, code, path, runtime);
    if (edits.length === 0) {
        return undefined;
    }

    // apply each edit without disturbing surrounding spans
    const source = new RolldownMagicString(code);
    for (const edit of edits) {
        source.overwrite(edit.start, edit.end, edit.replacement);
    }

    return {
        code: source.toString(),
        map: source.generateMap({ source: path, hires: true }).toString(),
    };
}

/** List the source edits stripping runtime-foreign view modules in a parsed program. */
function collectEdits(
    program: ESTree.Program,
    code: string,
    path: string,
    runtime: StripRuntime,
): Edit[] {
    // collect removals and component replacements in one AST pass
    const edits: Edit[] = [];
    const isWorkerd = runtime === "workerd";

    // refuse static runtime imports of JSX/TSX view modules on workerd
    const refuseViewImport = (specifier: string | undefined, kind: string | undefined): void => {
        if (
            isWorkerd &&
            kind !== "type" &&
            specifier !== undefined &&
            VIEW_MODULE.test(specifier)
        ) {
            throw ViewError.of(
                "SOURCE_INVALID",
                `module '${path}' is invalid: static import '${specifier}' pulls a view module into workerd; load components lazily with () => import(...)`,
            );
        }
    };

    // delete a property along with any trailing comma
    const remove = (property: ESTree.Node): void => {
        const end = code[property.end] === "," ? property.end + 1 : property.end;
        edits.push({ start: property.start, end, replacement: "" });
    };

    // replace a named component thunk property, expanding shorthand when needed
    const replaceProperty = (object: ESTree.ObjectExpression, name: string): void => {
        const property = findProperty(object, name);
        if (property === undefined) {
            return;
        }
        edits.push(
            property.shorthand
                ? {
                      start: property.start,
                      end: property.end,
                      replacement: `${name}: ${UNAVAILABLE_COMPONENT}`,
                  }
                : {
                      start: property.value.start,
                      end: property.value.end,
                      replacement: UNAVAILABLE_COMPONENT,
                  },
        );
    };

    // walk imports and view/route declaration calls in the module
    new Visitor({
        ImportDeclaration(node) {
            const isTypeOnly =
                node.importKind === "type" ||
                (node.specifiers.length > 0 &&
                    node.specifiers.every(
                        (specifier) =>
                            specifier.type === "ImportSpecifier" && specifier.importKind === "type",
                    ));
            refuseViewImport(node.source.value, isTypeOnly ? "type" : node.importKind);
        },
        ExportNamedDeclaration(node) {
            const isTypeOnly =
                node.exportKind === "type" ||
                (node.specifiers.length > 0 &&
                    node.specifiers.every((specifier) => specifier.exportKind === "type"));
            refuseViewImport(node.source?.value, isTypeOnly ? "type" : node.exportKind);
        },
        ExportAllDeclaration(node) {
            refuseViewImport(node.source.value, node.exportKind);
        },
        CallExpression(node) {
            if (node.callee.type !== "Identifier") {
                return;
            }
            const { name } = node.callee;

            // strip static server properties on browser and workerd, plus components on workerd
            if (name === "defineView") {
                const [definition] = node.arguments;
                if (definition?.type !== "ObjectExpression") {
                    return;
                }
                const render = findProperty(definition, "render")?.value;
                if (render?.type === "ObjectExpression" && isStatic(render)) {
                    for (const property of render.properties) {
                        const key = property.type === "Property" ? keyOf(property) : undefined;
                        if (key !== undefined && PAGES_PROPERTIES.has(key)) {
                            remove(property);
                        }
                    }
                    if (isWorkerd) {
                        replaceProperty(render, "document");
                    }
                }
                if (!isWorkerd) {
                    return;
                }
                for (const key of VIEW_COMPONENT_PROPERTIES) {
                    replaceProperty(definition, key);
                }
                const panels = findProperty(definition, "panels")?.value;
                if (panels?.type === "ArrayExpression") {
                    for (const panel of panels.elements) {
                        if (panel?.type === "ObjectExpression") {
                            replaceProperty(panel, "component");
                        }
                    }
                }
            }
            // strip a single route's component on workerd
            else if (isWorkerd && name === "defineRoute") {
                const [, definition] = node.arguments;
                if (definition?.type === "ObjectExpression") {
                    replaceProperty(definition, "component");
                }
            }
            // strip a type's list and object route components on workerd
            else if (isWorkerd && name === "defineRoutes") {
                const [, definition] = node.arguments;
                if (definition?.type === "ObjectExpression") {
                    for (const key of ROUTES_COMPONENT_PROPERTIES) {
                        replaceProperty(definition, key);
                    }
                }
            }
            // strip a phase route's component argument on workerd
            else if (isWorkerd && name === "definePhaseRoute") {
                const [component] = node.arguments;
                if (component !== undefined && component.type !== "SpreadElement") {
                    edits.push({
                        start: component.start,
                        end: component.end,
                        replacement: UNAVAILABLE_COMPONENT,
                    });
                }
            }
        },
    }).visit(program);

    return edits;
}

/** Find an object literal's property by name, absent when it has none. */
function findProperty(
    object: ESTree.ObjectExpression,
    name: string,
): ESTree.ObjectProperty | undefined {
    return object.properties.find(
        (property): property is ESTree.ObjectProperty =>
            property.type === "Property" && keyOf(property) === name,
    );
}

/** Report whether a render object literal states the static mode. */
function isStatic(render: ESTree.ObjectExpression): boolean {
    const mode = findProperty(render, "mode")?.value;

    return mode?.type === "Literal" && mode.value === "static";
}

/** Read a property's name, absent for a computed one. */
function keyOf(property: ESTree.ObjectProperty): string | undefined {
    const { key } = property;
    // name a plain key by itself
    if (!property.computed && key.type === "Identifier") {
        return key.name;
    }
    // name a quoted key by its text
    else if (!property.computed && key.type === "Literal") {
        return String(key.value);
    }
    // name no computed key
    else {
        return undefined;
    }
}
