import { defineTable, integer, text } from "@destack/db";

/** The keys of the people in a database's events, by the scope of the events. */
export const personKey = defineTable(
    "person_key",
    {
        /** The person. */
        subject: text("subject").primaryKey(),
        /** The key's identity. */
        id: text("id").primaryKey(),
        /** The scope of the events sealed under the key, such as their space. */
        scope: text("scope").notNull(),
        /** The AES-256 key's bytes as base64, encrypted by the database, null once forgotten. */
        key: text("key").sensitive(),
        /** When the key was created, in Unix milliseconds. */
        createdAt: integer("created_at").notNull(),
    },
    { snapshot: "space" },
);
