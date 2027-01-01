import { AccessContext, Caller, Contact, PermissionSet, principal, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { type PackageId, PackageVersion } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { RequestId, Scope, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { TestDatabase } from "@destack/db/test";
import { branch } from "../branch/object.ts";
import { revision } from "../history/revision.ts";
import { defineObject, definePackage, field, shareable, tracked } from "../index.ts";
import objectPackage from "../package.ts";
import { Follower } from "../server/follower.ts";
import { testIdentity, TestObjectStore } from "../test/index.ts";
import { accessRequest } from "./ask.ts";
import { grant } from "./grant.ts";
import { invitation } from "./invitation.ts";
import { relationship } from "./relationship.ts";

/** The package declaring the plans. */
const PLANS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000b7",
    name: "@example/plans",
    version: "2026.9.0",
});

/** Shareable plans with history. */
const plan = defineObject(
    {
        name: "plan",
        plural: "plans",
        title: t`${plural(argument("count"), { one: "plan", other: "plans" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        traits: [shareable({}), tracked({ by: "write" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
    { package: PLANS },
);

/** The plans as a package. */
const plansPackage = definePackage({ ...testIdentity, objects: [plan] }, { package: PLANS });

/** The space of the plans. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000330",
);

/** The people, by role. */
const PEOPLE = {
    owner: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000100"),
    viewer: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000101"),
    commenter: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000102"),
    editor: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000103"),
    listed: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000104"),
    guest: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000106"),
    stranger: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000105"),
} as const;

/** The guest's email address. */
const ADDRESS = Contact.email("guest@example.test");

/** The approved app. */
const APP = principal.installation.reference(
    SPACE.id,
    "installation-01996ab0-0000-7000-8000-000000000201",
);

/** The grant of an app. */
const GRANT = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-0000000000cc");

/** The types with access details. */
const TYPES = { relationship, invitation, accessRequest, branch, revision, grant };

/** Reference a person as a subject. */
const subject = (person: keyof typeof PEOPLE) =>
    principal.user.reference(Scope.universe.id, PEOPLE[person]);

/** Open a space with an open and a private shared plan. */
async function openPlans() {
    // open a space with four members
    const objects = await TestObjectStore.open({
        packages: [objectPackage, plansPackage],
        scope: SPACE,
        visibility: "private",
        owners: [subject("owner")],
        contacts: new Map([[PEOPLE.guest, [ADDRESS]]]),
    });
    const access = new TestAccess(objects.database, objects.environment);
    const members = {
        viewer: Role.VIEWER,
        commenter: Role.COMMENTER,
        editor: Role.EDITOR,
        guest: Role.VIEWER,
    };
    for (const person of ["viewer", "commenter", "editor", "guest"] as const) {
        await access.relate({
            id: Identifier.create("relationship", objects.environment),
            object: SPACE,
            role: members[person].id,
            subject: subject(person),
            createdAt: 0,
            expiresAt: null,
        });
    }

    // share both plans with a person and a guest
    const { scope } = objects;
    const client = (person: keyof typeof PEOPLE) =>
        objects.as(PEOPLE[person]).client(objectPackage);
    const owner = objects.as(PEOPLE.owner).client(plansPackage);
    const share = async (kind: "open" | "private") => {
        const { id } = await owner.plan.create({ scope, title: kind, access: kind });
        const object = plan.reference(scope, id);
        const role = Role.VIEWER;
        await client("owner").relationship.create({ object, role, subject: subject("listed") });
        await client("owner").invitation.create({
            object,
            role,
            subject: Contact.subject(ADDRESS),
        });

        return object;
    };
    const plans = { open: await share("open"), private: await share("private") };

    // create a branch, an access request and a grant
    await client("editor").branch.create({ scope, title: "draft" });
    await client("editor").accessRequest.create({
        scope,
        object: plans.private,
        role: Role.VIEWER,
    });
    await access.approve(APP);

    return { objects, scope, client, plans };
}

/** The reads of a type. */
interface Reads<Id extends string> {
    /** List a scope's objects. */
    readonly findMany: (input: {
        readonly scope: string;
    }) => PromiseLike<readonly { readonly id: Id }[]>;
    /** Get an object. */
    readonly get: (input: { readonly scope: string; readonly id: Id }) => PromiseLike<unknown>;
}

/** Read who has access to the plans, by whose plan each row is. */
async function readPlans(
    reader: {
        readonly [Name in keyof typeof TYPES]: ReturnType<
            Awaited<ReturnType<typeof openPlans>>["client"]
        >[Name];
    },
    scope: string,
    plans: Awaited<ReturnType<typeof openPlans>>["plans"],
) {
    const about = ({ id }: { readonly id: string }) =>
        id === plans.open.id ? "open" : id === plans.private.id ? "private" : "space";

    return {
        shares: (await reader.relationship.findMany({ scope }))
            .map(({ object }) => about(object))
            .filter((name) => name !== "space")
            .toSorted(),
        invitations: (await reader.invitation.findMany({ scope }))
            .map(({ object }) => about(object))
            .toSorted(),
        requests: (await reader.accessRequest.findMany({ scope })).length,
        branches: (await reader.branch.findMany({ scope })).length,
        grants: (await reader.grant.findMany({ scope })).length,
        history: (await reader.revision.findMany({ scope }))
            .map(({ parent, kind }) => `${about(parent)} ${kind}`)
            .toSorted(),
    };
}

test("replicate who has access to a viewer's device", async () => {
    // read the rows of the device
    const { objects, scope, plans } = await openPlans();
    await using _objects = objects;
    const device = await objects.replicate(TYPES, { scope, caller: subject("viewer") });
    await objects.simulation.idle();

    expect(await readPlans(device, scope, plans)).toEqual({
        shares: [],
        invitations: [],
        requests: 0,
        branches: 0,
        grants: 0,
        history: ["open create"],
    });
});

test("show who has access to those who may share", async () => {
    // list every type as every person
    const { objects, scope, client, plans } = await openPlans();
    await using _objects = objects;
    const seen = async (person: keyof typeof PEOPLE) =>
        await readPlans(client(person), scope, plans);
    const read = {
        owner: await seen("owner"),
        viewer: await seen("viewer"),
        commenter: await seen("commenter"),
        editor: await seen("editor"),
        listed: await seen("listed"),
        guest: await seen("guest"),
    };

    // expect all for the owner, their own for the others
    const none = { shares: [], invitations: [], requests: 0, branches: 0, grants: 0 };
    const open = { ...none, history: ["open create"] };
    expect(read).toEqual({
        owner: {
            shares: ["open", "private"],
            invitations: ["open", "private"],
            requests: 1,
            branches: 1,
            grants: 1,
            history: ["open create", "open grant", "private create", "private grant"],
        },
        viewer: open,
        commenter: open,
        editor: { ...open, requests: 1, branches: 1 },
        listed: {
            ...none,
            shares: ["open", "private"],
            history: ["open create", "private create"],
        },
        guest: { ...open, invitations: ["open", "private"] },
    });

    // expect a refusal for the stranger
    await expect(refusal(client("stranger").relationship.findMany({ scope }))).resolves.toEqual([
        "NOT_FOUND",
        "SCOPE_NOT_FOUND",
        `scope '${scope}' not found`,
    ]);
    expect(Object.values(TYPES).filter((type) => type.isSearchable)).toEqual([]);
});

test("show an app who has access to its own objects", async () => {
    // act for the owner as an app, with everything of its package
    const { objects, scope, plans } = await openPlans();
    await using _objects = objects;
    const { store } = objects;
    const actAs = (
        packageId: PackageId,
        set: PermissionSet = { space: [{ packageId }] },
        person: keyof typeof PEOPLE = "owner",
    ) => {
        const context = {
            space: scope,
            home: [],
            account: undefined,
            installation: APP.id,
            package: packageId,
        };
        const entries = PermissionSet.grant(set, context);

        return AccessContext.of(
            {
                ...Caller.onBehalfOf(subject(person), APP),
                grants: [GRANT],
                permissions: entries.map(({ permission }) => permission),
            },
            objects.clock.now(),
        );
    };

    // list as the app of the plans and as an app of another package
    const listed = async (caller: AccessContext) => {
        const answers = [
            await store.query(caller, relationship.call("list", { scope })),
            await store.query(caller, invitation.call("list", { scope })),
            await store.query(caller, accessRequest.call("list", { scope })),
        ];

        return answers.map(({ items }) => items.map(({ object }) => object.id));
    };
    const app = actAs(PLANS.id);
    const shared = [plans.open.id, plans.private.id];
    expect({ own: await listed(app), other: await listed(actAs(objectPackage.id)) }).toEqual({
        own: [shared, shared, [plans.private.id]],
        other: [[], [], []],
    });

    // follow the shares live as either app until the first complete page
    const followed = async (caller: AccessContext) => {
        const stopping = new AbortController();
        const pages = store.feed.subscribe(
            {
                shares: { table: relationship.table, scopes: [scope] },
                invitations: { table: invitation.table, scopes: [scope] },
                requests: { table: accessRequest.table, scopes: [scope] },
            },
            undefined,
            stopping.signal,
            { audience: await Follower.of(store, scope, caller) },
        );
        const received: unknown[] = [];
        for await (const page of pages) {
            received.push(...page.changes.map(({ row }) => row["objectId"]));
            if (page.complete) {
                break;
            }
        }
        stopping.abort();

        return received;
    };
    expect({ own: await followed(app), other: await followed(actAs(objectPackage.id)) }).toEqual({
        own: [...shared, ...shared, plans.private.id],
        other: [],
    });

    // list who reads a plan as its app, and as an app without a right on it
    const readers = async (caller: AccessContext) => {
        const object = plans.private;
        const type = principal.user.typeReference;
        const checked = relationship.call("checkLookup", { scope, object });
        const lookup = relationship.call("lookup", { scope, object, permission: "read", type });
        const { isAllowed } = await store.query(caller, checked);
        const { items } = await store.query(caller, lookup);

        return { isAllowed, items };
    };
    expect({
        own: await readers(app),
        other: await refusal(readers(actAs(objectPackage.id, {}))),
    }).toEqual({
        own: { isAllowed: true, items: [subject("owner"), subject("listed")] },
        other: [
            "FORBIDDEN",
            "LOOKUP_DENIED",
            "lookup of 'read' on plan is forbidden: needs 'share' on plan",
        ],
    });

    // check, share and ask as the app: its own object, then the space
    const check = async (object: Subject) =>
        await refusal(
            store.query(
                app,
                relationship.call("check", {
                    scope,
                    object,
                    permission: "read",
                    subject: subject("owner"),
                }),
            ),
        );
    const share = async (object: Subject, caller = app) =>
        await refusal(
            store.mutate(caller, {
                id: RequestId.create(objects.environment),
                calls: [
                    relationship.call("create", {
                        object,
                        role: Role.VIEWER,
                        subject: subject("editor"),
                    }),
                ],
            }),
        );
    const id = Identifier.create("access-request", objects.environment);
    const ask = async (object: Subject) =>
        await refusal(
            store.mutate(app, {
                id: RequestId.create(objects.environment),
                calls: [accessRequest.call("create", { scope, id, object, role: Role.VIEWER })],
            }),
        );
    expect({
        own: [await check(plans.private), await share(plans.private), await ask(plans.private)],
        space: [await share(SPACE), await ask(SPACE)],
        // share for a person who may only read the plan
        viewer: await share(plans.open, actAs(PLANS.id, undefined, "viewer")),
    }).toEqual({
        own: ["done", "done", "done"],
        viewer: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'plan.share' is forbidden: user 'universe/${PEOPLE.viewer}' cannot share plan '${scope}/${plans.open.id}'`,
        ],
        space: [
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${scope}' not found`],
            [
                "FORBIDDEN",
                "GRANT_DENIED",
                `'open' on access-request '${id}' is forbidden: outside grant '${GRANT}'`,
            ],
        ],
    });
});

