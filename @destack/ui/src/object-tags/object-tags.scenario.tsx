import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { ObjectTags } from "./object-tags.tsx";

/** The identifier of a tag. */
const TagId = schema.identifier("tag");

/** A page's tags: one in its color, one without, and one the person cannot read. */
export const objectTagsPage = defineScenario({
    of: ObjectTags,
    name: "page",
    render: () => (
        <ObjectTags
            taggings={[
                {
                    tag: {
                        id: TagId.parse("tag-01996ab0-0000-7000-8000-000000000001"),
                        name: "Policy",
                        color: "blue",
                    },
                },
                {
                    tag: {
                        id: TagId.parse("tag-01996ab0-0000-7000-8000-000000000002"),
                        name: "Draft",
                        color: null,
                    },
                },
                { tag: null },
            ]}
        />
    ),
});
