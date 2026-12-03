# @destack/observability

Query, follow and alert on the telemetry and analytics of Destack scopes, group their failures into issues, and measure what their spaces use.

## Overview

`@destack/observability` is Sentry's issues and Alertmanager's alerts over a space's event store: telemetry events, issues, alert rules and silences.

1. **Telemetry**: read a space's `log`, `span`, `metric` and `session` events, and its `visit` and `action` analytics.
2. **Issues**: group each `exception` into an `issue` by fingerprint, then resolve or ignore it.
3. **Alerts**: fire an `alert` when a subject crosses an `alertRule`'s condition, and act on it.
4. **Silences**: mute matching alerts for a window with a `silence`.

For example, this is how you read an issue's exceptions and its session's logs, then resolve it.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type observabilityPackage from "@destack/observability/package";
import type { Identifier } from "@destack/schema";

/** Read what an issue recorded, then resolve it until it fails again. */
export async function triage(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    spaceId: Identifier<"space">,
    issue: Identifier<"issue">,
) {
    // read the issue's exceptions and a session's logs
    const exceptions = await client.exception.findMany({ scope: spaceId, where: { issue } });
    const logs = await client.log.findMany({ scope: spaceId, where: { session: "session-1" } });

    // resolve it
    await client.issue.resolve({ spaceId, id: issue, until: { kind: "event" } });

    return { exceptions, logs };
}
```

## Reference

### Telemetry

Telemetry and analytics are event types, which `@destack/event` stores per space.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type observabilityPackage from "@destack/observability/package";
import type { Identifier } from "@destack/schema";

/** Read a space's error logs. */
export async function errors(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    spaceId: Identifier<"space">,
) {
    return await client.log.findMany({ scope: spaceId, where: { severity: { gte: 17 } } });
}
```

### Issues

An `issue` groups the exceptions with one fingerprint.
`issue.ignore` and `issue.resolve` take an `until`: the next event, a newer revision, a time, a count, or never.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { issue, type Issue } from "@destack/observability/object";
import type observabilityPackage from "@destack/observability/package";

/** Ignore a known issue until it has happened a hundred times. */
export async function ignoreUntilHundred(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    known: Issue,
) {
    await client.issue.ignore({
        ...issue.target(known),
        until: { kind: "count", count: 100 },
    });
}
```

### Alerts

#### Event rules

This rule fires when error logs stay above 50 per five minutes for two minutes.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { log } from "@destack/observability/object";
import type observabilityPackage from "@destack/observability/package";
import type { Identifier } from "@destack/schema";

/** Alert on an installation logging more than 50 errors in five minutes. */
export async function alertOnErrors(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    spaceId: Identifier<"space">,
) {
    await client.alertRule.create({
        spaceId,
        title: "Error rate",
        condition: {
            kind: "events",
            event: log.typeReference,
            where: "severity >= 17",
            fold: "count",
            group: ["installationId"],
            per: {},
            window: { minutes: 5 },
            comparison: "above",
            threshold: 50,
        },
        actions: [{ kind: "notify" }],
        pending: { minutes: 2 },
        noData: "ok",
    });
}
```

#### Issue rules

An issue rule fires once per opened or regressed issue, and a `call` action calls the installation's method.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type observabilityPackage from "@destack/observability/package";
import type { Identifier } from "@destack/schema";

/** Notify the managers and deploy an installation again whose fixed issue fails again. */
export async function deployOnRegression(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    spaceId: Identifier<"space">,
) {
    await client.alertRule.create({
        spaceId,
        title: "Deploy on regression",
        condition: { kind: "issue", on: "regress" },
        actions: [{ kind: "notify" }, { kind: "call", method: "reconcile" }],
    });
}
```

### Silences

A silence mutes matching alerts between its start and end.

```ts
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type observabilityPackage from "@destack/observability/package";
import type { Identifier } from "@destack/schema";

/** Mute the notes installation's alerts for an hour of maintenance. */
export async function silenceNotes(
    client: ObjectClient<ObjectsOf<typeof observabilityPackage>>,
    spaceId: Identifier<"space">,
    now: number,
) {
    await client.silence.create({
        spaceId,
        matchers: [{ label: "installationId", operator: "=", value: "notes" }],
        startsAt: now,
        endsAt: now + 3_600_000,
        comment: "maintenance",
    });
}
```

## Comparison

### Sentry

Issues, fingerprints, regressions, resolving until a release and release health follow Sentry.
Issues are objects of the space.

| Sentry                                | `@destack/observability`         | Difference                                                     |
| ------------------------------------- | -------------------------------- | -------------------------------------------------------------- |
| an issue, its fingerprint             | `issue`                          | One per installation and fingerprint.                          |
| resolve in next release, ignore until | `resolve`, `ignore` with `until` | The same, by revision, time or count.                          |
| regression                            | `"regressed"`                    | The same.                                                      |
| release health sessions               | `session`                        | `ok`, `errored` or `crashed`, by build.                        |
| the SDK's envelope intake             | the `otlp` mount                 | OTLP from every installation, kept in the space's event store. |

### Prometheus Alertmanager

Alert rules, pending alerts and silences follow Prometheus and its Alertmanager.
Rule actions can call an installation's method.

| Prometheus                   | `@destack/observability`   | Difference                                                |
| ---------------------------- | -------------------------- | --------------------------------------------------------- |
| an alerting rule with `for`  | `alertRule` with `pending` | Folds events from the space's store, not a metrics store. |
| pending, firing, resolved    | the same                   | The same.                                                 |
| silences with label matchers | `silence` with `matchers`  | `=` and `!=`, without regular expressions.                |
| receivers                    | `notify`, `call`           | Notifies subscribers, or calls a rollback.                |
