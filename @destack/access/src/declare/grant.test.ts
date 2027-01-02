import { expect, test } from "@destack/test";
import { PackageId } from "@destack/package";
import { AccessError } from "../error/index.ts";
import { GrantDeclaration, PermissionSet } from "./grant.ts";
import { PRESENT } from "./permission.ts";
import { OWN_OBJECT } from "./principal.ts";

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
            installation: "installation-1",
            package: NOTES,
        }),
        PermissionSet.grant(request, {
            space: "space-a",
            home: [],
            account: undefined,
            installation: "installation-1",
            package: NOTES,
        }),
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

test("accept grantable scopes", () => {
    // request the scopes a space grants at install and a user's on use, their profile in the universe among them
    const packageId = NOTES;
    const read = (type: string) => [{ packageId, type, name: "read" }];
    const accepted = GrantDeclaration.safeParse({
        space: { space: read("note"), universe: read("user") },
        user: { home: read("notification"), universe: read("user") },
    });

    // refuse a home the space cannot grant
    const home = GrantDeclaration.safeParse({ space: { home: read("notification") } });
    expect([
        accepted.success,
        home.error?.issues.map((issue) => [issue.code, issue.path.join(".")]),
    ]).toEqual([true, [["unrecognized_keys", "space"]]]);
});

