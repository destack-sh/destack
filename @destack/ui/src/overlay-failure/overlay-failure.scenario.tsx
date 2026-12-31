import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { OverlayFailure } from "./overlay-failure.tsx";

/** A panel whose store is down, with the way to try again. */
export const overlayFailureUnavailable = defineScenario({
    of: OverlayFailure,
    name: "unavailable",
    render: () => (
        <OverlayFailure
            failure={Failure.of(
                ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down"),
            )}
            retry={() => {}}
        />
    ),
});

/** A panel the person may not read. */
export const overlayFailureForbidden = defineScenario({
    of: OverlayFailure,
    name: "forbidden",
    render: () => (
        <OverlayFailure
            failure={Failure.http("FORBIDDEN", "note 'groceries' is forbidden")}
            retry={() => {}}
        />
    ),
});

/** A panel of a page that a new version left behind. */
export const overlayFailureOutdated = defineScenario({
    of: OverlayFailure,
    name: "outdated",
    render: () => (
        <OverlayFailure
            failure={Failure.of(
                ObjectError.of("BUILD_CONFLICT", "cannot lead device: a later page runs"),
            )}
            retry={() => {}}
        />
    ),
});
