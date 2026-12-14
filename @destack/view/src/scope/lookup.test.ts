import { ViewMount } from "../page/context.ts";
import { principal } from "@destack/access";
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
