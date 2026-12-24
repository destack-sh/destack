import { none, Policy } from "@destack/access";

/** The owner permission whose holders check what its text contains: its read permission. */
export const TEXT_READ = "text";

/** The permission of a link's readers through its parent, which a text adds its readers to. */
export const READ_SOURCE = "read-source";

/** The permission of those who see a link's parent presented, but not one from a guarded text. */
export const PRESENT_SOURCE = "present-source";

/** The access of a text's chunks: nested in an owner of any type, read by its field's readers. */
export const textChunkPolicy = textPolicy("text-chunk");

/** The access of a text's nodes: nested in an owner of any type, read by its field's readers. */
export const textNodePolicy = textPolicy("text-node");

/** Declare the access of a type of text rows, whose owners join its parent relation and read. */
function textPolicy(name: string): Policy {
    return new Policy(import.meta.destack.package, {
        name,
        attributes: { "parent-package": "string", "parent-type": "string", field: "string" },
        relations: { parent: { subjects: [], grantedBy: null, open: true } },
        permissions: { read: none() },
        reserved: ["read"],
    });
}
