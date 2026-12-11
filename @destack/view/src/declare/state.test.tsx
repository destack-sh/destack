import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { ViewState } from "./state.ts";

/** Request a page as a browser marks it, by its fetch mode and destination. */
function requested(mode: string, destination: string): Request {
    return new Request("http://notes--home--ada.localhost/", {
        headers: { "sec-fetch-mode": mode, "sec-fetch-dest": destination },
    });
}

/** Refuse as a machine answers a call, by its code, reason and data. */
function refused(code: string, reason: string, data?: Record<string, string | number>): Failure {
    return Failure.parse({
        code,
        reason,
        domain: "@destack/machine",
        message: reason.toLowerCase(),
        ...(data === undefined ? {} : { data }),
    });
}

test("read navigations in tabs and frames", () => {
    // load a page, fetch from one, and load a frame
    expect([
        ViewState.navigation(requested("navigate", "document")),
        ViewState.navigation(requested("cors", "empty")),
        ViewState.navigation(requested("navigate", "iframe")),
    ]).toEqual(["document", undefined, "frame"]);
});

test("read the state and the request of a failure", () => {
    // refuse for a view's grant, for a step-up, for a role, and as a signed out person
    const failures = [
        refused("FORBIDDEN", "VIEW_GRANT_DENIED", { installation: "tasks" }),
        refused("UNAUTHORIZED", "ASSURANCE_UNAUTHENTICATED", { assurance: 2 }),
        refused("FORBIDDEN", "PERMISSION_DENIED"),
        refused("UNAUTHORIZED", "SESSION_UNAUTHENTICATED"),
    ];

    expect(failures.map((failure) => [ViewState.of(failure), ViewState.request(failure)])).toEqual([
        ["ungranted", { installation: "tasks" }],
        ["unauthorized", { assurance: "2" }],
        ["forbidden", undefined],
        ["unauthorized", undefined],
    ]);
});

test("show only a missing page or object as missing", () => {
    // miss the address's screen, the addressed object, then a type and a scope inside the page
    const failures = [
        refused("NOT_FOUND", "SCREEN_NOT_FOUND"),
        refused("NOT_FOUND", "OBJECT_NOT_FOUND"),
        refused("NOT_FOUND", "TYPE_NOT_FOUND"),
        refused("NOT_FOUND", "SCOPE_NOT_FOUND"),
    ];

    expect(failures.map((failure) => ViewState.of(failure))).toEqual([
        "not-found",
        "not-found",
        "failed",
        "failed",
    ]);
});
