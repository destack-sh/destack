import { join } from "node:path";
import { type DeclarationDescription, PackageError } from "@destack/package";
import type {
    BuildContext,
    BuildDescription,
    BuildExtension,
    Compilation,
    Plugin,
} from "@destack/package/build";
import { BuildListCache, BuildReader, MANIFEST_PATH } from "@destack/package/manifest";
import { OBJECT_KIND, ObjectDescription } from "../object/description.ts";
import { HANDLER_KIND, HandlerDescription, PackageDescription } from "../declare/description.ts";

/** The entrypoint exporting a package's object types, which its device worker imports. */
export const OBJECTS_ENTRYPOINT = "./objects";

/** The generated module behind the objects entrypoint, which the package's own modules import. */
export const OBJECTS_MODULE = "virtual:@destack/object/objects";

/** The import of an object type's handler, with or without its extension. */
const HANDLER_IMPORT = /\.handler(?:\.ts)?$/u;

/** A module of a package's server code, which a scenario page runs a whole space with. */
const SERVER_MODULE = /[\\/]src[\\/]server(?:\.ts$|[\\/])/u;

/** Export each package's object types from one generated entrypoint of its browser output. */
export const objectExtension: BuildExtension = {
    entrypoints: { [OBJECTS_ENTRYPOINT]: ["browser"] },
    compile(compilation) {
        // compile nothing outside a browser output
        if (compilation.runtime !== "browser") {
            return [];
        }

        // refuse handlers in pages, in a package without object types too
        const declared = compilation.declarations.filter(
            (declaration) =>
                declaration.symbol.package.id === compilation.package.id &&
                OBJECT_KIND.is(declaration.kind, declaration.package.id),
        );
        if (declared.length === 0) {
            return [handlerPlugin()];
        }

        // emit the entrypoint exporting each type under its declaration name
        compilation.entry(OBJECTS_ENTRYPOINT, OBJECTS_MODULE);

        return [handlerPlugin(), objectsPlugin(declared, compilation)];
    },
    describeBuild(context) {
        return describeObjectBuild(context);
    },
};

/** Classify a build's space role, protocols and static resource states from its declarations. */
async function describeObjectBuild(context: BuildContext): Promise<BuildDescription> {
    // leave packages with no declarations untouched
    const { package: source, declarations, outputs, tree, environment } = context;
    if (declarations.length === 0) {
        return {};
    }

    // describe the tables of any declared object types with its dependencies' types
    const own = ObjectDescription.installed(declarations);
    let tables;
    if (own.length > 0) {
        const { files } = environment;
        const directories = Object.entries(tree).filter(([name]) => name !== source.name);
        const depended = await Promise.all(
            directories.map(async ([, directory]) => {
                // pass a directory without a build, such as an npm package's
                if (!(await files.exists(join(directory, MANIFEST_PATH)))) {
                    return [];
                }

                // read the build's declarations at its release's version
                const reader = await BuildReader.openDirectory(
                    directory,
                    files,
                    environment.crypto,
                    new BuildListCache(),
                );

                return ObjectDescription.installed([
                    ...(await reader.declarations()),
                    ...(await reader.members()),
                ]);
            }),
        );
        tables = ObjectDescription.tables([...depended.flat(), ...own], [source.id]).tables;
    }

    // classify the build's space role, protocols and static resource states
    const space = ObjectDescription.space(declarations, outputs);
    const protocols = PackageDescription.find(declarations)?.protocols ?? [];
    const states = ObjectDescription.states(declarations, tables);

    return {
        ...(space === undefined ? {} : { space }),
        ...(protocols.length === 0 ? {} : { protocols }),
        ...(Object.keys(states).length === 0 ? {} : { states }),
    };
}

/** Resolve and write the generated module exporting each object type under its declaration name. */
function objectsPlugin(
    declared: readonly DeclarationDescription[],
    compilation: Pick<Compilation, "locate" | "declarations" | "package">,
): Plugin {
    // find the package's handlers
    const handlers = compilation.declarations.filter((declaration) =>
        HANDLER_KIND.is(declaration.kind, declaration.package.id),
    );

    // name each declaring export once
    const values = new Map<string, string>();
    const imports: string[] = [];
    const types = declared.map((declaration) => {
        // locate the declaring export, importing it the first time
        const handler = handlers.find(({ description }) => {
            const { type } = HandlerDescription.parse(description);

            return (
                type.type === declaration.name && type.packageId === declaration.symbol.package.id
            );
        });
        const located = compilation.locate(handler ?? declaration);
        const key = `${located.file} ${located.export}`;
        const value = values.get(key) ?? `value${String(values.size)}`;
        if (!values.has(key)) {
            values.set(key, value);
            imports.push(
                `import { ${located.export} as ${value} } from ${JSON.stringify(located.file)};`,
            );
        }

        // read the type of its handler, else as the export, or as the member of it holding the type
        const member =
            handler !== undefined
                ? ".object"
                : declaration.member === undefined
                  ? ""
                  : `.${declaration.member}`;

        return `    ${JSON.stringify(declaration.name)}: ${value}${member},`;
    });

    // write the module once
    const id = `\0${OBJECTS_MODULE}`;
    const source = [...imports, ``, `export const objects = {`, ...types, `};`, ``].join("\n");

    return {
        name: "@destack/object/objects",
        resolveId: (requested) => (requested === OBJECTS_MODULE ? id : null),
        load: (loaded) => (loaded === id ? source : null),
    };
}

/** Refuse a browser module importing a handler, which the objects entrypoint alone does. */
function handlerPlugin(): Plugin {
    return {
        name: "@destack/object/handler",
        resolveId: {
            order: "pre",
            handler: (requested, importer) => {
                // pass an entry, server code, and the generated module of the package's types
                const isImported =
                    importer !== undefined &&
                    importer !== `\0${OBJECTS_MODULE}` &&
                    !SERVER_MODULE.test(importer);
                if (isImported && HANDLER_IMPORT.test(requested)) {
                    throw PackageError.of(
                        "DEFINITION_INVALID",
                        `import of '${requested}' in '${importer}' is invalid: only devices and servers run handlers`,
                    );
                }

                return null;
            },
        },
    };
}
