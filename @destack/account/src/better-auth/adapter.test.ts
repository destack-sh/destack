import { expect, test } from "@destack/test";
import { challenge } from "../object/challenge.ts";
import { betterAuthModel } from "./adapter.ts";

test("describe the declared fields of a challenge as a plugin model", () => {
    // expect the declared fields and the revision, without the fields every type has
    const references = { model: "user", field: "id" };
    const revision = { type: "number", required: false, input: false };
    expect({ challenge: betterAuthModel(challenge) }).toEqual({
        challenge: {
            fields: {
                userId: { type: "string", required: true, references },
                digest: { type: "string", required: true },
                expiresAt: { type: "number", required: true },
                revision,
            },
        },
    });
});
