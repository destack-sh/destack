import { expect, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { GrantDeclaration, PermissionSet } from "./grant.ts";

/** The package declaring the requested types. */
const NOTES = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");

test("grant permission sets by scope", () => {
    // request a permission in the space, the person's home, the space's account and the universe
    const packageId = NOTES;
    const request = PermissionSet.parse({
        space: [{ packageId, type: "note", name: "read" }],
        home: [{ packageId, type: "notification", name: "read" }],
        account: [{ packageId, type: "member", name: "read" }],
        universe: [{ packageId, type: "user", name: "recipient" }],
    });

    // grant each in its scope with its scope in the set, and none of an unknown home or account
    const note = { packageId, type: "note", name: "read" };
    const member = { packageId, type: "member", name: "read" };
    const recipient = { packageId, type: "user", name: "recipient" };
    const notification = { packageId, type: "notification", name: "read" };
    expect([
        PermissionSet.grant(request, {
            space: "space-a",
            home: ["user-a", "space-home"],
            account: "account-a",
        }),
        PermissionSet.grant(request, { space: "space-a", home: [], account: undefined }),
    ]).toEqual([
        [
            { within: "space", permission: { permission: note, scope: "space-a" } },
            { within: "account", permission: { permission: member, scope: "account-a" } },
            { within: "universe", permission: { permission: recipient } },
            { within: "home", permission: { permission: notification, scope: "user-a" } },
            { within: "home", permission: { permission: notification, scope: "space-home" } },
        ],
        [
            { within: "space", permission: { permission: note, scope: "space-a" } },
            { within: "universe", permission: { permission: recipient } },
        ],
    ]);
});

test("accept lendable scopes", () => {
    // request the scopes a space grants at install and a user's on use, their profile in the universe among them
    const packageId = NOTES;
    const read = (type: string) => [{ packageId, type, name: "read" }];
    const accepted = GrantDeclaration.safeParse({
        space: { space: read("note"), universe: read("user") },
        user: { home: read("notification"), universe: read("user") },
    });

    // refuse a home the space cannot lend
    const home = GrantDeclaration.safeParse({ space: { home: read("notification") } });
    expect([
        accepted.success,
        home.error?.issues.map((issue) => [issue.code, issue.path.join(".")]),
    ]).toEqual([true, [["unrecognized_keys", "space"]]]);
});

test("merge grant declarations", () => {
    // ask for the settings in two declarations and the profile in one
    const settings = { packageId: NOTES, type: "setting", name: "read" };
    const profile = { packageId: NOTES, type: "user", name: "read" };
    const notesWrite = { packageId: NOTES, type: "note", name: "write" };

    expect(
        GrantDeclaration.merge([
            GrantDeclaration.parse({ user: { home: [settings] }, space: { space: [notesWrite] } }),
            GrantDeclaration.parse({ user: { home: [settings], universe: [profile] } }),
        ]),
    ).toEqual({
        space: { space: [notesWrite] },
        user: { universe: [profile], home: [settings] },
    });
});

test("ask for the wildcard of a scope", () => {
    // ask each user for the space's wildcard, and for one permission in their home
    const packageId = NOTES;
    const notification = { packageId, type: "notification", name: "read" };
    const declared = GrantDeclaration.parse({
        user: { space: "*", home: [notification] },
    });

    // grant the space's wildcard, and the home's permission in each home scope
    const context = { space: "space-a", home: ["user-a"], account: undefined };
    expect(PermissionSet.grant(declared.user ?? {}, context)).toEqual([
        { within: "space", permission: { permission: "*", scope: "space-a" } },
        { within: "home", permission: { permission: notification, scope: "user-a" } },
    ]);

    // keep the wildcard over a list another declaration asks for there
    const listed = GrantDeclaration.parse({
        user: { space: [{ packageId, type: "note", name: "read" }] },
    });
    expect(GrantDeclaration.merge([listed, declared])).toEqual(declared);

    // refuse a wildcard in the universe, and one a space would lend at install
    const refused = [{ user: { universe: "*" } }, { space: { space: "*" } }].map(
        (each) => GrantDeclaration.safeParse(each).success,
    );
    expect(refused).toEqual([false, false]);
});
