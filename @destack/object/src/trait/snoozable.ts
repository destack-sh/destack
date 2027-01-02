import { type JsonCondition, now, TABLE } from "@destack/db";
import { argument, t } from "@destack/locale";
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
    methods: ({ by, since }) => ({ snooze: Snoozable.snooze(by, since) }),
    validate: ({ since }, object) => {
        // refuse news in a field the object lacks
        if (since !== undefined && !Object.hasOwn(object.table[TABLE].columns, since)) {
            throw new TypeError(`object ${object.name} snoozes since unknown field '${since}'`);
        }
    },
};

/** Let objects leave a list until a time. */
export const snoozable = callableTrait("snoozable", snoozableTrait);

/** The method and the conditions of snoozed objects. */
export const Snoozable = {
    /** Select the objects snoozed now, a snooze ending at its time or with news since. */
    snoozed(since?: string): JsonCondition {
        // end every snooze at its time
        const until = { snoozedUntil: { gt: { placeholder: now.placeholder } } };
        if (since === undefined) {
            return until;
        }

        // count an object without news as quiet
        const quiet = [{ [since]: { isNull: true } }, { [since]: { lte: { field: "snoozedAt" } } }];

        return { ...until, OR: quiet };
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
    snooze<const Permission extends string>(permission: Permission, since?: string) {
        return method
            .mutation({
                title: t.context("action")`Snooze`,
                success: t`Snooze of ${argument("objects")} changed`,
                failure: t`Could not change the snooze of ${argument("objects")}`,
                icon: "alarm-clock",
                permission,
                input: SNOOZE_INPUT,
                inverse: (step, at) => Snoozable.inverse(step, at, since),
                isRemoval: true,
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

    /** Put an object's former snooze back at a time, unless someone snoozed it since. */
    inverse(step: Step, at: number, since?: string) {
        // leave an object alone that has another snooze
        const { before, after, current } = step;
        const until = after?.["snoozedUntil"] ?? null;
        if (
            before === undefined ||
            (current !== undefined && !Step.same(current["snoozedUntil"] ?? null, until))
        ) {
            return undefined;
        }

        // end the snooze where the former one is over by now, or had news since
        const time = Instant.nullable();
        const former = time.parse(before["snoozedUntil"] ?? null);
        const snoozedAt = time.parse(before["snoozedAt"] ?? null);
        const news = since === undefined ? null : time.parse((current ?? after)?.[since] ?? null);
        const isWoken = news !== null && snoozedAt !== null && news > snoozedAt;
        const isOver = isWoken || former === null || former <= at;

        return [
            Step.record(step, "snooze", { ...Step.target(step), until: isOver ? null : former }),
        ];
    },
};
