import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { codeInteraction } from "../scenario/code.ts";
import { LezerGrammar } from "./lezer.ts";

/** Open, type in and scroll through a file of about a megabyte. */
export const editLargeFile = defineScenario({
    of: LezerGrammar,
    interaction: codeInteraction,
    name: "editLargeFile",
    description: t`Parse a view of 27,000 lines, its first screen and the whole of it, then type in it and read the tokens of screens.`,
    parameters: { times: 200 },
    when: [
        { write: 27_000 },
        { parse: "screen", operation: "code.screen", times: "{times}" },
        { parse: "whole", operation: "code.parse", times: 5 },
        { type: {}, operation: "code.type", times: "{times}" },
        { read: {}, operation: "code.read", times: "{times}" },
    ],
    then: [{ count: "lines", is: 27_000 }],
});
