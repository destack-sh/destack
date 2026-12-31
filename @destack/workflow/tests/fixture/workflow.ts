import {
    installation,
    TestObjectStore,
    testServerContext,
    testSimulation,
} from "@destack/object/test";
import type { Environment, HostCapability } from "@destack/environment";
import {
    Grant,
    type GrantPermission,
    principal,
    relation,
    through,
    union,
    universe,
} from "@destack/access";
import { space } from "@destack/account/object";
import type { Simulation } from "@destack/environment/simulation";
import {
    approval,
    defineObject,
    EVERY_SCOPE,
    field,
    grant,
    grantRequest,
    type ObjectServer,
    type ObjectType,
    Package,
    role,
    trashable,
} from "@destack/object";
import type { ObjectConnection } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { defineServer, serveObject } from "@destack/object/server";
import { Identifier, schema, Retention } from "@destack/schema";
import { type Call, RequestId, Scope, Subject } from "@destack/sync";
import { Table } from "@destack/db";
import { onTestFinished } from "@destack/test";
import { jobServer, workflowServer, type Step } from "../../src/server/index.ts";
import workflowPackage from "../../src/package.ts";
import type {
    RunContext,
    WaitOf,
    Workflow,
    WorkflowDeclaration,
    WorkflowServer,
    WorkflowCode,
} from "../../src/index.ts";
import { NOTES } from "./package.ts";
import { argument, plural, t } from "@destack/locale";

/** The person starting the runs, who owns the space. */
export const alice = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000100"),
);

/** A person who started no run. */
export const bob = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000101"),
);

/** An agent installed in the space, acting for people who let it. */
export function agentOf(spaceId: string): Subject {
    return principal.installation.reference(spaceId, "installation-agent");
}

/** The node the space's store runs as in the fixture's world. */
const SPACE_NODE = "space";

/** The longest a grant takes to reach the space's replica, in milliseconds. */
const REPLICA_MILLISECONDS = 2000;

/** The longest a fixture runs its world toward a condition: twice a scenario's three hours. */
const UNTIL_MILLISECONDS = 6 * 60 * 60 * 1000;

/** How recently an owner signs in to archive a note: fifteen minutes, a sudo window. */
const ARCHIVE_AGE = 15 * 60 * 1000;

/** Notes their owners write, publish under a new title, and archive after signing in again. */
export const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { owner: field.subject().caller(), title: field.string() },
        attachments: [approval.attach({ by: "approve" }), grantRequest.attach({ by: "approve" })],
        access: {
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                approve: union(relation("owner"), through("scope", "manage")),
                publish: union(relation("owner"), through("scope", "manage")),
                archive: union(relation("owner"), through("scope", "manage")),
            },
            elevated: { archive: { assurance: 2, maxAge: ARCHIVE_AGE } },
        },
        traits: [trashable({ within: Retention.month, by: "write" })],
    },
    (method) => ({
        create: method.create(),
        publish: method.mutation({
            title: t`Publish`,
            isHidden: true,
            permission: "publish",
            input: schema.object({ title: schema.string() }),
        }),
        archive: method.mutation({ title: t`Archive`, isHidden: true, permission: "archive" }),
    }),
    NOTES,
);

/** Notes as the fixture serves them, publishing under the given title. */
const noteServer: ObjectServer<typeof note> = {
    methods: {
        publish: (call) => call.update({ title: call.input.title }),
        archive: (call) => call.update({ title: "Archived" }),
    },
};

/** The notes application's package, called by clients for notes. */
export const notesPackage = Package.of(note.package, { objects: [note] });

/** A space serving notes, the workflow package and a workflow, on a simulated clock. */
export interface TestWorkflow {
    /** The store serving the space, called as its users. */
    readonly served: TestObjectStore;
    /** The store serving the universe. */
    readonly universal: TestObjectStore;
    /** The simulated world the store and its controllers run in. */
    readonly simulation: Simulation;
    /** The world the space's store runs in. */
    readonly environment: Environment;
    /** Send a request to the notes package below its path. */
    readonly fetch: (request: Request) => Promise<Response>;
    /** Call the space's objects as a subject, such as a workflow's runs. */
    readonly objects: (subject: Subject) => ObjectConnection;
    /** Let a delegate act for a person, granted at the universe. */
    readonly grant: (
        delegator: Subject,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ) => Promise<Identifier<"grant">>;
    /** Start a run as the space, acting as the subject the call names. */
    readonly start: (call: (spaceId: string) => Call) => Promise<unknown>;
    /** Read the workflow's runs, oldest first. */
    readonly runs: () => Promise<readonly Record<string, unknown>[]>;
    /** Run the world until a condition holds, failing on the controllers' errors. */
    readonly when: (isMet: () => Promise<boolean>) => Promise<void>;
    /** Run the world until the runs meet a condition, answering them. */
    readonly waitUntil: (
        condition: (runs: readonly Record<string, unknown>[]) => boolean,
    ) => Promise<readonly Record<string, unknown>[]>;
}

