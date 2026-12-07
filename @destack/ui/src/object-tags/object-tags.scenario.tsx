import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { ObjectTags } from "./object-tags.tsx";

/** A page's tags: one in its color, one without, and one the person cannot read. */
export const objectTagsPage = defineScenario({
    of: ObjectTags,
    name: "page",
    description: t`A page's tags: one in its color, one without, and one the person cannot read.`,
    render: () => (
        <ObjectTags
            taggings={[
                { tag: { name: "Policy", color: "blue" } },
                { tag: { name: "Draft", color: null } },
                { tag: null },
            ]}
        />
    ),
});
