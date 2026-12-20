import { Workspace } from "@destack/build";
import type { CommandBody } from "../command/command.ts";
import { INSTALL_MILLISECONDS } from "../command/context.ts";

/** Add packages to the package in the working directory, from npm or the universe by scope. */
export const addCommand: CommandBody = {
    rest: { name: "packages", usage: "package[@version]" },
    async run({ rest }, context) {
        // read the engine's packages, which no package depends on
        const { environment } = context;
        const project = await context.project(".");
        const engine = await context.engine();

        // add them through Bun, routing the scopes the universe serves
        await Workspace.add(project.directory, rest, environment, {
            registry: await context.npm(),
            engine: new Set(engine.packages.keys()),
            signal: environment.clock.timeout(INSTALL_MILLISECONDS),
        });
    },
};

/** Remove packages from the package in the working directory. */
export const removeCommand: CommandBody = {
    rest: { name: "packages", usage: "package" },
    async run({ rest }, context) {
        const { environment } = context;
        const project = await context.project(".");

        await Workspace.remove(project.directory, rest, environment, {
            registry: await context.npm(),
            signal: environment.clock.timeout(INSTALL_MILLISECONDS),
        });
    },
};

/** Upgrade the package's dependencies in the working directory within their ranges. */
export const upgradeCommand: CommandBody = {
    rest: { name: "packages", usage: "package" },
    async run({ rest }, context) {
        const { environment } = context;
        const project = await context.project(".");

        await Workspace.update(project.directory, rest, environment, {
            registry: await context.npm(),
            signal: environment.clock.timeout(INSTALL_MILLISECONDS),
        });
    },
};
