import { ModuleMetadata, type PackageVersion } from "@destack/package";
import type { ObjectServer, ObjectType } from "../object/object.ts";
import type { ObjectHandlerDescription } from "./description.ts";

/** The code of an object type's methods, which every store of the objects runs. */
export class ObjectHandler<Self extends ObjectType = ObjectType> {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The object type with the code. */
    readonly object: Self;

    /** Take a type of the declaring package with its code. */
    constructor(owner: PackageVersion, object: Self) {
        // refuse another package's type, whose own package has its code
        if (object.package.id !== owner.id) {
            throw new TypeError(
                `handler of '${object.name}' is invalid: '${object.package.name}' declares the type`,
            );
        }

        // take the type
        this.package = owner;
        this.object = object;
    }

    /** Describe the phases it attaches to each method. */
    describe(): ObjectHandlerDescription {
        const phases: ObjectHandlerDescription["phases"] = {};
        for (const [method, listed] of Object.entries(this.object.phases)) {
            phases[method] = [...listed];
        }

        return { type: this.object.typeReference, phases };
    }
}

/** Declare the code of an object type's methods, in `<object>.handler.ts` beside the type. */
export function defineHandler<Self extends ObjectType>(
    object: Self,
    methods: NonNullable<ObjectServer<Self>["methods"]>,
    module?: ModuleMetadata,
): ObjectHandler<Self> {
    const owner = ModuleMetadata.require(module, "defineHandler").package;

    return new ObjectHandler(owner, object.implement<Self>({ methods }));
}
