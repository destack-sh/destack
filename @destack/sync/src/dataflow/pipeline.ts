import type { ColumnValue, Row, Change } from "@destack/db";
import type { DatabaseConnection, RelationView } from "@destack/db/database";
import { found, zip } from "@destack/schema";
import type { Node } from "../query/node.ts";
import type { Audience, Watch } from "../feed/audience.ts";
import { Filter, type Arrangement } from "./filter.ts";
import { Input } from "./input.ts";
import type { Run, Work } from "./run.ts";
import type { Sink } from "./sink.ts";
import type { Upstream } from "./upstream.ts";
import type { Segment } from "./run.ts";
import type { Window } from "./window.ts";

/** The partitions of a row no partition has. */
export const NOWHERE: ReadonlySet<string> = new Set();

/** The partition set of a root node's single open partition. */
const ROOT_PARTITION: ReadonlySet<string> = new Set([""]);

/** One node's operators, with its open partitions and members. */
export abstract class Pipeline {
    /** The node the pipeline evaluates. */
    readonly node: Node;
    /** The source of the node's rows. */
    readonly input: Input;
    /** How the node decides its rows. */
    readonly filter: Filter;
    /** The dataflow's shared context. */
    readonly context: Context;
    /** The pipeline of the parent node, absent for a root. */
    parent: Pipeline | undefined;
    /** The pipelines of the node's children, absent for stateless children. */
    children: readonly (Pipeline | undefined)[];
    /** The open partitions, by name. */
    readonly partitions: Map<string, Partition>;
    /** The rows the node selects, by key. */
    readonly members: Map<string, Member>;

    /** Create the pipeline of a node. */
    constructor(node: Node, context: Context) {
        // start with empty state
        this.children = [];
        this.partitions = new Map<string, Partition>();
        this.members = new Map<string, Member>();

        // read and decide the node's rows
        this.node = node;
        this.context = context;
        this.input = Input.of(node);
        this.filter = new Filter(node, context.arrangement);
    }

    /** Apply a run's work: empty closed partitions, fill opened ones, and decide rows again. */
    abstract step(work: Work, run: Run): Promise<void>;

    /** The rows and groups the pipeline knows. */
    abstract get size(): number;

    /** Forget everything the pipeline has. */
    forget(): void {
        this.partitions.clear();
        this.members.clear();
    }

    /** Open a root's one partition, starting after a row when given one. */
    openRoot(start?: Row): void {
        this.partitions.set("", {
            ...Pipeline.#partition(null, 1),
            ...(start === undefined ? {} : { start }),
        });
    }

