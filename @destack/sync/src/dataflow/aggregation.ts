import { type ColumnValue, type Row, Condition, Predicate, type Scalar, Change } from "@destack/db";
import { canonicalize, found, JsonValue, zip } from "@destack/schema";
import type { Node } from "../query/node.ts";
import { NOWHERE, Pipeline, type Context } from "./pipeline.ts";
import { Watch } from "../feed/audience.ts";
import type { Run, Work } from "./run.ts";
import { Tally, type Result, type TallyReading } from "./tally.ts";
import type { Group } from "./upstream.ts";

/** The most partitions one grouped read counts, bounded by the parameter budget. */
const COUNTED_PARTITIONS = 500;

/** The aggregate groups of a node's rows per partition with their measures in tallies. */
export class Aggregation extends Pipeline {
    /** The tallies, by group name. */
    readonly tallies: Map<string, Tally>;
    /** What each tracked member adds, by key. */
    readonly contributions: Map<string, readonly Contribution[]>;
    /** Whether the aggregate decides its rows one by one. */
    readonly isTracked: boolean;
    /** The groups the run changed, by name, with their results before the change. */
    readonly #changed: Map<
        string,
        { readonly group: Record<string, Scalar>; readonly before: string }
    >;
    /** The groups that lost an extreme in the run, by name. */
    readonly #lost: Set<string>;

    /** Create the aggregation of a node. */
    constructor(node: Node, context: Context) {
        // create the pipeline with empty state
        super(node, context);
        this.tallies = new Map<string, Tally>();
        this.contributions = new Map<string, readonly Contribution[]>();
        this.#changed = new Map<
            string,
            { readonly group: Record<string, Scalar>; readonly before: string }
        >();
        this.#lost = new Set<string>();
        this.isTracked =
            (node.path !== undefined && node.path.kind !== "key") ||
            node.relations.length > 0 ||
            node.isRelating;
    }

    /** The groups of the tallies and the distinct values their extreme measures count. */
    get size(): number {
        let size = this.tallies.size;
        for (const tally of this.tallies.values()) {
            size += tally.counted;
        }

        return size;
    }

    /** Stop counting extreme values in every group, which then recounts a lost extreme. */
    shed(): void {
        for (const tally of this.tallies.values()) {
            tally.shed();
        }
    }

    /** Forget every group. */
    override forget(): void {
        // forget the partitions, members and groups
        super.forget();
        this.tallies.clear();
        this.contributions.clear();
        this.#changed.clear();
        this.#lost.clear();
    }

    /** Decide whether the subscriber is shown a group: every group of a query. */
    isShown(_group: Readonly<Record<string, Scalar>>): boolean {
        return true;
    }

    /** Empty closed partitions, count opened ones, and decide dirty rows again. */
    async step(work: Work, run: Run): Promise<void> {
        // empty the closed partitions
        for (const name of work.closed) {
            const partition = this.partitions.get(name);
            if (partition === undefined || partition.holders > 0) {
                continue;
            }
            for (const key of this.isTracked ? partition.members : []) {
                this.#assign(
                    key,
                    null,
                    Pipeline.without(found(this.members, key).partitions, name),
                    run,
                );
            }
            if (!this.isTracked) {
                this.#release(partition.value, run);
            }
            this.partitions.delete(name);
        }

        // count the opened partitions
        const opened = [...work.opened].filter(([name]) => this.partitions.has(name));
        if (!this.isTracked) {
            await this.#countAll(opened, run);
        } else if (this.node.parent !== undefined) {
            const read = await this.matched(
                opened.map(([, value]) => value),
                run,
            );
            for (const [[name], rows] of zip(opened, read)) {
                for (const row of rows) {
                    const key = this.node.keyName(row);
                    const partitions = this.members.get(key)?.partitions ?? NOWHERE;
                    this.#assign(key, row, new Set([...partitions, name]), run);
                }
            }
        } else if (opened.length > 0) {
            await this.pages(run, (rows) => this.decide(this.node.keyed(rows), run));
        }

