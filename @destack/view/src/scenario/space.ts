import { SpaceAddress } from "@destack/account/address";
import { InstallationName } from "@destack/object";
import { schema } from "@destack/schema";

/** The space a run plays its view scenarios in, and who signs in there. */
export const ScenarioSpace = schema.object({
    /** The origin of the space's universe, such as `http://destack.localhost:4100`. */
    universe: schema.url(),
    /** The space's address. */
    space: SpaceAddress,
    /** The installation of the scenarios' package in the space. */
    installation: InstallationName,
    /** The email of the person who signs in. */
    email: schema.email(),
    /** The file the universe keeps its printed mail in, which the sign-in reads its code from. */
    mail: schema.string().min(1),
});
/** The space a run plays its view scenarios in, and who signs in there. */
export type ScenarioSpace = schema.Infer<typeof ScenarioSpace>;
