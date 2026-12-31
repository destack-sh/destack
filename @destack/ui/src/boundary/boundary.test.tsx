import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import {
    ActionRegistry,
    Boundary,
    createMemo,
    createSignal,
    Errored,
    flush,
    type JSX,
    reload,
} from "@destack/view";
import { render } from "@destack/view/test";
import { AsyncBoundary, BoundaryFailure } from "./index.ts";
import { OverlayFailure } from "../overlay-failure/index.ts";

/** Fail with a failure of a code, as a refused call does. */
function Refused(properties: { readonly code: "FORBIDDEN" | "UNAUTHORIZED" }): never {
    throw Failure.error(Failure.http(properties.code, `refused as ${properties.code}`));
}

test("show a failure in place, and pass on the view's failures", () => {
    // fail two boundaries, next to one that draws
    const { container } = render(() => (
        <Errored
            fallback={(failure) => <p data-slot="view-failure">{Failure.of(failure()).code}</p>}
        >
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <Refused code="FORBIDDEN" />
            </Boundary>
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <span>drawn</span>
            </Boundary>
        </Errored>
    ));
    const { container: signedOut } = render(() => (
        <Errored
            fallback={(failure) => <p data-slot="view-failure">{Failure.of(failure()).code}</p>}
        >
            <Boundary ungranted="ask" fallback={BoundaryFailure}>
                <Refused code="UNAUTHORIZED" />
            </Boundary>
        </Errored>
    ));

    // expect a mark, the drawn neighbour, and the view's failure
    expect([
        container.querySelector("[data-slot=boundary-failure]")?.getAttribute("aria-label"),
        container.textContent,
        signedOut.querySelector("[data-slot=view-failure]")?.textContent,
    ]).toEqual(["No access", "No accessdrawn", "UNAUTHORIZED"]);
});

/** Render the view's failure by its code. */
function ViewFailure(failure: () => unknown): JSX.Element {
    return <p data-slot="view-failure">{Failure.of(failure()).code}</p>;
}

/** Fail as a view whose installation lacks its grant, which the person may lift. */
function Ungranted(): never {
    throw Failure.error({
        ...Failure.http("FORBIDDEN", "the view's grant is missing"),
        reason: "VIEW_GRANT_DENIED",
        data: { installation: "pages" },
    });
}

test("keep an overlay's missing grant in it, and pass on a sign-out", () => {
    // fail an overlay without its grant, and another signed out
    const { container } = render(() => (
        <Errored fallback={ViewFailure}>
            <Boundary ungranted="show" fallback={OverlayFailure}>
                <Ungranted />
            </Boundary>
        </Errored>
    ));
    const { container: signedOut } = render(() => (
        <Errored fallback={ViewFailure}>
            <Boundary ungranted="show" fallback={OverlayFailure}>
                <Refused code="UNAUTHORIZED" />
            </Boundary>
        </Errored>
    ));

    // expect the overlay's row, and the view's failure for the sign-out
    expect([
        container.querySelector("[data-slot=overlay-failure]")?.textContent,
        container.querySelector("[data-slot=view-failure]"),
        signedOut.querySelector("[data-slot=view-failure]")?.textContent,
    ]).toEqual(["No accessTry again", null, "UNAUTHORIZED"]);
});

/** Fail as a call of a page that a later one replaced. */
function Outdated(): never {
    throw Failure.error({
        ...Failure.http("CONFLICT", "cannot lead device: a later page runs"),
        reason: "BUILD_CONFLICT",
    });
}

test("reload an outdated overlay", async () => {
    // fail an overlay on a page whose reload is handled
    let reloads = 0;
    const actions = new ActionRegistry();
    actions.handle(reload, { run: () => void (reloads += 1) });
    const { container } = render(
        () => (
            <Boundary ungranted="show" fallback={OverlayFailure}>
                <Outdated />
            </Boundary>
        ),
        { actions },
    );
    const text = container.textContent;
    container.querySelector("button")?.click();

    // expect the reload in place of the retry
    await expect.poll(() => reloads).toBe(1);
    expect(text).toBe("New versionReload");
});

/** Show a text once it arrives. */
function Arriving(properties: { readonly text: Promise<string> }): JSX.Element {
    const text = createMemo(() => properties.text);

    return <p>{text()}</p>;
}

/** Read an element's text and whether it shows lines in place of it. */
function read(element: Element) {
    return [element.textContent, element.querySelector("[data-slot=skeleton-text]") !== null];
}

test("load and fail in place, with what is around it as it was", async () => {
    // load a text beside another, then fail one
    const { promise, resolve } = Promise.withResolvers<string>();
    const { container } = render(() => (
        <>
            <p>Around </p>
            <AsyncBoundary>
                <Arriving text={promise} />
            </AsyncBoundary>
            <AsyncBoundary>
                <Refused code="FORBIDDEN" />
            </AsyncBoundary>
        </>
    ));
    const before = read(container);
    resolve("arrived");
    await promise;
    flush();

    // expect the failure's mark all along, and the text once it is there
    const marks = container.querySelectorAll("[data-slot=boundary-failure]").length;
    expect({ before, after: read(container), marks }).toEqual({
        before: ["Around No access", true],
        after: ["Around arrivedNo access", false],
        marks: 1,
    });
});

test("draw the children again on a press of the failure's mark", () => {
    // fail once
    let failures = 0;
    const Once = (): JSX.Element => {
        const drawn = createMemo(() => {
            failures += 1;
            if (failures === 1) {
                throw new TypeError("the rows are unavailable");
            }

            return "drawn";
        });

        return <p>{drawn()}</p>;
    };
    const { container } = render(() => (
        <AsyncBoundary>
            <Once />
        </AsyncBoundary>
    ));

    // press the mark
    container.querySelector<HTMLElement>("[data-slot=boundary-failure]")?.click();
    flush();

    expect({ failures, text: container.textContent }).toEqual({ failures: 2, text: "drawn" });
});

test("recover without a retry", () => {
    // render a value beside other text
    const [failure, fail] = createSignal<Failure | undefined>(undefined);
    let draws = 0;
    const Rows = (): JSX.Element => {
        draws += 1;
        const rows = createMemo(() => {
            const failed = failure();
            if (failed !== undefined) {
                throw Failure.error(failed);
            }

            return "rows";
        });

        return <p>{rows()}</p>;
    };
    const { container } = render(() => (
        <>
            <span>sidebar </span>
            <AsyncBoundary>
                <Rows />
            </AsyncBoundary>
        </>
    ));
    const shown = () => [
        container.textContent,
        container.querySelector("[data-slot=boundary-failure]")?.getAttribute("aria-label"),
    ];

    // fail it, then answer again without a retry
    const before = shown();
    fail(Failure.http("SERVICE_UNAVAILABLE", "cannot reach the space"));
    flush();
    const during = shown();
    fail(undefined);
    flush();
    expect({ before, during, after: shown(), draws }).toEqual({
        before: ["sidebar rows", undefined],
        during: ["sidebar Not available right now", "Not available right now"],
        after: ["sidebar rows", undefined],
        draws: 1,
    });
});
