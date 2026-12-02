import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Input } from "./input.tsx";

/** A search box that names itself for assistive technology. */
export const inputDefault = defineScenario({
    of: Input,
    name: "default",
    description: t`A search box that names itself for assistive technology.`,
    render: (properties) => <Input {...properties} />,
    when: [
        {
            set: {
                type: "search",
                name: "query",
                placeholder: "Search notes",
                "aria-label": "Search notes",
            },
        },
    ],
});

/** The search box marked invalid. */
export const inputInvalid = defineScenario({
    of: Input,
    name: "invalid",
    description: t`The search box marked invalid.`,
    render: (properties) => <Input {...properties} />,
    when: [
        {
            set: {
                type: "search",
                name: "query",
                placeholder: "Search notes",
                "aria-label": "Search notes",
                "aria-invalid": "true",
            },
        },
    ],
});