/** Serve notes and a workflow in alice's space, advancing runs on a simulated clock. */
export async function openWorkflow<Input, Output, Waits extends ObjectType>(
    workflow: Workflow<Input, Output, Waits>,
    code: (step: Step<WaitOf<Waits>>, input: Input, context: RunContext) => Promise<Output>,
    serving: (
        space: Environment<HostCapability>,
    ) => Promise<Omit<WorkflowCode, "run">> = async () => ({}),
    objects: readonly ObjectType[] = [],
): Promise<TestWorkflow> {
    // serve the workflow in the space's world
    const simulation = testSimulation();
    const served = await serving(simulation.environment(SPACE_NODE));

    return openServed(
        workflow,
        workflowServer(workflow, { run: code, ...served }),
        [],
        objects,
        simulation,
    );
}

/** Serve notes and served workflows in a space alice owns, advancing runs on a simulated clock. */
export async function openServed<Input, Output>(
    workflow: WorkflowDeclaration<Input, Output>,
    implementation: WorkflowServer,
    children: readonly WorkflowServer[] = [],
    objects: readonly ObjectType[] = [],
    simulation: Simulation = testSimulation(),
): Promise<TestWorkflow> {
    // declare the notes, the further objects and the workflows as the notes application
    const workflows = [workflow, ...children.map((child) => child.workflow)];
    const declared = [
        ...Object.values(notesPackage.objects),
        ...objects,
        ...workflows.flatMap((each) => each.objects),
    ];
    const webhooks = workflow.triggers.flatMap((trigger) =>
        trigger.kind === "webhook" ? [trigger.webhook] : [],
    );
    const handle = Package.of(note.package, {
        objects: declared,
        mounts: webhooks,
    });

    // serve the universe where people grant, in the simulated world
    const { clock } = simulation;
    const universal = await TestObjectStore.open({
        packages: [objectPackage],
        scope: universe.reference(Scope.universe.id, Scope.universe.id),
        scopes: [alice, bob],
        simulation,
        node: "universe",
    });
    onTestFinished(() => universal[Symbol.asyncDispose]());

    // serve the notes application at its installation in the space, the runner of the workflows
    const spaceId = Identifier.create("space", universal.environment);
    const scope = principal.space.reference(Scope.universe.id, spaceId);
    const context = await testServerContext(note.package, spaceId, universal.environment);
    const runner = principal.installation.reference(spaceId, context.installation);

    // follow the space's grants and grant requests
    const grants = {
        scope: Scope.universe.id,
        queries: [scope, runner, agentOf(spaceId)].flatMap((delegate) => [
            grant.query({ scope: EVERY_SCOPE, where: { delegate } }),
            grantRequest.query({ scope: EVERY_SCOPE, where: { delegate } }),
        ]),
    };
    const publisher = universal.as(scope).connect(objectPackage, { scope: scope.id });

    // serve the space's packages in alice's space
    const implementations = [implementation, ...children];
    const served = await TestObjectStore.open({
        scope,
        publisher: () => publisher,
        packages: [
            serveObject({ shapes: [grants] }),
            defineServer(workflowPackage, { objects: { job: jobServer } }),
            {
                kind: "installation",
                implementation: defineServer(handle, {
                    // serve each workflow's types and notes, over the further types they need
                    types: [
                        note.implement(noteServer),
                        ...implementations.flatMap((each) => each.types),
                        ...objects,
                        installation,
                    ],
                    mounts: Object.fromEntries(
                        implementations.flatMap((each) => Object.entries(each.mounts)),
                    ),
                }),
                server: context,
            },
        ],
        tables: [installation.table],
        simulation,
        node: SPACE_NODE,
        owners: [alice],
    });
    onTestFinished(() => served[Symbol.asyncDispose]());

    // record the installation in the space
    const at = served.environment.clock.now();
    await served.database.transaction(async (transaction) =>
        transaction.insert(installation.table).values(
            Table.completeRow(
                installation.table,
                Table.values(installation.table, {
                    id: context.installation,
                    scope: spaceId,
                    name: context.name,
                    packageId: note.package.id,
                    createdAt: at,
                    updatedAt: at,
                    createdBy: Subject.object(scope),
                    updatedBy: Subject.object(scope),
                }),
            ),
        ),
    );
    const access = served.as(alice).client(objectPackage);

    // let alice and bob read the space and write and approve notes in it, binding the role as alice
    const member = await access.role.create({
        scope: served.scope,
        name: "member",
        description: "Writes and approves notes",
        permissions: [
            space.permission("read"),
            note.permission("write"),
            note.permission("approve"),
        ],
    });
    for (const user of [alice, bob]) {
        await access.relationship.create({
            object: scope,
            role: role.reference(member.scope, member.id),
            subject: user,
        });
    }

    // grant at the universe as the delegator, and wait until the space follows the grant
    const delegateTo = async (
        delegator: Subject,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ) => {
        const created = await universal
            .as(delegator)
            .client(objectPackage)
            .grant.create({
                scope: delegator.id,
                delegate,
                permissions: [...permissions],
            });
        const signal = clock.timeout(REPLICA_MILLISECONDS);
        const isFollowed = async () =>
            (await Grant.read(served.database.snapshot(), created.id)) !== undefined;
        await served.database.log.waitUntil(isFollowed, signal);

        return created.id;
    };

    // let alice and bob grant the installation running the workflows every permission of the served types
    const consented = [...declared, approval, grantRequest].flatMap((type) =>
        Object.keys(type.policy.definition.permissions).map((name) => ({
            permission: type.policy.permission(name),
            scope: served.scope,
        })),
    );
    for (const user of [alice, bob]) {
        await delegateTo(user, runner, consented);
    }

    // approve the installation in the space for everything its people consent to
    await served.as(scope).client(objectPackage).grant.create({
        scope: served.scope,
        delegate: runner,
        permissions: consented,
        delegation: "actors",
    });

    // read the runs, oldest first
    const runs = async () =>
        (await served.database.select().from(workflow.run.table)).toSorted((left, right) =>
            schema.string().parse(left["id"]).localeCompare(schema.string().parse(right["id"])),
        );

    // run the world idle, then until the condition holds, the controllers' reports failing it
    const when = async (isMet: () => Promise<boolean>) => {
        await simulation.idle();
        await simulation.until(isMet, UNTIL_MILLISECONDS);
    };

    // run the world until the runs meet the condition, failing with their states
    const waitUntil = async (condition: (rows: readonly Record<string, unknown>[]) => boolean) => {
        let rows: readonly Record<string, unknown>[] = [];
        try {
            await when(async () => condition((rows = await runs())));
        } catch (error) {
            const states = rows.map(
                (row) =>
                    `${JSON.stringify(row["state"])}@${JSON.stringify(row["wakeAt"])} ${JSON.stringify(row["failure"])}`,
            );
            throw new Error(`the runs did not reach the condition: '${states.join(", ")}'`, {
                cause: error,
            });
        }

        return rows;
    };

    // start a run as the space, the server of the workflow
    const start = async (call: (spaceId: string) => Call) => {
        const [started] = await served.store.mutate(
            served.store.as(workflow.run),
            { id: RequestId.create(served.environment), calls: [call(served.scope)] },
            { scope: served.scope },
        );

        return started;
    };

    // call the served types by name as a subject
    const objectsOf = (subject: Subject) =>
        served.as(subject).connect(handle, { scope: served.scope });

    return {
        served,
        universal,
        simulation,
        environment: served.environment,
        fetch: (request) => served.server(handle).fetch(request),
        objects: objectsOf,
        grant: delegateTo,
        start,
        runs,
        when,
        waitUntil,
    };
}

/** The subject a run acts as, alice by default. */
export function actor(subject: Subject = alice): { readonly actor: Subject } {
    return { actor: subject };
}
