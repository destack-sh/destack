import type { ScenarioDescription } from "@destack/scenario";
import { graph, type PackageVersion } from "@destack/package";
import type { Registration } from "./module.ts";
import type { Definition, DefinitionSite } from "../outline/definition.ts";

/** A scenario a module exports, located and described, with what its module evaluates. */
export interface ScenarioDeclaration extends ScenarioOutline {
    /** The description its module evaluates, but its interaction. */
    readonly description: Omit<ScenarioDescription, "interaction">;
}

/** A scenario as its module's outline reads it, before evaluation gives the rest. */
export interface ScenarioOutline extends DefinitionSite {
    /** The declaration the scenario exercises. */
    readonly of: graph.Moniker;
    /** The interaction the steps and observations speak, absent when it continues its start's. */
    readonly interaction: graph.Moniker | undefined;
}

/** A scenario a module exports, located at its definition. */
export const ScenarioDeclaration = {
    /** Read a scenario's definition: its subject and its interaction. */
    async read(definition: Definition): Promise<ScenarioOutline> {
        const { site, fields } = definition;

        return {
            ...site,
            of: await fields.symbol("of"),
            interaction: fields.has("interaction") ? await fields.symbol("interaction") : undefined,
        };
    },
};

/** The scenarios of each module, as declarations covering what they exercise. */
export class ScenarioGraph {
    /** The scenarios of each module, by module path. */
    readonly #modules = new Map<string, Registration[]>();

    /** Describe each scenario at its constant, covering what it exercises. */
    constructor(
        source: PackageVersion,
        kinds: PackageVersion,
        scenarios: readonly ScenarioDeclaration[],
    ) {
        for (const scenario of scenarios) {
            // declare the scenario at its constant, with the interaction it declares itself
            const constant = graph.Moniker.of({
                packageId: source.id,
                module: scenario.source.file,
                name: scenario.symbol,
            });
            const declaration = graph.Declaration.at(constant, {
                kind: "scenario",
                kindPackageId: kinds.id,
                name: scenario.name,
                description: {
                    ...scenario.description,
                    ...(scenario.interaction === undefined
                        ? {}
                        : { interaction: scenario.interaction }),
                },
            });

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
