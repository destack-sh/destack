import { through } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { PACKAGE_ROLES, PackageId } from "@destack/package";
import { schema, Version } from "@destack/schema";
import { NpmRelease } from "../npm/packument.ts";
import type { ObjectClient } from "@destack/object/client";
import { RegistryError } from "../error/index.ts";
import type { channel } from "./channel.ts";
import { Candidate, packageObject } from "./package.ts";
import { nested, published, type ReleaseSource } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** The longest deprecation message: 1 KiB, a paragraph. */
const DEPRECATION_LENGTH = 1024;

/** The warning installers show for a deprecated release. */
const DeprecationMessage = schema.string().min(1).max(DEPRECATION_LENGTH);

/** An immutable release of a package at one calendar version. */
export const release = defineObject(
    {
        name: "release",
        plural: "releases",
        title: t`${plural(argument("count"), { one: "release", other: "releases" })}`,
        scope: space,
        fields: {
            /** The immutable calendar version. */
            version: field.string(),
            /** The published image's digest: the package's build and every build it runs with. */
            image: field.blob(),
            /** The role its root build declares, such as an app or a bridge. */
            role: field.enum(PACKAGE_ROLES),
            /** The range of engines its root build runs on, `*` for every one. */
            engine: field.string(),
            /** What an npm client lists of the release, absent for a package the engine ships. */
            npm: field.json(NpmRelease).optional(),
            /** The stored tarball npm clients download, absent for a package the engine ships. */
            tarball: field.blob().optional(),
            /** The full Git SHA-1 or SHA-256 commit identifier the release was built from. */
            commit: field.string(),
            /** The warning installers show for the release, absent while it is not deprecated. */
            deprecation: field.string(DeprecationMessage).optional(),
            /** When the release was yanked: new installs skip it, exact pins still resolve it. */
            yankedAt: field.time().optional(),
        },
        constraints: {
            archive: {
                kind: "check",
                condition: {
                    OR: [
                        { npm: { isNotNull: true }, tarball: { isNotNull: true } },
                        { npm: { isNull: true }, tarball: { isNull: true } },
                    ],
                },
            },
            commit: {
                kind: "check",
                condition: {
                    OR: [
                        { commit: { length: { in: [40, 64] }, characters: "0-9a-f" } },
                        { commit: { isNull: true }, NOT: { version: { characters: "0-9." } } },
                    ],
                },
            },
            image: {
                kind: "check",
                condition: { image: { length: 64, characters: "0-9a-f" } },
            },
            version: { kind: "unique", on: ["parent", "version"] },
            build: { kind: "index", on: ["image"] },
        },
        access: {
            permissions: { read: through("parent", "read"), publish: through("parent", "publish") },
        },
        traits: [
            nested({ in: packageObject, add: "publish", delete: "restrict" }),
            published({ to: "universe" }),
        ],
    },
    (method) => ({
        get: method.get(),
        list: method.list(),
        /** Insert a checked image's release, which only the package's publish calls. */
        create: method.create({
            permission: "publish",
            visibility: "package",
            isPredicted: false,
            fields: [],
            input: Candidate,
        }),
        deprecate: method.mutation({
            title: t.context("action")`Deprecate`,
            success: t`${argument("objects")} deprecated`,
            failure: t`Could not deprecate ${argument("objects")}`,
            icon: "triangle-exclamation-point",
            permission: "publish",
            input: schema.object({
                /** The warning installers show, or null to withdraw the deprecation. */
                message: DeprecationMessage.nullable().meta({ label: t.context("label")`warning` }),
            }),
        }),
        yank: method.mutation({
            title: t.context("action")`Yank`,
            success: t`${argument("objects")} withdrawn`,
            failure: t`Could not withdraw ${argument("objects")}`,
            icon: "ban",
            permission: "publish",
            input: schema.object({
                /** Whether new installs skip the release, false to restore it. */
                isYanked: schema.boolean().meta({ label: t.context("label")`withdrawn` }),
            }),
        }),
    }),
);

/** A persisted release record. */
export type Release = SelectRecord<typeof release.table>;

/** The releases of packages as clients of their forges find them. */
export const Release = {
    /** Find the release of a package a version or channel selects, refusing a missing one. */
    async find(
        client: ObjectClient<{
            readonly package: typeof packageObject;
            readonly release: typeof release;
            readonly channel: typeof channel;
        }>,
        home: string,
        packageId: PackageId,
        selection: Exclude<ReleaseSource, { readonly kind: "distribution" }>,
    ): Promise<Release> {
        // find the release the channel points at, none before it exists
        const parent = { id: packageId };
        let found: Release | undefined;
        let named: string;
        if (selection.kind === "channel") {
            named = selection.channel;
            const [followed] = await client.channel.findMany({
                scope: home,
                where: { parent, name: named },
            });
            [found] =
                followed === undefined
                    ? []
                    : await client.release.findMany({
                          scope: home,
                          where: { parent, id: followed.release.id },
                      });
        }
        // find the version's release, yanked or not
        else {
            named = selection.version;
            [found] = await client.release.findMany({
                scope: home,
                where: { parent, version: named },
            });
        }

        // refuse a missing one
        if (found === undefined) {
            throw RegistryError.of(
                "RELEASE_NOT_FOUND",
                `release '${named}' of '${packageId}' not found`,
            );
        }

        return found;
    },

    /** Find a package's newest release, yanked or not, none before its first. */
    async newest(
        client: ObjectClient<{ readonly release: typeof release }>,
        home: string,
        packageId: PackageId | undefined,
    ): Promise<Release | undefined> {
        // read the package's releases
        const releases =
            packageId === undefined
                ? []
                : await client.release.findMany({
                      scope: home,
                      where: { parent: { id: packageId } },
                  });

        return releases.toSorted((left, right) => Version.compare(right.version, left.version))[0];
    },

    /** Read the version a package's next release takes, this month's first before its first. */
    async next(
        client: ObjectClient<{ readonly release: typeof release }>,
        home: string,
        packageId: PackageId | undefined,
        now: number,
    ): Promise<string> {
        const newest = await Release.newest(client, home, packageId);

        return Version.after(newest?.version, now);
    },
};
