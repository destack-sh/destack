import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { Errored, Boundary } from "@destack/view";
import { render } from "@destack/view/test";
import { BoundaryFailure } from "./index.ts";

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
            <Boundary fallback={BoundaryFailure}>
                <Refused code="FORBIDDEN" />
            </Boundary>
            <Boundary fallback={BoundaryFailure}>
                <span>drawn</span>
            </Boundary>
        </Errored>
    ));
    const { container: signedOut } = render(() => (
        <Errored
            fallback={(failure) => <p data-slot="view-failure">{Failure.of(failure()).code}</p>}
        >
            <Boundary fallback={BoundaryFailure}>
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
