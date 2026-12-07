import { anyone } from "@destack/access";
import { notarization } from "../object/notarization.ts";

/** Implement notarizations. */
export function implementNotarization(): typeof notarization {
    return notarization.implement({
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
