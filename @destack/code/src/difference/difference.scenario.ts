import { defineScenario } from "@destack/scenario";
import { codeInteraction } from "../scenario/code.ts";
import { Difference } from "./difference.ts";

/** Compare and merge files of about a megabyte, most of whose lines are alike. */
export const compareLargeFiles = defineScenario({
    of: Difference,
    interaction: codeInteraction,
    name: "compareLargeFiles",
    parameters: { times: 20 },
    when: [
        { write: 27_000 },
        { compare: 1, operation: "difference.few", times: "{times}" },
        { compare: 5, operation: "difference.some", times: "{times}" },
        { compare: 50, operation: "difference.many", times: "{times}" },
        { merge: 5, operation: "difference.merge", times: "{times}" },
    ],
    then: [{ count: "lines", is: 27_000 }],
});
