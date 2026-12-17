import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { ViewErrored, ViewLoading } from "./view-state.tsx";

/** A page at an address that has none. */
export const viewErroredMissing = defineScenario({
    of: ViewErrored,
    name: "missing",
    render: () => (
        <ViewErrored failure={Failure.http("NOT_FOUND", "page 'x' not found")} retry={() => {}} />
    ),
});

/** A page whose person's session ended. */
export const viewErroredUnauthorized = defineScenario({
    of: ViewErrored,
    name: "unauthorized",
    render: () => (
        <ViewErrored
            failure={Failure.http("UNAUTHORIZED", "authentication required: the session ended")}
            retry={() => {}}
        />
    ),
});

/** A page whose store is down, with the way to try again. */
export const viewErroredUnavailable = defineScenario({
    of: ViewErrored,
    name: "unavailable",
    render: () => (
        <ViewErrored
            failure={Failure.of(
                ObjectError.of("SERVER_UNAVAILABLE", "store 'notes' is unavailable: it is down"),
            )}
            retry={() => {}}
        />
    ),
});

/** A page that waits for its view. */
export const viewLoadingWait = defineScenario({
    of: ViewLoading,
    name: "wait",
    render: () => <ViewLoading />,
});
