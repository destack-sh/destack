import { RolldownMagicString } from "rolldown";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import type { Plugin } from "@destack/package/build";
import { ViewError } from "../error/error.ts";
import { VIEW_PACKAGE } from "./plugin.ts";

/** The properties of a static view's render that only its server reads. */
const PAGES_PROPERTIES = new Set(["origin", "pages"]);

/** One source span replacement produced by view stripping. */
interface Edit {
    /** Start offset in the source text. */
    readonly start: number;
    /** End offset in the source text. */
    readonly end: number;
    /** Replacement text, empty to delete the span. */
    readonly replacement: string;
}

/** Strip server-only properties from static view declarations in browser builds. */
export function stripPlugin(): Plugin {
    return {
        name: `${VIEW_PACKAGE}/strip`,
        transform: {
            filter: { id: /\.[cm]?[jt]sx?(?:\?|$)/u, code: /defineView/u },
            handler(source, id, options) {
                // leave browser SSR modules, which render static pages
                const [path = id] = id.split("?");

                return options?.ssr === true ? undefined : stripView(source, path);
            },
        },
    };
}

/** Strip server-only static view properties from a browser module, if any. */
export function stripView(
    code: string,
    path: string,
): { readonly code: string; readonly map: string } | undefined {
    // parse the module
    const parsed = parseSync(path, code);
    if (parsed.errors.length) {
        throw ViewError.of("SOURCE_INVALID", `view source '${path}' is invalid: does not parse`);
    }

    // collect the edits for static views
    const edits = collectEdits(parsed.program, code);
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

/** List the source edits stripping server-only static view properties in a parsed program. */
function collectEdits(program: ESTree.Program, code: string): Edit[] {
    // collect removals in one AST pass
    const edits: Edit[] = [];

    // delete a property along with any trailing comma
    const remove = (property: ESTree.Node): void => {
        const end = code[property.end] === "," ? property.end + 1 : property.end;
        edits.push({ start: property.start, end, replacement: "" });
    };

    // walk view declaration calls in the module
    new Visitor({
        CallExpression(node) {
            if (node.callee.type !== "Identifier" || node.callee.name !== "defineView") {
                return;
            }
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
