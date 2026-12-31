import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object";
import { expect, onTestFinished, test, vi } from "@destack/test";
import {
    createSignal,
    flush,
    type JSX,
    type ReloadRelease,
    ReloadReleasesContext,
    ViewMountContext,
} from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { ViewError } from "@destack/view/error";
import { framedMount, render, testBrowser, testMount } from "@destack/view/test";
import { PageWaiting, ViewErrored, ViewLoading, ViewStateRoot } from "./index.ts";

/** Draw a failure's state with a retry that counts its calls. */
function draw(failure: Failure): { readonly container: HTMLElement; readonly retries: number[] } {
    const retries: number[] = [];
    const { container } = render(() => (
        <ViewErrored failure={failure} retry={() => retries.push(retries.length)} />
    ));

    return { container, retries };
}

test("draw each state's text and way out", () => {
    // draw one failure for each state a person meets
    const failures = [
        Failure.http("NOT_FOUND", "page 'x' not found"),
        Failure.http("UNAUTHORIZED", "authentication required"),
        Failure.parse({
            code: "UNAUTHORIZED",
            reason: "SESSION_UNAUTHENTICATED",
            domain: "@destack/account",
            message: "authentication required: the session ended",
        }),
        ...[
            ObjectError.of(
                "BUILD_CONFLICT",
                "cannot run build 'build-1': a later page runs build 'build-2'",
            ),
            ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it starts", {
                retryAfter: 60_000,
            }),
            ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down"),
            ObjectError.of("OBJECT_NOT_FOUND", "object 'note-1' not found"),
        ].map((each) => Failure.of(each)),
    ];

    // expect each state's text and role
    expect(
        failures.map((failure) => {
            const { container } = draw(failure);
            const place = container.querySelector("[role=alert], [role=status]");

            return [
                container.textContent,
                place?.getAttribute("role"),
                place?.getAttribute("aria-busy") ?? null,
            ];
        }),
    ).toEqual([
        ["Page not foundThe link may be wrong, or the page was deleted.Go to start", "alert", null],
        ["Sign inSign in to see this page.Sign in", "alert", null],
        ["You are signed outSign in to continue.Sign in", "alert", null],
        ["New versionReload the page to get it.Reload", "alert", null],
        ["Starting", "status", "true"],
        ["Not available right nowTry again in a moment.Try again", "alert", null],
        ["Page not foundDeleted, or no longer shared with you.Go to start", "alert", null],
    ]);
});

test("show a waiting page offline", () => {
    // take the browser offline, then online
    let isOnline = false;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => isOnline });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "onLine"));
    const { container } = render(() => <PageWaiting />);
    const offline = container.textContent;
    isOnline = true;
    globalThis.dispatchEvent(new Event("online"));
    flush();

    expect([offline, container.textContent]).toEqual([
        "OfflineThis shows once you are back online.",
        "Starting\u00a0",
    ]);
});

test("describe a recovering failure", () => {
    // draw a passing, an unexpected and a lasting failure
    const failures = [
        ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down"),
        new Error("broken"),
        ObjectError.of("DATABASE_UNAVAILABLE", "database 'notes' is unavailable: it failed"),
    ];
    const drawn = failures.map((failure) => {
        const { container } = render(() => (
            <ViewErrored failure={Failure.of(failure)} retry={null} />
        ));

        return container.textContent;
    });

    expect(drawn).toEqual([
        "Not available right nowTrying again…",
        "Something went wrongTrying again…",
        "Not available right nowSomething stopped in your browser.Reload",
    ]);
});

test("retry a passing failure on try again", () => {
    // press try again on a failure that may pass
    const { container, retries } = draw(
        Failure.of(
            ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down"),
        ),
    );
    container.querySelector("button")?.click();

    expect(retries).toEqual([0]);
});

