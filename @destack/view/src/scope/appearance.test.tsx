import { Contact, relation, principal } from "@destack/access";
import { Account, space } from "@destack/account/object";
import { TestDatabase } from "@destack/db/test";
import { t } from "@destack/locale";
import {
    addressable,
    defineObject,
    field,
    nested,
    ObjectTypeEntry,
    ObjectTypePool,
    presentable,
} from "@destack/object";
import { type ObjectReplica, ObjectRemote, ObjectStoreDescription } from "@destack/object/client";
import { type DeviceClient, DeviceReplica } from "@destack/object/device";
import { PackageId, PackageVersion } from "@destack/package";
import { Digest, present, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { For } from "solid-js";
import { ActionHost, ActionRegistry } from "../page/action.ts";
import { ObjectLookupContext, type ViewMount } from "../page/context.ts";
import { MountRoot } from "../page/mount.ts";
import { testWorld } from "../test/browser.ts";
import { render } from "../test/dom.ts";
import { testMount } from "../test/frame.ts";
import { useContactAppearance } from "./appearance.ts";
import { ObjectLookup } from "./lookup.ts";

/** The package of the test types. */
const CLUB = PackageVersion.parse({
    id: PackageId.parse("package-01996ab0-0000-7000-8000-0000000000c1"),
    name: "@example/club",
    version: "2026.9.0",
});

/** The access of the test types, whose creator reads and writes them. */
const ACCESS = {
    permissions: { read: relation("owner"), write: relation("owner") },
    reserved: ["read", "write"],
} as const;

/** A member of a club. */
const member = defineObject(
    {
        name: "member",
        plural: "members",
        title: t`Members`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller(), name: field.string() },
        access: ACCESS,
        traits: [presentable({ title: "name" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: CLUB },
);

/** An address of a member. */
const address = defineObject(
    {
        name: "address",
        plural: "addresses",
        title: t`Addresses`,
        scope: space,
        fields: {
            owner: field.reference(principal.user).caller(),
            kind: field.enum(["email", "phone"]),
            value: field.string(),
        },
        constraints: {
            email: {
                kind: "index",
                on: ["scope", "value"],
                unique: true,
                where: { kind: "email" },
            },
        },
        access: ACCESS,
        traits: [
            nested({ in: member, add: "write", move: "write" }),
            addressable({ key: "email" }),
        ],
    },
    (method) => ({ create: method.create() }),
    { package: CLUB },
);

/** The types each space serves. */
const OBJECTS = { member, address };

/** The person who looks at the contacts. */
const PERSON = testMount(null).context.user;

/** The person's own space. */
const HOME = Account.home(Account.personal(PERSON.id));

/** Another space the person reads. */
const CLUBHOUSE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c2");

/** A space that never answers. */
const SILENT = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c3");

/** A space that refuses the person. */
const REFUSING = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c4");

/** The digest of the test build. */
const BUILD = Digest.parse("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");

/** The number of contacts a long list shows. */
const CONTACTS = 50;

/** A host whose person reads the test spaces. */
class TestHost extends ActionHost {
    /** List the test spaces. */
    override async spaces(): Promise<ObjectReference[]> {
        const { account } = testMount(null).context;

        return [SILENT, REFUSING, CLUBHOUSE, HOME].map((id) => space.reference(account, id));
    }
}

/** A lookup in the test spaces. */
class TestLookup extends ObjectLookup {
    /** Take the host of the test spaces. */
    override host(): ActionHost {
        const { clients, open, context } = this.mount;

        return new TestHost({
            clients: clients(),
            open,
            scope: context.space,
            installation: context.installation.id,
            person: context.user,
        });
    }
}

/** Describe a space with the test types. */
async function describe(scope?: string): Promise<ObjectStoreDescription> {
    // answer nothing, or refuse, where the space does
    if (scope === SILENT) {
        return await new Promise<never>(() => {});
    } else if (scope === REFUSING) {
        throw new TypeError("the space refuses the person");
    }

    // list the types, of which the address is found by one
    const objects = Object.values(OBJECTS);
    const types = objects.map((object) => ObjectTypeEntry.of(object));
    const served = { packageId: CLUB.id, scope: scope ?? HOME, installation: null, build: BUILD };

    return new ObjectStoreDescription(
        { digest: BUILD, packages: [{ ...served, types }] },
        ObjectTypePool.of(objects),
    );
}

/** Open a space's members offline, with some by name and address. */
async function openMembers(
    scope: string,
    members: readonly { readonly name: string; readonly email: string }[],
): Promise<{ readonly client: DeviceClient<typeof OBJECTS>; readonly ids: readonly string[] }> {
    // open an empty replica
    const environment = testWorld().tab;
    const storage = await TestDatabase.create(DeviceReplica.tables(OBJECTS), { environment });
    await DeviceReplica.migrate(storage.database, scope, OBJECTS);
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects: OBJECTS,
        scope,
        caller: PERSON,
        remote: ObjectRemote.unanswered(),
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });

    // add the members
    const ids: string[] = [];
    const created = client.$mutation(async (mutation) => {
        for (const { name, email } of members) {
            const { id } = await mutation.collection(member).create({ name });
            ids.push(id);
            const parent = member.reference(scope, id);
            await mutation.collection(address).create({ parent, kind: "email", value: email });
        }
    });
    await created.predicted;

    return { client, ids };
}

/** List the names of the members at some addresses. */
function Names(properties: { readonly mount: ViewMount; readonly addresses: readonly string[] }) {
    const lookup = new TestLookup(properties.mount);

    return (
        <ObjectLookupContext value={lookup}>
            <ul>
                <For each={properties.addresses}>{(email) => <Name email={email} />}</For>
            </ul>
        </ObjectLookupContext>
    );
}

/** Show the name of the member at an address. */
function Name(properties: { readonly email: string }) {
    const appearance = useContactAppearance(Contact.email(properties.email));

    return <li>{appearance()?.title ?? "-"}</li>;
}

test("find members by address", async () => {
    // add the guests to one space, and the first to the person's own later
    const emails = Array.from({ length: CONTACTS }, (_, index) => `guest-${index}@example.org`);
    const guests = emails.map((email, index) => ({ name: `Guest ${index}`, email }));
    const { client: clubhouse } = await openMembers(CLUBHOUSE, guests);
    const { client: home, ids } = await openMembers(HOME, [
        { name: "Mira", email: "guest-0@example.org" },
    ]);

    // count the queries of each space
    const reads = [clubhouse, home].map((client) => vi.spyOn(client, "$collection"));

    // show the names, one of them of nobody
    const clients = new Map<string, ObjectReplica>([
        [CLUBHOUSE, clubhouse],
        [HOME, home],
    ]);
    const mount = { ...testMount(null, clients), describe };
    const actions = new ActionRegistry();
    const { context, open, signal } = mount;
    const page = { scope: context.space, installation: context.installation.id, person: PERSON };
    actions.attach({ ...page, clients, open }, signal);
    const { container } = render(
        () => (
            <MountRoot mount={mount}>
                <Names mount={mount} addresses={[...emails, "nobody@example.org"]} />
            </MountRoot>
        ),
        { actions },
    );
    const names = () => [...container.querySelectorAll("li")].map((item) => item.textContent);

    // expect the person's own space first, with one query of each type and space
    const [, ...others] = guests.map(({ name }) => name);
    await expect.poll(names).toEqual(["Mira", ...others, "-"]);
    expect(reads.map(({ mock }) => mock.calls.map(([type]) => type.name))).toEqual([
        ["address", "member"],
        ["address", "member"],
    ]);

    // rename one
    const id = present(ids[0], "the member");
    await home.$mutation(async (mutation) => {
        await mutation.collection(member).update({ id, name: "Mira Sander" });
    }).predicted;
    await expect.poll(names).toEqual(["Mira Sander", ...others, "-"]);
});
