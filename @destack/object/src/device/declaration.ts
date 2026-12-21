import { defineTable, json, text } from "@destack/db";
import { schema } from "@destack/schema";

/** An object type a device declared at runtime, which it declares again on opening. */
export const typeDeclaration = defineTable("type_declaration", {
    /** The scope of the client that declared it. */
    scope: text("scope").primaryKey(),
    /** The type's reference key. */
    key: text("key").primaryKey(),
    /** The type's description in its build's format. */
    description: json("description", schema.jsonObject()).notNull(),
});