test("merge declarations and grant the wildcard of a scope", () => {
    // ask each user for the space's wildcard, and for one permission in their home
    const packageId = NOTES;
    const notification = { packageId, type: "notification", name: "read" };
    const declared = GrantDeclaration.parse({
        user: { space: "*", home: [notification] },
    });

    // grant the space's wildcard, and the home's permission in each home scope
    const context = {
        space: "space-a",
        home: ["user-a"],
        account: undefined,
        installation: "installation-1",
        package: NOTES,
    };
    expect(PermissionSet.grant(declared.user ?? {}, context)).toEqual([
        { within: "space", permission: { permission: "*", scope: "space-a" } },
        { within: "home", permission: { permission: notification, scope: "user-a" } },
    ]);

    // keep the wildcard over a list another declaration asks for there
    const listed = GrantDeclaration.parse({
        user: { space: [{ packageId, type: "note", name: "read" }] },
    });
    expect(GrantDeclaration.merge([listed, declared])).toEqual(declared);

    // refuse a wildcard in the universe, and one a space would grant at install
    const refused = [{ user: { universe: "*" } }, { space: { space: "*" } }].map(
        (each) => GrantDeclaration.safeParse(each).success,
    );
    expect(refused).toEqual([false, false]);

    // merge the settings of two declarations and the profile of one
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

test("bind condition placeholders", () => {
    // ask for the app's own drafts and settings
    const draft = { packageId: NOTES, type: "draft", name: "read" };
    const setting = { packageId: NOTES, type: "setting", name: "write" };
    const set = PermissionSet.parse({
        home: [
            { permission: draft, where: { installation: { placeholder: "installation" } } },
            { permission: setting, where: { "package-id": { placeholder: "package" } } },
        ],
    });
    const context = {
        space: "space-a",
        home: ["user-a"],
        account: undefined,
        installation: "installation-1",
        package: NOTES,
    };

    // bind the placeholders, and refuse an unknown one
    const unknown = PermissionSet.parse({
        home: [{ permission: draft, where: { installation: { placeholder: "space" } } }],
    });
    expect({
        granted: PermissionSet.grant(set, context),
        refused: (() => {
            try {
                return PermissionSet.grant(unknown, context);
            } catch (error) {
                return AccessError.is(error) ? `${error.reason}: ${error.message}` : error;
            }
        })(),
    }).toEqual({
        granted: [
            {
                within: "home",
                permission: {
                    permission: draft,
                    scope: "user-a",
                    where: { installation: "installation-1" },
                },
            },
            {
                within: "home",
                permission: {
                    permission: setting,
                    scope: "user-a",
                    where: { "package-id": NOTES },
                },
            },
        ],
        refused:
            "DECLARATION_BROKEN: placeholder 'space' is invalid: must be 'installation' or 'package'",
    });
});

test("approve space and person permissions", () => {
    // declare space and person grants
    const other = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");
    const note = { packageId: NOTES, type: "note", name: "read" };
    const task = { packageId: other, type: "task", name: "read" };
    const notification = { packageId: other, type: "notification", name: "read" };
    const favorite = { packageId: other, type: "favorite", name: "write" };
    const starred = { permission: favorite, where: OWN_OBJECT };
    const picked = { permission: favorite, where: { "object-type": "task" } };
    const declaration = GrantDeclaration.parse({
        space: { space: [note] },
        user: { space: [note, task, starred, picked], home: [notification] },
    });

    // approve the space set and the person permissions on other packages' objects
    expect(GrantDeclaration.approval(declaration, NOTES)).toEqual({
        space: { space: [note] },
        user: { space: [task, picked] },
    });
});

test("approve PRESENT beside read", () => {
    // ask for PRESENT beside read and list, beside a narrower read, beside read alone, and alone
    const packageId = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");
    const of = (type: string, name: string) => ({ packageId, type, name });
    const whole = [of("task", "read"), of("task", "list")];
    const narrowed = [
        { permission: of("page", "read"), where: { "object-type": "task" } },
        of("page", "list"),
        of("page", PRESENT),
    ];
    const read = [of("user", "read"), of("user", PRESENT)];
    const alone = [of("event", PRESENT)];
    const declaration = GrantDeclaration.parse({
        space: {
            space: [...whole, of("task", PRESENT), ...read, ...alone],
            account: [of("task", PRESENT)],
        },
        user: { space: [...whole, of("task", PRESENT), ...narrowed, ...read, ...alone, PRESENT] },
    });

    // leave out only the one beside both whole permissions in its scope
    expect(GrantDeclaration.approval(declaration, NOTES)).toEqual({
        space: {
            space: [...whole, ...read, ...alone],
            account: [of("task", PRESENT)],
        },
        user: { space: [...whole, ...narrowed, ...read, ...alone, PRESENT] },
    });
});

test("keep every condition of one permission", () => {
    // ask for settings under two conditions, beside drafts and the wildcard
    const draft = { packageId: NOTES, type: "draft", name: "read" };
    const setting = { packageId: NOTES, type: "setting", name: "write" };
    const own = { "package-id": { placeholder: "package" } };
    const placed = { installation: { placeholder: "installation" } };
    const set = PermissionSet.parse({
        home: [{ permission: setting, where: own }, draft, { permission: setting, where: placed }],
        space: "*",
    });

    expect({
        setting: PermissionSet.only(set, setting),
        other: PermissionSet.only(set, { ...draft, name: "write" }),
    }).toEqual({
        setting: {
            home: [
                { permission: setting, where: own },
                { permission: setting, where: placed },
            ],
            space: [setting],
        },
        other: { space: [{ ...draft, name: "write" }] },
    });
});

test("request one permission of a package", () => {
    // request everything of the package beside another package's notes
    const other = PackageId.parse("package-01996ab0-0000-7000-8000-000000000002");
    const own = { packageId: NOTES, type: "note", name: "read" };
    const listed = { packageId: other, type: "note", name: "read" };
    const set = PermissionSet.parse({ space: [{ packageId: NOTES }, listed] });

    expect([
        PermissionSet.only(set, own),
        PermissionSet.only(set, listed),
        PermissionSet.only(set, { ...listed, name: "write" }),
    ]).toEqual([{ space: [{ packageId: NOTES }] }, { space: [listed] }, {}]);

    // refuse the set for another package
    const context = {
        space: "space-a",
        home: [],
        account: undefined,
        installation: "installation-1",
    };
    expect(() => PermissionSet.grant(set, { ...context, package: other })).toThrow(
        AccessError.of(
            "DECLARATION_BROKEN",
            `permission '${NOTES}.*' is invalid: must be of package '${other}'`,
        ),
    );

    // leave it out of what an approver reads
    expect(GrantDeclaration.approval(GrantDeclaration.parse({ user: set }), NOTES)).toEqual({
        user: { space: [listed] },
    });
});
