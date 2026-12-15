import { Failure } from "@destack/error";
import { testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { Profile } from "./profile.ts";

/** Read a process's profile from its variables, or the message of its refusal. */
function current(variables: Readonly<Record<string, string>>): string {
    const simulation = testSimulation({
        seed: 1,
        start: 0,
        process: {
            arguments: [],
            variables,
            workingDirectory: "/",
            id: 1,
            userId: 1000,
            executable: "/usr/local/bin/destack",
            script: "/usr/local/lib/destack/program/destack.js",
            runtime: { revision: "0".repeat(40), isStandalone: false },
        },
    });
    try {
        return Profile.current(simulation.environment("process")).name;
    } catch (error) {
        return Failure.of(error).message;
    }
}

test("read the profile a built executable sets, refusing a missing or unknown one", () => {
    expect([
        current({ DESTACK_PROFILE: "local" }),
        current({}),
        current({ DESTACK_PROFILE: "beta" }),
    ]).toEqual([
        "local",
        "profile is invalid: DESTACK_PROFILE is unset, as only a built executable sets it to 'release' or 'local'",
        "profile 'beta' is invalid: unknown",
    ]);
});
