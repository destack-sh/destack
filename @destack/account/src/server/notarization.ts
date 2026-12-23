import type { ObjectServer } from "@destack/object";
import { anyone } from "@destack/access";
import { notarization } from "../object/notarization.ts";

/** Serve notarizations. */
export const notarizationServer: ObjectServer<typeof notarization> = {
    methods: {
        // let anyone read it
        create: {
            relate: () => ({
                relationships: [{ relation: "public", subject: anyone.reference("*", "*") }],
            }),
        },
    },
};
