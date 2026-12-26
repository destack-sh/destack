import { Condition, Moment, Namespace, Now, type Operator, Predicate } from "@destack/db";
import type { ObjectSource } from "../client/collection.ts";
import { Subscription } from "../client/query.ts";
import { ObjectError } from "../error/error.ts";
import type { ObjectType } from "../object/object.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";

/** The comparisons that change once the time reaches a field's value, and those once it passes. */
const REACHED: Readonly<Partial<Record<Operator, boolean>>> = {
    lte: true,
    gt: true,
    lt: false,
    gte: false,
};

/** A field a query compares with the exact time, which changes the rows it selects. */
export class QueryTime {
    /** The compared field. */
    readonly name: string;
    /** The time it is compared with. */
    readonly time: Now;
    /** Whether the comparison changes as the time reaches the value, not once it passes. */
    readonly isReached: boolean;

    /** Compare a field with a time. */
    private constructor(name: string, time: Now, isReached: boolean) {
        this.name = name;
        this.time = time;
        this.isReached = isReached;
    }

    /** Bind the times of a query's condition at a moment. */
    static bind<Query extends Pick<ObjectQueryInput, "where">>(
        query: Query,
        moment: Moment,
    ): Query {
        const { where } = query;
        const read = (name: string) => Moment.read(moment, name);

        return where === undefined ? query : { ...query, where: Condition.bind(where, read) };
    }

    /** List every time a query's condition reads, those of its relations too. */
    static all(query: Pick<ObjectQueryInput, "where">): readonly Now[] {
        const times = QueryTime.#read(query.where ?? {});

        return [...new Map(times.map((time) => [time.placeholder, time])).values()];
    }

    /** List the time of each comparison of a condition, one twice where two compare with it. */
    static #read(where: Condition): readonly Now[] {
        const times: Now[] = [];
        Condition.bind(where, (name) => {
            const time = Now.parse(name);
            if (time !== undefined) {
                times.push(time);
            }

            return { placeholder: name };
        });

        return times;
    }

    /** List the fields a query compares with the exact time, refusing one no field follows. */
    static exact(
        object: ObjectType,
        query: Pick<ObjectQueryInput, "where">,
        moment: Moment,
    ): readonly QueryTime[] {
        // take the comparisons of the type's own fields
        const fields = Namespace.fields(object.table, { extras: object.rollups });
        const compared = Predicate.times(Condition.resolve(query.where ?? {}, fields));
        const exact = compared.flatMap(({ name, operator, time }) => {
            const isReached = REACHED[operator];

            return isReached === undefined || time.next(moment) !== undefined
                ? []
                : [new QueryTime(name, time, isReached)];
        });

        // refuse a time of a relation, or one an equality compares
        const read = QueryTime.#read(query.where ?? {}).filter(
            (time) => time.next(moment) === undefined,
        );
        if (read.length > exact.length) {
            throw ObjectError.of(
                "READ_INVALID",
                `live read of '${object.name}' is invalid: compares now outside a field's lt, lte, gt or gte`,
            );
        }

        return exact;
    }

    /** Follow when the comparison next changes for any object the query may read. */
    follow(
        source: ObjectSource,
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        moment: Moment,
    ): Subscription<number | undefined> {
        // keep the conditions beside the compared field that read no time, which hold as it comes
        const beside = Object.entries(query.where ?? {}).filter(
            ([key, value]) => key !== this.name && QueryTime.#read({ [key]: value }).length === 0,
        );

        // read the first value the time has yet to reach or pass
        const {
            aggregate: _aggregate,
            limit: _limit,
            limitBy: _limitBy,
            with: _with,
            ...others
        } = query;
        const { name, time, isReached } = this;
        const bound = time.at(moment);
        const next = source.rows(object, {
            ...others,
            where: {
                ...Object.fromEntries(beside),
                [name]: isReached ? { gt: bound } : { gte: bound },
            },
            orderBy: { [name]: "asc" },
            limit: 1,
        });

        return Subscription.map(next, ([row]) => time.due(row?.[name], isReached));
    }
}
