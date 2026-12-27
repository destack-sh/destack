import type { ExplainedGrant, Explanation } from "@destack/access";
import { schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { testHost } from "@destack/test/host";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { ExplanationList } from "./explanation.ts";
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

/** The home space of the desk. */
const HALL = { ...DESK, id: "hall" };

/** Draw an explanation of writing to the space, without colour. */
function draw(
    isAllowed: boolean,
    grants: readonly Omit<ExplainedGrant, "subject">[],
    isVerbose = false,
): string[] {
    const running = TestCli.process({ NO_COLOR: "1" }, testHost(), {});
    const terminal = new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    const explanation: Explanation = {
        permission: { packageId: PACKAGE, type: "space", name: "write" },
        object: DESK,
        isAllowed,
        grants: grants.map((grant) => ({ ...grant, subject: ADA })),
        relations: ["owner"],
        roles: ["Editor"],
    };
    const labels = new Map([[ExplanationList.key(HALL), "space hall"]]);

    return new ExplanationList(terminal, explanation, labels)
        .draw(undefined, "write", "Desk", isVerbose)
        .split("\n");
}

test("say what decides a permission", () => {
    // refuse by an expired role, allow by a role on the space, on its home and by a rule
    const viewer = { kind: "role", name: "Viewer", object: HALL, failure: "role" } as const;
    const editor = { kind: "role", name: "Editor", object: DESK, failure: "expired" } as const;
    const owner = { kind: "relation", name: "owner", object: DESK } as const;
    expect({
        refused: draw(false, [viewer, viewer, editor]),
        allowed: draw(true, [viewer, owner]),
        above: draw(true, [viewer, { ...owner, object: HALL }]),
        ruled: draw(true, []),
        verbose: draw(true, [viewer, owner], true),
    }).toEqual({
        refused: ["You cannot write “Desk”", "     Editor: expired", "     Needs the role editor"],
        allowed: ["You can write “Desk”", "     As its owner"],
        above: ["You can write “Desk”", "     As owner of space hall"],
        ruled: ["You can write “Desk”", "     By a rule of its app"],
        verbose: [
            "You can write “Desk”",
            "     ├─ ✕ Viewer role on space hall  gives less than this",
            "     └─ ✓ owner",
        ],
    });
});