test("show which apps a space approved to its owner and the app", async () => {
    // approve an app in a public space
    await using objects = await TestObjectStore.open({
        packages: [objectPackage],
        scope: SPACE,
        owners: [subject("owner")],
    });
    const { scope } = objects;
    const access = new TestAccess(objects.database, objects.environment);
    await access.approve(APP);
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: SPACE,
        role: Role.EDITOR.id,
        subject: subject("editor"),
        createdAt: 0,
        expiresAt: null,
    });

    // read the approvals as four callers
    const delegates = async (caller: string | Subject) =>
        (await objects.as(caller).client(objectPackage).grant.findMany({ scope })).map(
            ({ delegate }) => delegate.id,
        );
    expect({
        owner: await delegates(PEOPLE.owner),
        app: await delegates(APP),
        editor: await delegates(PEOPLE.editor),
        stranger: await delegates(PEOPLE.stranger),
    }).toEqual({ owner: [APP.id], app: [APP.id], editor: [], stranger: [] });
});

test("get by identifier what a list shows", async () => {
    // get every listed object of a type as every person
    const { objects, scope, client } = await openPlans();
    await using _objects = objects;
    const compare = async <Id extends string>(
        pick: (reader: ReturnType<typeof client>) => Reads<Id>,
    ) => {
        const list = async (person: keyof typeof PEOPLE) =>
            (await pick(client(person)).findMany({ scope })).map(({ id }) => id).toSorted();
        const ids = [...new Set([...(await list("owner")), ...(await list("editor"))])];
        for (const person of [
            "owner",
            "viewer",
            "commenter",
            "editor",
            "listed",
            "guest",
        ] as const) {
            const { get } = pick(client(person));
            const got = await Promise.all(
                ids.map((id) =>
                    get({ scope, id }).then(
                        () => [id],
                        () => [],
                    ),
                ),
            );

            // expect equal objects from both
            expect([person, got.flat().toSorted()]).toEqual([person, await list(person)]);
        }
    };

    // compare the types with access details
    await compare((reader) => reader.relationship);
    await compare((reader) => reader.invitation);
    await compare((reader) => reader.accessRequest);
    await compare((reader) => reader.branch);
    await compare((reader) => reader.revision);
    await compare((reader) => reader.grant);
});

