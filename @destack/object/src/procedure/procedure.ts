import { oc } from "@orpc/contract";
import { DECLARED_ERRORS } from "../error/call.ts";
import { InputSchema } from "../method/input.ts";
import { Edition, type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { PackageVersion } from "@destack/package";
import { Expression } from "@destack/db";
import { PermissionReference, type Permission, type Policy } from "@destack/access/declare";
import { ObjectTypeReference } from "@destack/sync";

/** The header with the callee package release a caller was built against, its API version. */
export const VERSION_HEADER = "Destack-Version";

/** The header with the edition of a procedure's input its caller was built against. */
export const EDITION_HEADER = "Destack-Edition";

/** A procedure, as its requirements are read from it. */
const PROCEDURE = schema.looseObject({ "~orpc": schema.looseObject({ meta: schema.unknown() }) });

/** Who may call a procedure. */
export const ProcedurePermission = schema.union([
    /** The permission the server checks on the call's target. */
    PermissionReference,
    /** The permission the object store checks on each row the call reads or writes. */
    schema.object({ rows: PermissionReference }),
    /** The permissions the served types declare. */
    schema.literal("rows"),
    /** The kinds of principals that call as themselves. */
    schema.object({ principals: schema.array(ObjectTypeReference).min(1) }),
    /** Anyone, for a public procedure. */
    schema.literal("anyone"),
]);

/** Who may call a procedure. */
export type ProcedurePermission = schema.Infer<typeof ProcedurePermission>;

/** The access and audit requirements of a procedure. */
export const ProcedureAccess = schema.object({
    /** The required credentials. */
    authentication: schema.enum(["public", "identity", "machine"]),
    /** Who may call it. */
    permission: ProcedurePermission,
    /** The category of the event a call records when it ends, or false to record only denials. */
    audit: schema.union([schema.literal(false), schema.enum(["activity", "access"])]),
});

/** The access and audit requirements of a procedure. */
export type ProcedureAccess = schema.Infer<typeof ProcedureAccess>;

/** The fields each edition computes from an earlier edition's fields. */
const Conversions = schema.record(
    schema.string().regex(/^[1-9]\d*$/u),
    schema.record(schema.string().min(1), Expression.schema),
);

/** Whether a row in an input has every field, as a creation's does, or some of them. */
const RowExtent = schema.enum(["whole", "partial"]);

/** Where a method's input has rows of its type. */
export const InputRows = schema.object({
    /** The row whose fields are the input's own. */
    input: RowExtent.exactOptional(),
    /** The rows of a batch. */
    items: RowExtent.exactOptional(),
    /** The fields a bulk method matches objects by. */
    where: RowExtent.exactOptional(),
});
/** Where a method's input has rows of its type. */
export type InputRows = schema.Infer<typeof InputRows>;

/** A procedure's declared requirements and the conversions of inputs from earlier releases. */
const procedureMeta = ProcedureAccess.extend({
    /** The package defining the procedure, whose releases its callers speak. */
    package: PackageVersion,
    /** The input fields each edition computes from an earlier input's fields. */
    convert: Conversions.exactOptional(),
    /** The conversions of a type's rows, and where the input has them. */
    rows: schema.object({ convert: Conversions, in: InputRows }).exactOptional(),
});

/** A procedure's declared requirements and the conversions of inputs from earlier releases. */
export const ProcedureMetadata = Object.assign(procedureMeta, {
    /** Read a procedure's declared requirements and conversions. */
    of(procedure: { readonly "~orpc": { readonly meta: unknown } }): ProcedureMetadata {
        return procedureMeta.parse(procedure["~orpc"].meta);
    },

    /** Read the edition of a procedure's input. */
    edition({ convert = {}, rows }: Pick<ProcedureMetadata, "convert" | "rows">): number {
        return Edition.of(convert, rows?.convert ?? {});
    },

    /** Convert an earlier edition's input to the fields the schema `input` takes. */
    convert(
        meta: Pick<ProcedureMetadata, "convert" | "rows">,
        input: unknown,
        given: JsonObject,
        edition: number,
    ): JsonObject {
        // convert the rows in the batch and in the match
        const { convert = {}, rows } = meta;
        const served = ProcedureMetadata.edition(meta);
        const converted = { ...given };
        for (const name of ["items", "where"] as const) {
            const extent = rows?.in[name];
            const value = given[name];
            if (rows !== undefined && extent !== undefined && value !== undefined) {
                const taken: unknown = InputSchema.shape(input)?.[name];
                const row: unknown = taken instanceof schema.Array ? taken.element : taken;
                const upgrade = (item: JsonValue): JsonValue =>
                    JsonValue.isObject(item)
                        ? InputSchema.take(
                              row,
                              Expression.upgrade(rows.convert, item, edition, served, extent),
                          )
                        : item;
                converted[name] = Array.isArray(value) ? value.map(upgrade) : upgrade(value);
            }
        }

        // convert the row the input itself is, then the fields the method converts
        const row =
            rows?.in.input === undefined
                ? converted
                : Expression.upgrade(rows.convert, converted, edition, served, rows.in.input);

        return InputSchema.take(input, Expression.upgrade(convert, row, edition, served));
    },

    /** Read the requirements of the procedure at a path of a router. */
    at(router: object, path: readonly string[]): ProcedureMetadata {
        // walk the router to the procedure
        let found: unknown = router;
        for (const segment of path) {
            found =
                typeof found === "object" && found !== null
                    ? Reflect.get(found, segment)
                    : undefined;
        }
        const procedure = PROCEDURE.parse(found);

        return procedureMeta.parse(procedure["~orpc"].meta);
    },
});
/** A procedure's declared requirements and the conversions of inputs from earlier releases. */
export type ProcedureMetadata = schema.Infer<typeof procedureMeta>;

/** The procedures object types and replicas derive, as oRPC contracts with their access. */
export const Procedure = {
    /** Declare a procedure with its access requirements and the conversions of earlier inputs. */
    of(
        meta: Omit<ProcedureMetadata, "permission"> & {
            readonly permission:
                | Permission
                | { readonly rows: Permission }
                | "rows"
                | { readonly principals: readonly [Policy, ...Policy[]] }
                | "anyone";
        },
    ) {
        // refuse anyone on a procedure requiring credentials
        const { permission } = meta;
        if (permission === "anyone" && meta.authentication !== "public") {
            throw new TypeError("a procedure for anyone needs public authentication");
        }

        // take the principal kinds by reference
        const declared: ProcedurePermission =
            typeof permission === "object" && "principals" in permission
                ? {
                      principals: permission.principals.map((kind) => ({
                          packageId: kind.definition.packageId,
                          type: kind.definition.name,
                      })),
                  }
                : permission;

        return oc
            .$meta<ProcedureMetadata>({ ...meta, permission: declared })
            .errors(DECLARED_ERRORS);
    },

    /** Read a procedure's output schema. */
    output<Output>(procedure: { readonly "~orpc": { readonly outputSchema?: Output } }): Output {
        return present(procedure["~orpc"].outputSchema, "the procedure's output schema");
    },
};
