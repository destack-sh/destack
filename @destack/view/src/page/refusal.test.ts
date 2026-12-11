import { t } from "@destack/locale";
import { expect, test, vi } from "vitest";
import { Refusals } from "./refusal.ts";

test("describe refusals by their packages' reasons", () => {
    // describe one reason of a package and leave another undescribed
    const wrong = t`That code is not right.`;
    const refusals = new Refusals([
        {
            errors: [
                {
                    domain: "@destack/account",
                    reason: "CODE_UNAUTHENTICATED",
                    code: "UNAUTHORIZED",
                    description: wrong,
                },
                {
                    domain: "@destack/account",
                    reason: "SPACE_REQUIRED",
                    code: "BAD_REQUEST",
                    description: null,
                },
            ],
        },
    ]);
    const reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);

    // read the described reason, a limited request, the undescribed one, and another domain's
    const described = refusals.describe({
        code: "UNAUTHORIZED",
        reason: "CODE_UNAUTHENTICATED",
        domain: "@destack/account",
        message: "authentication required: the code is wrong",
    });
    const limited = refusals.describe({
        code: "TOO_MANY_REQUESTS",
        reason: "TOO_MANY_REQUESTS",
        domain: "http",
        message: "too many requests",
    });
    const undescribed = refusals.describe({
        code: "BAD_REQUEST",
        reason: "SPACE_REQUIRED",
        domain: "@destack/account",
        message: "space is required",
    });
    const foreign = refusals.describe({
        code: "UNAUTHORIZED",
        reason: "CODE_UNAUTHENTICATED",
        domain: "@destack/note",
        message: "authentication required: the code is wrong",
    });

    // answer the description, else the general text, reporting each reason without one
    expect({
        described,
        limited: limited.source,
        undescribed: undescribed.source,
        foreign: foreign.source,
        reported: reported.mock.calls.map(([error]) => String(error)),
    }).toEqual({
        described: wrong,
        limited: "Too many tries. Wait a moment, then try again.",
        undescribed: "That did not work. Try again.",
        foreign: "That did not work. Try again.",
        reported: [
            "TypeError: reason '@destack/account/SPACE_REQUIRED' is invalid: undescribed",
            "TypeError: reason '@destack/note/CODE_UNAUTHENTICATED' is invalid: undescribed",
        ],
    });
    reported.mockRestore();
});
