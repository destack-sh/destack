import { callableTrait, type TraitBehavior } from "./trait.ts";

/** The address by which others find an object, or its parent where the object is nested. */
export interface AddressableDefinition {
    /** The unique key of the scope and the address, such as an email address once per space. */
    readonly key: string;
}

/** Objects found by an address. */
const addressableTrait: TraitBehavior<AddressableDefinition> = {
    key: "addressable",
    storages: ["durable"],
    options: (definition) => definition.addressable,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    validate: ({ key }, object) => {
        // require one text after the scope
        const [scope, address, ...others] = object.uniqueKey(key).on;
        const isText = address !== undefined && object.fields[address]?.type === "string";
        if (scope !== "scope" || !isText || others.length > 0) {
            throw new TypeError(
                `object ${object.name} must have the scope and one text in address key '${key}'`,
            );
        }
    },
};

/** Let others find objects by an address. */
export const addressable = callableTrait("addressable", addressableTrait);
