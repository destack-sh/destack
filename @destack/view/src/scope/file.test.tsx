import { principal } from "@destack/access";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { SOURCE_LOCALE, Localization } from "@destack/locale";
import { Digest } from "@destack/schema";
import { ObjectReference, Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import type { ViewContext } from "../declare/context.ts";
import { ActionRegistry } from "../page/action.ts";
import { renderView } from "../page/mount.ts";
import { useFileAddress } from "./file.ts";

/** The origin the test page reaches its stores below. */
const ORIGIN = "https://notes--personal--florian.localhost";

/** What a host gives a view mounted in a test. */
const CONTEXT: ViewContext = {
    installation: "installation-notes",
    space: "space-personal",
    account: "account-florian",
    address: "@example",
    view: "notes",
    objects: {},
    build: Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    base: "",
    universe: "https://destack.app",
    catalogs: [],
    user: principal.user.reference(Scope.universe.id, "user-01996ab0-0000-7000-8000-000000000001"),
};

/** Show the address of a project's icon. */
function ProjectIcon() {
    const address = useFileAddress();
    const project = ObjectReference.parse({
        packageId: "package-01996ab0-0000-7000-8000-000000000002",
        type: "project",
        scope: "space-01996ab0-0000-7000-8000-000000000001",
        id: "project-01996ab0-0000-7000-8000-000000000003",
    });

    return <p>{address(project, "icon")}</p>;
}

/** Refuse what the test view never reaches. */
function never(): never {
    throw new TypeError("the test view reaches nothing");
}

test("address an object's file in the store keeping it", async () => {
    // mount the view below the test origin
    await using simulation = testSimulation();
    const element = document.createElement("div");
    const dispose = renderView(ProjectIcon, element, {
        package: import.meta.destack.package,
        actions: new ActionRegistry(),
        mount: {
            context: CONTEXT,
            signal: new AbortController().signal,
            clients: () => new Map(),
            packages: new Map(),
            open: never,
            origin: (path) => ({ url: new URL(path, ORIGIN).href, fetch: never }),
            connect: never,
            host: null,
        },
        localization: Localization.of(SOURCE_LOCALE, []),
        environment: new BrowserSimulation(simulation).environment("view"),
    });
    const address = element.textContent;
    dispose();

    // address it below its scope and package, as the store serves it
    expect(address).toBe(
        `${ORIGIN}/.destack/space-01996ab0-0000-7000-8000-000000000001/package-01996ab0-0000-7000-8000-000000000002/store/file/space-01996ab0-0000-7000-8000-000000000001/project/project-01996ab0-0000-7000-8000-000000000003/icon`,
    );
});
