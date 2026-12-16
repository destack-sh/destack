import {
    Composite,
    defineTable,
    identifier,
    index,
    integer,
    json,
    TABLE,
    text,
    unique,
} from "@destack/db";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { TextRun, TextMark } from "../sequence/index.ts";

/** The include with each owner's chunks. */
export const CHUNKS = "textChunks";

/** Who started a run in a chunk and when. */
const CHUNK_WRITER = schema.object({
    /** The subject who wrote the run. */
    writer: schema.string(),
    /** When the home took the run's first edit. */
    createdAt: schema.number().int(),
});

/** The owner of a text row, as one value over its columns in the row's scope. */
const PARENT = new Composite<ObjectReference, "parentPackageId" | "parentType" | "parentId">({
    schema: ObjectReference,
    parts: { packageId: "parentPackageId", type: "parentType", id: "parentId" },
    shared: { scope: "scope" },
    key: "id",
});

/** The pieces of owners' texts, in position order per field. */
export const textChunkTable = defineTable(
    "text_chunk",
    {
        /** The chunk's identifier. */
        id: identifier("id", "chunk").primaryKey(),
        /** The scope with the owner. */
        scope: text("scope").notNull(),
        /** The package declaring the owner's type. */
        parentPackageId: identifier("parent_package_id", "package").notNull(),
        /** The owner's type. */
        parentType: text("parent_type").notNull(),
        /** The owner's identifier. */
        parentId: text("parent_id").notNull(),
        /** The owner's text field. */
        field: text("field").notNull(),
        /** The chunk's place among the field's chunks. */
        position: text("position").notNull(),
        /** The chunk's runs in sequence order. */
        runs: json("runs", schema.array(TextRun)).notNull(),
        /** The marks starting at an element of the chunk. */
        marks: json("marks", schema.array(TextMark)).notNull().default([]),
        /** Who started each run present in the chunk and when. */
        writers: json("writers", schema.record(schema.string(), CHUNK_WRITER))
            .notNull()
            .default({}),
        /** The chunk's visible characters, which searches read. */
        text: text("text").notNull(),
    },
    {
        log: { retention: "history" },
        // read the owner as one value over its columns
        composites: { parent: PARENT },
        constraints: (columns) => [
            // order each text's chunks
            index("text_chunk_parent").on(
                columns.parentPackageId,
                columns.parentType,
                columns.parentId,
                columns.field,
                columns.position,
            ),
            // find the chunks holding a run without scanning every chunk of the text
            index("text_chunk_run").on(
                columns.scope,
                columns.parentPackageId,
                columns.parentType,
                columns.parentId,
                columns.field,
                columns.runs.element("run", "text"),
            ),
        ],
    },
);

/** The entry table indexing each text chunk's runs by parent, field and run identifier. */
export const textChunkRuns = textChunkTable[TABLE].entryTable("text_chunk_run");

/** The nodes of owners' texts, one row per field and node, such as a mention. */
export const textNodeTable = defineTable(
    "text_node",
    {
        /** The row's identifier. */
        id: identifier("id", "node").primaryKey(),
        /** The scope with the owner. */
        scope: text("scope").notNull(),
        /** The package declaring the owner's type. */
        parentPackageId: identifier("parent_package_id", "package").notNull(),
        /** The owner's type. */
        parentType: text("parent_type").notNull(),
        /** The owner's identifier. */
        parentId: text("parent_id").notNull(),
        /** The owner's text field. */
        field: text("field").notNull(),
        /** The node's type, such as `mention`. */
        type: text("type").notNull(),
        /** The node's value in canonical form, which tells nodes apart. */
        key: text("key").notNull(),
        /** The node's value, such as the mentioned subject. */
        value: json("value", schema.json()).notNull(),
        /** How many times the field holds the node. */
        count: integer("count").notNull(),
    },
    {
        log: { retention: "history" },
        // read the owner as one value over its columns
        composites: { parent: PARENT },
        constraints: (columns) => [
            // hold each node once per field, and find the texts holding a node
            unique("text_node_field").on(
                columns.parentPackageId,
                columns.parentType,
                columns.parentId,
                columns.field,
                columns.type,
                columns.key,
            ),
            index("text_node_value").on(columns.type, columns.key),
        ],
    },
);
