import { join } from "node:path";
import type { Environment } from "@destack/environment";
import type { graph, PackageVersion } from "@destack/package";
import {
    type BuildContent,
    BuildListCache,
    BuildReader,
    MANIFEST_PATH,
    type PackageOutput,
} from "@destack/package/manifest";
import { ObjectDescription, PackageDescription } from "@destack/object";

/** Classify a build's space role, protocols and static resource states from its declarations. */
export async function describeContent(
    source: PackageVersion,
    declarations: readonly graph.Declaration[],
    outputs: Readonly<Record<string, PackageOutput>>,
    tree: Readonly<Record<string, string>>,
    environment: Environment<"files">,
): Promise<Partial<Pick<BuildContent, "space" | "protocols">> & Pick<BuildContent, "states">> {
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
        states,
    };
}
