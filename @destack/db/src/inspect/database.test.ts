import { expect, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { type JsonValue, schema } from "@destack/schema";
import { defineDatabase } from "../declare/database.ts";
import { defineTable } from "../table/table.ts";
import { json, text } from "../table/column.ts";
import { compareDatabase, describeDatabase } from "./database.ts";

/** Notes of the earlier release, with their titles. */
const earlierNote = defineTable("note", { id: text("id").primaryKey(), title: text("title") });

/** Drafts the later release drops. */
const draft = defineTable("draft", { id: text("id").primaryKey() });

/** Notes of the later release, gaining a body. */
const laterNote = defineTable("note", {
    id: text("id").primaryKey(),
    title: text("title"),
    body: text("body"),
});

/** Describe a database of messages with destinations of a schema. */
const messages = (to: schema.Schema<JsonValue>) =>
    describeDatabase(
        defineDatabase({
            name: "messages",
            tables: [defineTable("message", { id: text("id").primaryKey(), to: json("to", to) })],
        }),
    );

/** The package whose releases the entries declare. */
const PACKAGE = {
    id: PackageId.parse("package-01996ab0-0000-7000-8000-00000000c001"),
    name: "@destack/compare-fixture",
};

/** A release's manifest entry of a declaration, its description read back from JSON. */
const entry = (description: unknown, version: string) => ({
    description: schema.jsonObject().parse(JSON.parse(JSON.stringify(description))),
    symbol: {
        package: { ...PACKAGE, version },
        symbol: { module: "src/index.ts", name: "declared" },
    },
});

test("plan table changes across dialects", () => {
    // describe two releases of the notes database
    const before = describeDatabase(
        defineDatabase({ name: "notes", tables: [earlierNote, draft] }),
    );
    const after = describeDatabase(defineDatabase({ name: "notes", tables: [laterNote] }));

    // add the body column and drop the drafts
    expect(compareDatabase(entry(before, "2026.8.0"), entry(after, "2026.9.0")).steps).toEqual([
        {
            action: "create",
            target: "database/notes/table/destack__db__note/column/body",
            risk: "safe",
            detail: "add column body",
        },
        {
            action: "delete",
            target: "database/notes/table/destack__db__draft",
            risk: "destructive",
            detail: "drop table",
        },
    ]);
});

test("refuse a narrower JSON column without a conversion", () => {
    // declare the messages of both releases, the later one's destination without its address
    const address = schema.object({ address: schema.string() });
    const user = schema.object({ user: schema.string() });
    const before = entry(messages(address), "2026.8.0");

    // refuse the change for this package's release, and plan one that accepts the earlier values too
    const { version } = import.meta.destack.package;
    const later = entry(messages(user), "2026.9.0");
    expect(() => compareDatabase(before, later)).toThrow(
        `cannot reach the desired state: database/messages/table/destack__db__message/column/to: declare a conversion for ${version}`,
    );
    const wider = messages(schema.union([address, user]));
    expect(compareDatabase(before, entry(wider, "2026.9.0")).steps).toEqual([
        {
            action: "update",
            target: "database/messages/table/destack__db__message/column/to",
            risk: "safe",
            detail: "wider values",
        },
    ]);
});
