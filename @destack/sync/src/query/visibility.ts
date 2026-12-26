import { type Dialect, render, sql, type SQL, TABLE } from "@destack/db";
import { present } from "@destack/schema";
import type { Audience } from "../feed/audience.ts";
import type { Node } from "./node.ts";

/** The rows an audience shows each relation below a node. */
export class Visibility {
    /** The id of the only root row, absent for many rows. */
    readonly #id: string | undefined;
    /** The condition on the rows of each read, by name. */
    readonly #conditions: ReadonlyMap<string, SQL>;

    /** Store the condition of each read. */
    private constructor(conditions: ReadonlyMap<string, SQL>, id: string | undefined) {
        this.#conditions = conditions;
        this.#id = id;
    }

    /** Read what an audience shows of a node's relations, for one row when given its id. */
    static async of(
        node: Node,
        audience: Pick<Audience, "readable">,
        id?: string,
    ): Promise<Visibility> {
        // list the reads of every relation below the node once
        const reads = new Map<string, Parameters<Audience["readable"]>>();
        const pending = [...node.relations];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            for (const read of [Visibility.#rows(next, id), Visibility.#joins(next)]) {
                if (read !== undefined) {
                    reads.set(Visibility.#name(read), read);
                }
            }
            pending.push(...next.relations);
        }

        // match the rows of each read
        const conditions = await Promise.all(
            [...reads].map(
                async ([name, read]) => [name, await audience.readable(...read)] as const,
            ),
        );

        return new Visibility(new Map(conditions), id);
    }

    /** Match a relation's rows. */
    rows(relation: Node): SQL {
        return this.#condition(Visibility.#rows(relation, this.#id));
    }

    /** Match the join rows of a relation's path, all for a path without a join table. */
    joins(relation: Node): SQL {
        const read = Visibility.#joins(relation);

        return read === undefined ? sql`true` : this.#condition(read);
    }

    /** Name the conditions by their text and parameters. */
    key(dialect: Dialect): string {
        const rendered = [...this.#conditions.values()].map((condition) => {
            const { text, parameters } = render(condition, dialect);

            return [text, parameters];
        });

        return JSON.stringify(rendered);
    }

    /** Find the condition of a read. */
    #condition(read: Parameters<Audience["readable"]>): SQL {
        const name = Visibility.#name(read);

        return present(this.#conditions.get(name), `the visible rows of '${name}'`);
    }

    /** Describe the read of a relation's rows. */
    static #rows(relation: Node, id: string | undefined): Parameters<Audience["readable"]> {
        // narrow a key relation to the only root row
        const { table, permission, path, parent, scopes } = relation;
        const isNarrow =
            id !== undefined &&
            path?.kind === "key" &&
            path.parent === "id" &&
            parent?.parent === undefined;
        const where = isNarrow ? { [path.column]: id } : {};

        return [table, permission, scopes, where];
    }

    /** Describe the read of a relation's join rows, absent without a join table. */
    static #joins(relation: Node): Parameters<Audience["readable"]> | undefined {
        const { path, joinPermission: permission, scopes } = relation;

        return path?.kind === "junction" ? [path.table, permission, scopes] : undefined;
    }

    /** Name a read by its table, permission, scopes and condition. */
    static #name([table, permission, scopes, where]: Parameters<Audience["readable"]>): string {
        return JSON.stringify([table[TABLE].sqlName, permission ?? null, scopes, where]);
    }
}
