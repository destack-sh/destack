import { none, permission, union, through } from "@destack/access";
import { space } from "@destack/account/object";
import { type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { type ObjectOf, defineObject, field, tracked, presentable } from "@destack/object";
import { Digest, schema } from "@destack/schema";
import { defineWorkflow, NO_OUTPUT } from "@destack/workflow";
import { alertRule } from "./alert-rule.ts";
import { issue } from "./issue.ts";
import { expiring } from "@destack/object";

/** The longest alert title: 500 characters, room for an issue's title and its labels. */
export const ALERT_TITLE_LENGTH = 500;

/** The longest rule title: 100 characters, a notification's subject line. */
export const RULE_TITLE_LENGTH = 100;

/** How long a resolved alert stays readable: 120 hours, Alertmanager's default data retention. */
export const RESOLVED_RETENTION = { hours: 120 };

/** The key values identifying an alert's subject, such as its installation and route. */
export const AlertLabels = schema.record(
    schema.string(),
    schema.union([schema.string(), schema.number()]).nullable(),
);
/** The key values identifying an alert's subject. */
export type AlertLabels = schema.Infer<typeof AlertLabels>;

/** The key values of a subject as an alert's labels: each value a string, unset ones left out. */
export const AlertLabel = {
    /** Write a subject's key values as labels. */
    of(subject: AlertLabels): Record<string, string> {
        return Object.fromEntries(
            Object.entries(subject).flatMap(([key, value]) =>
                value === null ? [] : [[key, String(value)]],
            ),
        );
    },
};

/** A rule's subject crossing its condition: pending, then firing, then resolved. */
export const alert = defineObject(
    {
        name: "alert",
        plural: "alerts",
        title: t`${plural(argument("count"), { one: "alert", other: "alerts" })}`,
        scope: space,
        fields: {
            /** The rule that raised it. */
            rule: field
                .reference((): ObjectOf<{ identity: "alert-rule" }> => alertRule, {
                    delete: "cascade",
                })
                .local()
                .labeled(t.context("label")`rule`),
            /** The digest of the subject's labels, one series of alerts per rule and subject. */
            fingerprint: field.string(Digest).hidden(),
            /** The issue an issue condition raised it for. */
            issue: field
                .reference(issue, { delete: "cascade" })
                .local()
                .optional()
                .labeled(t.context("label")`issue`),
            /** The value crossing the rule's condition: the issue's count or the events' fold. */
            value: field.number().labeled(t.context("label")`value`),
            /** What is wrong, such as an issue's title. */
            title: field
                .string(schema.string().min(1).max(ALERT_TITLE_LENGTH))
                .labeled(t.context("label")`title`),
            /** Whether it waits out the rule's pending period, fires, or resolved. */
            status: field
                .state({
                    initial: "pending",
                    final: ["resolved"],
                    transitions: {
                        fire: { from: ["pending"], to: "firing", permission: "detect" },
                        resolve: {
                            from: ["pending", "firing"],
                            to: "resolved",
                            permission: "resolve",
                        },
                    },
                })
                .labeled(t.context("label")`status`),
            /** When it fired. */
            firedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`fired`),
            /** When a silence released it and its response started, absent while silenced. */
            releasedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`released`),
            /** When it resolved. */
            resolvedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`resolved`),
            /** What it last notified the rule's followers of, absent before it notified. */
            notified: field.enum(["firing", "resolved"]).optional().hidden(),
        },
        constraints: {
            series: { kind: "index", on: ["scope", "rule", "fingerprint", "createdAt"] },
            ruleIssue: { kind: "index", on: ["rule", "issue", "createdAt"] },
        },
        access: {
            permissions: {
                read: through("rule", "read"),
                write: none(),
                manage: none(),
                detect: none(),
                resolve: union(permission("write"), permission("detect")),
            },
        },
        traits: [
            presentable({ card: ["status"] }),
            expiring([{ after: RESOLVED_RETENTION, from: "resolvedAt" }]),
            tracked({ by: "read", session: { seconds: 0 } }),
        ],
    },
    (method) => ({
        /** Raise an alert of a rule for a subject, pending until it fires. */
        open: method.create({
            permission: "detect",
            visibility: "package",
            fields: ["rule", "fingerprint", "issue", "value", "title"],
        }),
        /** Release a firing alert and start its response. */
        release: method.mutation({
            title: t.context("action")`Release`,
            permission: "detect",
            visibility: "package",
            input: schema.object({}),
        }),
    }),
);
/** An alert as its table stores it. */
export type Alert = SelectRecord<typeof alert.table>;

/** The input of a fired alert's response: the alert. */
const RespondInput = schema.object({
    /** The fired alert. */
    alert: schema.identifier("alert"),
});

/** Run a fired alert's calls as the rule's author, each waiting on any approval it needs. */
export const respond = defineWorkflow({
    name: "respond",
    title: t.context("title")`Respond`,
    input: RespondInput,
    output: NO_OUTPUT,
});
