import { defineMount, definePackage } from "@destack/object";
import { installation } from "@destack/installation/object";
import { ObservabilityError } from "./error/error.ts";
import {
    action,
    alert,
    alertRule,
    issue,
    issuePerson,
    exception,
    log,
    metric,
    respond,
    RESPOND_CAPABILITY,
    session,
    silence,
    span,
    visit,
    visitorSalt,
} from "./object/index.ts";
import { t } from "@destack/locale";

/** The installation name every space gives observability. */
export const OBSERVABILITY_INSTALLATION = "observability";

/** The handle spaces serve issues, alerts, telemetry and analytics through. */
export default definePackage({
    title: t.context("title")`Observability`,
    description: t`Query, follow and alert on the telemetry and analytics of Destack scopes, group their failures into issues, and measure what their spaces use.`,
    icon: "activity",
    objects: [
        issue,
        issuePerson,
        exception,
        alertRule,
        alert,
        silence,
        visitorSalt,
        log,
        span,
        metric,
        session,
        visit,
        action,
        ...respond.objects,
    ],
    mounts: [defineMount({ name: "otlp", path: "/v1" })],
    capabilities: [
        {
            name: "main",
            reason: t`Group issues and raise alerts in the space`,
            on: "install",
            grants: {
                space: {
                    // group issues, evaluate alert rules, raise and fire alerts, and announce both
                    space: [
                        issue.permission("read"),
                        issue.permission("detect"),
                        alertRule.permission("read"),
                        alertRule.permission("control"),
                        alert.permission("detect"),
                    ],
                },
            },
        },
        {
            name: RESPOND_CAPABILITY,
            reason: t`Deploy installations when an alert rule you write fires`,
            on: "use",
            grants: {
                space: { space: [installation.permission("apply")] },
                user: { space: [installation.permission("apply")] },
            },
        },
    ],
    errors: ObservabilityError,
});
