import { isEntrypoint, packageOf } from "./package.ts";
import type { ESTree, Rule } from "@oxlint/plugins";
import { isTestFile, isTestKitFile } from "./word.ts";

/** Reject reading a package's own manifests from its source. */
export const noManifestImport: Rule = {
    meta: {
        type: "problem",
        schema: [],
        docs: { description: "read package identity from import.meta.destack or a package handle" },
        messages: {
            manifest:
                "read package identity from import.meta.destack or a package handle instead of {{file}}",
        },
    },
    create(context) {
        // apply only to Destack packages
        const own = packageOf(context.filename, context.settings);
        if (own === undefined) {
            return {};
        }

        // apply only to source modules, apart from tests, test kits building fixtures of manifests,
        //  and entrypoints, which run before the preload gives import.meta.destack
        if (
            !/[\\/]src[\\/]/u.test(context.filename) ||
            isTestFile(context.filename) ||
            isTestKitFile(context.filename) ||
            isEntrypoint(context.filename, context.settings)
        ) {
            return {};
        }

        // report an import of the package's own manifest
        const check = (node: ESTree.Node, specifier: string) => {
            const file = specifier.split("/").at(-1);
            if (
                (file === "destack.json" || file === "package.json") &&
                isOwn(specifier, own.name)
            ) {
                context.report({ node, messageId: "manifest", data: { file } });
            }
        };

        return {
            ImportDeclaration(node) {
                check(node, node.source.value);
            },
            ImportExpression(node) {
                // read a literal specifier imported at run time
                if (node.source.type === "Literal" && typeof node.source.value === "string") {
                    check(node, node.source.value);
                }
            },
        };
    },
};

/** Report whether a specifier names a file of the importing package. */
function isOwn(specifier: string, name: string): boolean {
    return specifier.startsWith(".") || specifier.startsWith(`${name}/`);
}
