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

/** A lane of the first lanes release, closing without moving its cards. */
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

/** The cards of a lane in the same release. */
export const closingCard = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            title: field.string(),
            isDone: field.boolean(),
            lane: field.reference(() => closingLane).optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES },
);

/** A lane of the later release, moving its open cards when it closes. */
export const carryingLane = defineObject(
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
                    close: {
                        from: ["open"],
                        to: "closed",
                        permission: "write",
                        carry: { relation: "cards", where: { isDone: false } },
                    },
                },
            }),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create() }),
    { package: LANES_NEXT },
);

/** The cards of a lane in the same release. */
export const carryingCard = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            title: field.string(),
            isDone: field.boolean(),
            lane: field.reference(() => carryingLane).optional(),
        },
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: LANES_NEXT },
);

/** The first lanes release. */
export const closingPackage = definePackage(
    { ...testIdentity, objects: [closingLane, closingCard] },
    { package: LANES_NEXT },
);

/** The later lanes release. */
export const carryingPackage = definePackage(
    { ...testIdentity, objects: [carryingLane, carryingCard] },
    { package: LANES_NEXT },
);
