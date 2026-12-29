import { schema } from "@destack/schema";
import { NAME_PATTERN, PackageId } from "@destack/package";
import { Composite } from "@destack/db";
import type { ObjectReference, ReferenceColumn } from "../scope/reference.ts";

/** A stable declaration-local name of an object type, relation or permission, in kebab case. */
export const AccessName = schema.string().regex(NAME_PATTERN);

/** A subject's key: its package, type, scope, identifier and relation or null. */
const SubjectKey = schema.tuple([
    schema.string(),
    schema.string(),
    schema.string(),
    schema.string(),
    schema.string().nullable(),
]);

/** The shape of a subject. */
const shape = schema
    .object({
        /** The package declaring the subject type. */
        packageId: PackageId,
        /** The declaration-local subject type name. */
        type: AccessName,
        /** The scope containing the subject, or `*` for every scope. */
        scope: schema.string().min(1),
        /** The subject identifier, or `*` for every object of the type in the scope. */
        id: schema.string().min(1),
        /** The relation whose members are the subjects, for a subject set. */
        relation: AccessName.exactOptional(),
    })
    .meta({ id: "sync.subject", title: "Subject" });
/** A subject: a principal or object, a subject set of a relation's members, or a type's objects. */
export type Subject = schema.Infer<typeof shape>;

/** A subject: a principal or object, a subject set of a relation's members, or a type's objects. */
export const Subject = Object.assign(shape, {
    /** Encode a subject as a collision-free key. */
    key(subject: Subject): string {
        return JSON.stringify([
            subject.packageId,
            subject.type,
            subject.scope,
            subject.id,
            subject.relation ?? null,
        ]);
    },

    /** Read a subject back from its key. */
    read(key: string): Subject {
        const [packageId, type, scope, id, relation] = SubjectKey.parse(JSON.parse(key));

        return Subject.parse({
            packageId,
            type,
            scope,
            id,
            ...(relation === null ? {} : { relation }),
        });
    },

    /** Report whether a subject stands for every object of its type, or for every scope. */
    isWildcard(subject: Subject): boolean {
        return subject.id === "*" || subject.scope === "*";
    },

    /** Read the object a subject is, or whose relation's members it is, refusing a wildcard. */
    object(subject: Subject): ObjectReference {
        // refuse a wildcard, which stands for no one object
        if (Subject.isWildcard(subject)) {
            throw new TypeError(
                `subject '${Subject.key(subject)}' is a wildcard: it has no object`,
            );
        }

        return {
            packageId: subject.packageId,
            type: subject.type,
            scope: subject.scope,
            id: subject.id,
        };
    },

    /** Store a subject under a name over its reference's columns and its relation's. */
    composite<Name extends string>(
        name: Name,
    ): Composite<Subject, ReferenceColumn<Name> | `${Name}Relation`> {
        return new Composite({
            schema: shape,
            parts: {
                packageId: `${name}PackageId`,
                type: `${name}Type`,
                scope: `${name}Scope`,
                id: `${name}Id`,
                relation: `${name}Relation`,
            },
            key: "id",
        });
    },

    /** Compare two subjects completely, two absent ones as the same. */
    same(left: Subject | undefined, right: Subject | undefined): boolean {
        // compare an absent one by its absence
        if (left === undefined || right === undefined) {
            return left === right;
        }

        return (
            left.id === right.id &&
            left.type === right.type &&
            left.scope === right.scope &&
            left.packageId === right.packageId &&
            left.relation === right.relation
        );
    },
});
