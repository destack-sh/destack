import { tag } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { ObjectTags } from "./object-tags.tsx";

/** A page's tags: one in its stored color, one in its id's, and one the person cannot read. */
export const objectTagsPage = defineScenario({
    of: ObjectTags,
    name: "page",
    render: () => (
        <ObjectTags
            taggings={[
                {
                    tag: {
                        id: tag.identifier("tag-01a2a3e4-0000-7000-8000-000000000001"),
                        scope: "space-1",
                        name: "Policy",
                        color: "blue",
                    },
                },
                {
                    tag: {
                        id: tag.identifier("tag-01a2a3e4-0000-7000-8000-000000000002"),
                        scope: "space-1",
                        name: "Draft",
                        color: null,
                    },
                },
                { tag: null },
            ]}
        />
    ),
});
