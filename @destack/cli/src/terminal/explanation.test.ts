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
function draw(isAllowed: boolean, grants: readonly Omit<ExplainedGrant, "subject">[]): string[] {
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

    return new ExplanationList(terminal, explanation, labels).draw("you", "space desk").split("\n");
}

test("list what each grant does", () => {
    // refuse by a weak role and an expired one, allow by a relation, and allow by a rule alone
    const viewer = { kind: "role", name: "Viewer", object: HALL, failure: "role" } as const;
    const editor = { kind: "role", name: "Editor", object: DESK, failure: "expired" } as const;
    const owner = { kind: "relation", name: "owner", object: DESK } as const;
    expect({
        refused: draw(false, [viewer, viewer, editor]),
        allowed: draw(true, [viewer, owner]),
        ruled: draw(true, []),
    }).toEqual({
        refused: [
            "no  you cannot write space desk",
            "     ├─ ✗ Viewer role on space hall  the role does not grant it",
            "     └─ ✗ Editor role  expired",
            "others  have it as owner, Editor role",
        ],
        allowed: [
            "yes  you can write space desk",
            "     ├─ ✗ Viewer role on space hall  the role does not grant it",
            "     └─ ✓ owner",
        ],
        ruled: ["yes  you can write space desk", "     └─ ✓ a rule of the space"],
    });
});
