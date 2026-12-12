import { Failure } from "@destack/error";
import { expect, test } from "@destack/test";
import { Errored } from "@destack/view";
import { render } from "@destack/view/test";
import { FrameRegion } from "./index.ts";

/** Fail as a call that answered with a failure of a code does. */
function Refused(properties: { readonly code: "FORBIDDEN" | "UNAUTHORIZED" }): never {
    throw Failure.error(Failure.http(properties.code, `refused as ${properties.code}`));
}

test("show a region's failure in place, and pass on one only the view answers", () => {
    // fail one region as forbidden and one as unauthorized, beside a region that draws
    const { container } = render(() => (
        <Errored
            fallback={(failure) => <p data-slot="view-failure">{Failure.of(failure()).code}</p>}
        >
            <FrameRegion>
                <Refused code="FORBIDDEN" />
            </FrameRegion>
            <FrameRegion>
                <span>drawn</span>
            </FrameRegion>
        </Errored>
    ));
    const { container: signedOut } = render(() => (
        <Errored
            fallback={(failure) => <p data-slot="view-failure">{Failure.of(failure()).code}</p>}
        >
            <FrameRegion>
                <Refused code="UNAUTHORIZED" />
            </FrameRegion>
        </Errored>
    ));

    // mark the forbidden region and keep its neighbour, and let the view answer signing in again
    expect([
        container.querySelector("[data-slot=region-failure]")?.getAttribute("aria-label"),
        container.textContent,
        signedOut.querySelector("[data-slot=view-failure]")?.textContent,
    ]).toEqual(["You don't have access", "drawn", "UNAUTHORIZED"]);
});
