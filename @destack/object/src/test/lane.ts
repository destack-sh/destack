import { PackageVersion } from "@destack/package";
import { argument, plural, t } from "@destack/locale";
import { defineObject, definePackage, field, shareable } from "../index.ts";
import { testIdentity } from "./index.ts";
import { space } from "./space.ts";

/** The handle of the lanes package's first release. */
export const LANES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000aa",
    name: "@example/lanes",
    version: "2026.9.0",
});

/** The handle of the lanes package's later release. */
export const LANES_NEXT = PackageVersion.parse({ ...LANES, version: "2026.9.1" });

/** A lane of the first lanes release, closing without input. */
export const closingLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: {
            title: field.string(),
            status: field.state({
                initial: "open",
                final: ["closed"],
                states: { open: { title: t`Open` }, closed: { title: t`Closed` } },
                transitions: {
                    close: { from: ["open"], to: "closed", permission: "write" },
                },
            }),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: LANES },
);

/** A lane of the later release, whose close takes a new title. */
export const renamingLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: {
            title: field.string(),
            status: field.state({
                initial: "open",
                final: ["closed"],
                states: { open: { title: t`Open` }, closed: { title: t`Closed` } },
                transitions: {
                    close: { from: ["open"], to: "closed", permission: "write", fields: ["title"] },
                },
            }),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: LANES_NEXT },
);

/** The first lanes release. */
export const closingPackage = definePackage(
    { ...testIdentity, objects: [closingLane] },
    { package: LANES },
);

/** The later lanes release. */
export const renamingPackage = definePackage(
    { ...testIdentity, objects: [renamingLane] },
    { package: LANES_NEXT },
);
