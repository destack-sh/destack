import { type EventKeyFields, type EventKind, EventTime } from "../kind/kind.ts";
import { Histogram } from "../kind/histogram.ts";
import { EventError } from "../error/index.ts";

/** The quantile each quantile fold reads from a step's merged distributions. */
const QUANTILES = { p50: 0.5, p90: 0.9, p99: 0.99 } as const;

/** How a series folds the measured key, or the kind's distributions, in each step. */
export const SERIES_FOLDS = [
    "sum",
    "count",
    "min",
    "max",
    "average",
    "last",
    "unique",
    "p50",
    "p90",
    "p99",
] as const;

/** How a series folds the measured key of the events in each step. */
export type Fold = (typeof SERIES_FOLDS)[number];

/** A fold reading a quantile of the kind's distributions. */
export type QuantileFold = keyof typeof QUANTILES;

/** The folds of series. */
export const Fold = {
    /** Report whether a fold reads a quantile of the kind's distributions. */
    isQuantile(fold: Fold): fold is QuantileFold {
        return Object.hasOwn(QUANTILES, fold);
    },

    /** Refuse to fold a text key, except to count its distinct values. */
    check(fold: Fold, kind: EventKind, measure: string | undefined): void {
        const isText =
            measure === "scope" ||
            measure === "id" ||
            (measure !== undefined && kind.keyTypes[measure] === "text");
        if (isText && fold !== "unique") {
            throw EventError.of(
                "SERIES_INVALID",
                `series '${fold}' is invalid: cannot fold text key '${measure}'`,
            );
        }
    },
};

/** A field a series measures or groups by. */
export type SeriesField<Fields extends EventKeyFields> =
    | (keyof Fields & string)
    | `${keyof Fields & string}.${string}`
    | "scope";

/** How a series folds a kind's events: measured key, fold, grouping keys and step. */
export interface SeriesRequest<Fields extends EventKeyFields> {
    /** The key folded, numeric for arithmetic folds, needed by all but count and quantiles. */
    readonly measure?: SeriesField<Fields>;
    /** The fold. */
    readonly fold: Fold;
    /** The keys whose values each get a separate series. */
    readonly group?: readonly SeriesField<Fields>[];
    /** The width of each step, in milliseconds, one step over the whole range when absent. */
    readonly step?: number;
}

/** One group's folded steps in time order. */
export interface Series {
    /** The value of each grouping key. */
    readonly group: Readonly<Record<string, string | number | null>>;
    /** The steps with events. */
    readonly steps: readonly SeriesStep[];
}

/** One step of a series: its start, its folded value and the events folded. */
export interface SeriesStep {
    /** The step's start, in Unix microseconds, the range's start for a single step. */
    readonly start: number;
    /** The folded value. */
    readonly value: number;
    /** The events folded. */
    readonly events: number;
}

/** One group's step while folding: what every fold needs. */
export interface StepFold {
    /** The events folded. */
    readonly events: number;
    /** The measured values' sum. */
    readonly sum: number;
    /** The smallest measured value. */
    readonly min: number;
    /** The largest measured value. */
    readonly max: number;
    /** The latest event's time and measured value, absent when folded in SQL. */
    readonly last: { readonly time: number; readonly value: number } | undefined;
    /** The distinct measured values, absent when folded in SQL. */
    readonly distinct: ReadonlySet<string | number> | undefined;
    /** The merged distributions, absent outside quantile folds. */
    readonly distribution: Histogram | undefined;
}

/** The fold of no events. */
const EMPTY: StepFold = {
    events: 0,
    sum: 0,
    min: Infinity,
    max: -Infinity,
    last: undefined,
    distinct: new Set(),
    distribution: undefined,
};

/** The series of a request while its events and partial folds come in, by group and step. */
export class SeriesFold<Fields extends EventKeyFields> {
    /** The measured key, absent for a count. */
    readonly measure: string | undefined;
    /** The grouping keys. */
    readonly group: readonly string[];
    /** The width of each step, in microseconds, absent for one step over the whole range. */
    readonly width: number | undefined;
    /** The fold. */
    readonly #fold: Fold;
    /** The range's start, in Unix microseconds, which a single step starts at. */
    readonly #from: number;
    /** Each group's values and steps, by the group's values as JSON. */
    readonly #groups = new Map<
        string,
        {
            readonly group: Record<string, string | number | null>;
            readonly steps: Map<number, StepFold>;
        }
    >();

