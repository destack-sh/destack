import { ScenarioDescription } from "@destack/package/declare";
import { graph, type PackageVersion } from "@destack/package";
import type { Registration } from "./module.ts";
import { present } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import type { Definition, DefinitionSite } from "../outline/definition.ts";

/** A scenario a module exports, located and described, with what its module evaluates. */
export interface ScenarioDeclaration extends ScenarioOutline {
    /** The description its module evaluates, but its interaction and start. */
    readonly description: Omit<ScenarioDescription, "interaction" | "from">;
}

/** A scenario as its module's outline reads it, before evaluation gives the rest. */
export interface ScenarioOutline extends DefinitionSite {
    /** The declaration the scenario exercises. */
    readonly of: graph.Moniker;
    /** The interaction the steps and observations speak, absent when it continues its start's. */
    readonly interaction: graph.Moniker | undefined;
    /** The constant of the scenario it continues, absent for none. */
    readonly from: graph.Moniker | undefined;
}

/** A scenario a module exports, located at its definition. */
export const ScenarioDeclaration = {
    /** Read a scenario's definition: its subject, its interaction and the scenario it continues. */
    async read(definition: Definition): Promise<ScenarioOutline> {
        const { site, fields } = definition;

        return {
            ...site,
            of: await fields.symbol("of"),
            interaction: fields.has("interaction") ? await fields.symbol("interaction") : undefined,
            from: fields.has("from") ? await fields.symbol("from") : undefined,
        };
    },
};

/** The scenarios of each module, as declarations covering what they exercise. */
export class ScenarioGraph {
    /** The scenarios of each module, by module path. */
    readonly #modules = new Map<string, Registration[]>();

    /** Describe each scenario at its constant, linking the scenario it continues. */
    constructor(
        source: PackageVersion,
        kinds: PackageVersion,
        scenarios: readonly ScenarioDeclaration[],
    ) {
        // declare each scenario at its constant, with the interaction it declares itself
        const constantOf = (scenario: ScenarioDeclaration) =>
            graph.Moniker.of({
                packageId: source.id,
                module: scenario.source.file,
                name: scenario.symbol,
            });
        const declarations = new Map(
            scenarios.map((scenario) => [
                constantOf(scenario),
                graph.Declaration.at(constantOf(scenario), {
                    kind: "scenario",
                    kindPackageId: kinds.id,
                    name: scenario.name,
                    description: {
                        ...scenario.description,
                        ...(scenario.interaction === undefined
                            ? {}
                            : { interaction: scenario.interaction }),
                    },
                }),
            ]),
        );

        for (const scenario of scenarios) {
            // require the scenario it continues to be one of the package's
            const location = `${scenario.source.file}#${scenario.symbol}`;
            const started =
                scenario.from === undefined ? undefined : declarations.get(scenario.from);
            if (scenario.from !== undefined && started === undefined) {
                throw BuildError.of(
                    "INSPECTION_INVALID",
                    `scenario '${location}' is invalid: continues '${scenario.from}', which is not a scenario of the package`,
                );
            }

            // describe it, continuing its start's declaration
            const declared = present(
                declarations.get(constantOf(scenario)),
                `the declaration of '${location}'`,
            );
            const declaration = {
                ...declared,
                description: ScenarioDescription.parse({
                    ...declared.description,
                    ...(started === undefined ? {} : { from: started.moniker }),
                }),
            };

            // cover what it exercises
            const edges = [{ from: declaration.moniker, to: scenario.of, kind: "covers" as const }];
            this.#modules.set(scenario.source.file, [
                ...(this.#modules.get(scenario.source.file) ?? []),
                { declaration, edges, source: scenario.source },
            ]);
        }
    }

    /** List a module's scenarios in source order. */
    describe(path: string): readonly Registration[] {
        return this.#modules.get(path) ?? [];
    }
}
