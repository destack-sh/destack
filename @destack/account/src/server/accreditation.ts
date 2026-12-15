import { anyone } from "@destack/access";
import { accreditation } from "../object/accreditation.ts";

/** Implement accreditations. */
export function implementAccreditation(): typeof accreditation {
    return accreditation.implement({
        methods: {
            // let anyone read it
            create: {
                relate: () => ({
                    relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
                }),
            },
        },
    });
}
