import { ViewMount } from "../page/context.ts";
import { none, principal } from "@destack/access";
import { Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { space, user } from "@destack/account/object";
import { defineObject, field, review } from "@destack/object";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { createRoot } from "solid-js";
import { ViewContext } from "../declare/context.ts";
import { ActionHost } from "../page/action.ts";
import { ObjectLookup } from "./lookup.ts";

/** The origin the test view reaches its stores below. */
const ORIGIN = "https://notes--personal--florian.localhost";

/** The origin of the shell a mounted view renders in. */
const SHELL = "https://personal--florian.localhost";

/** What a host gives a view mounted in a test. */
const CONTEXT = ViewContext.parse({
    installation: { id: "installation-01996ab0-0000-7000-8000-00000000f001", name: "home" },
    space: "space-01996ab0-0000-7000-8000-00000000f002",
    account: "account-01996ab0-0000-7000-8000-00000000f003",
    address: "@example",
    view: "notes",
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    link: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    root: "/notes",
    universe: "https://destack.app",
    pages: "https://destack.app",
    catalogs: [],
    locale: "en",
    timeZone: "UTC",
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
});

/** A project in the test space, as its row stores it. */
const PROJECT = {
    scope: "space-01996ab0-0000-7000-8000-000000000001",
    id: "project-01996ab0-0000-7000-8000-000000000003",
};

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

test("address a file version", () => {
    // look objects up below the test origin
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: never,
    });
    const lookup = new ObjectLookup({
        ...mount,
        origin: (path) => ({ url: new URL(path, ORIGIN).href, fetch: never }),
    });

    // expect the scope, package and version in the path
    const file = {
        parts: [],
        size: 0,
        name: "icon.png",
        type: "image/png",
        image: null,
        signature: "a+b/c=",
    };
    expect(lookup.address({ type: project, row: PROJECT }, "icon", file)).toBe(
        `${ORIGIN}/.destack/space-01996ab0-0000-7000-8000-000000000001/package-01996ab0-0000-7000-8000-000000000002/store/file/space-01996ab0-0000-7000-8000-000000000001/project/project-01996ab0-0000-7000-8000-000000000003/icon?v=a%2Bb%2Fc%3D`,
    );
});

test("address a person's file", () => {
    // look objects up below the test origin
    const lookup = new ObjectLookup({
        ...ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: never,
        }),
        origin: (path) => ({ url: new URL(path, ORIGIN).href, fetch: never }),
    });

    // expect the account package in the path
    const row = { scope: "universe", id: "user-01996ab0-0000-7000-8000-000000000004" };
    const file = {
        parts: [],
        size: 0,
        name: "icon.png",
        type: "image/png",
        image: null,
        signature: "a",
    };
    expect(user.reference(row.scope, row.id).packageId).toBe(
        principal.user.typeReference.packageId,
    );
    expect(lookup.address({ type: user, row }, "icon", file)).toBe(
        `${ORIGIN}/.destack/universe/${user.package.id}/store/file/universe/user/${row.id}/icon?v=a`,
    );
});

test("address a mounted view's file at the shell's origin", () => {
    // mount the view in a shell at another origin
    const channel = new MessageChannel();
    const lookup = new ObjectLookup({
        ...ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: never,
            host: {
                kind: "mount",
                origin: SHELL,
                port: channel.port1,
                element: document.createElement("div"),
                url: `${ORIGIN}/main`,
                category: "main",
                panel: null,
            },
        }),
        origin: (path) => ({ url: new URL(path, ORIGIN).href, fetch: never }),
    });

    // expect the shell's origin, which carries the page's cookie
    const file = {
        parts: [],
        size: 0,
        name: "icon.png",
        type: "image/png",
        image: null,
        signature: "a",
    };
    expect(lookup.address({ type: project, row: PROJECT }, "icon", file)).toBe(
        `${SHELL}/.destack/${PROJECT.scope}/${NOTES.id}/store/file/${PROJECT.scope}/project/${PROJECT.id}/icon?v=a`,
    );
});

test("follow an object again within one task", async () => {
    // count the scopes opened by queries still wanted
    const opened: string[] = [];
    const mount = ViewMount.of({
        context: CONTEXT,
        clients: () => new Map(),
        signal: new AbortController().signal,
        open: async (scope, signal) => {
            if (!signal.aborted) {
                opened.push(scope);
            }

            return await new Promise<never>(() => {});
        },
    });
    const lookup = createRoot(() => new ObjectLookup(mount));

    // replace the only reader of the project within one task
    const reference = project.reference(PROJECT.scope, PROJECT.id);
    createRoot((dispose) => {
        lookup.follow(reference);
        dispose();
    });
    createRoot(() => lookup.follow(reference));

    await expect.poll(() => opened).toEqual([PROJECT.scope]);
});

test("reference an identifier without reading it", async () => {
    // look objects up on a mount that opens no replica
    const lookup = new ObjectLookup(
        ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: never,
        }),
    );

    // reference the project in the view's space
    const { signal } = new AbortController();
    const id = "project-01996ab0-0000-7000-8000-000000000003";
    expect(await lookup.resolve(project, id, signal)).toEqual(project.reference(CONTEXT.space, id));

    // reference the review, which its type publishes there, in the universe
    const shared = "review-01996ab0-0000-7000-8000-000000000004";
    expect(await lookup.resolve(review, shared, signal)).toEqual(
        review.reference(Scope.universe.id, shared),
    );
});

test("list the principals again after a failure", async () => {
    // fail the first read of the spaces' principals
    const failure = new Error("connection closed");
    const person = CONTEXT.user;
    vi.spyOn(ActionHost.prototype, "groups").mockResolvedValue([]);
    vi.spyOn(ActionHost.prototype, "principals")
        .mockRejectedValueOnce(failure)
        .mockResolvedValue(person === null ? [] : [person]);
    const choose = vi.spyOn(ActionHost.prototype, "choices").mockResolvedValue([]);
    onTestFinished(() => {
        vi.restoreAllMocks();
    });
    const lookup = new ObjectLookup(
        ViewMount.of({
            context: CONTEXT,
            clients: () => new Map(),
            signal: new AbortController().signal,
            open: never,
        }),
    );
    const localization = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    await expect(lookup.principals(localization)).rejects.toBe(failure);

    // title the principals of the second
    await lookup.principals(localization);
    expect(choose.mock.calls).toEqual([[[person], localization]]);
});
