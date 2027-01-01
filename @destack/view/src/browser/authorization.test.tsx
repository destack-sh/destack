import { expect, onTestFinished, test, vi } from "@destack/test";
import { RequestId } from "@destack/sync";
import { testSimulation } from "@destack/test/world";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { Failure } from "@destack/error";
import { argument, plural, t } from "@destack/locale";
import { type JsonValue, schema } from "@destack/schema";
import { PageAuthorization } from "./authorization.ts";
import type { ConfirmationRequest } from "../declare/confirmation.ts";
import { ViewState } from "../declare/state.ts";
import { activate } from "../test/activation.ts";
import type { ElevatedMutation } from "@destack/object/client";
import { defineObject, field, type ObjectType } from "@destack/object";

/** The page's origin, which serves the request. */
const ROOT = "https://notes--home--ada.destack.space";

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
    ].map((each) => {
        const request = ViewState.request(each);

        return request && PageAuthorization.url(request, ROOT, "/editor?note=1");
    });

    // request through the origin's request path, returning to the page
    expect(asks).toEqual([
        `${ROOT}/.destack/request?package=${permission.packageId}&type=setting&name=write&return=%2Feditor%3Fnote%3D1`,
        `${ROOT}/.destack/request?assurance=2&max-age=900000&return=%2Feditor%3Fnote%3D1`,
        `${ROOT}/.destack/request?installation=tasks&return=%2Feditor%3Fnote%3D1`,
        undefined,
    ]);
});

/** A card a page deletes. */
const card = defineObject({
    name: "card",
    plural: "cards",
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    fields: { title: field.string() },
});

/** The scope whose card the page deletes. */
const SCOPE = "space-1";

/** The refusal of an elevated call. */
const STEP_UP = refused("ASSURANCE_UNAUTHENTICATED", {
    permission: { packageId: card.package.id, type: card.name, name: "delete" },
    scope: SCOPE,
    objectId: null,
    assurance: 2,
    maxAge: 900_000,
});

/** The elevated call as its page made it. */
const DELETION: ElevatedMutation = {
    scope: SCOPE,
    calls: [
        {
            type: card.typeReference,
            method: "delete",
            input: { id: "card-1" },
            release: "2026.12.0",
            edition: 1,
        },
    ],
};

/** The identifier the page sends the call under. */
const MUTATION = "019f7480-0000-7000-8000-000000000001";

/** Open a tab whose pages authorize their calls. */
function openTab() {
    // answer the requests its pages leave for
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const tab = new BrowserSimulation(simulation, { url: `${ROOT}/editor?note=1` }).environment(
        "tab",
    );
    const { navigation, storage } = tab;
    activate(true);

    // load a page at an address, answering what it sends
    const load = async (address: string, objects: readonly ObjectType[] = [card]) => {
        navigation.navigate(address);
        const page = new PageAuthorization(ROOT, null, "notes", tab);
        page.navigate();

        return { page, sending: page.redeem(await page.returned, objects) };
    };

    // return from the request of the current address as its sign-in does
    const back = () => {
        const { searchParams } = new URL(navigation.currentEntry.url);
        const address = new URL(searchParams.get("return") ?? "/", ROOT);
        address.searchParams.set("confirmation", searchParams.get("confirmation") ?? "");

        return address.href;
    };
    const left = () => ({
        url: navigation.currentEntry.url,
        isStored: storage.session.getItem("destack.confirmation.notes") !== null,
    });

    return { tab, load, back, left };
}

test("send a confirmed call once at its page", async () => {
    // leave the page for the sign-in, then return and load the page again
    const { load, back, left } = openTab();
    vi.spyOn(RequestId, "create").mockReturnValue(MUTATION);
    const { page } = await load(`${ROOT}/editor?note=1`);
    const isLeaving = page.request(STEP_UP, DELETION);
    const address = back();
    const returned = await load(address);
    const shown = left();
    const again = await load(address);

    expect({ isLeaving, sent: returned.sending, shown, again: again.sending }).toEqual({
        isLeaving: true,
        sent: { ...DELETION, mutation: MUTATION },
        shown: { url: `${ROOT}/editor?note=1`, isStored: false },
        again: undefined,
    });
});

