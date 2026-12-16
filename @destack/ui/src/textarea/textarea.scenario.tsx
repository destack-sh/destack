import { defineScenario } from "@destack/scenario";
import { Textarea } from "./textarea.tsx";

/** A comment box that grows with what the person writes. */
export const textareaComment = defineScenario({
    of: Textarea,
    name: "comment",
    render: (properties) => <Textarea {...properties} />,
    when: [
        {
            set: {
                name: "comment",
                placeholder: "Add a comment",
                "aria-label": "Comment",
            },
        },
    ],
});

/** The comment box marked invalid. */
export const textareaInvalid = defineScenario({
    of: Textarea,
    name: "invalid",
    render: (properties) => <Textarea {...properties} />,
    when: [
        {
            set: {
                name: "comment",
                placeholder: "Add a comment",
                "aria-label": "Comment",
                "aria-invalid": "true",
            },
        },
    ],
});
