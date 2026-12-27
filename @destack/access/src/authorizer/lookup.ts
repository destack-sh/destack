import {
    combine,
    jsonElements,
    listed,
    sql,
    type SQL,
    type SQLWrapper,
    TABLE,
    type Table,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth } from "@destack/schema";
import { Scope } from "@destack/sync";
import { PermissionReference } from "../declare/permission.ts";
import type { Policy } from "../declare/policy.ts";
import { ACCESS_PACKAGE_ID, anyone } from "../declare/principal.ts";
import { GrantPermission } from "../grant/permission.ts";
import { accessRelationship, type RelationshipColumnMap } from "../relationship/table.ts";
import type { Access } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { Extent } from "./extent.ts";
import { type Arrow, Graph, type RuleType } from "./graph.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { Rule } from "./rule.ts";

/** The columns of a reference: package, type, scope and identifier. */
const REFERENCE_COLUMNS = 4;

/** The most SELECTs in one compound that the SQLite of a Durable Object takes, as measured. */
const MAX_TERMS = 5;

/** The search for the rows of a table that a caller has a permission on. */
export class Lookup {
    /** The authorizer whose policies and mappings the lookup follows. */
    readonly #authorizer: Authorizer;
    /** The snapshot the statement reads. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** The rules of the caller. */
    readonly #rule: Rule;
    /** The caller's own objects and the objects of its roles, as reference tuples. */
    readonly #objects: readonly (readonly string[])[];
    /** The subjects that stand for the caller, as reference tuples. */
    readonly #subjects: readonly (readonly string[])[];

