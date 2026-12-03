import { SpaceAddress } from "@destack/account/address";
import { InstallationName } from "@destack/object";
import { schema } from "@destack/schema";

/** The universe a run plays its view scenarios in, the person who signs in, and their mail. */
export const Reality = schema.object({
    /** The universe's origin, such as `http://destack.localhost:4100`. */
    universe: schema.url(),
    /** The space whose installation the scenarios open. */
    space: SpaceAddress,
    /** The installation of the scenarios' package in the space. */
    installation: InstallationName,
    /** The email of the person who signs in. */
    email: schema.email(),
    /** The file the universe keeps its printed mail in, which the sign-in reads its code from. */
    outbox: schema.string().min(1),
});
/** The universe a run plays its view scenarios in, the person who signs in, and their mail. */
export type Reality = schema.Infer<typeof Reality>;
