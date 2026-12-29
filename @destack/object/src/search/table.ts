import { defineTable, identifier, index, integer, json, text } from "@destack/db";
import { schema } from "@destack/schema";
import { TextNode } from "../sequence/element.ts";

/** One searchable object projected into the space-wide full-text index. */
export const searchDocumentTable = defineTable(
    "search_document",
    {
        /** The document's identifier: `<packageId>/<type>/<objectId>`. */
        id: text("id").primaryKey(),
        /** The space scope holding the object. */
        scope: text("scope").notNull(),
        /** The package declaring the object's type. */
        packageId: identifier("package_id", "package").notNull(),
        /** The object's type name. */
        type: text("type").notNull(),
        /** The object's own identifier. */
        objectId: text("object_id").notNull(),
        /** The numbered identifier key, empty when unnumbered. */
        key: text("key").notNull().default(""),
        /** The primary title (weight A: presentable title). */
        title: text("title").notNull().default(""),
        /** The secondary label (weight B: presentable subtitle and labels). */
        subtitle: text("subtitle").notNull().default(""),
        /** The indexed body text (weight C: searchable fields, text chunks and properties). */
        body: text("body").notNull().default(""),
        /** The inline nodes of the body in order, one for each U+FFFC in it. */
        nodes: json("nodes", schema.array(TextNode)).notNull().default([]),
        /** Canonical subject identifier of the object's creator or owner, absent when untracked. */
        creator: text("creator"),
        /** Immediate parent object identifier for nested or contained objects, absent at root. */
        parent: text("parent"),
        /** Heterogeneous per-object facet properties (e.g. status, priority, labels). */
        facets: json("facets", schema.record(schema.string(), schema.json())).notNull().default({}),
        /** When the object was last updated, for recency ranking and empty-query views. */
        updatedAt: integer("updated_at").notNull().default(0),
        /** When the object was archived, absent while active. */
        archivedAt: integer("archived_at"),
        /** When the object was trashed, absent while active. */
        deletedAt: integer("deleted_at"),
    },
    {
        snapshot: "none",
        log: { retention: "window" },
        fullText: ["title", "key", "subtitle", "body"],
        constraints: (columns) => [
            // order recent objects per space without a full scan
            index("search_document_scope_updated").on(columns.scope, columns.updatedAt),
            // narrow type-scoped searches directly inside a space
            index("search_document_scope_type").on(
                columns.scope,
                columns.packageId,
                columns.type,
                columns.objectId,
            ),
        ],
    },
);

/** Build the primary key of a search document for one object. */
export function searchDocumentId(packageId: string, type: string, objectId: string): string {
    return `${packageId}/${type}/${objectId}`;
}