/** The failure of a page whose device a page of a newer build took. */
const REPLACED = Failure.parse({
    code: "CONFLICT",
    reason: "BUILD_CONFLICT",
    domain: "@destack/object",
    message: "cannot lead device 'notes': a later page runs build 'build-2'",
});

/** Fail as such a page does. */
function Replaced(): JSX.Element {
    throw Failure.error(REPLACED);
}

test("load a page a new version broke again, and leave a view in a shell", () => {
    // break a view in a shell, then a page of its own, and serve each a new version
    const browser = testBrowser();
    const reloaded = vi.spyOn(browser.navigation, "reload").mockImplementation(() => undefined);
    const reloads = [framedMount(null), testMount(null)].map((mount) => {
        const [releases, setReleases] = createSignal<readonly ReloadRelease[]>([]);
        render(
            () => (
                <ViewMountContext value={() => mount}>
                    <ReloadReleasesContext value={releases}>
                        <ViewStateRoot>
                            <Replaced />
                        </ViewStateRoot>
                    </ReloadReleasesContext>
                </ViewMountContext>
            ),
            { environment: browser },
        );
        const before = reloaded.mock.calls.length;
        setReleases([{ package: null, version: "2026.12.2" }]);
        flush();

        return [before, reloaded.mock.calls.length];
    });

    expect(reloads).toEqual([
        [0, 0],
        [0, 1],
    ]);
});

test("load the page again for a failed device", () => {
    // press the button on the failure of the page's device
    const browser = testBrowser();
    const reloaded = vi.spyOn(browser.navigation, "reload").mockImplementation(() => undefined);
    const retries: number[] = [];
    const failure = Failure.of(
        ObjectError.of(
            "DATABASE_UNAVAILABLE",
            "database 'notes' is unavailable: its worker failed",
        ),
    );
    const { container } = render(
        () => <ViewErrored failure={failure} retry={() => retries.push(retries.length)} />,
        { environment: browser },
    );
    container.querySelector("button")?.click();

    expect({
        text: container.textContent,
        reloads: reloaded.mock.calls.length,
        retries,
    }).toEqual({
        text: "Not available right nowSomething stopped in your browser.Reload",
        reloads: 1,
        retries: [],
    });
});

test("request what the person lifts on continue", () => {
    // refuse a view for a missing grant
    const refusal = Failure.parse({
        code: "FORBIDDEN",
        reason: "VIEW_GRANT_DENIED",
        domain: "@destack/machine",
        message: "view of 'tasks' is forbidden",
        data: { installation: "tasks" },
    });

    // continue from the state, on the page
    const consented: string[] = [];
    const consenting = {
        ...framedMount(null),
        consent: (each: Failure) => consented.push(each.reason) > 0,
    };
    const { container } = render(() => (
        <ViewMountContext value={() => consenting}>
            <ViewErrored failure={refusal} retry={() => {}} />
        </ViewMountContext>
    ));
    container.querySelector("button")?.click();

    // request the grant once
    expect([container.textContent, consented]).toEqual([
        "This app needs your permissionAllow it to open the page.Continue",
        ["VIEW_GRANT_DENIED"],
    ]);
});

test("confirm the person on continue", () => {
    // refuse a call for a recent sign-in
    const data = {
        permission: {
            packageId: "package-01996ab0-0000-7000-8000-0000000000f1",
            type: "backup",
            name: "restore",
        },
        scope: "space-1",
        objectId: null,
        assurance: 2,
        maxAge: 900_000,
    };
    const refusal = Failure.parse({
        code: "UNAUTHORIZED",
        reason: "ASSURANCE_UNAUTHENTICATED",
        domain: "@destack/access",
        message: "authentication required: the sign-in is too old",
        data,
    });

    // continue from the state, on the page
    const consented: (Record<string, string> | undefined)[] = [];
    const consenting = {
        ...framedMount(null),
        consent: (each: Failure) => consented.push(ViewState.request(each)) > 0,
    };
    const { container } = render(() => (
        <ViewMountContext value={() => consenting}>
            <ViewErrored failure={refusal} retry={() => {}} />
        </ViewMountContext>
    ));
    container.querySelector("button")?.click();

    // request the sign-in once
    expect([container.textContent, consented]).toEqual([
        "Confirm it’s youSign in again to continue.Continue",
        [{ assurance: "2", "max-age": "900000" }],
    ]);
});