    /** Look up rows for a caller resolved in a scope. */
    constructor(authorizer: Authorizer, snapshot: Snapshot, access: Access) {
        // take the schema, the caller and its rules
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
        this.#rule = new Rule(authorizer, snapshot, access, { isRecorded: true });

        // list the caller's own objects and the objects of its roles
        const { authority, bindings, scopes } = access;
        const objects = [...authority.subjects, ...bindings.map(({ object }) => object)];
        this.#objects = objects.map(({ packageId, type, scope, id }) => [
            packageId,
            type,
            scope,
            id,
        ]);

        // list its subjects with their wildcards
        const places = scopes.map(({ id }) => id);
        this.#subjects = [
            ...authority.subjects.flatMap(({ packageId, type, scope, id, relation }) =>
                relation === undefined
                    ? [scope, "*"].flatMap((at) =>
                          [id, "*"].map((each) => [packageId, type, at, each]),
                      )
                    : [[packageId, type, scope, id]],
            ),
            ...["*", ...places].map((at) => [ACCESS_PACKAGE_ID, anyone.name, at, "*"]),
        ];
    }

    /** Match the rows that may have some permissions, or that have them for sure. */
    async candidates(
        permissions: readonly PermissionReference[],
        extent: "some" | "all",
        { source, isHome = false }: { readonly source?: Table; readonly isHome?: boolean } = {},
    ): Promise<SQL> {
        // refuse an undeclared permission
        for (const permission of permissions) {
            this.#authorizer.schema.expression(permission);
        }

        // leave out the permissions on every row
        const mapping = this.#authorizer.schema.requireMapping(nth(permissions, 0));
        const row = source ?? mapping.table;
        const open = isHome
            ? permissions.filter((permission) => !this.#access.hasEverywhere(permission))
            : permissions;
        if (open.length === 0) {
            return Rule.typed(mapping, row);
        }

        // leave a past or layered snapshot to the check
        const { decidingTables } = this.#authorizer.schema;
        if (!(await this.#snapshot.isCurrentIn(decidingTables))) {
            return extent === "all" ? sql`false` : sql`true`;
        }
        // look up the narrowest permissions alone, where the check decides the rows
        const asked = extent === "some" ? this.#authorizer.schema.graph.narrowest(open) : open;
        const conditions = await Promise.all(
            asked.map((permission) => this.#condition(permission, mapping, row, extent, isHome)),
        );

        return combine([Rule.typed(mapping, row), ...conditions], "AND");
    }

    /** Match the rows with one permission, for sure or perhaps. */
    async #condition(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        extent: "some" | "all",
        isHome: boolean,
    ): Promise<SQL> {
        // match none at a gate
        if (this.#access.blocked(permission) !== undefined) {
            return sql`false`;
        }

        // find the scopes with all rows allowed, and those with the open rows allowed
        const { schema } = this.#authorizer;
        const types = schema.graph.types(permission);
        const isAnywhere = mapping.scope === undefined || mapping.policy.publishesTo(this.#access);
        const chain = this.#access.scopes.flatMap(({ id, scope }) => [id, scope]);
        const scopes = isAnywhere ? [undefined] : isHome ? [this.#access.scope] : new Set(chain);
        const allScopes: (string | undefined)[] = [];
        const openScopes: (string | undefined)[] = [];
        for (const scope of scopes) {
            const closed = await Extent.of(
                permission,
                { mapping, scope, isOpen: false },
                this.#rule,
            );
            const open = await Extent.of(permission, { mapping, scope, isOpen: true }, this.#rule);
            if (closed === "all" || closed === extent) {
                allScopes.push(scope);
            } else if (open === "all" || open === extent) {
                openScopes.push(scope);
            }
        }
        const inScopes = (among: readonly (string | undefined)[]) =>
            isAnywhere
                ? sql`true`
                : listed(TableMapping.scopeColumn(row, mapping), sql`${JSON.stringify(among)}`);
        const conditions = [
            ...(allScopes.length === 0 ? [] : [inScopes(allScopes)]),
            ...(openScopes.length === 0
                ? []
                : [sql`(${inScopes(openScopes)} AND ${this.#open(mapping, row, extent)})`]),
        ];

        // add the rows below the caller's shares, but in scopes with every row matched
        const others = [...scopes].filter((scope) => !allScopes.includes(scope));
        if (extent === "some" && others.length > 0) {
            const bounds = schema.graph.bounds(permission);
            const own =
                conditions.length > 0
                    ? this.#isBelow(bounds, mapping, row)
                    : this.#isAmong(bounds, mapping, row);
            conditions.push(sql`(${inScopes(others)} AND ${own})`);
        }
        const grant = this.#grant(permission, types, mapping, row, extent, isHome);

        return sql`((${conditions.length === 0 ? sql`false` : combine(conditions, "OR")}) AND ${grant})`;
    }

    /** Match the open rows, for sure or perhaps. */
    #open(mapping: TableMapping, row: Table, extent: "some" | "all"): SQL {
        // require the row itself to be open
        const { schema: declared } = this.#authorizer;
        const isPrivate = this.#rule.isPrivate(mapping, row);
        const own = isPrivate === undefined ? sql`true` : sql`NOT ${isPrivate}`;
        const starts = this.#containers(mapping);
        if (starts.length === 0) {
            return own;
        }

        // list the types above it
        const above = new Set<TableMapping>();
        const pending = [...starts];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const targets =
                next.type === undefined
                    ? [next.target]
                    : [...declared.tableMappings.values()].filter(
                          (each) =>
                              each.policy.definition.scope !== true &&
                              declared.hasPrivateRows(each),
                      );
            for (const target of targets) {
                if (!above.has(target) && declared.hasTable(target)) {
                    above.add(target);
                    pending.push(...this.#containers(target));
                }
            }
        }

        // find a private or missing object above it
        const up = sql.identifier("up");
        const steps = [...above].flatMap((type) =>
            this.#containers(type).map((arrow) => this.#step(up, type, arrow)),
        );
        const leads = starts.map((arrow) => this.#lead(arrow, mapping, row));
        const closed = [...above].map((type) => this.#closed(up, type));

        // refuse an object of another type for a sure answer
        const arrows = [...starts, ...[...above].flatMap((type) => this.#containers(type))];
        const isOther = arrows.some(
            ({ type, target }) => type !== undefined || !declared.hasTable(target),
        );
        if (extent === "all" && isOther) {
            const names = JSON.stringify([...above].map(({ policy }) => Lookup.#name(policy)));
            closed.push(
                sql`NOT (${listed(sql`${up}.package || ':' || ${up}.type`, sql`${names}`)})`,
            );
        }

        return sql`(${own} AND NOT EXISTS (${this.#walk(up, leads, steps)}
            SELECT 1 FROM ${up} WHERE ${combine(closed, "OR")}))`;
    }

    /** Match a walk at a private or missing object of a type. */
    #closed(at: SQLWrapper, type: TableMapping): SQL {
        // find the object's open row
        const object = this.#alias(type.table);
        const isPrivate = this.#rule.isPrivate(type, object);
        const open = isPrivate === undefined ? sql`` : sql` AND NOT ${isPrivate}`;

        return sql`(${Lookup.#isOf(at, type)} AND ${at}.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${this.#from(object)}
            WHERE ${Lookup.#isAt(at, type, object)}${open}))`;
    }

    /** List the arrows to the containers of a type, one per key. */
    #containers(mapping: TableMapping): readonly Arrow[] {
        const arrows = this.#authorizer.schema.graph.containers(mapping);

        return [...new Map(arrows.map((arrow) => [Graph.arrowKey(arrow), arrow])).values()];
    }

    /** Match the rows below the caller's shares, from each row up. */
    #isBelow(types: readonly RuleType[], mapping: TableMapping, row: Table): SQL {
        // walk up from the row itself
        const up = sql.identifier("up");
        const { packageId, name } = mapping.policy.definition;
        const start = sql`SELECT CAST(${packageId} AS TEXT) AS package, CAST(${name} AS TEXT) AS type,
            CAST(${TableMapping.scopeColumn(row, mapping)} AS TEXT) AS scope, CAST(${TableMapping.column(row, mapping.id)} AS TEXT) AS id`;
        const steps = types.flatMap(({ mapping: type, arrows }) =>
            [...arrows.values()].map((arrow) => this.#step(up, type, arrow)),
        );

        // match the caller's objects, shares and fields
        const relationship = this.#alias(accessRelationship);
        const matches = [
            sql`(${up}.package, ${up}.type, ${up}.scope, ${up}.id) IN (${Lookup.#tuples(this.#objects, REFERENCE_COLUMNS)})`,
            sql`EXISTS (SELECT 1 FROM ${this.#from(relationship)}
                WHERE ${relationship.objectPackageId} = ${up}.package AND ${relationship.objectType} = ${up}.type
                    AND ${relationship.objectScope} = ${up}.scope AND ${relationship.objectId} = ${up}.id
                    AND ${Lookup.#isAny(Lookup.#subject(relationship), this.#subjects)})`,
            ...types.flatMap((type) => {
                const object = this.#alias(type.mapping.table);
                const conditions = [
                    ...this.#fields(type, object).map(({ columns, values }) =>
                        Lookup.#isAny(columns, values),
                    ),
                    ...this.#conditions(type, types, object),
                ];

                return conditions.length === 0
                    ? []
                    : [
                          sql`(${Lookup.#isOf(up, type.mapping)} AND EXISTS (SELECT 1 FROM ${this.#from(object)}
                              WHERE ${Lookup.#isAt(up, type.mapping, object)} AND ${combine(conditions, "OR")}))`,
                      ];
            }),
        ];

        return sql`EXISTS (${this.#walk(up, [start], steps)} SELECT 1 FROM ${up} WHERE ${combine(matches, "OR")})`;
    }

    /** Match the rows below the caller's shares, from the shares down. */
    #isAmong(types: readonly RuleType[], mapping: TableMapping, row: Table): SQL {
        // start at the caller's objects, shares and fields
        const relationship = this.#alias(accessRelationship);
        const starts = [
            Lookup.#tuples(this.#objects, REFERENCE_COLUMNS),
            sql`SELECT ${relationship.objectPackageId}, ${relationship.objectType}, ${relationship.objectScope}, ${relationship.objectId}
                FROM ${this.#by(Lookup.#subject(relationship), this.#subjects, relationship)}`,
            ...types.flatMap((type) => {
                // read the objects by each field, and by the conditions
                const object = this.#alias(type.mapping.table);
                const reference = Lookup.#reference(type.mapping, object);
                const conditions = this.#conditions(type, types, object);

                return [
                    ...this.#fields(type, object).map(
                        ({ columns, values }) =>
                            sql`${reference} FROM ${this.#by(columns, values, object)} AND ${Rule.typed(type.mapping, object)}`,
                    ),
                    ...(conditions.length === 0
                        ? []
                        : [
                              sql`${reference} FROM ${this.#from(object)}
                                  WHERE ${Rule.typed(type.mapping, object)} AND ${combine(conditions, "OR")}`,
                          ]),
                ];
            }),
        ];

        return this.#descend(types, starts, mapping, row);
    }

    /** Match the rows among some objects or below them. */
    #descend(
        types: readonly RuleType[],
        starts: readonly SQL[],
        mapping: TableMapping,
        row: Table,
    ): SQL {
        // walk down to the rows' type
        const down = sql.identifier("down");
        const steps = types.flatMap(({ mapping: type, arrows }) =>
            [...arrows.values()].map((arrow) => this.#stepDown(down, type, arrow)),
        );
        const walk = this.#walk(down, starts, steps);
        const found = sql`${walk} SELECT ${down}.id FROM ${down} WHERE ${Lookup.#isOf(down, mapping)}`;

        // read the identifiers before the rows in PostgreSQL
        const ids =
            this.#snapshot.database.dialect === "sqlite"
                ? found
                : sql`SELECT unnest(ARRAY(${found}))`;

        return sql`${TableMapping.column(row, mapping.id)} IN (${ids})`;
    }

    /** List the fields of a type that may name the caller. */
    #fields(
        { mapping, leaves }: RuleType,
        object: Table,
    ): readonly {
        readonly columns: readonly SQLWrapper[];
        readonly values: readonly (readonly string[])[];
    }[] {
        // take the field of each relation once
        const fields = new Map(
            leaves.flatMap((leaf) => {
                const field = leaf.kind === "relation" ? mapping.relations[leaf.name] : undefined;

                return field === undefined ? [] : [[field.column, field]];
            }),
        );

        const ids = new Set(["*", ...this.#access.authority.subjects.map(({ id }) => id)]);

        return [...fields.values()].map(({ column, subject }) => {
            // match the identifier of a reference to one type, and the tuple of one to any
            const id = TableMapping.column(object, column);
            if (subject === undefined) {
                return { columns: [id], values: [...ids].map((each) => [each]) };
            }
            const names = [subject.packageId, subject.type, subject.scope];

            return {
                columns: [...names.map((name) => TableMapping.column(object, name)), id],
                values: this.#subjects,
            };
        });
    }

    /** List the conditions of a type's rules that no share decides. */
    #conditions(
        { mapping, leaves }: RuleType,
        types: readonly RuleType[],
        object: Table,
    ): readonly SQL[] {
        // match each condition over attributes
        const conditions = [...new Set(leaves)].flatMap((leaf) => {
            if (leaf.kind !== "resource") {
                return [];
            }
            const reach = this.#rule.resource(leaf, mapping, object, false);

            return [reach === "all" ? sql`true` : reach];
        });

        // match a parent or owner scope with a role
        const scopes = this.#rule.scopes(types.flatMap(({ permissions }) => permissions));
        const columns = scopes.length === 0 ? [] : this.#authorizer.schema.scopeColumns(mapping);

        return [
            ...conditions,
            ...columns.map((column) =>
                this.#rule.within(TableMapping.column(object, column), scopes),
            ),
        ];
    }

    /** Match the rows that the caller's grant covers. */
    #grant(
        permission: PermissionReference,
        types: readonly RuleType[],
        mapping: TableMapping,
        row: Table,
        extent: "some" | "all",
        isHome: boolean,
    ): SQL {
        // cover every row without a grant
        const entries = this.#access.permissions?.filter(
            (entry) => !GrantPermission.isOnApproval(entry),
        );
        if (entries === undefined) {
            return sql`true`;
        }
        const { scope } = this.#access;
        const isCovering = entries.some(
            (entry) =>
                GrantPermission.implies(entry.permission, permission) &&
                entry.objectId === undefined &&
                entry.where === undefined &&
                (entry.scope === undefined || (isHome && entry.scope === scope)),
        );
        if (isCovering || extent === "all") {
            return isCovering ? sql`true` : sql`false`;
        }

        // leave an entry for several objects to the check
        const permissions = types.flatMap((type) => type.permissions);
        const relevant = entries.filter((entry) =>
            permissions.some((each) => GrantPermission.implies(entry.permission, each)),
        );
        const isWide = relevant.some(
            ({ permission: target, objectId }) =>
                typeof target === "string" || objectId === undefined,
        );
        const isElsewhere = types.some(({ arrows }) =>
            [...arrows.values()].some((arrow) => arrow.scope === ANY_SCOPE),
        );
        if (isWide || isElsewhere) {
            return sql`true`;
        }

        // match the rows below its objects
        const scopes = [Scope.universe.id, ...this.#access.scopes.map(({ id }) => id)];
        const objects = relevant.flatMap(({ permission: target, objectId, scope: only }) =>
            typeof target === "string" || objectId === undefined
                ? []
                : (only === undefined ? scopes : [only]).map((at) => [
                      target.packageId,
                      target.type,
                      at,
                      objectId,
                  ]),
        );

        return this.#descend(types, [Lookup.#tuples(objects, REFERENCE_COLUMNS)], mapping, row);
    }

    /** Walk along some steps from some starts. */
    #walk(at: SQLWrapper, starts: readonly SQL[], steps: readonly SQL[]): SQL {
        // start from all at once, and join the steps from each object beside it
        const start = sql`SELECT * FROM (${Lookup.#union(starts)}) AS start`;
        const terms = steps.length === 0 ? [start] : [start, this.#beside(at, steps)];

        return sql`WITH RECURSIVE ${at}(package, type, scope, id) AS (${sql.join(terms, sql` UNION `)})`;
    }

    /** Select what some steps lead to from each object that a walk is at. */
    #beside(at: SQLWrapper, steps: readonly SQL[]): SQL {
        // join them laterally in PostgreSQL, and through one JSON value for each object in SQLite
        const step = sql.identifier("step");
        const next = Lookup.#union(steps);
        if (this.#snapshot.database.dialect !== "sqlite") {
            return sql`SELECT ${step}.* FROM ${at} CROSS JOIN LATERAL (${next}) AS ${step}`;
        }
        const found = sql`(SELECT json_group_array(json_array(package, type, scope, id)) FROM (${next}) AS next)`;

        return sql`SELECT ${Lookup.#elements(step, REFERENCE_COLUMNS)} FROM ${at} CROSS JOIN ${jsonElements(found, "step")}`;
    }

    /** Join some selects of references, nested in groups that one compound takes. */
    static #union(selects: readonly SQL[]): SQL {
        // join as many as one compound takes
        if (selects.length <= MAX_TERMS) {
            return sql.join([...selects], sql` UNION ALL `);
        }

        // join a group of them in each term
        const size = Math.ceil(selects.length / MAX_TERMS);
        const groups = Array.from({ length: Math.ceil(selects.length / size) }, (_, group) =>
            Lookup.#union(selects.slice(group * size, (group + 1) * size)),
        );

        return Lookup.#union(groups.map((group) => sql`SELECT * FROM (${group}) AS part`));
    }

    /** Select the object that an arrow leads to from a row. */
    #lead(arrow: Arrow, mapping: TableMapping, row: Table): SQL {
        const { packageId, type, scope, id } = this.#target(arrow, mapping, row);

        return sql`SELECT CAST(${packageId} AS TEXT) AS package, CAST(${type} AS TEXT) AS type, CAST(${scope} AS TEXT) AS scope, CAST(${id} AS TEXT) AS id
            WHERE ${TableMapping.column(row, arrow.id)} IS NOT NULL`;
    }

    /** Select the object that an arrow leads to from the one a walk is at. */
    #step(up: SQLWrapper, mapping: TableMapping, arrow: Arrow): SQL {
        // follow the relationships of the object
        if (arrow.link !== undefined) {
            const { packageId, name } = mapping.policy.definition;
            const link = this.#alias(accessRelationship);

            return sql`SELECT ${link.subjectPackageId} AS package, ${link.subjectType} AS type, ${link.subjectScope} AS scope, ${link.subjectId} AS id
                FROM ${this.#from(link)}
                WHERE ${Lookup.#isOf(up, mapping)} AND ${link.objectPackageId} = ${packageId} AND ${link.objectType} = ${name}
                    AND ${link.objectScope} = ${up}.scope AND ${link.objectId} = ${up}.id AND ${link.relation} = ${arrow.link}`;
        }

        // follow its columns
        const object = this.#alias(mapping.table);
        const { packageId, type, scope, id } = this.#target(arrow, mapping, object);

        return sql`SELECT ${packageId} AS package, ${type} AS type, ${scope} AS scope, ${id} AS id FROM ${this.#from(object)}
            WHERE ${Lookup.#isOf(up, mapping)} AND ${Lookup.#isAt(up, mapping, object)}`;
    }

    /** Select the objects that an arrow leads from to the one a walk is at. */
    #stepDown(down: SQLWrapper, mapping: TableMapping, arrow: Arrow): SQL {
        // follow the relationships to the object
        const { packageId, name } = mapping.policy.definition;
        if (arrow.link !== undefined) {
            const link = this.#alias(accessRelationship);

            return sql`SELECT ${link.objectPackageId} AS package, ${link.objectType} AS type, ${link.objectScope} AS scope, ${link.objectId} AS id
                FROM ${this.#from(link)}
                WHERE ${Lookup.#isOf(down, arrow.target)} AND ${link.objectPackageId} = ${packageId} AND ${link.objectType} = ${name}
                    AND ${link.relation} = ${arrow.link} AND ${link.subjectPackageId} = ${down}.package AND ${link.subjectType} = ${down}.type
                    AND ${link.subjectScope} = ${down}.scope AND ${link.subjectId} = ${down}.id`;
        }

        // follow the columns that refer to it
        const object = this.#alias(mapping.table);
        const { target, type, key, scope } = arrow;
        const hasKey = key !== target.id;
        const source = this.#alias(target.table);
        const id = hasKey
            ? sql`(SELECT ${TableMapping.column(source, key)} FROM ${this.#from(source)} WHERE ${Lookup.#isAt(down, target, source)})`
            : sql`${down}.id`;
        const refers =
            type !== undefined
                ? sql`${TableMapping.column(object, type.packageId)} = ${down}.package AND ${TableMapping.column(object, type.type)} = ${down}.type
                    AND ${TableMapping.column(object, type.scope)} = ${down}.scope`
                : sql`${Lookup.#isOf(down, target)}${
                      target.scope === undefined || scope !== undefined
                          ? sql``
                          : sql` AND ${TableMapping.scopeColumn(object, mapping)} = ${down}.scope`
                  }`;

        return sql`${Lookup.#reference(mapping, object)} FROM ${this.#from(object)}
            WHERE ${refers} AND ${TableMapping.column(object, arrow.id)} = ${id} AND ${Rule.typed(mapping, object)}`;
    }

    /** Read the object that an arrow's columns refer to. */
    #target(
        { target, id, key, scope, type }: Arrow,
        mapping: TableMapping,
        row: Table,
    ): Record<"packageId" | "type" | "scope" | "id", SQLWrapper> {
        // read a reference to any type from its columns
        const column = TableMapping.column(row, id);
        if (type !== undefined) {
            return {
                packageId: TableMapping.column(row, type.packageId),
                type: TableMapping.column(row, type.type),
                scope: TableMapping.column(row, type.scope),
                id: column,
            };
        }

        // read the scope and identifier of the target
        const { packageId, name } = target.policy.definition;
        const object = this.#alias(target.table);
        const own = TableMapping.scopeColumn(object, target);
        const read = (value: SQLWrapper, condition: SQL) =>
            sql`(SELECT ${value} FROM ${this.#from(object)} WHERE ${TableMapping.column(object, key)} = ${column} AND ${Rule.typed(target, object)}${condition})`;
        const at =
            target.scope === undefined
                ? sql`${Scope.universe.id}`
                : scope === ANY_SCOPE
                  ? read(own, sql``)
                  : sql`${scope ?? TableMapping.scopeColumn(row, mapping)}`;

        return {
            packageId: sql`${packageId}`,
            type: sql`${name}`,
            scope: at,
            id:
                key === target.id
                    ? column
                    : read(
                          TableMapping.column(object, target.id),
                          scope === ANY_SCOPE ? sql`` : sql` AND ${own} = ${at}`,
                      ),
        };
    }

    /** Select an object's reference. */
    static #reference(mapping: TableMapping, object: Table): SQL {
        const { packageId, name } = mapping.policy.definition;

        return sql`SELECT CAST(${packageId} AS TEXT) AS package, CAST(${name} AS TEXT) AS type, CAST(${TableMapping.scopeColumn(object, mapping)} AS TEXT) AS scope, CAST(${TableMapping.column(object, mapping.id)} AS TEXT) AS id`;
    }

    /** Write a type as one text, as a walk's columns joined. */
    static #name({ definition }: Policy): string {
        return `${definition.packageId}:${definition.name}`;
    }

    /** Match a walk at an object of a type. */
    static #isOf(at: SQLWrapper, { policy }: TableMapping): SQL {
        return sql`${at}.type = ${policy.name} AND ${at}.package = ${policy.definition.packageId}`;
    }

    /** Match the row of the object a walk is at. */
    static #isAt(at: SQLWrapper, mapping: TableMapping, object: Table): SQL {
        const scope =
            mapping.scope === undefined
                ? sql``
                : sql`${TableMapping.column(object, mapping.scope)} = ${at}.scope AND `;
        const type = mapping.isShared === true ? sql` AND ${Rule.typed(mapping, object)}` : sql``;

        return sql`${scope}${TableMapping.column(object, mapping.id)} = ${at}.id${type}`;
    }

    /** List the columns of a relationship's subject. */
    static #subject(relationship: RelationshipColumnMap): readonly SQLWrapper[] {
        const { subjectPackageId, subjectType, subjectScope, subjectId } = relationship;

        return [subjectPackageId, subjectType, subjectScope, subjectId];
    }

    /** Match the rows with any of some values. */
    static #isAny(columns: readonly SQLWrapper[], values: readonly (readonly string[])[]): SQL {
        return sql`(${sql.join([...columns], sql`, `)}) IN (${Lookup.#tuples(values, columns.length)})`;
    }

    /** Read the rows with any of some values, from the values to the rows. */
    #by(columns: readonly SQLWrapper[], values: readonly (readonly string[])[], table: Table): SQL {
        const each = sql.identifier("each");
        const matches = columns.map(
            (column, position) => sql`${column} = ${each}.value ->> ${sql.raw(String(position))}`,
        );

        return sql`${jsonElements(sql`${JSON.stringify(values)}`, "each")} CROSS JOIN ${this.#from(table)}
            WHERE ${sql.join(matches, sql` AND `)}`;
    }

    /** Select some tuples as rows. */
    static #tuples(tuples: readonly (readonly string[])[], width: number): SQL {
        const each = sql.identifier("each");

        return sql`SELECT ${Lookup.#elements(each, width)} FROM ${jsonElements(sql`${JSON.stringify(tuples)}`, "each")}`;
    }

    /** Read the columns of a tuple in JSON. */
    static #elements(tuple: SQLWrapper, width: number): SQL {
        const values = Array.from(
            { length: width },
            (_, position) => sql`${tuple}.value ->> ${sql.raw(String(position))}`,
        );

        return sql.join(values, sql`, `);
    }

    /** Name a table for one place of the statement. */
    #alias<Definition extends Table>(table: Definition) {
        return this.#rule.alias(table, "a");
    }

    /** Read a named table and record it for commit conflicts. */
    #from(table: Table): SQL {
        this.#rule.record(table[TABLE].source ?? table);

        return this.#rule.from(table);
    }
}
