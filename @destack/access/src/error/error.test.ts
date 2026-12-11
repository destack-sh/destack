import { expect, test } from "@destack/test";
import { AccessError } from "./error.ts";

test("challenge for step-up", () => {
    const data = {
        permission: {
            packageId: "package-01996ab0-0000-7000-8000-0000000000f1",
            type: "note",
            name: "archive",
        },
        scope: "space-1",
        objectId: "note-1",
        assurance: 3,
    };
    const refused = AccessError.of(
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authenticate again",
        {
            data,
        },
    );
    expect(refused.toCallError()).toEqual({
        code: "UNAUTHORIZED",
        reason: "ASSURANCE_UNAUTHENTICATED",
        domain: "@destack/access",
        message: "authentication required: authenticate again",
        data,
    });
});
