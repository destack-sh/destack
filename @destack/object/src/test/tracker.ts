import { testIdentity } from "./index.ts";
import { schema } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { PackageVersion } from "@destack/package";
import {
    archivable,
    defineObject,
    definePackage,
    field,
    nested,
    numbered,
    shareable,
} from "../index.ts";
import { space } from "./space.ts";
import { argument, plural, t } from "@destack/locale";

/** The tracker package object scenarios measure numbering, archiving, keys and text edits on. */
const TRACKER = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000a8",
    name: "@example/tracker",
    version: "2026.11.0",
});

/** A team addressed by its key, such as TRK, its old keys resolving after a rename. */
export const team = defineObject(
    {
        name: "team",
        plural: "teams",
        title: t`${plural(argument("count"), { one: "Team", other: "Teams" })}`,
        scope: space,
        key: { on: "key", renamed: "former" },
        fields: {
            key: field.string(schema.string().min(1)),
            issueCount: field.rollup("count", "issues"),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["key"] }),
    }),
    { package: TRACKER },
);

/** A goal of a team that issues count toward, which counts them as a team does. */
export const milestone = defineObject(
    {
        name: "milestone",
        plural: "milestones",
        title: t`${plural(argument("count"), { one: "Milestone", other: "Milestones" })}`,
        scope: space,
        fields: {
            team: field.reference(team, { delete: "restrict" }).local(),
            name: field.string(schema.string().min(1)),
            issueCount: field.rollup("count", "issues"),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
    { package: TRACKER },
);

/** A time box a team plans issues into, which counts them as a team does. */
export const cycle = defineObject(
    {
        name: "cycle",
        plural: "cycles",
        title: t`${plural(argument("count"), { one: "Cycle", other: "Cycles" })}`,
        scope: space,
        fields: {
            name: field.string(schema.string().min(1)),
            issueCount: field.rollup("count", "issues"),
        },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
    { package: TRACKER },
);

/** An issue of a team, numbered across the space as TRK-214, planned and archived once done. */
export const issue = defineObject(
    {
        name: "issue",
        plural: "issues",
        title: t`${plural(argument("count"), { one: "Issue", other: "Issues" })}`,
        scope: space,
        fields: {
            team: field.reference(team, { delete: "restrict" }).local().inverse("issues"),
            milestone: field
                .reference(milestone, { delete: "keep", within: "team" })
                .local()
                .optional()
                .inverse("issues"),
            cycle: field.reference(cycle, { delete: "keep" }).local().optional().inverse("issues"),
            title: field.string(schema.string().min(1)),
        },
        traits: [
            nested({ in: "self", optional: true, delete: "trash", add: "manage" }),
            numbered({ key: "team", identifier: "live" }),
            archivable({ by: "manage" }),
            shareable({}),
        ],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({
            permission: "manage",
            fields: ["team", "milestone", "cycle", "title"],
        }),
    }),
    { package: TRACKER },
);

/** A page whose body people write together, edit by edit. */
export const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`${plural(argument("count"), { one: "Page", other: "Pages" })}`,
        scope: space,
        fields: { title: field.string(), body: field.text() },
        traits: [shareable({})],
    },
    (method) => ({
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage" }),
    }),
    { package: TRACKER },
);

/** Teams, their milestones, cycles and issues, and pages. */
export const trackerPackage = definePackage(
    {
        ...testIdentity,
        objects: [team, milestone, cycle, issue, page],
    },
    { package: TRACKER },
);

/** The tracker package served on its own, as object scenarios are given it. */
export const trackerExample = defineScenario({
    of: trackerPackage,
    name: "tracker",
    description: t`Keyed teams, their milestones and cycles, their numbered and archived issues, and pages written together.`,
    render: () => trackerPackage,
});
