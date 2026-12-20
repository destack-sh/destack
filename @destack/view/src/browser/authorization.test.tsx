import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { Failure } from "@destack/error";
import type { JsonValue } from "@destack/schema";
import { PageAuthorization } from "./authorization.ts";

/** The page's origin, which serves the request. */
const ROOT = "https://notes--home--ada.destack.space";

/** Mark the page as inside or outside its person's gesture until the test finishes. */
function activate(isActive: boolean): void {
    Object.defineProperty(navigator, "userActivation", { value: { isActive }, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "userActivation"));
}

/** A refusal the machine answers a call with. */
function refused(reason: string, data?: JsonValue): Failure {
    return Failure.parse({
        code: "FORBIDDEN",
        reason,
        domain: "@destack/object",
        message: reason.toLowerCase(),
        ...(data === undefined ? {} : { data }),
    });
}

test("request a missing permission, sign-in or consent", () => {
    // refuse a call for a grant, a step-up, a launch's consent, and another reason
    const permission = {
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "setting",
        name: "write",
    };
    const asks = [
        refused("GRANT_DENIED", {
            permission,
            scope: "space-1",
            objectId: null,
            grant: "grant-00000000-0000-7000-8000-000000000001",
        }),
        refused("ASSURANCE_UNAUTHENTICATED", {
            permission,
            scope: "space-1",
            objectId: null,
            assurance: 2,
            maxAge: 900_000,
        }),
        refused("VIEW_GRANT_DENIED", { installation: "tasks" }),
        refused("AGENT_GRANT_DENIED", { installation: "tasks" }),
        refused("PERMISSION_DENIED"),
    ].map((refusal) => PageAuthorization.url(refusal, ROOT, "/editor?note=1"));

    // request through the origin's request path, returning to the page
    expect(asks).toEqual([
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&package=${permission.packageId}&type=setting&name=write`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&assurance=2&max-age=900000`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&installation=tasks`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&agents=tasks`,
        undefined,
    ]);
});

test("request a refusal on the page in the person's gesture alone", async () => {
    // open the page at a note
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const tab = new BrowserSimulation(simulation).environment("tab");
    tab.navigation.navigate(`${ROOT}/editor?note=1`);
    const authorization = new PageAuthorization(ROOT, "session", tab);
    const refusal = refused("VIEW_GRANT_DENIED", { installation: "tasks" });

    // leave the refusal outside a gesture, then request it on the page within one
    activate(false);
    authorization.request(refusal);
    const outside = tab.navigation.currentEntry.url;
    activate(true);
    authorization.request(refusal);

    // stay on the page, then go to the request, which returns to the note
    expect([outside, tab.navigation.currentEntry.url]).toEqual([
        `${ROOT}/editor?note=1`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&installation=tasks`,
    ]);
});
