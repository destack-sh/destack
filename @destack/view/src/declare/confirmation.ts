import { schema } from "@destack/schema";

/** The query of a request to a page's person, which the page's origin reads. */
export const ConfirmationRequest = schema.object({
    /** The package of the permission a grant lacks. */
    package: schema.string().exactOptional(),
    /** The type of the permission. */
    type: schema.string().exactOptional(),
    /** The name of the permission. */
    name: schema.string().exactOptional(),
    /** The assurance a sign-in needs. */
    assurance: schema.string().exactOptional(),
    /** The age a sign-in may have, in milliseconds. */
    "max-age": schema.string().exactOptional(),
    /** The installation that requests it, absent for the page's own. */
    installation: schema.string().exactOptional(),
    /** The confirmation the page waits for, absent where it waits for none. */
    confirmation: schema.uuid().exactOptional(),
});
/** The query of a request to a page's person. */
export type ConfirmationRequest = schema.Infer<typeof ConfirmationRequest>;
