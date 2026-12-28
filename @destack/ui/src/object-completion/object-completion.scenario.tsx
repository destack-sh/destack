import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectCompletion } from "./object-completion.tsx";

/** Count none, some and all of five objects, and none of none. */
export const objectCompletionCounts = defineScenario({
    of: ObjectCompletion,
    interaction: viewInteraction,
    name: "counts",
    layout: "padded",
    render: () => (
        <div>
            <ObjectCompletion completed={0} total={5} />
            <ObjectCompletion completed={2} total={5} />
            <ObjectCompletion completed={5} total={5} />
            <ObjectCompletion completed={0} total={0}>
                <span data-slot="object-completion">0</span>
            </ObjectCompletion>
        </div>
    ),
    then: [{ texts: { css: "[data-slot=object-completion]" }, is: ["0/5", "2/5", "5/5", "0"] }],
});
