import { blob, boolean, defineTable, index, integer, json, text } from "@destack/db";
import { Digest } from "@destack/schema";
import { BuildCacheEntry } from "../cache/entry.ts";

/** The builds a store has, each with its manifest and lists, and all its files once complete. */
export const buildManifest = defineTable(
    "manifest",
    {
        /** The digest of the manifest's bytes, a blob the record goes with. */
        digest: blob("digest", { onDelete: "cascade" }).primaryKey(),
        /** The manifest's byte count. */
        size: integer("size").notNull(),
        /** Whether the store or its layer has all blobs the build references, else only outputs. */
        isComplete: boolean("is_complete").notNull(),
        /** The layer holding the files the store lacks, absent once the store holds them all. */
        layer: text("layer"),
    },
    { restore: "missing" },
);

/** The outputs a store pulled: of builds it has in part, and of images for a runtime. */
export const buildOutput = defineTable(
    "output",
    {
        /** The build or image, whose manifest's deletion takes the record. */
        manifest: blob("manifest", { onDelete: "cascade" }).primaryKey(),
        /** The output's name in the build, or the runtime that loads the image. */
        name: text("name").primaryKey(),
        /** The layer holding the files the store lacks, absent once the store holds them all. */
        layer: text("layer"),
    },
    { restore: "missing" },
);

/** The blobs each build's manifest references: its lists, files and dependency builds. */
export const buildReference = defineTable(
    "reference",
    {
        /** The build, whose deletion takes the reference. */
        manifest: blob("manifest", { onDelete: "cascade" }).primaryKey(),
        /** The referenced blob, a file or another build's manifest. */
        digest: blob("digest").primaryKey(),
    },
    {
        restore: "missing",
        constraints: (table) => [index("reference_digest").on(table.digest)],
    },
);

/** The blobs attached to builds at paths, as OCI's referrers attach artifacts to a subject. */
export const buildAttachment = defineTable(
    "attachment",
    {
        /** The build the blob is attached to, whose deletion takes the attachment. */
        subject: blob("subject", { onDelete: "cascade" }).primaryKey(),
        /** The attachment's path, such as `runtime/bun` or `maps`. */
        path: text("path").primaryKey(),
        /** The attached blob. */
        digest: blob("digest").notNull(),
        /** The attached blob's byte count. */
        size: integer("size").notNull(),
        /** The attached blob's media type. */
        mediaType: text("media_type").notNull(),
    },
    {
        restore: "missing",
        constraints: (table) => [index("attachment_digest").on(table.digest)],
    },
);

/** The blobs each root retains: a space's builds, a directory's, a cache entry's. */
export const buildRoot = defineTable(
    "root",
    {
        /** The root's name. */
        name: text("name").primaryKey(),
        /** The retained blob, a build's manifest or a file. */
        digest: blob("digest").primaryKey(),
    },
    {
        restore: "missing",
        constraints: (table) => [index("root_digest").on(table.digest)],
    },
);

/** The build cache's entries by key, each a root of what it references while used. */
export const buildCache = defineTable(
    "cache",
    {
        /** The cache key's digest. */
        key: text("key").validate(Digest).primaryKey(),
        /** What the key stores. */
        entry: json("entry", BuildCacheEntry).notNull(),
        /** When the entry was last stored or read, in UTC epoch milliseconds. */
        usedAt: integer("used_at").notNull(),
    },
    {
        restore: "none",
        constraints: (table) => [index("cache_used_at").on(table.usedAt)],
    },
);

/** The tables of a package store's index, which its owner declares in its database. */
export const BUILD_STORE_TABLES = [
    buildManifest,
    buildOutput,
    buildReference,
    buildAttachment,
    buildRoot,
    buildCache,
];

/** The files of a store's pooled builds, each at a path in its build's tree. */
export const buildLocation = defineTable(
    "location",
    {
        /** The pooled build's manifest. */
        build: blob("build", { onDelete: "cascade" }).primaryKey(),
        /** The file's path in the build's tree. */
        path: text("path").primaryKey(),
        /** The file's digest. */
        digest: text("digest").validate(Digest).notNull(),
        /** The file's size in bytes. */
        size: integer("size").notNull(),
    },
    {
        restore: "none",
        constraints: (table) => [index("location_digest").on(table.digest)],
    },
);

/** The tables of a store on a machine's disk, which pools builds whose files it reads in place. */
export const LOCAL_BUILD_STORE_TABLES = [...BUILD_STORE_TABLES, buildLocation];
