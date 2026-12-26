import { type JsonCondition, now } from "@destack/db";
import { t } from "@destack/locale";
import { Instant } from "@destack/schema";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import { method } from "../method/builder.ts";
import type { InputOf } from "../method/input.ts";
import type { Method } from "../method/method.ts";
import { Step } from "../method/step.ts";
import { callableTrait, type TraitBehavior } from "./trait.ts";

/** Who snoozes objects, and what ends a snooze early. */
export interface SnoozableDefinition<Permission extends string = string> {
    /** The permission whose holders snooze the objects, for everyone who sees them. */
    readonly by: Permission;
    /** The field with the time of the object's last news, which ends a snooze, none by default. */
    readonly since?: string;
}

/** The input of snoozing an object. */
const SNOOZE_INPUT = {
    /** The time the snooze ends, absent to end it now. */
    until: field
        .time()
        .optional()
        .labeled(t.context("label")`until`),
};

/** The fields recording an object's snooze. */
const SNOOZE_FIELDS = {
    /** The time the snooze ends, absent without one. */
    snoozedUntil: field
        .time()
        .optional()
        .readOnly()
        .labeled(t.context("label")`snoozed until`),
    /** The time someone snoozed the object, absent without a snooze. */
    snoozedAt: field
        .time()
        .optional()
        .readOnly()
        .labeled(t.context("label")`snoozed`),
};

/** The method snoozable objects take. */
export type SnoozableMethodMap<Definition> = {
    readonly [Name in [Definition] extends [SnoozableDefinition] ? "snooze" : never]: Method<{
        kind: "custom";
        permission: Definition extends SnoozableDefinition<infer Permission> ? Permission : never;
        input: InputOf<typeof SNOOZE_INPUT>;
        mutates: true;
    }>;
};

/** The fields of a snoozable object, none without the trait. */
export type SnoozeFieldMap<Definition> = {
    readonly [
        Name in keyof typeof SNOOZE_FIELDS as [Definition] extends [SnoozableDefinition]
            ? Name
            : never
    ]: (typeof SNOOZE_FIELDS)[Name];
};

/** Objects that leave a list until a time. */
const snoozableTrait: TraitBehavior<SnoozableDefinition> = {
    key: "snoozable",
    storages: ["durable"],
    options: (definition) => definition.snoozable,
    fields: () => SNOOZE_FIELDS,
    columns: () => ({}),
    constraints: () => [],
    methods: ({ by }) => ({ snooze: Snoozable.snooze(by) }),
};

/** Let objects leave a list until a time. */
export const snoozable = callableTrait("snoozable", snoozableTrait);

/** The method and the conditions of snoozed objects. */
export const Snoozable = {
    /** Select the objects snoozed now, a snooze ending at its time or with news since. */
    snoozed(since?: string): JsonCondition {
        const news = since === undefined ? {} : { [since]: { lte: { field: "snoozedAt" } } };

        return { snoozedUntil: { gt: { placeholder: now.placeholder } }, ...news };
    },

    /** Select the objects not snoozed now. */
    awake(since?: string): JsonCondition {
        const news = since === undefined ? [] : [{ [since]: { gt: { field: "snoozedAt" } } }];

        return {
            OR: [
                { snoozedUntil: { isNull: true } },
                { snoozedUntil: { lte: { placeholder: now.placeholder } } },
                ...news,
            ],
        };
    },

    /** Declare snoozing an object until a time, or ending its snooze. */
    snooze<const Permission extends string>(permission: Permission) {
        return method
            .mutation({
                title: t.context("action")`Snooze`,
                icon: "alarm-clock",
                permission,
                input: SNOOZE_INPUT,
                inverse: (step) => Snoozable.back(step),
                isPredicted: true,
            })
            .replace(async (call) => {
                // refuse a time already past
                const until = call.input.until ?? null;
                if (until !== null && until <= call.now) {
                    throw ObjectError.of(
                        "SNOOZE_INVALID",
                        `snooze time '${String(until)}' is invalid: it must be in the future`,
                    );
                }

                return await call.update({
                    snoozedUntil: until,
                    snoozedAt: until === null ? null : call.now,
                });
            });
    },

    /** Put an object's former snooze back, unless someone snoozed it since. */
    back(step: Step) {
        // leave an object alone that has another snooze
        const { before, after, current } = step;
        const until = after?.["snoozedUntil"] ?? null;
        if (
            before === undefined ||
            (current !== undefined && !Step.same(current["snoozedUntil"] ?? null, until))
        ) {
            return undefined;
        }

        // end the snooze where the former one was over
        const former = Instant.nullable().parse(before["snoozedUntil"] ?? null);
        const snoozedAt = Instant.nullable().parse(after?.["snoozedAt"] ?? null);
        const isOver = former !== null && snoozedAt !== null && former <= snoozedAt;

        return [
            Step.record(step, "snooze", { ...Step.target(step), until: isOver ? null : former }),
        ];
    },
};
