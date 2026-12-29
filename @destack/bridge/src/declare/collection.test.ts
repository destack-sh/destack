import { PackageVersion } from "@destack/package";
import { expect, test } from "@destack/test";
import { describeRecords } from "../inspect/collection.ts";
import { EventRecord } from "../record/index.ts";
import { CollectionAccount, defineCollection } from "./collection.ts";

/** The package of the bridge. */
const FILES = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b9",
        name: "@example/files",
        version: "2026.10.0",
    }),
};

test("compare the resource and scopes of a loan", () => {
    // need the calendars of an account that also has mail
    const calendar = "https://api.example.org/calendar/v3";
    const account = { issuer: "https://auth.example.org", resource: calendar, scopes: ["events"] };
    const matches = (resource: string | null, scopes: readonly string[]) =>
        CollectionAccount.matches(account, { resource, scopes });

    expect({
        same: matches(calendar, ["mail", "events"]),
        other: matches("https://api.example.org/mail/v1", ["mail", "events"]),
        narrow: matches(calendar, ["mail"]),
        without: matches(null, ["events"]),
    }).toEqual({ same: true, other: false, narrow: false, without: true });
});

test("provide a record type as public only without an account", () => {
    // read events from public files, and from an account
    const files = defineCollection(
        { name: "file", records: [EventRecord] },
        (method) => ({ list: method.list() }),
        FILES,
    );
    const calendars = defineCollection(
        {
            name: "calendar",
            records: [EventRecord],
            account: {
                issuer: "https://auth.example.org",
                resource: "https://api.example.org/calendar/v3",
                scopes: ["events"],
            },
        },
        (method) => ({ list: method.list() }),
        FILES,
    );

    expect([files, calendars].map(describeRecords)).toEqual([
        [{ ...EventRecord.reference, isPublic: true }],
        [EventRecord.reference],
    ]);
});
