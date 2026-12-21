import type { Explanation, ExplanationNode, ExplanationStep } from "@destack/access";
import { schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { ExplanationTree } from "./explanation.ts";
import { Terminal } from "./terminal.ts";

/** The package declaring the space and its permissions. */
const PACKAGE = schema.identifier("package").parse("package-01996ab0-0000-7000-8000-000000000001");

/** The space the checks explain. */
const DESK = ObjectReference.parse({
    packageId: PACKAGE,
    type: "space",
    scope: "universe",
    id: "desk",
});

/** The person asking. */
const ADA = Subject.parse({ packageId: PACKAGE, type: "user", scope: "universe", id: "ada" });

/** Step from a permission toward a tuple on the space. */
function step(kind: ExplanationStep["kind"], name: string): ExplanationStep {
    return { kind, name, object: DESK };
}

/** Draw an explanation of a permission on the space, without colour. */
function draw(permission: string, isAllowed: boolean, nodes: ExplanationNode[]): string {
    const running = TestCli.process({ NO_COLOR: "1" }, testHost(), {});
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const explanation: Explanation = {
        permission: { packageId: PACKAGE, type: "space", name: permission },
        object: DESK,
        isAllowed,
        tree: { kind: "some", isAllowed, nodes },
        paths: [],
        roles: [],
    };

    return new ExplanationTree(terminal, explanation, new Map()).draw("you", "space desk");
}

test("name the permission each role line checks", () => {
    // the editor role refuses manage inside write, and gives write itself
    const lines = draw("write", true, [
        {
            kind: "tuple",
            isAllowed: false,
            steps: [
                step("permission", "write"),
                step("permission", "manage"),
                step("role", "editor"),
            ],
            subject: ADA,
            failure: "role",
        },
        {
            kind: "tuple",
            isAllowed: true,
            steps: [step("permission", "write"), step("role", "editor")],
            subject: ADA,
        },
    ]);

    // each line names the permission it checks beyond the one asked
    expect(lines.split("\n")).toEqual([
        "yes  you can write space desk",
        "     ├─ ✗ manage → editor role  the role does not grant it",
        "     └─ ✓ editor role",
    ]);
});
