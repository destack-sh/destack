import { CONSENT_EVENT } from "../page/context.ts";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { Failure } from "@destack/error";
import type { JsonValue } from "@destack/schema";
import { AUTHORIZE_WINDOW } from "../declare/state.ts";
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

test("send a refused call again once authorized", async () => {
    // refuse the first call, accept the second
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const tab = new BrowserSimulation(simulation).environment("tab");
    const sent: (string | null)[] = [];
    const refusal = refused("ASSURANCE_UNAUTHENTICATED", {
        permission: {
            packageId: "package-01996ab0-0000-7000-8000-000000000001",
            type: "setting",
            name: "write",
        },
        scope: "space-1",
        objectId: null,
        assurance: 2,
    });
    const network = {
        ...tab.network,
        fetch: async (request: Request) => {
            sent.push(request.headers.get("authorization"));

            return sent.length === 1
                ? Response.json(refusal, { status: 401 })
                : Response.json({ isDone: true });
        },
    };

    // answer from the opened window
    const frame = document.createElement("iframe");
    onTestFinished(() => frame.remove());
    const open = window.open.bind(window);
    onTestFinished(() => void (window.open = open));
    const opened: string[] = [];
    window.open = (url) => {
        opened.push(String(url));
        document.body.append(frame);
        const source = frame.contentWindow;
        const data = { destack: AUTHORIZE_WINDOW };
        queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data, source })));

        return source;
    };

    // call with a session in the person's gesture
    activate(true);
    const authorization = new PageAuthorization(ROOT, "session", { ...tab, network });
    const consents: string[] = [];
    authorization.consents.addEventListener(CONSENT_EVENT, (event) => consents.push(event.type));
    const response = await authorization.fetch(new Request(`${ROOT}/call`));

    // open the request in a window that closes itself after, telling the page of the consent
    expect({ status: response.status, sent, opened, consents }).toEqual({
        status: 200,
        sent: ["Bearer session", "Bearer session"],
        opened: [`${ROOT}/.destack/request?return=%2F.destack%2Frequest%2Fclose&assurance=2`],
        consents: [CONSENT_EVENT],
    });
});

test("leave a refusal outside a gesture to the page", async () => {
    // refuse every call, opening no window
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const tab = new BrowserSimulation(simulation).environment("tab");
    const refusal = refused("VIEW_GRANT_DENIED", { installation: "tasks" });
    const network = {
        ...tab.network,
        fetch: async () => Response.json(refusal, { status: 403 }),
    };
    const open = window.open.bind(window);
    onTestFinished(() => void (window.open = open));
    const opened: string[] = [];
    window.open = (url) => {
        opened.push(String(url));

        return null;
    };

    // call outside the person's gesture
    activate(false);
    const authorization = new PageAuthorization(ROOT, null, { ...tab, network });
    const consents: string[] = [];
    authorization.consents.addEventListener(CONSENT_EVENT, (event) => consents.push(event.type));
    const response = await authorization.fetch(new Request(`${ROOT}/call`));

    // answer the refusal as it came, as a browser would block the window
    expect({
        status: response.status,
        reason: (await Failure.read(response)).reason,
        opened,
        consents,
    }).toEqual({
        status: 403,
        reason: "VIEW_GRANT_DENIED",
        opened: [],
        consents: [],
    });
});
