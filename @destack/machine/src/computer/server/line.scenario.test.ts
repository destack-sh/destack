import { expect, test } from "@destack/test";
import { TestComputer } from "../test/computer.ts";
import { COMMAND_PATH } from "./line.ts";

test("refuse a command line without the owner's credential", async () => {
    // send a command line to the machine with no credential
    const { home } = await TestComputer.home();
    const call = { words: ["whoami"], directory: home.directory, variables: {} };
    const answer = await home.computer.fetch(
        new Request(`http://127.0.0.1${COMMAND_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(call),
        }),
    );

    // refuse it before it runs
    expect([answer.status, await answer.json()]).toEqual([
        401,
        {
            code: "UNAUTHORIZED",
            defined: true,
            domain: "@destack/machine",
            message: "authentication required: only the owner on this computer runs a command line",
            reason: "COMMAND_UNAUTHENTICATED",
            status: 401,
        },
    ]);
});
