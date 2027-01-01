import { testIdentity } from "../test/index.ts";
import {
    invitation,
    none,
    OWN_OBJECT,
    Permission,
    Policy,
    principal,
    PRESENT,
    relationship,
} from "@destack/access";
import { PackageVersion, PackageId } from "@destack/package";
import { ObjectTypeReference } from "@destack/sync";
import { expect, test, refusal } from "@destack/test";
import { Procedure } from "../procedure/index.ts";
import { defineMount, definePackage, type ObjectDeclaration } from "./package.ts";
import { defineInstallationBinding } from "./binding.ts";
import { Capability } from "./description.ts";
import { layout } from "../presentation/object/layout.ts";
import { screen } from "../presentation/object/screen.ts";
import { property } from "../property/property.ts";
import { favorite } from "../favorite/favorite.ts";
import { t } from "@destack/locale";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { tag, tagging } from "../tag/index.ts";
import { shareable } from "../trait/shareable.ts";
import { space } from "../test/space.ts";

/** A shared page whose body mentions and which takes tags. */
const page = defineObject(
    {
        name: "page",
        plural: "pages",
        title: t`pages`,
        scope: space,
        fields: { body: field.text(RICH_TEXT) },
        attachments: [tagging.attach({ by: "write" })],
        traits: [shareable({})],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** A procedure of the note type. */
const create = Procedure.of({
    package: PackageVersion.of(import.meta.destack.package),
    authentication: "public",
    permission: "anyone",
    audit: false,
});

/** A note type routing a create. */
const note: ObjectDeclaration = {
    package: { name: "@destack/object" },
    name: "note",
    typeReference: ObjectTypeReference.parse({
        packageId: "package-01a0d462-1b26-7401-be27-6258e0a32141",
        type: "note",
    }),
    procedures: { create },
    requireValid: () => {},
    permissionSet: {},
    isTemplated: false,
};

test("declare a package handle", async () => {
    // declare notes with an npm mount for anyone, a hook mount for users and a sync mount for itself
    const npm = defineMount({ name: "npm", path: "/npm" });
    const hook = defineMount({ name: "hook", path: "/hook", callers: [principal.user] });
    const sync = defineMount({ name: "sync", path: "/sync", callers: "self" });
    const handle = definePackage({
        ...testIdentity,
        objects: [note],
        mounts: [npm, hook, sync],
        since: "2026.9.0",
    });
    const owner = PackageVersion.read(handle);

    expect({
        identity: [handle.id, handle.name],
        owner,
        since: handle.since,
        routes: Object.keys(handle.router),
        mounts: handle.mounts,
    }).toEqual({
        identity: ["package-01a0d462-1b26-7401-be27-6258e0a32141", "@destack/object"],
        owner: { id: handle.id, name: handle.name, version: handle.version },
        since: "2026.9.0",
        routes: ["note"],
        mounts: {
            npm: { package: owner, name: "npm", path: "/npm" },
            hook: {
                package: owner,
                name: "hook",
                path: "/hook",
                callers: [{ packageId: principal.user.definition.packageId, type: "user" }],
            },
            sync: { package: owner, name: "sync", path: "/sync", callers: "self" },
        },
    });
});

test("refuse overlapping mounts", async () => {
    // refuse a mount at the mount itself
    expect(await refusal(() => defineMount({ name: "root", path: "/" }))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "mount 'root' path '/' is invalid: not below the package",
    ]);

    // refuse a mount at another's path, and one below it
    const npm = defineMount({ name: "npm", path: "/npm" });
    const twin = defineMount({ name: "twin", path: "/npm" });
    const nested = defineMount({ name: "nested", path: "/npm/tarballs" });
    expect(
        await refusal(() =>
            definePackage({
                ...testIdentity,
                mounts: [npm, twin],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "mount path '/npm' is invalid: overlaps another",
    ]);
    expect(
        await refusal(() =>
            definePackage({
                ...testIdentity,
                mounts: [npm, nested],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "mount path '/npm/tarballs' is invalid: overlaps another",
    ]);
});

test("refuse requests of own types", async () => {
    // request a memo as the package itself, in the space and outside
    const owner = PackageVersion.of(import.meta.destack.package);
    const memo = new Policy(owner, { name: "memo", permissions: { read: none() } });
    const requesting = (scope: "space" | "universe") =>
        refusal(() =>
            definePackage({
                ...testIdentity,
                capabilities: [
                    {
                        name: "main",
                        reason: t`Read memos`,
                        on: "install",
                        grants: { space: { [scope]: [memo.permission("read")] } },
                    },
                ],
            }),
        );

    expect({ space: await requesting("space"), universe: await requesting("universe") }).toEqual({
        space: [
            "BAD_REQUEST",
            "DEFINITION_INVALID",
            `request 'memo.read' is invalid: '${owner.name}' declares its type`,
        ],
        universe: "done",
    });
});

test("refuse duplicate names", async () => {
    const npm = defineMount({ name: "npm", path: "/npm" });
    const module = { package: PackageVersion.of(import.meta.destack.package) };
    const api = defineInstallationBinding(
        "api",
        definePackage({
            ...testIdentity,
        }),
        {},
        module,
    );

    // accept one name in two namespaces, and refuse a resource and a secret sharing one
    expect([
        await refusal(() =>
            definePackage({
                ...testIdentity,
                mounts: [npm],
                views: [{ ...npm, objects: [], permissions: {} }],
            }),
        ),
        await refusal(() =>
            definePackage({
                ...testIdentity,
                resources: [api, api],
            }),
        ),
    ]).toEqual([
        "done",
        ["BAD_REQUEST", "DEFINITION_INVALID", "declaration 'api' is invalid: a duplicate"],
    ]);
});

test("route types by name", () => {
    const notebook = { ...note, name: "notebook" };
    expect(
        Object.keys(
            definePackage({
                ...testIdentity,
                objects: [note, notebook],
            }).router,
        ),
    ).toEqual(["note", "notebook"]);
});

test("bundle capability needs", () => {
    // declare a Gmail import on paid plans
    const importing = {
        reason: t`Import contacts from Gmail`,
        on: "use" as const,
        sandbox: { network: { connect: ["gmail.googleapis.com"] } },
        features: [
            { packageId: PackageId.parse(note.typeReference.packageId), name: "integrations" },
        ],
    };
    const scanning = {
        reason: t`Scan receipts`,
        on: "use",
        sandbox: { camera: { reason: "scans" } },
    };

    // accept the bundle, and refuse a sandbox entry with a separate reason
    expect([
        definePackage({
            ...testIdentity,
            capabilities: [{ name: "gmail-import", ...importing }],
        }).capabilities["gmail-import"],
        Capability.safeParse(scanning).error?.issues.map((issue) => [
            issue.code,
            issue.path.join("."),
        ]),
    ]).toEqual([importing, [["unrecognized_keys", "sandbox.camera"]]]);
});

test("grant view users the types their views read", () => {
    // declare packages without views, with an empty view, with notes, with favorites, and with screens
    const read = Permission.parse({
        packageId: note.typeReference.packageId,
        type: "note",
        name: "read",
    });
    const readable = { ...note, permissionSet: { space: [read] } };
    const mount = defineMount({ name: "notes", path: "/notes" });
    const packages = [
        [],
        [{ ...mount, objects: [], permissions: {} }],
        [{ ...mount, objects: [readable], permissions: {} }],
        [{ ...mount, objects: [readable, favorite], permissions: {} }],
        [{ ...mount, objects: [readable, screen], permissions: {} }],
    ].map((views) => definePackage({ ...testIdentity, objects: [readable], views }));

    // grant only the notes view's users the notes, saved layouts, properties and own favorites
    const presented = [layout, property].flatMap((type) =>
        type.grantable.map((name) => type.policy.permission(name)),
    );
    const screens = screen.grantable.map((name) => screen.policy.permission(name));
    const starring = { permission: favorite.permission("write"), where: OWN_OBJECT };
    const main = { reason: testIdentity.description, on: "install" };
    expect(packages.map((each) => each.capabilities)).toEqual([
        { main: { ...main, grants: {} } },
        { main: { ...main, grants: {} } },
        { main: { ...main, grants: { user: { space: [read, ...presented] } } } },
        { main: { ...main, grants: { user: { space: [read, ...presented, starring] } } } },
        { main: { ...main, grants: { user: { space: [read, ...presented, ...screens] } } } },
    ]);
});

test("ask the capabilities the types need", async () => {
    // ask sharing of the page, mentions and members of its body, tags of its attachment
    expect(definePackage({ ...testIdentity, objects: [page] }).capabilities).toEqual({
        main: { reason: testIdentity.description, on: "install", grants: {} },
        sharing: {
            reason: t`See who has access and who is invited`,
            on: "install",
            grants: {
                user: {
                    space: [
                        { permission: relationship.permission("read"), where: OWN_OBJECT },
                        { permission: invitation.permission("read"), where: OWN_OBJECT },
                    ],
                },
            },
        },
        mentions: {
            reason: t`Find and show who and what you mention`,
            on: "install",
            grants: {
                user: {
                    space: [
                        PRESENT,
                        { permission: relationship.permission("read"), where: OWN_OBJECT },
                    ],
                },
            },
        },
        members: {
            reason: t`See who is in the space`,
            on: "install",
            grants: { user: { space: [principal.space.permission("members")] } },
        },
        tags: {
            reason: t`Use and add tags in this space`,
            on: "install",
            grants: { user: { space: [tag.permission("list"), tag.permission("create")] } },
        },
    });

    // refuse declaring one by hand
    expect(
        await refusal(() =>
            definePackage({
                ...testIdentity,
                objects: [page],
                capabilities: [{ name: "tags", reason: t`Tag pages`, on: "install" }],
            }),
        ),
    ).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "capability 'tags' is invalid: a type asks for it",
    ]);
});
