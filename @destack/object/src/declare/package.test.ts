import { testIdentity } from "../test/index.ts";
import { Permission, principal } from "@destack/access";
import { PackageVersion, PackageId } from "@destack/package";
import { ObjectTypeReference } from "@destack/sync";
import { expect, test, refusal } from "@destack/test";
import { Procedure } from "../procedure/index.ts";
import { defineMount, definePackage, type ObjectDeclaration } from "./package.ts";
import { defineInstallationBinding } from "./binding.ts";
import { Capability } from "./description.ts";
import { objectView } from "../presentation/stored.ts";
import { property } from "../property/property.ts";
import { t } from "@destack/locale";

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
    hooks: {},
    procedures: { create },
    requireValid: () => {},
    permissionSet: {},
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

test("grant view users the types their views open", () => {
    // declare notes read in their space, and a package without views, with a view of no objects and with a notes view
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
    ].map((views) => definePackage({ ...testIdentity, objects: [readable], views }));

    // grant only the notes view's users the notes, saved views and properties
    const presented = [objectView, property].flatMap((type) =>
        type.grantable.map((name) => type.policy.permission(name)),
    );
    const main = { reason: testIdentity.description, on: "install" };
    expect(packages.map((each) => each.capabilities)).toEqual([
        { main: { ...main, grants: {} } },
        { main: { ...main, grants: {} } },
        { main: { ...main, grants: { user: { space: [read, ...presented] } } } },
    ]);
});