        // decide the dirty rows again
        await this.decide(work.dirty, run);
        await this.regroup(run);
    }

    /** Count a linear aggregate's changes and send the moved groups. */
    async tally(run: Run): Promise<void> {
        await this.countImages(
            run,
            (value) => this.partitions.get(this.node.partition(value))?.sequence,
        );
        await this.regroup(run);
    }

    /** Count each change of the node's table out before and in after. */
    protected async countImages(
        run: Run,
        countedAt: (value: ColumnValue | undefined) => number | undefined,
    ): Promise<void> {
        // decide every image at once
        const node = this.node;
        const changes = run.changes.filter((change) => change.table === node.table);
        const affected = [...(run.affected.get(node.table)?.values() ?? [])];
        const candidates = new Set(
            await this.filter.prepare(
                [
                    ...changes.flatMap((change) => [Change.before(change), Change.after(change)]),
                    ...affected,
                ].filter((image): image is Row => image !== null),
                run,
            ),
        );

        // count each candidate image out or in
        for (const change of changes) {
            for (const [image, sign] of [
                [Change.before(change), -1],
                [Change.after(change), 1],
            ] as const) {
                const value = image === null ? undefined : Aggregation.#joined(node, image);
                const sequence = image === null ? undefined : countedAt(value);
                if (
                    image === null ||
                    sequence === undefined ||
                    change.sequence <= sequence ||
                    !candidates.has(image)
                ) {
                    continue;
                }
                const resolved = this.filter.resolve(image, run);
                const group = node.rowGroup(resolved, value);
                const name = JSON.stringify(group);
                if (!this.tallies.has(name) && sign < 0) {
                    throw new TypeError(
                        `tally of '${node.name}' lost group '${name}' at change ${change.sequence}, counted at ${sequence}`,
                    );
                }
                this.#note(name, group);
                const tally = this.#tally(name, group, sequence);
                if (change.sequence > tally.sequence && !tally.count(resolved, sign)) {
                    this.#lost.add(name);
                }
            }
        }

        // count again the groups of rows the audience decides again
        for (const row of affected) {
            const value = Aggregation.#joined(node, row);
            if (countedAt(value) !== undefined) {
                const group = node.rowGroup(this.filter.resolve(row, run), value);
                const name = JSON.stringify(group);
                this.#note(name, group);
                this.#lost.add(name);
            }
        }
    }

    /** Move a tracked member's contributions from its old groups to its new ones. */
    protected count(key: string, next: readonly Contribution[], run: Run): void {
        // count the row out of its groups
        for (const entry of this.contributions.get(key) ?? []) {
            this.#note(entry.name, entry.group);
            if (!found(this.tallies, entry.name).count(entry.row, -1)) {
                this.#lost.add(entry.name);
            }
        }

        // count it into its new ones
        for (const entry of next) {
            this.#note(entry.name, entry.group);
            this.#tally(entry.name, entry.group, run.position.sequence).count(entry.row, 1);
        }
        if (next.length === 0) {
            this.contributions.delete(key);
        } else {
            this.contributions.set(key, next);
        }
    }

    /** Send and return the groups with results the run changed. */
    protected async regroup(run: Run): Promise<Record<string, Scalar>[]> {
        // take the changed groups
        const changed = [...this.#changed.values()];
        const lost = new Set(this.#lost);
        this.#changed.clear();
        this.#lost.clear();

        // count again the groups that lost an extreme and send the moved ones
        const moved: Record<string, Scalar>[] = [];
        for (const { group, before } of changed) {
            const name = JSON.stringify(group);
            if (lost.has(name)) {
                await this.#recount(group, run);
            }
            const tally = this.tallies.get(name);
            if (tally?.isEmpty === true) {
                this.tallies.delete(name);
            }
            if (Aggregation.#signature(tally) !== before) {
                this.result(group, tally, run);
                moved.push(group);
            }
        }

        return moved;
    }

    /** Forget the groups a hydration changed. */
    protected settleHydration(): void {
        this.#changed.clear();
        this.#lost.clear();
    }

    /** Send a shown group's values while it has rows, or its leaving. */
    protected result(
        group: Readonly<Record<string, Scalar>>,
        tally: Tally | undefined,
        run: Run,
    ): void {
        this.context.sink.result(run, this.node, group, tally, this.isShown(group));
    }

    /** Read the node's selection a page at a time, in order. */
    protected async pages(run: Run, each: (rows: readonly Row[]) => Promise<void>): Promise<void> {
        let after: Row | undefined;
        for (let isDone = false; !isDone;) {
            // read the next page
            const [rows] = await run.ordered(
                this.node,
                [after === undefined ? { value: null } : { value: null, after }],
                this.context.pageSize,
                this.node.relations.length === 0 ? undefined : this.relationView(run),
            );
            if (rows === undefined) {
                throw new RangeError("an ordered read needs exactly one window");
            }
            isDone = rows.length < this.context.pageSize;
            after = rows.at(-1);
            await each(rows);
        }
    }

    /** Place a tracked member in its partitions. */
    protected place(key: string, row: Row | null, names: ReadonlySet<string>, run: Run): void {
        this.#assign(key, row, names, run);
    }

    /** Set a tracked member's partitions and count it into their groups. */
    #assign(key: string, row: Row | null, names: ReadonlySet<string>, run: Run): void {
        // count the row into its groups
        const node = this.node;
        const member = this.move(key, names);
        this.count(
            key,
            row === null
                ? (this.contributions.get(key) ?? []).filter((entry) => names.has(entry.partition))
                : [...names].map((partition) =>
                      Aggregation.contribution(
                          node,
                          row,
                          partition,
                          found(this.partitions, partition).value,
                      ),
                  ),
            run,
        );

        // retain the member in its partitions
        if (names.size === 0) {
            this.members.delete(key);
        } else if (member === undefined) {
            this.members.set(key, { partitions: names, joins: [] });
        } else {
            member.partitions = names;
        }
    }

    /** Note a group's result before the run first changes it. */
    #note(name: string, group: Record<string, Scalar>): void {
        if (!this.#changed.has(name)) {
            this.#changed.set(name, {
                group,
                before: Aggregation.#signature(this.tallies.get(name)),
            });
        }
    }

    /** Read a group's tally, starting an empty one at a sequence. */
    #tally(name: string, group: Record<string, Scalar>, sequence: number): Tally {
        let tally = this.tallies.get(name);
        if (tally === undefined) {
            tally = Tally.empty(this.node, group, sequence);
            this.tallies.set(name, tally);
        }

        return tally;
    }

    /** Count a linear aggregate's opened partitions, one grouped read per batch. */
    async #countAll(opened: readonly (readonly [string, ColumnValue])[], run: Run): Promise<void> {
        // build the conditions selecting the opened partitions
        const node = this.node;
        const path = node.path;
        const sequence = run.position.sequence;
        const batches: Condition[] = [];
        if (path?.kind === "key") {
            for (let start = 0; start < opened.length; start += COUNTED_PARTITIONS) {
                const batch = opened.slice(start, start + COUNTED_PARTITIONS);
                const values = batch.flatMap(([, value]) => {
                    const json = node.scalar(path.column, value);

                    return json === null ? [] : [json];
                });
                batches.push({ [path.column]: { in: values } });
            }
        } else if (opened.length > 0) {
            batches.push({});
        }

        // count each batch at its sequence
        for (const [name] of opened) {
            found(this.partitions, name).sequence = sequence;
        }
        for (const within of batches) {
            for (const [name, tally] of await this.tallyAt(within, run, "extremes")) {
                this.tallies.set(name, tally);
                this.result(tally.group, tally, run);
            }
        }
    }

    /** Count one group again by value as of the run's position, with its values counted. */
    async #recount(group: Readonly<Record<string, Scalar>>, run: Run): Promise<void> {
        // measure the group in its partition
        const node = this.node;
        const name = JSON.stringify(group);
        const counted =
            node.path === undefined || node.path.kind === "key"
                ? await this.tallyAt(
                      Condition.equal(
                          Object.fromEntries(
                              Object.entries(group).filter(([column]) =>
                                  Object.hasOwn(node.columns, column),
                              ),
                          ),
                      ),
                      run,
                      "values",
                      group,
                  )
                : await this.tallyRows(run, group, {
                      value: node.parentValue(node.groupPartition(group)),
                  });
        this.tallies.set(
            name,
            counted.get(name) ?? Tally.empty(node, { ...group }, run.position.sequence),
        );
    }

    /** Measure the groups a condition selects as of the run's position, by extreme or by value. */
    async tallyAt(
        within: Condition,
        run: Run,
        reading: TallyReading,
        only?: Readonly<Record<string, Scalar>>,
    ): Promise<Map<string, Tally>> {
        return run.tallied(this.node, within, reading, only, () =>
            this.#tallyAt(within, run, reading, only),
        );
    }

    /** Measure the groups a condition selects. */
    async #tallyAt(
        within: Condition,
        run: Run,
        reading: TallyReading,
        only?: Readonly<Record<string, Scalar>>,
    ): Promise<Map<string, Tally>> {
        // take the known head, else the run's position
        const node = this.node;
        const audience = this.context.audience;
        const position = run.position.sequence;
        const head = ((await run.database.log.peek()) ?? run.position).sequence;

        // read the node's and the audience's changes up to the head
        const counted = [{ table: node.table, scopes: node.scopes }];
        const changes = await this.context.changesThrough(
            [...counted, ...audience.watches(new Set([node.table]))],
            position,
            head,
            run.database,
        );

        // tally the rows one by one once the log dropped the range
        if (changes === undefined) {
            return this.tallyRows(run, only, { within });
        }

        // count the sure rows outside the delta in one grouped read, then add the decided ones
        const delta = await run.delta(node.table, changes, position, head);
        const read = await run.measure(node, within, reading, delta);
        const tallies = new Map(read.tallies.map((tally) => [JSON.stringify(tally.group), tally]));
        const sequence = await run.add(tallies, node, within, delta);

        // tally the rows one by one once a write landed meanwhile
        if (read.sequence !== head || (sequence ?? head) !== head) {
            return this.tallyRows(run, only, { within });
        }
        // shed the counted values when read by extreme, as a grouped read does
        else if (reading === "extremes") {
            for (const tally of tallies.values()) {
                tally.shed();
            }
        }

        // drop the groups outside the asked one
        for (const [name, tally] of tallies) {
            if (only !== undefined && !Aggregation.#isSameGroup(tally.group, only)) {
                tallies.delete(name);
            }
        }

        // undo the changes the read counted beyond the run's position, newest first
        const beyond = changes.filter((change) => Watch.matches(counted, change));
        const lost = await this.#undo(tallies, beyond, within, only, run);

        // recount the groups that lost an extreme
        await this.#recountLost(tallies, lost, within, run);
        for (const [name, tally] of tallies) {
            tally.sequence = position;
            if (tally.isEmpty) {
                tallies.delete(name);
            }
        }

        return tallies;
    }

    /** Count changed rows out of or into their tallies, returning groups that lost an extreme. */
    async #undo(
        tallies: Map<string, Tally>,
        beyond: readonly Change[],
        within: Condition,
        only: Readonly<Record<string, Scalar>> | undefined,
        run: Run,
    ): Promise<Set<string>> {
        // prepare the matching images
        const node = this.node;
        const position = run.position.sequence;
        const match = Predicate.compile(node.resolve(within), node.table);
        const images = beyond.flatMap((change) =>
            [Change.after(change), Change.before(change)].filter(
                (image): image is Row => image !== null && Predicate.matches(match, image),
            ),
        );
        const candidates = new Set(await this.filter.prepare(images, run));

        // count each image back from the newest change
        const lost = new Set<string>();
        for (const change of beyond.toReversed()) {
            for (const [image, sign] of [
                [Change.after(change), -1],
                [Change.before(change), 1],
            ] as const) {
                // count each row back in or out
                if (image === null || !Predicate.matches(match, image) || !candidates.has(image)) {
                    continue;
                }
                const resolved = this.filter.resolve(image, run);
                const group = node.rowGroup(resolved, Aggregation.#joined(node, image));
                if (only !== undefined && !Aggregation.#isSameGroup(group, only)) {
                    continue;
                }
                const name = JSON.stringify(group);
                const tally = tallies.get(name) ?? Tally.empty(node, group, position);
                tallies.set(name, tally);
                if (!tally.count(resolved, sign)) {
                    lost.add(name);
                }
            }
        }

        return lost;
    }

    /** Count the groups that lost an extreme again from their rows. */
    async #recountLost(
        tallies: Map<string, Tally>,
        lost: ReadonlySet<string>,
        within: Condition,
        run: Run,
    ): Promise<void> {
        const position = run.position.sequence;
        for (const name of lost) {
            const group = found(tallies, name).group;
            const exact = await this.tallyRows(run, group, { within });
            tallies.set(name, exact.get(name) ?? Tally.empty(this.node, group, position));
        }
    }

    /** Tally rows by group as of the run's position. */
    async tallyRows(
        run: Run,
        only: Readonly<Record<string, Scalar>> | undefined,
        selected: { readonly value: ColumnValue } | { readonly within: Condition },
    ): Promise<Map<string, Tally>> {
        // read the candidate rows
        const node = this.node;
        let rows: Row[];
        if ("value" in selected) {
            const [matched] = await this.matched([selected.value], run);
            if (matched === undefined) {
                throw new RangeError("a partition read needs exactly one partition");
            }
            rows = matched;
        } else {
            const read = await run.matching(node.table, {
                AND: [node.condition(), selected.within],
            });
            const candidates = await this.filter.prepare(read, run);
            rows = candidates.map((row) => this.filter.resolve(row, run));
        }

        // tally them by group
        const tallies = new Map<string, Tally>();
        for (const row of rows) {
            const group = node.rowGroup(
                row,
                "value" in selected ? selected.value : Aggregation.#joined(node, row),
            );
            if (only !== undefined && !Aggregation.#isSameGroup(group, only)) {
                continue;
            }
            const name = JSON.stringify(group);
            const tally = tallies.get(name) ?? Tally.empty(node, group, run.position.sequence);
            tally.count(row, 1);
            tallies.set(name, tally);
        }

        return tallies;
    }

    /** Let go of the groups of a partition no selected row references. */
    #release(value: ColumnValue, run: Run): void {
        // let go of each group of the partition
        const node = this.node;
        const partition = node.partition(value);
        for (const [name, tally] of this.tallies) {
            if (JSON.stringify(node.groupPartition(tally.group)) === partition) {
                this.tallies.delete(name);
                this.result(tally.group, undefined, run);
            }
        }
    }

    /** Whether two groups have the same values. */
    static #isSameGroup(
        left: Readonly<Record<string, Scalar>>,
        right: Readonly<Record<string, Scalar>>,
    ): boolean {
        return JsonValue.equals(left, right);
    }

    /** Write a group's result as text, empty once the group is empty. */
    static #signature(tally: Tally | undefined): string {
        return tally === undefined || tally.isEmpty
            ? ""
            : JSON.stringify([tally.rows, tally.values(), tally.averages()]);
    }

    /** Build what a row adds to its group in one partition. */
    protected static contribution(
        node: Node,
        row: Row,
        partition: string,
        value: ColumnValue | undefined,
    ): Contribution {
        const group = node.rowGroup(row, value);

        return { partition, group, name: JSON.stringify(group), row };
    }

    /** Read the parent value a row of a root or key-joined node joins. */
    static #joined(node: Node, row: Row): ColumnValue | undefined {
        return node.path?.kind === "key" ? row[node.path.column] : undefined;
    }
}

