import { expect, test } from "@destack/test";
import {
    INTRINSIC_POLICIES,
    none,
    permission,
    Policy,
    principal,
    relation,
    union,
} from "../index.ts";
import { Authorizer } from "../authorizer.ts";
import { account, group, module1, node, team } from "../test/fixture.ts";

/** List the names of some policies. */
function names(policies: readonly { readonly name: string }[]): string[] {
    return policies.map((policy) => policy.name);
}

test("include referenced policies", () => {
    // declare notes viewed by groups of accounts, whose residents are regions' servers
    const authorizer = new Authorizer([node, team]);

    // include every intrinsic, declared and referenced policy once
    expect(names(authorizer.schema.policies()).toSorted()).toEqual(
        [...names(INTRINSIC_POLICIES), "node", "team", "group", "account", "region"].toSorted(),
    );
    expect(authorizer.schema.policy(account.reference("universe", "account-1"))).toBe(account);
    expect(authorizer.schema.policy(group.reference("space-1", "group-1"))).toBe(group);
});

test("prefer a package's principal policy", () => {
    // list the intrinsic user before the policy representing it
    const user = new Policy(principal.user.package, {
        name: principal.user.name,
        permissions: { profile: none() },
    });
    const crew = new Policy(module1.package, {
        name: "crew",
        relations: { member: { subjects: [user] } },
        permissions: { read: relation("member") },
    });
    const document = new Policy(module1.package, {
        name: "document",
        relations: { viewer: { subjects: [principal.user, crew] } },
        permissions: { read: relation("viewer") },
    });
    expect(
        new Authorizer([document]).schema.policy(principal.user.reference("universe", "u")),
    ).toBe(user);
});

/** Declare a document its viewers read, as each build loading it does. */
function viewedDocument(): Policy {
    return new Policy(module1.package, {
        name: "document",
        relations: { viewer: { subjects: [principal.user] } },
        permissions: { read: relation("viewer") },
    });
}

test("merge policy copies", () => {
    // declare one document type twice, as two builds load it
    const [document, copy] = [viewedDocument(), viewedDocument()];

    // keep one policy for both copies, by the package and name they declare
    const authorizer = new Authorizer([document, copy]);
    expect(authorizer.schema.policy({ packageId: module1.package.id, type: "document" })).toBe(
        document,
    );
});

test("grant relations by permission", () => {
    // declare a shared folder with system-related owners and root ownership
    const folder = new Policy(module1.package, {
        name: "folder",
        relations: {
            member: { subjects: [principal.user] },
            root: { subjects: [principal.user], grantedBy: "administer" },
            owner: { subjects: [principal.user], grantedBy: null },
        },
        permissions: {
            manage: relation("member"),
            administer: relation("root"),
            read: relation("owner"),
        },
        grantedBy: "manage",
    });

    // resolve each relation's grant permission, none for the system-related one
    expect(
        Object.entries(folder.definition.relations).map(([name, entry]) => [name, entry.grantedBy]),
    ).toEqual([
        ["member", "manage"],
        ["root", "administer"],
        ["owner", undefined],
    ]);
});

test("derive the standard verbs", () => {
    // declare a board that managers manage, editors write, viewers read, and owners alone delete
    const board = new Policy(module1.package, {
        name: "board",
        relations: {
            viewer: { subjects: [principal.user] },
            editor: { subjects: [principal.user] },
            manager: { subjects: [principal.user] },
            owner: { subjects: [principal.user] },
        },
        permissions: {
            list: relation("viewer"),
            read: relation("viewer"),
            write: union(relation("editor"), permission("manage")),
            delete: relation("owner"),
            manage: relation("manager"),
            publish: relation("editor"),
        },
    });

    // nest read and write, and default create
    expect(board.definition.permissions).toEqual({
        list: relation("viewer"),
        read: union(relation("viewer"), permission("write")),
        write: union(relation("editor"), permission("manage")),
        delete: relation("owner"),
        manage: relation("manager"),
        publish: relation("editor"),
        create: permission("write"),
    });
});