    /** Start folding a request over a range, refusing a measure the fold lacks or needs. */
    constructor(request: SeriesRequest<Fields>, from: number | undefined) {
        // require a measure for every fold but count and quantiles, which read distributions
        const isQuantile = Fold.isQuantile(request.fold);
        if (isQuantile && request.measure !== undefined) {
            throw EventError.of(
                "SERIES_INVALID",
                `series '${request.fold}' is invalid: reads distributions and cannot measure a key`,
            );
        } else if (!isQuantile && request.measure === undefined && request.fold !== "count") {
            throw EventError.of(
                "SERIES_INVALID",
                `series '${request.fold}' is invalid: needs a measured key`,
            );
        }
        this.measure = request.measure;
        this.group = request.group ?? [];
        this.width = request.step === undefined ? undefined : EventTime.of(request.step);
        this.#fold = request.fold;
        this.#from = from ?? 0;

        // start the single step of a series without groups
        if (this.group.length === 0 && this.width === undefined) {
            this.add({}, this.#from, EMPTY);
        }
    }

    /** Read the start of the step a time falls in. */
    stepStart(time: number): number {
        return this.width === undefined ? this.#from : Math.floor(time / this.width) * this.width;
    }

    /** Fold a partial fold into the step of its group, as SQL folds hot events. */
    add(keys: Readonly<Record<string, unknown>>, start: number, fold: StepFold): void {
        // merge the fold into the step of the group of its keys' values
        const values = Object.fromEntries(this.group.map((name) => [name, toScalar(keys[name])]));
        const key = JSON.stringify(values);
        const held = this.#groups.get(key) ?? { group: values, steps: new Map<number, StepFold>() };
        held.steps.set(start, merged(held.steps.get(start), fold));
        this.#groups.set(key, held);
    }

    /** Fold one event's measured value, or its distribution, into its step. */
    addEvent(event: {
        readonly time: number;
        readonly keys: Readonly<Record<string, unknown>>;
        readonly distribution: Histogram | undefined;
    }): void {
        // read the measured value and the event's step
        const value = this.measure === undefined ? 0 : event.keys[this.measure];
        const start = this.stepStart(event.time);
        const step = { events: 1, sum: 0, min: 0, max: 0, last: undefined, distinct: undefined };

        // merge a distribution for a quantile
        if (Fold.isQuantile(this.#fold)) {
            if (event.distribution !== undefined) {
                this.add(event.keys, start, { ...step, distribution: event.distribution });
            }
        }
        // count a distinct value of any scalar
        else if (this.#fold === "unique") {
            if (typeof value === "string" || typeof value === "number") {
                const distinct = new Set([value]);
                this.add(event.keys, start, { ...step, distinct, distribution: undefined });
            }
        }
        // fold a number
        else if (typeof value === "number") {
            const last = { time: event.time, value };
            const number = { sum: value, min: value, max: value, last, distribution: undefined };
            this.add(event.keys, start, { ...step, ...number });
        }
    }

    /** Close each group's steps by the fold, oldest first, leaving out steps of no value. */
    close(): Series[] {
        return [...this.#groups.values()].map((held) => ({
            group: held.group,
            steps: [...held.steps.entries()]
                .toSorted(([left], [right]) => left - right)
                .flatMap(([start, fold]) => {
                    const value = folded(this.#fold, fold);

                    return value === undefined ? [] : [{ start, value, events: fold.events }];
                }),
        }));
    }
}

/** Read a key's value as a group stores it. */
function toScalar(value: unknown): string | number | null {
    return typeof value === "string" || typeof value === "number" ? value : null;
}

/** Merge two folds of one step. */
function merged(left: StepFold | undefined, right: StepFold): StepFold {
    if (left === undefined) {
        return right;
    }

    return {
        events: left.events + right.events,
        sum: left.sum + right.sum,
        min: Math.min(left.min, right.min),
        max: Math.max(left.max, right.max),
        last:
            (left.last?.time ?? -Infinity) > (right.last?.time ?? -Infinity)
                ? left.last
                : right.last,
        distinct:
            left.distinct === undefined || right.distinct === undefined
                ? (left.distinct ?? right.distinct)
                : left.distinct.union(right.distinct),
        distribution:
            left.distribution === undefined || right.distribution === undefined
                ? (left.distribution ?? right.distribution)
                : Histogram.merge(left.distribution, right.distribution),
    };
}

/** Close a step's fold, absent for a step without a value of it. */
function folded(fold: Fold, step: StepFold): number | undefined {
    switch (fold) {
        case "sum":
            return step.sum;
        case "count":
            return step.events;
        case "min":
            return step.events === 0 ? undefined : step.min;
        case "max":
            return step.events === 0 ? undefined : step.max;
        case "average":
            return step.events === 0 ? undefined : step.sum / step.events;
        case "last":
            return step.last?.value;
        case "unique":
            return step.distinct?.size;
        case "p50":
        case "p90":
        case "p99":
            return step.distribution === undefined
                ? undefined
                : Histogram.quantile(step.distribution, QUANTILES[fold]);
    }
}
