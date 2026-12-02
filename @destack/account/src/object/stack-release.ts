import { ReleaseSelection } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";

/** Where a space's stack comes from: a stack package's release, its export, settings and routes. */
export const StackRelease = schema.object({
    /** The stack package. */
    packageId: PackageId,
    /** The release the space runs: a version, its latest, or its host's. */
    version: ReleaseSelection,
    /** The export declaring the space. */
    export: schema.string().min(1),
    /** The setting values the stack places in the space, by `<package>/<name>`. */
    settings: schema.record(schema.string().min(1), schema.json()),
    /** The routes the stack places in the space beside its own, by key. */
    routes: schema.record(schema.string().min(1), schema.jsonObject()),
});
/** Where a space's stack comes from. */
export type StackRelease = schema.Infer<typeof StackRelease>;
