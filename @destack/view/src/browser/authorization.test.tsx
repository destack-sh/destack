import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { Failure } from "@destack/error";
import type { JsonValue } from "@destack/schema";
import { PageAuthorization } from "./authorization.ts";
import { RETRY } from "../scope/sync.ts";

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
        refused("PERMISSION_DENIED"),
    ].map((refusal) => PageAuthorization.url(refusal, ROOT, "/editor?note=1"));

    // request through the origin's request path, returning to the page
    expect(asks).toEqual([
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&package=${permission.packageId}&type=setting&name=write`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&assurance=2&max-age=900000`,
        `${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&installation=tasks`,
        undefined,
    ]);
});

test("request a refusal on the page in the person's gesture alone", async () => {
    // open the page at a note
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const browser = new BrowserSimulation(simulation, { url: `${ROOT}/editor?note=1` });
    const tab = browser.environment("tab");
    const authorization = new PageAuthorization(ROOT, "session", tab);
    const refusal = refused("VIEW_GRANT_DENIED", { installation: "tasks" });

    // leave the refusal outside a gesture, then request it on the page within one
    activate(false);
    const read = () => [tab.navigation.currentEntry.url, tab.storage.session.getItem(RETRY)];
    authorization.request(refusal, "change-1");
    const outside = read();
    activate(true);
    authorization.request(refusal, "change-1");

    // stay on the page, then go to the request, which returns to the note and its change
    expect([outside, read()]).toEqual([
        [`${ROOT}/editor?note=1`, null],
        [`${ROOT}/.destack/request?return=%2Feditor%3Fnote%3D1&installation=tasks`, "change-1"],
    ]);
});
