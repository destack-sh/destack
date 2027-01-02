import { Expression } from "@destack/db";
import { PackageVersion } from "@destack/package";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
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

/** The lanes package's lanes with sources that are files. */
export const sourcedLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: {
            title: field.string(),
            source: field.json(schema.object({ kind: schema.enum(["file"]) })),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES },
);

/** The next release's lanes with notes, and sources that are files or pages. */
export const notedLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: {
            title: field.string(),
            source: field.json(schema.object({ kind: schema.enum(["file", "web"]) })),
            note: field.string().optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES_NEXT },
);

/** The first release's lanes with a title. */
export const titledLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: { title: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES },
);

/** The later release's lanes, whose title became a name. */
export const labelledLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        convert: { 2: { name: Expression.column("title") } },
        fields: { name: field.string() },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES_NEXT },
);

/** The first release's lanes with an estimate and a note, which copy. */
export const estimatedLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            estimate: field.integer(),
            note: field.string().optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update(), copy: method.copy() }),
    { package: LANES },
);

/** The later release's lanes without notes, whose estimate became an effort. */
export const effortLane = defineObject(
    {
        name: "lane",
        plural: "lanes",
        title: t`${plural(argument("count"), { one: "lane", other: "lanes" })}`,
        scope: space,
        convert: { 2: { effort: Expression.column("estimate") } },
        fields: {
            title: field.string().labeled(t.context("label")`title`),
            effort: field.integer(),
            requester: field.string().optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES_NEXT },
);
