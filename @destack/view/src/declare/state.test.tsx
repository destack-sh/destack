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
function refused(code: string, reason: string, data?: Record<string, unknown>): Failure {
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
        refused("UNAUTHORIZED", "ASSURANCE_UNAUTHENTICATED", {
            permission: {
                packageId: "package-01996ab0-0000-7000-8000-0000000000f1",
                type: "note",
                name: "archive",
            },
            scope: "space-1",
            objectId: "note-1",
            assurance: 2,
        }),
        refused("FORBIDDEN", "PERMISSION_DENIED"),
        refused("UNAUTHORIZED", "SESSION_UNAUTHENTICATED"),
    ];

    expect(failures.map((failure) => [ViewState.of(failure), ViewState.request(failure)])).toEqual([
        ["ungranted", { installation: "tasks" }],
        ["unconfirmed", { assurance: "2" }],
        ["forbidden", undefined],
        ["unauthorized", { assurance: "1" }],
    ]);
});

test("read the state of a version mismatch", () => {
    // refuse for a newer build, a newer app, a newer Home, an older app, unfit data and an older computer
    const failures = [
        refused("CONFLICT", "BUILD_CONFLICT"),
        refused("CONFLICT", "FRAME_FORMAT_CONFLICT"),
        refused("CONFLICT", "SESSION_CONFLICT"),
        refused("NOT_IMPLEMENTED", "DECLARATION_UNSUPPORTED"),
        refused("BAD_REQUEST", "FRAME_FORMAT_UNSUPPORTED"),
        refused("PRECONDITION_FAILED", "MIGRATION_BLOCKED"),
        refused("PRECONDITION_FAILED", "PLAN_BLOCKED"),
        refused("NOT_IMPLEMENTED", "STORE_FORMAT_UNSUPPORTED"),
    ];

    // expect a reload for the newer versions, an update for the older ones, and the data named
    expect(failures.map((failure) => ViewState.of(failure))).toEqual([
        "outdated",
        "outdated",
        "outdated",
        "unsupported",
        "unsupported",
        "incompatible",
        "incompatible",
        "old-computer",
    ]);
});

test("read the failures of an outdated page", () => {
    // lose the worker's engine, and refuse a type and a plan, on a current page and an older one
    const failures = [
        refused("SERVICE_UNAVAILABLE", "DATABASE_UNAVAILABLE"),
        refused("NOT_IMPLEMENTED", "DECLARATION_UNSUPPORTED"),
        refused("PRECONDITION_FAILED", "PLAN_BLOCKED"),
    ];
    const states = failures.map((failure) =>
        [false, true].map((isOutdated) =>
            ViewState.of(Failure.of(ViewState.error(Failure.error(failure), isOutdated))),
        ),
    );
    expect(states).toEqual([
        ["unavailable", "outdated"],
        ["unsupported", "outdated"],
        ["incompatible", "outdated"],
    ]);
});

test("read the state of an outage", () => {
    // lose the page's server, the machine of a space, and a service
    const failures = [
        refused("SERVICE_UNAVAILABLE", "FETCH_UNAVAILABLE"),
        refused("SERVICE_UNAVAILABLE", "MACHINE_UNAVAILABLE"),
        refused("SERVICE_UNAVAILABLE", "SERVER_UNAVAILABLE"),
    ];

    expect(failures.map((failure) => ViewState.of(failure))).toEqual([
        "unreachable",
        "offline",
        "unavailable",
    ]);
});

test("describe a server without an answer", () => {
    // read the words with and without a network, as the page tries again or not
    const described = [false, true].flatMap((isOnline) =>
        [false, true].map(
            (isRecovering) =>
                ViewState.description("unreachable", { isRecovering, isOnline })?.source,
        ),
    );

    expect(described).toEqual([
        "Check your internet connection.",
        "Check your internet connection.",
        "Try again in a moment.",
        "Trying again…",
    ]);
});
