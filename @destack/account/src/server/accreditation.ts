import type { ObjectServer } from "@destack/object";
import { anyone } from "@destack/access";
import { accreditation } from "../object/accreditation.ts";

/** Serve accreditations. */
export const accreditationServer: ObjectServer<typeof accreditation> = {
    methods: {
        // let anyone read it
        create: {
            relate: () => ({
                relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
            }),
        },
    },
};
