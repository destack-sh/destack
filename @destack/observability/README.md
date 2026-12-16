# @destack/observability

Query, follow and alert on the telemetry and analytics of Destack scopes, group their failures into issues, and measure what their spaces use.

## Overview

`@destack/observability` is monitoring over a space's event store, like Sentry's issues and Alertmanager's alerts.
You read the telemetry of a space, triage its failures as issues, and alert when a rule's condition is met.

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

Each signal is an event type of the space, which `@destack/event` stores; you read it with `findMany` like any object.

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

Installations and machines send `log`, `span` and `metric` over OTLP; applications record `session`, `visit` and `action`.

| Event       | One record                                                   |
| ----------- | ------------------------------------------------------------ |
| `log`       | a log record                                                 |
| `span`      | a span, as one wide event                                    |
| `metric`    | a data point of a metric                                     |
| `exception` | an unexpected exception of a log record or a span, once each |
| `session`   | a run of an application, such as a page load, once it ends   |
| `visit`     | a view a person opened                                       |
| `action`    | something a person did, by the name the application tracks   |

### Issues

An `issue` groups an installation's exceptions by fingerprint, and you triage the issue.
`issue.ignore` and `issue.resolve` take an `until`, which reopens the issue as a regression.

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

A `count` must lie past the count at the call, and a `revision` must belong to the installation of the issue.

| `until`                       | Reopens the issue at                                    |
| ----------------------------- | ------------------------------------------------------- |
| `{ kind: "event" }`           | the next exception                                      |
| `{ kind: "revision", after }` | an exception of a later revision of the installation    |
| `{ kind: "time", at }`        | an exception after a time                               |
| `{ kind: "count", count }`    | a total count of exceptions, past the count at the call |
| `{ kind: "never" }`           | nothing                                                 |

### Alerts

#### Event rules

An events condition folds the events of a window, such as a `count` of error logs, and fires when the value crosses the threshold for longer than `pending`.
A `notify` action notifies the people following the rule, its author first, with `alertFiring` and `alertResolved`.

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

Each value of the `group` keys gets an alert of its own, and a rule groups by **at most four** keys.
`per` turns the fold into a ratio, and an alert repeats for one subject at most every half hour.

| `fold`                                              | Value of the window           |
| --------------------------------------------------- | ----------------------------- |
| `count`                                             | the number of events          |
| `sum`, `min`, `max`, `average`, `last` of `measure` | the fold of a numeric key     |
| `unique` of `measure`                               | the number of distinct values |
| `p50`, `p90`, `p99` of `measure`                    | a percentile of a numeric key |

#### Issue rules

An issue condition fires once per issue that opens, regresses or escalates.
A `call` action calls a method of the installation, such as `reconcile`, as the person who last set the rule.

```ts
/** Notify the rule's followers, and deploy an installation again when a fixed issue regresses. */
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

During maintenance, a `silence` mutes the alerts its matchers select: they still fire, and skip their notifications and actions.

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

Issues, fingerprints, regressions and release health follow Sentry.
Issues are objects of the space, and an issue rule acts on them.

| Sentry                                | `@destack/observability`         | Difference                             |
| ------------------------------------- | -------------------------------- | -------------------------------------- |
| issue                                 | `issue`                          | one per installation and fingerprint   |
| resolve in next release, ignore until | `resolve`, `ignore` with `until` | by revision, time or count             |
| regression                            | `"regressed"`                    |                                        |
| release health session                | `session`                        | `ok`, `errored` or `crashed`, by build |
| envelope intake                       | the `otlp` mount                 | OTLP from every installation           |

### Prometheus Alertmanager

Alert rules with a pending period, and silences with label matchers, follow Prometheus and its Alertmanager.
A rule folds events from the store of the space instead of reading a metrics store.

| Prometheus                  | `@destack/observability`   | Difference                          |
| --------------------------- | -------------------------- | ----------------------------------- |
| alerting rule with `for`    | `alertRule` with `pending` | folds events                        |
| pending, firing, resolved   | `status` of an `alert`     |                                     |
| silence with label matchers | `silence` with `matchers`  | `=` and `!=` only                   |
| receiver                    | `notify`, `call`           | can call a method, such as rollback |