test("list forty shares in the statements of one", async () => {
    // count the statements of a warm list
    const { objects, scope, client, plans } = await openPlans();
    await using _objects = objects;
    const count = async (person: keyof typeof PEOPLE) => {
        await objects.store.idle();
        await client(person).relationship.findMany({ scope });
        const before = await Recording.read(objects.simulation.telemetry);
        await client(person).relationship.findMany({ scope });

        return (await Recording.read(objects.simulation.telemetry))
            .since(before)
            .count(TestDatabase.statements(objects.database));
    };
    const one = [await count("owner"), await count("viewer")];

    // add forty shares
    for (let index = 0; index < 40; index += 1) {
        await client("owner").relationship.create({
            object: plans.private,
            role: Role.VIEWER,
            subject: principal.user.reference(
                Scope.universe.id,
                Identifier.create("user", objects.environment),
            ),
        });
    }

    // expect equal statement counts
    expect([await count("owner"), await count("viewer")]).toEqual(one);
});

test("show an app who has access to one object", async () => {
    // act for the owner as an app with the right to see who has access to one plan
    const { objects, scope, plans } = await openPlans();
    await using _objects = objects;
    const where = { "object-id": plans.private.id };
    const caller = AccessContext.of(
        {
            ...Caller.onBehalfOf(subject("owner"), APP),
            grants: [GRANT],
            permissions: [
                { permission: relationship.permission("read"), scope, where },
                { permission: invitation.permission("read"), scope, where },
            ],
        },
        objects.clock.now(),
    );

    // list the shares and the invitations
    const { store } = objects;
    const shares = await store.query(caller, relationship.call("list", { scope }));
    const invitations = await store.query(caller, invitation.call("list", { scope }));

    expect([shares, invitations].map(({ items }) => items.map(({ object }) => object.id))).toEqual([
        [plans.private.id],
        [plans.private.id],
    ]);
});