test("send nothing without the page's own confirmation", async () => {
    // return without a confirmation, then with another one
    const { load, back, left } = openTab();
    const ask = async () => {
        const { page } = await load(`${ROOT}/editor?note=1`);
        page.request(STEP_UP, DELETION);

        return back();
    };
    await ask();
    const canceled = await load(`${ROOT}/history`);
    const removed = left();
    const other = await ask();
    await ask();
    const mistaken = await load(other);

    expect([canceled.sending, removed, mistaken.sending, left()]).toEqual([
        undefined,
        { url: `${ROOT}/history`, isStored: false },
        undefined,
        { url: `${ROOT}/editor?note=1`, isStored: false },
    ]);
});

test("read a confirmation once", async () => {
    // return with an entry the page cannot read
    const { tab, load, back, left } = openTab();
    const { page } = await load(`${ROOT}/editor?note=1`);
    page.request(STEP_UP, DELETION);
    const address = back();
    tab.storage.session.setItem("destack.confirmation.notes", "{}");
    const unreadable = await load(address).then(
        () => "read",
        (error: unknown) => (error instanceof schema.Error ? "invalid" : error),
    );
    const { isStored } = left();
    const again = await load(address);

    expect([unreadable, isStored, again.sending]).toEqual(["invalid", false, undefined]);
});

test("leave a confirmation to the view that waits", async () => {
    // return to a page whose own view opens no cards, then open the view that does
    const { tab, load, back, left } = openTab();
    vi.spyOn(RequestId, "create").mockReturnValue(MUTATION);
    const { page } = await load(`${ROOT}/editor?note=1`);
    page.request(STEP_UP, DELETION);
    const other = await load(back(), []);
    const waiting = left().isStored;
    const view = new PageAuthorization(ROOT, null, "notes", tab);
    const sending = view.redeem(await other.page.returned, [card]);

    expect([other.sending, waiting, sending, left().isStored]).toEqual([
        undefined,
        true,
        { ...DELETION, mutation: MUTATION },
        false,
    ]);
});

test("stay on the page outside a gesture", async () => {
    // refuse a call after the person's gesture, and in a page that reaches no shell
    const { tab, load, left } = openTab();
    const { page } = await load(`${ROOT}/editor?note=1`);
    activate(false);
    const outside = page.request(STEP_UP, DELETION);
    activate(true);
    const hosted = new PageAuthorization(ROOT, null, "notes", tab).request(STEP_UP, DELETION);

    expect([outside, hosted, left()]).toEqual([
        false,
        false,
        { url: `${ROOT}/editor?note=1`, isStored: false },
    ]);
});

test("leave through the shell as the view's installation", async () => {
    // request from a framed view, whose shell's page leaves
    const { load, back, left } = openTab();
    const { page: shell } = await load(`${ROOT}/tasks/board`);
    const frame = new BrowserSimulation(testSimulation()).environment("frame");
    const framed = new PageAuthorization(ROOT, async () => "session", "tasks", frame);
    const requests: ConfirmationRequest[] = [];
    const shown = Promise.withResolvers<string | null>();
    framed.connect((request) => {
        requests.push(request);
        shell.forward({ ...request, installation: "mail" }, "tasks");
    }, shown.promise);
    framed.request(STEP_UP, { scope: SCOPE, change: "change-1" });
    const query = Object.fromEntries(new URL(left().url).searchParams);

    // return to the view, beside one that requested nothing
    const { page: returned } = await load(back());
    const other = returned.redeem(await returned.returned, [card]);
    shown.resolve(await returned.returned);
    const sending = framed.redeem(await framed.returned, []);

    // request again without a gesture
    activate(false);
    returned.forward({ assurance: "2" }, "tasks");

    const [{ confirmation } = {}] = requests;
    expect({ requests, query, other, sending, left: left().url }).toEqual({
        requests: [{ assurance: "2", "max-age": "900000", confirmation }],
        query: {
            return: "/tasks/board",
            installation: "tasks",
            assurance: "2",
            "max-age": "900000",
            confirmation,
        },
        other: undefined,
        sending: { scope: SCOPE, change: "change-1" },
        left: `${ROOT}/tasks/board`,
    });
});