/** The measures of a relation the node's condition and computed values read, by parent value. */
export class Relation extends Aggregation {
    /** The log sequence a linear relation's count read at. */
    #sequence: number;

    /** Measure a relation of a node in a dataflow, before any count read. */
    constructor(node: Node, context: Context) {
        super(node, context);
        this.#sequence = -1;
    }

    /** Forget every group. */
    override forget(): void {
        super.forget();
        this.#sequence = -1;
    }

    /** Decide whether the subscriber is shown a group a selected row of the parent references. */
    override isShown(group: Readonly<Record<string, Scalar>>): boolean {
        const node = this.node;

        return (
            node.link().parent.hasRows &&
            (this.partitions.get(JSON.stringify(node.groupPartition(group)))?.holders ?? 0) > 0
        );
    }

    /** Measure every group as of a hydration's position. */
    async hydrate(run: Run): Promise<void> {
        // count every group of a linear relation
        if (!this.isTracked) {
            for (const [name, tally] of await this.tallyAt({}, run, "extremes")) {
                this.tallies.set(name, tally);
            }
            this.#sequence = run.position.sequence;

            return;
        }

        // decide every related row a page at a time
        await this.pages(run, (rows) => this.#measure(this.node.keyed(rows), run));
        this.settleHydration();
    }

    /** Apply a run's changes to every group, deciding the parent's referencing rows again. */
    override async step(work: Work, run: Run): Promise<void> {
        // count the changes, or decide the touched rows again
        if (this.isTracked) {
            const dirty = new Map(work.dirty);
            work.dirty.clear();
            await this.#measure(dirty, run);
        } else {
            await this.countImages(run, () => this.#sequence);
        }

        // decide the parent's rows that reference each moved group again
        const node = this.node;
        const link = node.link();
        const values = (await this.regroup(run))
            .map((group) => node.groupPartition(group))
            .filter((value) => value !== null)
            .map((value) => node.parentValue(value));
        const parent = this.requireParent();
        const holders = await run.lookup(
            parent.node.table,
            values.map((value) => ({ [link.parentColumn]: value })),
        );
        const dirty = run.work(parent).dirty;
        for (const row of holders.flat()) {
            dirty.set(parent.node.keyName(row), row);
        }
    }

    /** Send the groups selected rows newly reference, and let go of the others. */
    show(work: Work, run: Run): void {
        // let go of the groups no selected row references
        const node = this.node;
        for (const name of work.closed) {
            const partition = this.partitions.get(name);
            if (partition !== undefined && partition.holders === 0) {
                this.partitions.delete(name);
                this.result(node.groupFor(partition.value), undefined, run);
            }
        }

        // send the newly referenced groups
        for (const [name, value] of work.opened) {
            if (this.partitions.has(name)) {
                const group = node.groupFor(value);
                this.result(group, this.tallies.get(JSON.stringify(group)), run);
            }
        }
    }

    /** Decide related rows again and count each into its groups. */
    async #measure(rows: ReadonlyMap<string, Row | null>, run: Run): Promise<void> {
        // decide the rows and locate their holders
        const node = this.node;
        const present = [...rows.values()].filter((row): row is Row => row !== null);
        const candidates = await this.filter.prepare(present, run);
        const located = await this.input.locate(candidates, run);
        const values = new Map(zip(candidates, located));

        // count each row out of its old groups and into its new ones
        for (const [key, row] of rows) {
            const named = row === null ? undefined : values.get(row);
            if (row === null || named === undefined) {
                this.count(key, [], run);
            } else {
                const resolved = this.filter.resolve(row, run);
                this.count(
                    key,
                    named.map((value) =>
                        Aggregation.contribution(node, resolved, node.partition(value), value),
                    ),
                    run,
                );
            }
        }
    }
}

/** A node's aggregate groups as a replica's source measured them, with its predictions. */
export class Mirror extends Pipeline {
    /** The shown groups by name, with their measures and canonical text. */
    readonly #shown: Map<string, Group>;