    /** Count a parent value's holders up or down, opening or closing its partition. */
    retain(value: ColumnValue, step: 1 | -1, run: Run): void {
        // key the partition and the run's work
        const name = this.node.partition(value);
        const partition = this.partitions.get(name);
        const work = run.work(this);

        // open a partition for its first holder
        if (step > 0 && partition === undefined) {
            this.partitions.set(name, Pipeline.#partition(value, 1));
            work.opened.set(name, value);
        } else if (step > 0 && partition !== undefined) {
            partition.holders += 1;
            work.closed.delete(name);
        }
        // close a partition after its last holder
        else if (partition !== undefined && --partition.holders === 0) {
            if (work.opened.delete(name)) {
                this.partitions.delete(name);
            } else {
                work.closed.add(name);
            }
        }
    }

    /** Read the parent node's pipeline, failing for a root. */
    protected requireParent(): Pipeline {
        if (this.parent === undefined) {
            throw new TypeError(`root '${this.node.name}' has no parent pipeline`);
        }

        return this.parent;
    }

    /** Decide rows again as of the run's position. */
    async decide(rows: ReadonlyMap<string, Row | null>, run: Run): Promise<void> {
        // decide the rows and locate the candidates' partitions
        if (rows.size === 0) {
            return;
        }
        run.decided += rows.size;
        const present = [...rows.values()].filter((row): row is Row => row !== null);
        const candidates = await this.filter.prepare(present, run);
        const located = await this.input.locate(candidates, run);
        const partitions = new Map(zip(candidates, located));

        // place each row in its open partitions
        const isRoot = this.node.parent === undefined;
        const isWhole = isRoot && this.node.limitBy.length === 0;
        const hasRoot = isWhole && this.partitions.has("");
        for (const [key, row] of rows) {
            const values = row === null ? undefined : partitions.get(row);
            // skip partition set allocation when the row is excluded or on a root node
            if (row === null || values === undefined || values.length === 0) {
                this.place(key, null, NOWHERE, run);
            } else if (isWhole) {
                this.place(
                    key,
                    this.filter.resolve(row, run),
                    hasRoot ? ROOT_PARTITION : NOWHERE,
                    run,
                );
            } else {
                const names = new Set<string>();
                for (const value of values) {
                    const name = this.node.partition(value);
                    if (this.partitions.has(name)) {
                        names.add(name);
                    }
                }
                this.place(key, this.filter.resolve(row, run), names, run);
            }
        }
    }

    /** Place a decided row in its partitions. */
    protected abstract place(
        key: string,
        row: Row | null,
        names: ReadonlySet<string>,
        run: Run,
    ): void;

    /** Move a row between partitions and return the previous member. */
    protected move(key: string, names: ReadonlySet<string>): Member | undefined {
        // leave the old partitions and enter the new ones
        const member = this.members.get(key);
        const before = member?.partitions ?? NOWHERE;
        for (const name of before) {
            if (!names.has(name)) {
                this.partitions.get(name)?.members.delete(key);
            }
        }
        for (const name of names) {
            if (!before.has(name)) {
                found(this.partitions, name).members.add(key);
            }
        }

        return member;
    }

    /** Read each partition's candidates with their computed values. */
    protected async matched(values: readonly ColumnValue[], run: Run): Promise<Row[][]> {
        // read and decide the partitions' rows
        const members = await this.input.members(values, run);
        const candidates = new Set(await this.filter.prepare(members.flat(), run));

        // retain the candidates with their computed values
        return members.map((rows) =>
            rows.filter((row) => candidates.has(row)).map((row) => this.filter.resolve(row, run)),
        );
    }

    /** Read up to a count of each segment's candidates in the node's order after its row. */
    protected async ordered(
        segments: readonly Segment[],
        count: number,
        run: Run,
    ): Promise<Row[][]> {
        // read in the database's order, with the values of related rows
        const node = this.node;
        const isKeyed = node.path === undefined || node.path.kind === "key";
        const isMeasuredUpstream = this.context.upstream !== undefined && node.relations.length > 0;
        if (isKeyed && !isMeasuredUpstream) {
            const read = await run.ordered(
                node,
                segments,
                count,
                node.relations.length === 0 ? undefined : this.relationView(run),
            );

            return read.map((rows) => rows.map((row) => this.filter.adopt(row)));
        }
        // read in the database's order, then compute the values from the source's measures
        else if (isKeyed && !node.isRelational) {
            const read = await run.ordered(node, segments, count, undefined);
            await this.filter.measure(read.flat(), run);

            return read.map((rows) => rows.map((row) => this.filter.resolve(row, run)));
        }
        // read through the paths and retain the candidates after each segment's row
        else {
            const matched = await this.matched(
                segments.map((segment) => segment.value),
                run,
            );

            return zip(matched, segments).map(([rows, { after }]) =>
                rows
                    .filter((row) => after === undefined || node.compare(row, after) > 0)
                    .toSorted((left, right) => node.compare(left, right))
                    .slice(0, count),
            );
        }
    }

    /** Follow the node's relations as of the run's position. */
    protected relationView(run: Run): RelationView {
        const node = this.node;
        const arrangement = this.context.arrangement;

        return {
            decide: async (via, where, row) => {
                // answer by the relation's count of rows that reference the row
                const relation = node.relation(via, where);
                await arrangement.prepare(node, [row], run);
                const count = arrangement.measured(relation, relation.partitionValue(row), run)[
                    "count"
                ];

                return typeof count === "number" && count > 0;
            },
            delta: (after, upto) => run.dependents(node, after, upto),
            resolve: async (row) => {
                await arrangement.prepare(node, [row], run);

                return this.filter.related(row, run);
            },
        };
    }

    /** Create a partition. */
    static #partition(value: ColumnValue, holders: number): Partition {
        return { value, holders, members: new Set(), window: undefined, sequence: -1 };
    }

    /** Copy a set of partitions without one. */
    protected static without(names: ReadonlySet<string>, name: string): Set<string> {
        // copy the set without the name
        const next = new Set(names);
        next.delete(name);

        return next;
    }
}

/** The shared state of a dataflow's pipelines. */
export interface Context {
    /** Who the dataflow serves. */
    readonly audience: Audience;
    /** What the subscriber has. */
    readonly sink: Sink;
    /** The groups of the relations filters look up. */
    readonly arrangement: Arrangement;
    /** What a replica knows of its source. */
    readonly upstream: Upstream | undefined;
    /** The database read. */
    readonly database: DatabaseConnection;
    /** Whether selections store their rows. */
    readonly isMaterialized: boolean;
    /** The most rows one page of a snapshot reads. */
    readonly pageSize: number;
    /** Read the watched changes between two sequences through a reader, absent once compacted. */
    readonly changesThrough: (
        watches: readonly Watch[],
        after: number,
        through: number,
        reader: DatabaseConnection,
    ) => Promise<Change[] | undefined>;
}

/** A partition of a node that selected parent rows opened. */
export interface Partition {
    /** The selected parent rows' value that references it, null for a root. */
    readonly value: ColumnValue;
    /** How many selected parent rows reference it. */
    holders: number;
    /** The keys of the rows it has. */
    readonly members: Set<string>;
    /** The first rows of the node's order, when the node is limited. */
    window: Window | undefined;
    /** The log sequence its count read at. */
    sequence: number;
    /** The row a root's partition starts after. */
    start?: Row;
}

/** A row a node selects. */
export interface Member {
    /** The partitions with the row. */
    partitions: ReadonlySet<string>;
    /** The value keying each child's partition, in child order. */
    joins: readonly ColumnValue[];
    /** The row with its computed values, stored when the dataflow materializes. */
    row?: Row;
}
