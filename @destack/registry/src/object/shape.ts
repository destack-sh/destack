import { defineShape } from "@destack/object";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { packageObject } from "./package.ts";
import { tag } from "./tag.ts";

/** The shape replicating a package and its tags from its publisher's home. */
export const packageShape = defineShape({
    name: "package",
    parameters: schema.object({
        /** The package. */
        package: PackageId,
    }),
    objects: [packageObject, tag],
    queries: ({ package: id }) => [
        packageObject.query({ where: { id } }),
        tag.query({ where: { parentId: id } }),
    ],
});
