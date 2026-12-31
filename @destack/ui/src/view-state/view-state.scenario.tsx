import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { ViewError } from "@destack/view/error";
import { PageErrored, ViewErrored, ViewLoading } from "./view-state.tsx";

/** The styles of the scenarios: the room of a whole page. */
const styles = style.create({
    page: { inlineSize: "100vw", blockSize: "100dvh" },
});

/** A page that starts, its moon turning. */
export const pageErroredStarting = defineScenario({
    of: PageErrored,
    name: "starting",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored
                failure={Failure.of(
                    ObjectError.of(
                        "SERVER_UNAVAILABLE",
                        "store 'notes' is unavailable: it starts",
                        {
                            retryAfter: 60_000,
                        },
                    ),
                )}
                retry={() => {}}
            />
        </div>
    ),
});

/** A page that broke, with a reload. */
export const pageErroredFailed = defineScenario({
    of: PageErrored,
    name: "failed",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored
                failure={Failure.http("INTERNAL_SERVER_ERROR", "internal server error")}
                retry={() => {}}
            />
        </div>
    ),
});

/** A page at an address that has none. */
export const pageErroredMissing = defineScenario({
    of: PageErrored,
    name: "missing",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored
                failure={Failure.http("NOT_FOUND", "page 'x' not found")}
                retry={() => {}}
            />
        </div>
    ),
});

/** A page the person has no access to. */
export const pageErroredForbidden = defineScenario({
    of: PageErrored,
    name: "forbidden",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored failure={Failure.http("FORBIDDEN", "access denied")} retry={() => {}} />
        </div>
    ),
});

/** A page whose files did not load. */
export const pageErroredUnreachable = defineScenario({
    of: PageErrored,
    name: "unreachable",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored
                failure={Failure.of(
                    ViewError.of("MODULE_UNREACHABLE", "could not load '/board.js'"),
                )}
                retry={() => {}}
            />
        </div>
    ),
});

/** A page of a person who is signed out. */
export const pageErroredSignIn = defineScenario({
    of: PageErrored,
    name: "signIn",
    render: () => (
        <div {...style.attrs(styles.page)}>
            <PageErrored
                failure={Failure.http("UNAUTHORIZED", "authentication required")}
                retry={() => {}}
            />
        </div>
    ),
});

/** A panel at an address that has none. */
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

/** A page of a space whose machine is off. */
export const pageErroredOffline = defineScenario({
    of: PageErrored,
    name: "offline",
    render: () => (
        <PageErrored
            failure={{
                code: "SERVICE_UNAVAILABLE",
                reason: "MACHINE_UNAVAILABLE",
                domain: "@destack/account",
                message: "machine 'laptop' is unavailable: it is off or offline",
            }}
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
