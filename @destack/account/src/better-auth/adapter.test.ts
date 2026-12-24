import { expect, test } from "@destack/test";
import { challenge } from "../object/challenge.ts";
import { factor } from "../object/factor.ts";
import { betterAuthModel } from "./adapter.ts";

test("describe the declared fields of a factor and a challenge as plugin models", () => {
    // describe both types the plugin of the second factor stores
    const models = { factor: betterAuthModel(factor), challenge: betterAuthModel(challenge) };

    // expect the declared fields and the revision, without the fields every type has
    const references = { model: "user", field: "id" };
    const revision = { type: "number", required: false, input: false };
    expect(models).toEqual({
        factor: {
            fields: {
                userId: { type: "string", required: true, references },
                secret: { type: "string", required: true },
                recoveryCodes: { type: "json", required: true },
                lastStep: { type: "number", required: true },
                failures: { type: "number", required: true },
                lockedUntil: { type: "number", required: true },
                status: { type: "string", required: true },
                revision,
            },
        },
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
