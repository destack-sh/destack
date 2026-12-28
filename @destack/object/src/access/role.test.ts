import { Role } from "@destack/access";
import { Localization } from "@destack/locale";
import { present, schema } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import objectPackage from "../package.ts";
import { alice, openApprovals } from "../../tests/fixture/approval.ts";
import { Presentation } from "../trait/presentable.ts";
import { role, rolePermission } from "./role.ts";

/** Serve a space alice owns, called as her. */
async function openSpace() {
    const { served } = await openApprovals();
    const caller = served.as(alice);

    return { scope: served.scope, caller, client: caller.client(objectPackage) };
}

test("read a predefined role in any space", async () => {
    // read what editors may do
    const { scope, caller } = await openSpace();
    const editor = await caller.procedures(objectPackage).role.get({ scope, id: Role.EDITOR.id });
    expect([editor.name, editor.permissions.map(({ name }) => name)]).toEqual([
        "Editor",
        ["comment", "read", "write"],
    ]);
});

test("title a predefined role in the reader's language", () => {
    // translate the owner's title
    const { presentation } = role;
    const title = present(presentation.titles?.[Role.OWNER.id], "the title of the owner role");
    const catalog = {
        package: title.package,
        locale: "de",
        messages: { [title.id]: "Eigentümer" },
    };
    const german = Localization.of("de", [catalog], { timeZone: "UTC" });

    expect(
        [Role.OWNER.id, "role-00000000-0000-7000-8000-0000000000aa"].map((id) =>
            Presentation.title(presentation, { id, name: "Owner" }, german),
        ),
    ).toEqual(["Eigentümer", "Owner"]);
});

test("order roles after the predefined ones", async () => {
    // create roles by name alone
    const { scope, client } = await openSpace();
    const names = ["First", "Second", "Third"];
    for (const name of names) {
        await client.role.create({ scope, name });
    }

    // list them in order behind the last predefined one, without a description
    const rows = await client.role.findMany({ scope, orderBy: { position: "asc" } });
    const own = rows.filter(({ name }) => names.includes(name));
    expect(own.map(({ name, description }) => [name, description])).toEqual(
        names.map((name) => [name, ""]),
    );
    const last = role.predefined
        .map((row) => schema.string().parse(row["position"]))
        .toSorted()
        .at(-1);
    expect(own.every(({ position }) => position > present(last, "the last predefined place"))).toBe(
        true,
    );
});

test("list a role's permissions as objects", async () => {
    // let a role view permissions, and list what it gives
    const { scope, client } = await openSpace();
    const read = rolePermission.permission("read");
    const auditor = await client.role.create({ scope, name: "Auditor", permissions: [read] });
    const id = present(auditor, "the created role").id;
    const rows = await client.rolePermission.findMany({ scope, where: { roleId: id } });
    expect(rows.map((row) => Role.permission(row))).toEqual([
        { ...rolePermission.typeReference, name: "read" },
    ]);
});

test("refuse a role icon of another shape", async () => {
    // send an icon with an unknown key
    const { scope, client } = await openSpace();
    const icon = { icon: "eye", script: "alert(1)" } as const;
    expect(await refusal(client.role.create({ scope, name: "Odd", icon }))).toEqual([
        "BAD_REQUEST",
        "INPUT_INVALID",
        'invalid input: icon: unrecognized key: "script"',
    ]);
});
