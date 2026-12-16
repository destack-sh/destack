import { defineScenario } from "@destack/scenario";
import { codeInteraction } from "../scenario/code.ts";
import { LezerGrammar } from "./lezer.ts";

/** Open, type in and scroll through a file of about a megabyte. */
export const editLargeFile = defineScenario({
    of: LezerGrammar,
    interaction: codeInteraction,
    name: "editLargeFile",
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