test("sign in again on the page for a revoked session", () => {
    // end the person's session
    const refusal = Failure.parse({
        code: "UNAUTHORIZED",
        reason: "SESSION_UNAUTHENTICATED",
        domain: "@destack/account",
        message: "authentication required: the person's session revoked",
    });

    // sign in from the drawn state
    const consented: (Record<string, string> | undefined)[] = [];
    const consenting = {
        ...framedMount(null),
        consent: (each: Failure) => consented.push(ViewState.request(each)) > 0,
    };
    const { container } = render(() => (
        <ViewMountContext value={() => consenting}>
            <ViewErrored failure={refusal} retry={() => {}} />
        </ViewMountContext>
    ));
    container.querySelector("button")?.click();

    // ask for a fresh sign-in once
    expect([container.textContent, consented]).toEqual([
        "You are signed outSign in to continue.Sign in",
        [{ assurance: "1" }],
    ]);
});

/** Leave a missing page by its button, returning the button's text and the path after. */
function leave(): readonly [string | null | undefined, string] {
    // draw a missing page in the test's tab and press its way out
    const browser = testBrowser();
    const missing = Failure.http("NOT_FOUND", "page 'gone' not found");
    const { container } = render(
        () => (
            <ViewMountContext value={() => framedMount(null)}>
                <ViewErrored failure={missing} retry={() => {}} />
            </ViewMountContext>
        ),
        { environment: browser },
    );
    const button = container.querySelector("button");
    button?.click();

    return [button?.textContent, new URL(browser.navigation.currentEntry.url).pathname];
}

test("leave a missing page back where the person came from", () => {
    // open the missing page from another
    const { navigation } = testBrowser();
    navigation.navigate("/notes");
    navigation.navigate("/notes/gone");

    expect(leave()).toEqual(["Go back", "/notes"]);
});

test("leave a missing first page to the view's start", () => {
    // open the missing page first
    const { navigation } = testBrowser();
    navigation.navigate("/notes/gone", { history: "replace" });

    expect(leave()).toEqual(["Go to start", "/"]);
});

test("hold the place while loading", () => {
    // draw the empty, busy place
    const { container } = render(() => <ViewLoading />);

    expect(container.firstElementChild?.getAttribute("aria-busy")).toBe("true");
});

test("draw a page-wide failure that reaches the root", () => {
    // end the session below the kit's root
    const revoked = Failure.http("UNAUTHORIZED", "authentication required: the session revoked");
    const Failing = () => {
        throw Failure.error(revoked);
    };
    const shown = render(() => (
        <ViewStateRoot>
            <Failing />
        </ViewStateRoot>
    )).container.textContent;

    // expect the drawn state's text
    expect(shown).toEqual(draw(revoked).container.textContent);
});

test("follow the network while a server does not answer", () => {
    // lose a module's server while the computer is online
    const lost = Failure.of(ViewError.of("MODULE_UNREACHABLE", "could not load '/board.js'"));
    const { container } = render(() => <ViewErrored failure={lost} retry={null} />);
    const texts = [container.textContent];

    // disconnect the computer, then connect it
    for (const change of ["offline", "online"]) {
        globalThis.dispatchEvent(new Event(change));
        flush();
        texts.push(container.textContent);
    }

    const answerless = "Cannot reach DestackTrying again…Reload";
    expect(texts).toEqual([
        answerless,
        "Cannot reach DestackCheck your internet connection.Reload",
        answerless,
    ]);
});
