import { ViewMount } from "../page/context.ts";
import { none, principal } from "@destack/access";
import { t } from "@destack/locale";
import { space } from "@destack/account/object";
import { defineObject, field } from "@destack/object";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ViewContext } from "../declare/context.ts";
import { ObjectLookup } from "./lookup.ts";

/** The origin the test view reaches its stores below. */
const ORIGIN = "https://notes--personal--florian.localhost";

/** What a host gives a view mounted in a test. */
const CONTEXT = ViewContext.parse({
    installation: "installation-01996ab0-0000-7000-8000-00000000f001",
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f003",
    address: "@example",
    view: "notes",
    objects: {},
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    universe: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
});

/** A project in the test space. */
const PROJECT = ObjectReference.parse({
    packageId: "package-01996ab0-0000-7000-8000-000000000002",
    type: "project",
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "project-01996ab0-0000-7000-8000-000000000003",
});

/** The package of the test types. */
const NOTES = PackageVersion.parse({
    id: PackageId.parse("package-01996ab0-0000-7000-8000-000000000002"),
    name: "@example/notes",
    version: "2026.9.0",
});

/** The projects of a space, addressed by their slug or id. */
const project = defineObject(
    {
        name: "project",
        plural: "projects",
        title: t`Projects`,
        scope: space,
        key: "slug",
        fields: { slug: field.string() },
        access: { permissions: { read: none() } },
    },
    undefined,
    { package: NOTES },
);

/** Refuse what the test view never reaches. */
function never(): never {
    throw new TypeError("the test view reaches nothing");
}

test("address an object's file in the store keeping it", () => {
    // look objects up below the test origin
    const detached = ViewMount.detached({
        context: CONTEXT,
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: never,
    });
    const lookup = new ObjectLookup({
        ...detached,
        origin: (path) => ({ url: new URL(path, ORIGIN).href, fetch: never }),
    });

    // address it below its scope and package, as the store serves it
    expect(lookup.address(PROJECT, "icon")).toBe(
        `${ORIGIN}/.destack/space-01996ab0-0000-7000-8000-000000000001/package-01996ab0-0000-7000-8000-000000000002/store/file/space-01996ab0-0000-7000-8000-000000000001/project/project-01996ab0-0000-7000-8000-000000000003/icon`,
    );
});

test("reference an addressed identifier without reading it", async () => {
    // look objects up on a mount that opens no replica
    const lookup = new ObjectLookup(
        ViewMount.detached({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: never,
        }),
    );

    // take the identifier as the view's space's project, which its screen reads and finds missing itself
    const id = "project-01996ab0-0000-7000-8000-000000000003";
    expect(await lookup.resolve(project, id, new AbortController().signal)).toEqual(
        project.reference(CONTEXT.space, id),
    );
});