    /** Mirror a node's groups in a dataflow, showing none yet. */
    constructor(node: Node, context: Context) {
        super(node, context);
        this.#shown = new Map<string, Group>();
    }

    /** The groups shown. */
    get size(): number {
        return this.#shown.size;
    }

    /** Forget every group. */
    override forget(): void {
        super.forget();
        this.#shown.clear();
    }

    /** Show the groups of opened partitions and let go of closed ones. */
    async step(work: Work, run: Run): Promise<void> {
        for (const name of work.closed) {
            const partition = this.partitions.get(name);
            if (partition !== undefined && partition.holders === 0) {
                this.partitions.delete(name);
            }
        }
        await this.refresh(run);
    }

    /** Read the groups again and send the changed ones. */
    async refresh(run: Run): Promise<void> {
        // read the groups of the open partitions
        const node = this.node;
        const groups = new Map<string, Group>();
        const upstream = this.context.upstream;
        if (upstream === undefined) {
            throw new TypeError(`mirror of '${node.name}' has no upstream`);
        }
        for (const group of await upstream.groups(node)) {
            const partition =
                node.path === undefined ? "" : JSON.stringify(node.groupPartition(group.group));
            if (this.partitions.has(partition)) {
                groups.set(canonicalize(group.group), group);
            }
        }

        // let go of the gone groups and send the changed ones
        for (const [name, { group }] of this.#shown) {
            if (!groups.has(name)) {
                this.#shown.delete(name);
                this.context.sink.result(run, node, group, undefined);
            }
        }
        for (const [name, group] of groups) {
            const shown = this.#shown.get(name);
            if (shown === undefined || !JsonValue.equals(shown.values, group.values)) {
                this.#shown.set(name, group);
                this.context.sink.result(run, node, group.group, Mirror.#result(group));
            }
        }
    }

    /** List the shown groups. */
    groups(): Group[] {
        return [...this.#shown.values()];
    }

    /** Place no rows. */
    protected place(): void {}

    /** Read a source's group as a result. */
    static #result(group: Group): Result {
        return {
            rows: group.rows,
            isEmpty: group.rows === 0,
            values: () => group.values,
            averages: () => group.averages,
        };
    }
}

/** What one row adds to an aggregate in one partition. */
interface Contribution {
    /** The partition the row counts in. */
    readonly partition: string;
    /** The group the row counts in. */
    readonly group: Record<string, Scalar>;
    /** The group's name. */
    readonly name: string;
    /** The row with its computed values. */
    readonly row: Row;
}
