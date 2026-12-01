import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { codeInteraction } from "../scenario/code.ts";
import { Difference } from "./difference.ts";

/** Compare and merge files of about a megabyte, most of whose lines are alike. */
export const compareLargeFiles = defineScenario({
    of: Difference,
    interaction: codeInteraction,
    name: "compareLargeFiles",
    description: t`Compare a file of 27,000 lines with ones of which a hundredth, a twentieth and half changed, then merge two.`,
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
