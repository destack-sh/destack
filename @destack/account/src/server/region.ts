import type { ObjectServer } from "@destack/object";
import { anyone } from "@destack/access";
import { region } from "../object/region.ts";

/** Serve regions. */
export const regionServer: ObjectServer<typeof region> = {
    methods: {
        // show a new region to everyone choosing one while signing up
        create: {
            relate: () => ({
                relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
            }),
        },
    },
};
