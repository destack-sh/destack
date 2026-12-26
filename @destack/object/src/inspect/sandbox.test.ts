import { Sandbox } from "@destack/package";
import { expect, test } from "@destack/test";
import { compareSandbox } from "./sandbox.ts";

/** Compare two sandboxes, as targets with their details. */
function compare(before: Sandbox, after: Sandbox) {
    // expect every step to wait for an approval
    const { steps } = compareSandbox(before, after);
    const kinds = new Set(steps.map(({ action, risk }) => `${action} ${risk}`));
    expect([...kinds]).toEqual(steps.length === 0 ? [] : ["grant privileged"]);

    return steps.map(({ target, detail }) => [target, detail]);
}

/** A sandbox with each kind of ability. */
const ALLOWED = Sandbox.parse({
    network: { connect: ["api.example.org", "*.example.com", "db.example.org:5432"] },
    env: { names: ["HOME"] },
    run: { commands: ["git"] },
    files: { access: "read" },
    camera: {},
});

test.each<[string, Sandbox, [string, string][]]>([
    [
        "a host",
        { network: { connect: ["cdn.example.org"] } },
        [["sandbox/network/cdn.example.org", "request connections to cdn.example.org"]],
    ],
    [
        "every host",
        { network: { connect: ["*"] } },
        [["sandbox/network/*", "request connections to every host"]],
    ],
    [
        "the parent of a wildcard",
        { network: { connect: ["example.com", "*.com"] } },
        [
            ["sandbox/network/example.com", "request connections to example.com"],
            ["sandbox/network/*.com", "request connections to *.com"],
        ],
    ],
    [
        "every port of a host",
        { network: { connect: ["db.example.org"] } },
        [["sandbox/network/db.example.org", "request connections to db.example.org"]],
    ],
    [
        "a variable",
        { env: { names: ["TOKEN"] } },
        [["sandbox/env/TOKEN", "request environment variable TOKEN"]],
    ],
    ["a command", { run: { commands: ["ssh"] } }, [["sandbox/run/ssh", "request command ssh"]]],
    [
        "writing",
        { files: { access: "write" } },
        [["sandbox/files/write", "request write on directories"]],
    ],
    ["a full process", { process: {} }, [["sandbox/process", "request process"]]],
    ["a microphone", { microphone: {} }, [["sandbox/microphone", "request microphone"]]],
])("plan a sandbox widened by %s", (_name, added, steps) => {
    expect(compare(ALLOWED, Sandbox.merge(ALLOWED, added))).toEqual(steps);
});

test("plan the first sandbox", () => {
    expect(compare({}, { files: { access: "read" }, server: {} })).toEqual([
        ["sandbox/server", "request server"],
        ["sandbox/files/read", "request read on directories"],
    ]);
});

test.each<[string, Sandbox]>([
    ["equal", ALLOWED],
    ["absent", {}],
    [
        "narrower",
        {
            network: { connect: ["api.example.org:443", "a.example.com", "*.b.example.com"] },
            files: { access: "read" },
        },
    ],
])("plan nothing for a sandbox that is %s", (_name, after) => {
    expect(compare(ALLOWED, after)).toEqual([]);
});

test("plan nothing for a narrower file access and network", () => {
    // read after writing, and list hosts after every host
    const wide: Sandbox = { files: { access: "write" }, network: { connect: ["*"] } };
    const narrow: Sandbox = {
        files: { access: "read" },
        network: { connect: ["api.example.org", "*.example.com:443"] },
    };

    expect(compare(wide, narrow)).toEqual([]);
});
