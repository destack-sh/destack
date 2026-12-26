import { expect, test } from "@destack/test";
import { CollectionAccount } from "./collection.ts";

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
