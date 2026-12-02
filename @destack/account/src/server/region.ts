import { anyone } from "@destack/access";
import { region } from "../object/region.ts";

/** Implement regions. */
export function implementRegion(): typeof region {
    return region.implement({
        methods: {
            // show a new region to everyone choosing one while signing up
            create: {
                relate: () => ({
                    relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
                }),
            },
        },
    });
}
