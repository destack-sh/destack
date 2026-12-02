import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Textarea } from "./textarea.tsx";

/** A comment box that grows with what the person writes. */
export const textareaComment = defineScenario({
    of: Textarea,
    name: "comment",
    description: t`A comment box that grows with what the person writes.`,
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
export const textareaCommentInvalid = defineScenario({
    of: Textarea,
    name: "commentInvalid",
    description: t`The comment box marked invalid.`,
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
