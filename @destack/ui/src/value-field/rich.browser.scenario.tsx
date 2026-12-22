import { ActionInput, field, RICH_TEXT, TextSpan } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema, type JsonValue } from "@destack/schema";
import { createSignal } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ValueInput } from "./value-field.tsx";

/** The input of a description. */
const DESCRIPTION = ActionInput.of("description", field.text(RICH_TEXT).optional());

/** The input as another frame reads it from its description. */
const DESCRIBED = ActionInput.from(DESCRIPTION.describe());

/** Write a list into a description, each Enter starting the next item. */
export const richTextList = defineScenario({
    of: ValueInput,
    interaction: viewInteraction,
    name: "list",
    layout: "padded",
    render: () => {
        // keep the spans the input gives
        const [given, setGiven] = createSignal<JsonValue | undefined>(undefined);
        const blocks = () =>
            schema
                .array(TextSpan)
                .parse(given() ?? [])
                .flatMap((span) => ("node" in span ? [span.node.type] : []));

        return (
            <>
                <ValueInput
                    type={DESCRIBED.type}
                    aria-label="Description"
                    mixed={false}
                    required={false}
                    disabled={false}
                    value={given()}
                    onValueChange={setGiven}
                />
                <output>{blocks().join(" ")}</output>
            </>
        );
    },
    when: [
        { click: { role: "textbox", name: "Description" } },
        ..."In order:".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        ..."1. pen".split("").map((key) => ({ press: key })),
        { press: "Enter" },
        ..."fill".split("").map((key) => ({ press: key })),
    ],
    then: [
        { texts: { css: "[role=textbox] li" }, is: ["pen", "fill"] },
        { texts: { css: "output" }, is: ["paragraph list list"] },
    ],
});
