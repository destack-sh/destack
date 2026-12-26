import { WILDCARD } from "@destack/access";
import { Sandbox, SandboxName } from "@destack/package";
import { Address, type Plan, type Risk, type Step } from "@destack/resource";

/** The address of the sandbox abilities a build asks for in its release plans. */
const SANDBOX_TARGET = "sandbox";

/** The risk of each ability that a package gets without approval, as it reads nothing. */
const RISKS: { readonly [Name in SandboxName]?: Risk } = {
    fullscreen: "safe",
    "screen-wake-lock": "safe",
};

/** Plan a grant for each new ability, host, variable and command a sandbox adds. */
export function compareSandbox(before: Sandbox, after: Sandbox): Plan {
    const steps = SandboxName.options.flatMap((name): Step[] => {
        // ask for approval except for a safe ability
        const risk = RISKS[name] ?? "privileged";
        const ask = (detail: string, ...path: string[]): Step => ({
            action: "grant",
            target: Address.join(SANDBOX_TARGET, name, ...path),
            risk,
            detail: `request ${detail}`,
        });

        // ask for each host that the hosts before do not cover
        if (name === "network") {
            return (after.network?.connect ?? [])
                .filter((host) => !isConnected(before, host))
                .map((host) =>
                    ask(`connections to ${host === WILDCARD ? "every host" : host}`, host),
                );
        }
        // ask for each new variable
        else if (name === "env") {
            return (after.env?.names ?? [])
                .filter((variable) => before.env?.names.includes(variable) !== true)
                .map((variable) => ask(`environment variable ${variable}`, variable));
        }
        // ask for each new command
        else if (name === "run") {
            return (after.run?.commands ?? [])
                .filter((command) => before.run?.commands.includes(command) !== true)
                .map((command) => ask(`command ${command}`, command));
        }
        // ask for directories, and for writing them after reading
        else if (name === "files") {
            const access = after.files?.access;
            const isAllowed = before.files?.access === "write" || before.files?.access === access;

            return access === undefined || isAllowed
                ? []
                : [ask(`${access} on directories`, access)];
        }
        // ask for each other new ability
        else {
            return after[name] === undefined || before[name] !== undefined ? [] : [ask(name)];
        }
    });

    return { steps };
}

/** Report whether a sandbox connects to every address of a host pattern. */
function isConnected(sandbox: Sandbox, pattern: string): boolean {
    // match a pattern for every port only with others for every port, as NaN is no port
    const [hostname = "", port] = pattern.split(":");

    return Sandbox.match(sandbox, { hostname, port: Number(port) }) !== undefined;
}
