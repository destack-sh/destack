import { Composite } from "@destack/db";
import { schema } from "@destack/schema";

/** The lowercase kebab case of declared type names. */
const TYPE_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** The fields of an object's key in order: package, type, scope and identifier. */
const OBJECT_KEY = schema.tuple([
    schema.string(),
    schema.string(),
    schema.string(),
    schema.string(),
]);

/** The schema of an object reference. */
const objectReference = schema.object({
    /** The package that declares the object type. */
    packageId: schema.identifier("package"),
    /** The declaration-local object type name. */
    type: schema.string().regex(TYPE_NAME),
    /** The scope containing the object, the container for a scope object. */
    scope: schema.string().min(1),
    /** The stable application record identity. */
    id: schema.string().min(1),
});
/** An object: its type, the scope containing it, and its identifier there. */
export type ObjectReference = schema.Infer<typeof objectReference>;

/** An object: its type, the scope containing it, and its identifier there, and its key. */
export const ObjectReference = Object.assign(objectReference, {
    /** Key an object without collisions. */
    key(reference: ObjectReference): string {
        return JSON.stringify([reference.packageId, reference.type, reference.scope, reference.id]);
    },

    /** Report whether two references point to the same object, or both to none. */
    isSame(one: ObjectReference | undefined, other: ObjectReference | undefined): boolean {
        return one === undefined || other === undefined
            ? one === other
            : one.packageId === other.packageId &&
                  one.type === other.type &&
                  one.scope === other.scope &&
                  one.id === other.id;
    },

    /** Read the object a key refers to, refusing a malformed key. */
    read(key: string): ObjectReference {
        const [packageId, type, scope, id] = OBJECT_KEY.parse(JSON.parse(key));

        return objectReference.parse({ packageId, type, scope, id });
    },

    /** Store a reference under a name over its package, type, scope and identifier columns. */
    composite<Name extends string>(name: Name): Composite<ObjectReference, ReferenceColumn<Name>> {
        return new Composite({
            schema: objectReference,
            parts: {
                packageId: `${name}PackageId`,
                type: `${name}Type`,
                scope: `${name}Scope`,
                id: `${name}Id`,
            },
            key: "id",
        });
    },
});

/** The columns that store an object reference under a name. */
export type ReferenceColumn<Name extends string> =
    | `${Name}PackageId`
    | `${Name}Type`
    | `${Name}Scope`
    | `${Name}Id`;

/** A package-qualified object type, and its key. */
export const ObjectTypeReference = Object.assign(
    objectReference.pick({ packageId: true, type: true }),
    {
        /** Key an object type without collisions. */
        key(reference: Pick<ObjectReference, "packageId" | "type">): string {
            return `${reference.packageId}:${reference.type}`;
        },

        /** Report whether two references are of one type. */
        isSame(
            one: Pick<ObjectReference, "packageId" | "type">,
            other: Pick<ObjectReference, "packageId" | "type">,
        ): boolean {
            return one.packageId === other.packageId && one.type === other.type;
        },

        /** Take the type of an object's reference. */
        of(reference: Pick<ObjectReference, "packageId" | "type">): ObjectTypeReference {
            return { packageId: reference.packageId, type: reference.type };
        },
    },
);
/** A package-qualified object type. */
export type ObjectTypeReference = schema.Infer<typeof ObjectTypeReference>;
