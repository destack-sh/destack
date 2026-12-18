import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { Errored, Boundary, type JSX } from "@destack/view";
import { render } from "@destack/view/test";
import { BoundaryFailure } from "./index.ts";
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
    ]).toEqual(["You don't have access", "drawn", "UNAUTHORIZED"]);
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
    ]).toEqual(["You don't have accessTry again", null, "UNAUTHORIZED"]);
});
