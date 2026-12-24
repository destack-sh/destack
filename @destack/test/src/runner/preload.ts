import { basename } from "node:path";
import { BunEnvironment } from "@destack/environment/bun";
import { registerAfterTransform } from "@destack/package/bun";
import { traceWaits } from "./bun.ts";

/** The modules whose exported scenarios a run plays as tests. */
const SCENARIO_MODULE = /\.scenario\.tsx?$/u;

// record where waits begin in a run of `bun test`, which alone takes hooks and sets the mode
if (BunEnvironment.system.process.variables["NODE_ENV"] === "test") {
    traceWaits();
}

/** The JSON-encoded list of driver module paths configured for scenario modules. */
const rawDrivers = BunEnvironment.system.process.variables["DESTACK_TEST_SCENARIO_DRIVERS"];
if (rawDrivers !== undefined && rawDrivers !== "") {
    const parsed: unknown = JSON.parse(rawDrivers);
    if (Array.isArray(parsed)) {
        const drivers = parsed.filter((each): each is string => typeof each === "string");
        if (drivers.length > 0) {
            registerAfterTransform(async (code, path) => {
                if (!SCENARIO_MODULE.test(path)) {
                    return undefined;
                }
                const self = JSON.stringify(`./${basename(path)}`);
                const imported = drivers.map(
                    (module, index) =>
                        `import * as __DestackDrivers${index} from ${JSON.stringify(module)};`,
                );
                const types = drivers
                    .map((_, index) => `...__destackDriversOf(__DestackDrivers${index})`)
                    .join(", ");
                const played = [
                    `import { driversOf as __destackDriversOf, testModule as __destackTestModule } from "@destack/test/scenario";`,
                    `import * as __destackScenarios from ${self};`,
                    ...imported,
                    `__destackTestModule(__destackScenarios, [${types}], ${JSON.stringify(path)});`,
                ];

                return {
                    contents: `${code}\n${played.join("\n")}\n`,
                };
            });
        }
    }
}
