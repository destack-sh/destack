import {
    installation,
    build,
    Build,
    installationRevision,
    Installation,
} from "@destack/stack/object";
import { fixtureGraph } from "@destack/build/test";
import { RequestId, Scope } from "@destack/sync";
import { BuildImage } from "@destack/package/manifest";
import { Plan } from "@destack/resource";
import { expect, refusal, test } from "@destack/test";
import { Commit, schema, present, Digest, Identifier, type JsonObject } from "@destack/schema";
import { CallError, type InstallationVersion } from "@destack/object";
import { and, eq } from "@destack/db";
import { PackageVersion, PackageId } from "@destack/package";
import { MemoryBuild } from "@destack/package/test";
import { defineSetting } from "@destack/setting/declare";
import { describeSetting } from "@destack/setting/inspect";
import settingPackage from "@destack/setting/package";
import {
    readInstalled,
    readStack,
    ARCHIVE,
    fixtureBuild,
    fixtureSource,
    ids,
    insertInstallation,
    TestSpace,
} from "../src/test/index.ts";
import { CHECK_INTERVAL_MILLISECONDS } from "../src/installation/installation.ts";
import { listing } from "@destack/account/object";
import { UniverseOrigin } from "@destack/account/address";
import { BuildStore } from "@destack/build/store";
import stackPackage, { STACK_INSTALLATION } from "@destack/stack/package";
import { t } from "@destack/locale";
import registryPackage from "@destack/registry/package";

/** A space whose stack this machine has not applied yet. */
const UNAPPLIED_SPACE = "space-01996ab0-0000-7000-8000-0000000000f4";

/** A second package built from the notes checkout, implementing notes' package beside it. */
const OTHER_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f5");

/** The commit the stack's builds come from. */
const source = fixtureSource();

/** Pin an installation to a running build of its own, which deploys nothing until submitted. */
async function unbuilt(fixture: TestSpace) {
    // record a running build of a new commit, with no compile
    const id = Identifier.create("build", fixture.environment);
    const digits = id.slice(id.indexOf("-") + 1).replaceAll("-", "");
    const pending = { ...source, commit: Commit.parse(digits.padStart(40, "0")) };
    const now = fixture.machine.clock.now();
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values({
                id,
                scope: ids.space,
                source: pending,
                key: Build.key({
                    source: pending,
                    outputs: null,
                    version: null,
                    destack: import.meta.destack.package.version,
                }),
                commit: pending.commit,
                runnerScope: Scope.universe.id,
                runnerId: fixture.machine.id,
                outputs: ["bun"],
                state: "running",
                startedAt: now,
                createdAt: now,
                updatedAt: now,
            }),
    );

    return { selection: { kind: "build", build: id } } as const;
}

/** Follow a release of the fixture package by its version, at the forge of a space's world. */
async function release(fixture: TestSpace, version: string) {
    await fixture.releaseRow(ids.package, version);

    return { selection: { kind: "release", version } } as const;
}

/** Deploy an installation at a build of the space, as the space's owner. */
function deployBuild(
    fixture: TestSpace,
    id: Identifier<"installation">,
    built: { readonly build: Identifier<"build"> },
) {
    return fixture
        .as(fixture.owner.subject)
        .client(stackPackage)
        .installation.reconcile({
            scope: ids.space,
            id,
            requestId: RequestId.create(fixture.machine.environment),
            build: built.build,
        });
}

/** Follow another row with an installation, as the space's owner. */
async function refollow(
    fixture: TestSpace,
    id: Identifier<"installation">,
    target: { readonly selection: InstallationVersion },
    stack: { readonly export?: string; readonly parameters?: JsonObject } = {},
) {
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const current = await installer.installation.get({ scope: ids.space, id });

    return installer.installation.update({
        scope: ids.space,
        id,
        requestId: RequestId.create(fixture.machine.environment),
        revision: current.revision,
        ...target,
        ...stack,
    });
}

/** Follow a build of the personal stack with the space's stack installation, as its owner. */
function followStack(
    fixture: TestSpace,
    id: Identifier<"installation">,
    built: { readonly build: Identifier<"build"> },
) {
    const selection = { kind: "build", build: built.build } as const;

    return refollow(fixture, id, { selection }, { export: "personal", parameters: {} });
}

/** Read the version of the build the space runs for the fixture's package. */
async function runningVersion(fixture: TestSpace): Promise<string | undefined> {
    const space = await fixture.space;
    const reader = await space.reader(
        fixture.database.snapshot(),
        ids.space,
        ids.package,
        undefined,
    );

    return reader?.manifest.package.version;
}

test("apply a submitted stack build and open its installations' views", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);

    // follow a checkout with the stack installation the space's birth gave it
    const stack = await readStack(fixture.database);
    const definition = {
        roles: { reviewer: { description: "Review notes", permissions: [] } },
        installations: {
            notes: {
                packageId: ids.package,
                version: { kind: "release", version: "2026.9.0" },
                status: "enabled",
                name: "notes",
                bindings: {},
                compute: {},
                capabilities: [],
                directories: [],
                isolation: "sandbox",
                labels: {},
            },
        },
    };

    // submit a build of the stack declaring it, which the space evaluates, and have the stack controller apply its safe plan without approval
    await followStack(fixture, stack.id, await fixture.recordStack("personal", definition));
    await fixture.simulation.idle();
    const applied = await readInstalled(fixture.database, stack.id);
    expect([applied.appliedRevision?.id === null, applied.conditions["Ready"]?.reason]).toEqual([
        false,
        "Applied",
    ]);
    expect(await owner.installation.plan({ scope: ids.space, id: stack.id })).toEqual({
        plan: { steps: [] },
        digest: await Plan.digest({ steps: [] }, fixture.environment.crypto),
        approval: null,
    });

    // apply the notes installation, then open a view its applied revision declares and refuse one it does not
    const listed = await Installation.find(fixture.database, ids.space, "notes", "launchable");
    const notes = present(listed, "the notes installation");
    await fixture.simulation.idle();
    const revised = await readInstalled(fixture.database, notes.id);
    expect(revised.conditions["Ready"]?.reason).toBe("Deployed");
    expect(
        await owner.installation.open({
            scope: ids.space,
            id: notes.id,
            view: "home",
            path: "/",
        }),
    ).toEqual({
        installationId: notes.id,
        revisionId: revised.targetRevision?.id,
        image: await fixture.machine.resolve(ids.package, "2026.9.0"),
        view: "home",
        description: {
            entrypoint: "view.js",
            stylesheets: [],
            sandbox: {},
            presents: [{ packageId: ids.package, type: "note", priority: "option" }],
            opens: [],
            categories: [],
            audience: "person",
            packages: [],
            render: { mode: "client" },
        },
        path: "/",
        package: "@example/notes",
        permissions: [],
        home: fixture.owner.home,
    });
    expect(
        await refusal(
            owner.installation.open({
                scope: ids.space,
                id: notes.id,
                view: "settings",
                path: "/",
            }),
        ),
    ).toEqual(["NOT_FOUND", "VIEW_NOT_FOUND", "view 'settings' of 'notes' not found"]);
});

test("apply an earlier build submitted again after a later one, approving each plan that waits", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const stack = await readStack(fixture.database);

    // submit a build declaring one role and one declaring both
    const submit = async (role: string) => {
        const definition = { roles: { [role]: { description: role, permissions: [] } } };
        await followStack(fixture, stack.id, await fixture.recordStack("personal", definition));

        // apply the revision, approving the plan it waits on first
        await fixture.simulation.idle();
        const read = () => readInstalled(fixture.database, stack.id);
        const isWaiting = (await read()).plan !== null;
        if (isWaiting) {
            const { digest } = await owner.installation.plan({
                scope: ids.space,
                id: stack.id,
            });
            await owner.installation.approve({
                scope: ids.space,
                id: stack.id,
                requestId: RequestId.create(fixture.machine.environment),
                plan: digest,
            });
            await fixture.simulation.idle();
        }

        return { revision: (await read()).targetRevision?.id, isWaiting };
    };
    const first = await submit("reviewer");
    const second = await submit("guest");
    const third = await submit("reviewer");

    // apply the first build's revision once more, each submission after the first waiting on its plan
    const applied = await readInstalled(fixture.database, stack.id);
    expect([
        [first.isWaiting, second.isWaiting, third.isWaiting],
        applied.targetRevision?.id,
        applied.appliedRevision?.id,
        applied.conditions["Ready"]?.reason,
    ]).toEqual([[false, true, true], first.revision, first.revision, "Applied"]);
});

test("install an application from a checkout by submitting its build, following its revision's views and declarations", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });

    // submit the checkout's build, apply it, and open the view it mounts
    const reader = await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto);
    const recorded = await fixture.recordBuild(reader, await fixtureGraph(reader));
    await deployBuild(fixture, notes.id, recorded);
    await fixture.simulation.idle();
    const installed = await readInstalled(fixture.database, notes.id);
    expect(
        await owner.installation.open({
            scope: ids.space,
            id: notes.id,
            view: "home",
            path: "/",
        }),
    ).toEqual({
        installationId: notes.id,
        revisionId: installed.targetRevision?.id,
        image: await BuildImage.digest(
            BuildImage.of(await BuildStore.digest(reader.manifest, fixture.environment.crypto)),
            fixture.environment.crypto,
        ),
        view: "home",
        description: {
            entrypoint: "view.js",
            stylesheets: [],
            sandbox: {},
            presents: [{ packageId: ids.package, type: "note", priority: "option" }],
            opens: [],
            categories: [],
            audience: "person",
            packages: [],
            render: { mode: "client" },
        },
        path: "/",
        package: "@example/notes",
        permissions: [],
        home: fixture.owner.home,
    });
    const declared = await owner.declaration.list({ buildId: recorded.build });
    const sorted = declared.items.toSorted((left, right) =>
        left.moniker.localeCompare(right.moniker),
    );
    expect(sorted.map(({ kind, name, description }) => [kind, name, description])).toEqual([
        ["action", "archive", ARCHIVE],
        ["relation", "editor", {}],
    ]);
});

test("refuse submitting a build that has not succeeded or that the space does not have", async () => {
    // record a running build of the checkout
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const now = fixture.machine.clock.now();
    const running = schema.identifier("build").parse("build-01996ab0-0000-7000-8000-0000000000b1");
    const missing = schema.identifier("build").parse("build-01996ab0-0000-7000-8000-0000000000b2");
    await database.transaction(
        async (transaction) =>
            await transaction.insert(build.table).values({
                id: running,
                scope: ids.space,
                source: { ...source },
                key: Build.key({
                    source,
                    outputs: null,
                    version: null,
                    destack: import.meta.destack.package.version,
                }),
                commit: source.commit,
                runnerScope: Scope.universe.id,
                runnerId: fixture.machine.id,
                outputs: ["bun"],
                state: "running",
                startedAt: now,
                createdAt: now,
                updatedAt: now,
            }),
    );

    // refuse the running build and a build of no row
    const submit = (id: typeof running) =>
        owner.installation
            .reconcile({
                scope: ids.space,
                id: notes.id,
                requestId: RequestId.create(fixture.machine.environment),
                build: id,
            })
            .catch((error: unknown) => error);
    expect([await submit(running), await submit(missing)]).toEqual([
        new CallError("SERVICE_UNAVAILABLE", {
            reason: "BUILD_UNAVAILABLE",
            domain: "@destack/stack",
            defined: true,
            message: `build '${running}' is unavailable: it is 'running'`,
        }),
        new CallError("NOT_FOUND", {
            reason: "BUILD_NOT_FOUND",
            domain: "@destack/stack",
            defined: true,
            message: `build '${missing}' not found`,
        }),
    ]);
});

test("wait for an approval of an application's upgrade planned from the release it applied, refusing another digest", async () => {
    const fixture = await TestSpace.open();
    await fixture.serve();
    const owner = fixture.as(fixture.owner.subject).client(stackPackage);
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await release(fixture, "2026.9.0")),
        name: "notes",
    });
    const submit = async (version: string) =>
        refollow(fixture, notes.id, await release(fixture, version));
    const read = () => readInstalled(fixture.database, notes.id);
    await fixture.simulation.idle();

    // apply the first release and wait on the upgrade to the last
    const deploy = async () => {
        // record the targets bound, then deploy once the space serves the bound revision
        await fixture.simulation.idle();
    };
    await submit("2026.9.0");
    await deploy();
    const deployed = (await read()).conditions["Ready"]?.reason;
    await submit("2026.11.0");
    await deploy();
    expect([deployed, (await read()).conditions["Ready"]?.reason]).toEqual([
        "Deployed",
        "AwaitingApproval",
    ]);
    const { plan: waiting, digest } = await owner.installation.plan({
        scope: ids.space,
        id: notes.id,
    });
    expect([waiting, digest]).toEqual([
        {
            steps: [
                {
                    action: "create",
                    target: "installation/notes/release/2026.11.0/procedure/count",
                    risk: "safe",
                    detail: "add procedure",
                },
                {
                    action: "delete",
                    target: "installation/notes/release/2026.11.0/relation/editor",
                    risk: "backward-incompatible",
                    detail: "remove relation: earlier releases still serve it",
                },
            ],
        },
        // name the digest of exactly these steps
        await Plan.digest(waiting, fixture.environment.crypto),
    ]);

    // refuse another digest and deploy the approved release
    const approve = (plan: string) =>
        owner.installation.approve({
            scope: ids.space,
            id: notes.id,
            requestId: RequestId.create(fixture.machine.environment),
            plan,
        });
    const other = Digest.parse("0".repeat(64));
    const refused = await refusal(approve(other));
    const approved = await approve(digest);
    await deploy();
    const applied = await read();
    expect([
        refused,
        approved.id,
        applied.appliedRevision?.id === applied.targetRevision?.id,
        applied.plan,
    ]).toEqual([
        [
            "PRECONDITION_FAILED",
            "PLAN_BLOCKED",
            `cannot approve plan '${other}': plan '${digest}' is waiting for approval`,
        ],
        notes.id,
        true,
        null,
    ]);
});

test("refuse a build of another package, and deploy a release that is not later without a plan", async () => {
    // record a checkout build of a fork's package the installation does not install
    const fixture = await TestSpace.open();
    const fork = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f0");
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await release(fixture, "2026.9.0")),
        name: "notes",
    });
    const follow = async (version: string) =>
        refollow(fixture, notes.id, await release(fixture, version));
    const read = () => readInstalled(fixture.database, notes.id);

    // refuse the fork's build at once
    const deploy = async () => {
        // record the targets bound, then deploy once the space serves the bound revision
        await fixture.simulation.idle();
    };
    await deploy();
    const deployed = (await read()).conditions["Ready"]?.reason;
    const forked = await fixtureBuild(fork, "2026.9.0", fixture.environment.crypto);
    const refused = await refusal(
        deployBuild(fixture, notes.id, await fixture.recordBuild(forked)),
    );

    // deploy a later release declaring the same, then roll back to the first, each without a plan
    await follow("2026.10.0");
    await deploy();
    const upgraded = await read();
    await follow("2026.9.0");
    await deploy();
    const rolledBack = await read();
    expect([
        deployed,
        refused,
        [upgraded.conditions["Ready"]?.reason, upgraded.plan],
        [rolledBack.conditions["Ready"]?.reason, rolledBack.plan],
    ]).toEqual([
        "Deployed",
        [
            "BAD_REQUEST",
            "PACKAGE_INVALID",
            "build is invalid: it is of '@example/notes', which 'notes' does not install",
        ],
        ["Deployed", null],
        ["Deployed", null],
    ]);
});

test("run a package's newer release once its owner updates it, and wait for a package nobody published", async () => {
    // install the published package at its latest release, and a package nobody published
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const unclaimed = PackageId.parse(Identifier.create("package", fixture.machine.environment));
    const install = (packageId: PackageId, name: string) =>
        installer.installation.create({
            scope: ids.space,
            requestId: RequestId.create(fixture.machine.environment),
            packageId,
            selection: { kind: "release", version: "latest" },
            name,
        });
    const notes = await install(ids.package, "notes");
    const unpublished = await install(unclaimed, "unclaimed");
    await fixture.simulation.idle();
    const before = await runningVersion(fixture);

    // publish a newer release, then update the installation as its owner
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await installer.installation.reconcile({
        scope: ids.space,
        id: notes.id,
        requestId: RequestId.create(fixture.machine.environment),
    });
    await fixture.simulation.idle();

    // expect the unpublished package waiting for its first release, its pages refused at once, and the newer release run once updated
    const waiting = (await readInstalled(fixture.database, unpublished.id)).conditions["Ready"];
    const served = { spaceId: ids.space, installation: "unclaimed" };
    expect({
        waiting: [waiting?.status, waiting?.reason],
        refused: await refusal(Installation.requireServed(fixture.database, served)),
        before,
        after: await runningVersion(fixture),
    }).toEqual({
        waiting: ["false", "WaitingForLatest"],
        refused: [
            "SERVICE_UNAVAILABLE",
            "RELEASE_UNAVAILABLE",
            "installation 'unclaimed' is unavailable: its package has no release yet",
        ],
        before: "2026.12.0",
        after: "2027.1.0",
    });
});

test("run a public package's newer release once it publishes, as its listing wakes the followers", async () => {
    // install the public package at its latest release
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.visibility(ids.package, "public");
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        selection: { kind: "release", version: "latest" },
        name: "notes",
    });
    await fixture.simulation.idle();
    const before = await runningVersion(fixture);

    // publish a newer release, with no reconcile asked
    const { clock } = fixture.machine.environment;
    const published = clock.now();
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.simulation.idle();

    // expect the newer release run, well within the interval of the latest's check
    expect({
        before,
        after: await runningVersion(fixture),
        isBeforeCheck: clock.now() - published < CHECK_INTERVAL_MILLISECONDS,
    }).toEqual({ before: "2026.12.0", after: "2027.1.0", isBeforeCheck: true });
});

test("answer a package the space does not serve as unavailable while an installation waits, else not found", async () => {
    // call the registry, which this space serves no installation of, once the space settled
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.simulation.idle();
    const registry = fixture.as(fixture.owner.subject).client(registryPackage);
    const call = () => refusal(registry.package.list({ spaceId: ids.space }));
    const settled = await call();

    // install a package nobody published, which waits, then call again
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: PackageId.parse(Identifier.create("package", fixture.machine.environment)),
        selection: { kind: "release", version: "latest" },
        name: "unpublished",
    });
    await fixture.simulation.idle();

    // expect not found in the settled space, and unavailable while the installation waits
    const named = `installation serving package '${registryPackage.id}'`;
    expect({ settled, waiting: await call() }).toEqual({
        settled: ["NOT_FOUND", "INSTALLATION_NOT_FOUND", `${named} in this space not found`],
        waiting: [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            `${named} is unavailable: this space does not serve it yet`,
        ],
    });
});

test("run a declared installation's newer release once its next check finds it", async () => {
    // declare an installation of the published package at its latest release
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.apply([], {
        installations: {
            notes: {
                packageId: ids.package,
                version: { kind: "release", version: "latest" },
                status: "enabled",
                name: "notes",
                bindings: {},
                compute: {},
                capabilities: [],
                directories: [],
                isolation: "sandbox",
                labels: {},
            },
        },
    });
    await fixture.simulation.idle();
    const before = await runningVersion(fixture);

    // publish a newer release, then let the installation check its latest again
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.simulation.sleep(CHECK_INTERVAL_MILLISECONDS);
    await fixture.simulation.idle();

    // expect the newer release run though its stack manages the installation
    expect({ before, after: await runningVersion(fixture) }).toEqual({
        before: "2026.12.0",
        after: "2027.1.0",
    });
});

test("list a public package on every machine, run its latest from the listing, and withdraw it once unlisted", async () => {
    // publish a newer release, then make the package public
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.visibility(ids.package, "public");
    await fixture.simulation.idle();
    const listed = async () => {
        const row = await fixture.machine.directory.snapshot
            .read(listing.table)
            .findFirst({ where: { objectId: ids.package } });

        return row === undefined
            ? undefined
            : [row.account.id, row.fields["name"], row.fields["latest"]];
    };
    const shown = await listed();

    // install it at its latest, which the machine resolves from the listing
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        selection: { kind: "release", version: "latest" },
        name: "notes",
    });
    await fixture.simulation.idle();
    const run = await runningVersion(fixture);

    // make it unlisted again
    await fixture.visibility(ids.package, "unlisted");
    await fixture.simulation.idle();

    // expect its listing with its name and latest, the installation running it, then no listing
    expect({ shown, run, withdrawn: await listed() }).toEqual({
        shown: [ids.account, "notes", "2027.1.0"],
        run: "2027.1.0",
        withdrawn: undefined,
    });
});

test("search the packages the universe lists by handle and role, as npm's registry answers any page", async () => {
    // publish a release, then make the package public
    const fixture = await TestSpace.open();
    await fixture.serve();
    await fixture.publish(
        await fixtureBuild(ids.package, "2027.1.0", fixture.environment.crypto, "@example/notes"),
    );
    await fixture.visibility(ids.package, "public");
    await fixture.simulation.idle();

    // search the universe's registry by its handle, another handle, and its role
    const { origin } = await fixture.machine.universe();
    const registry = UniverseOrigin.npm(origin, await fixture.machine.universeId());
    const handle = present(await fixture.machine.directory.handle(ids.account), "the handle");
    const search = async (text: string) => {
        const query = new URLSearchParams({ text });
        const response = present(
            await fixture.machine.serveUniverse(
                new Request(`${registry}/-/v1/search?${query.toString()}`),
            ),
            "the search's answer",
        );
        const { objects } = schema
            .looseObject({ objects: schema.array(schema.jsonObject()) })
            .parse(await response.json());

        return [response.headers.get("access-control-allow-origin"), objects];
    };

    // find it by its handle and as an app, readable from any page, and nothing for another handle
    const notes = {
        package: { name: `@${handle}/notes`, version: "2027.1.0" },
        destack: { id: ids.package },
    };
    expect({
        byHandle: await search(`scope:${handle}`),
        asApp: await search(`scope:${handle} is:app`),
        elsewhere: await search("scope:nobody"),
    }).toEqual({ byHandle: ["*", [notes]], asApp: ["*", [notes]], elsewhere: ["*", []] });
});

test("open the build each package's installation in a space version, and none for a package the space does not install", async () => {
    // install two packages at different releases, publishing the second's
    const fixture = await TestSpace.open();
    const { database } = fixture;
    const now = fixture.machine.clock.now();
    const follow = async (packageId: PackageId, version: string, suffix: string) => {
        const id = schema
            .identifier("installation")
            .parse(`installation-01996ab0-0000-7000-8000-0000000000${suffix}`);
        const revisionId = schema
            .identifier("installation-revision")
            .parse(`installation-revision-01996ab0-0000-7000-8000-0000000000${suffix}`);
        await insertInstallation(
            database,
            {
                id,
                scope: ids.space,
                packageId,
                name: `notes-${suffix}`,
                selection: { kind: "release", version },
                version: await fixture.releaseRow(packageId, version),
                installer: fixture.owner.subject,
            },
            now,
        );
        const built = await fixture.release(packageId, version);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(installationRevision.table).values({
                    id: revisionId,
                    scope: ids.space,
                    installationId: id,
                    buildId: built.id,
                    dependencies: [],
                    states: {},
                    ...built.recorded,
                    generation: 1,
                    bindings: [],
                    requirements: [],
                    digest: Digest.parse(suffix.repeat(32)),
                    createdAt: now,
                    updatedAt: now,
                }),
        );
        await database.transaction(
            async (transaction) =>
                await transaction
                    .update(installation.table)
                    .set({ targetRevisionId: revisionId })
                    .where(eq(installation.table.id, id)),
        );
    };
    const { crypto } = fixture.machine.environment;
    await fixture.publish(
        await fixtureBuild(ids.stackPackage, "2026.10.0", crypto, "@example/stack"),
    );
    await follow(ids.package, "2026.9.0", "e1");
    await follow(ids.stackPackage, "2026.10.0", "e2");

    // open each package's build, and none for a package the space does not install
    const space = await fixture.space;
    const version = (packageId: PackageId) =>
        space.reader(database.snapshot(), ids.space, packageId, undefined).then(
            (reader) => reader?.manifest.package.version,
            (error: unknown) => (error instanceof Error ? error.message : error),
        );
    const absent = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000f2");
    expect([
        await version(ids.package),
        await version(ids.stackPackage),
        await version(absent),
    ]).toEqual(["2026.9.0", "2026.10.0", undefined]);
});

test("find a served installation by identifier or name, else ask to wait or refuse", async () => {
    // install notes from its checkout's build, applied and served as the machine's start serves it
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const recorded = await fixture.recordBuild(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    await fixture
        .as(fixture.owner.subject)
        .client(stackPackage)
        .installation.reconcile({
            scope: ids.space,
            id: notes.id,
            requestId: RequestId.create(fixture.machine.environment),
            build: recorded.build,
        });
    await fixture.simulation.idle();

    // read it by its identifier and its name, refuse another name, and answer a space before its first stack pass to wait
    const served = async (spaceId: string, named: string) =>
        refusal(
            Installation.requireServed(database, { spaceId, installation: named }).then(
                ({ id: installationId }) => installationId,
            ),
        );
    const byId = await Installation.requireServed(database, {
        spaceId: ids.space,
        installation: notes.id,
    });
    const byName = await Installation.requireServed(database, {
        spaceId: ids.space,
        installation: "notes",
    });
    expect([
        byId.id,
        byName.id,
        await served(ids.space, "tasks"),
        await served(UNAPPLIED_SPACE, "notes"),
    ]).toEqual([
        notes.id,
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            "installation 'tasks' served by this machine in this space not found",
        ],
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            "installation 'notes' is unavailable: this space does not serve it yet",
        ],
    ]);

    // suspend it and refuse its callers at once, as only enabling it serves it again
    await installer.installation.update({
        scope: ids.space,
        id: notes.id,
        requestId: RequestId.create(fixture.machine.environment),
        revision: (await readInstalled(database, notes.id)).revision,
        status: "suspended",
    });
    expect(await served(ids.space, "notes")).toEqual([
        "PRECONDITION_FAILED",
        "INSTALLATION_BLOCKED",
        "cannot reach installation 'notes': it is suspended",
    ]);

    // reset the space's stack to before its first pass, and answer a name it may still create to wait until it applies
    await database.transaction(
        async (transaction) =>
            await transaction
                .update(installation.table)
                .set({ conditions: {} })
                .where(
                    and(
                        eq(installation.table.scope, ids.space),
                        eq(installation.table.name, STACK_INSTALLATION),
                    ),
                ),
    );
    expect(await served(ids.space, "tasks")).toEqual([
        "SERVICE_UNAVAILABLE",
        "INSTALLATION_UNAVAILABLE",
        "installation 'tasks' is unavailable: this space does not serve it yet",
    ]);
});

test("hold a request for an installation until it serves, and refuse one the space does not have at once", async () => {
    // install notes without a build, then wait for it to serve as a request does
    const fixture = await TestSpace.open();
    await fixture.serve();
    const space = await fixture.space;
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });
    const read = () =>
        Installation.requireServed(fixture.database, { spaceId: ids.space, installation: "notes" });
    const held = space.waitServing(read, new AbortController().signal);

    // deploy its build while the request waits
    const recorded = await fixture.recordBuild(
        await fixtureBuild(ids.package, "2026.9.0", fixture.environment.crypto),
    );
    await fixture
        .as(fixture.owner.subject)
        .client(stackPackage)
        .installation.reconcile({
            scope: ids.space,
            id: notes.id,
            requestId: RequestId.create(fixture.machine.environment),
            build: recorded.build,
        });
    await fixture.simulation.idle();

    // answer the held request with notes, and refuse an installation the space does not have without holding
    const waited = await refusal(
        space.waitServing(
            () =>
                Installation.requireServed(fixture.database, {
                    spaceId: ids.space,
                    installation: "tasks",
                }),
            new AbortController().signal,
        ),
    );
    expect([(await held).id, waited]).toEqual([
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            "installation 'tasks' served by this machine in this space not found",
        ],
    ]);
});

test("find the one installation serving a package, else ask to wait or refuse", async () => {
    // install notes, then another package built from its checkout, which serves the same package as notes does
    const fixture = await TestSpace.open();
    const { database } = fixture;
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const install = async (name: string, packageId: PackageId) => {
        const recorded = await fixture.recordBuild(
            await fixtureBuild(packageId, "2026.9.0", fixture.environment.crypto),
        );
        const created = await installer.installation.create({
            scope: ids.space,
            requestId: RequestId.create(fixture.machine.environment),
            packageId,
            ...(await unbuilt(fixture)),
            name,
        });
        await fixture
            .as(fixture.owner.subject)
            .client(stackPackage)
            .installation.reconcile({
                scope: ids.space,
                id: created.id,
                requestId: RequestId.create(fixture.machine.environment),
                build: recorded.build,
            });
        await fixture.simulation.idle();

        return created;
    };
    const serving = (
        spaceId: Identifier<"space">,
        packageId: PackageId,
        packages: readonly PackageId[] = [packageId],
    ) =>
        refusal(
            Installation.requireServing(database, { spaceId, packageId, packages }).then(
                ({ id: installationId }) => installationId,
            ),
        );
    const notes = await install("notes", ids.package);
    const alone = await Installation.requireServing(database, {
        spaceId: ids.space,
        packageId: ids.package,
        packages: [ids.package],
    });
    const unknown = await serving(ids.space, OTHER_PACKAGE);
    const pending = await serving(schema.identifier("space").parse(UNAPPLIED_SPACE), ids.package);
    await install("other", OTHER_PACKAGE);
    const twice = await serving(ids.space, ids.package, [ids.package, OTHER_PACKAGE]);

    // find notes alone, refuse an unknown package, ask to wait before the stack applies, and refuse two
    expect([alone.id, unknown, pending, twice]).toEqual([
        notes.id,
        [
            "NOT_FOUND",
            "INSTALLATION_NOT_FOUND",
            `installation serving package '${OTHER_PACKAGE}' in this space not found`,
        ],
        [
            "SERVICE_UNAVAILABLE",
            "INSTALLATION_UNAVAILABLE",
            `installation serving package '${ids.package}' is unavailable: this space does not serve it yet`,
        ],
        [
            "CONFLICT",
            "INSTALLATION_CONFLICT",
            `cannot route package '${ids.package}': installations 'notes', 'other' each serve it`,
        ],
    ]);
});

/** The region a space must place for the regional package, which declares no default. */
const region = defineSetting({
    name: "region",
    title: t`Region`,
    description: t`The region the space serves.`,
    schema: schema.string().min(1),
    scope: "space",
    overrides: ["installation"],
    apply: "restart",
    required: true,
});

test("refuse deploying a build needing a setting the space leaves unset", async () => {
    // record a checkout build of a package declaring a required region
    const fixture = await TestSpace.open();
    await fixture.serve();
    const installer = fixture.as(fixture.owner.subject).client(stackPackage);
    const regional = PackageVersion.parse({
        id: ids.package,
        name: "@example/notes",
        version: "2026.9.0",
    });
    const declaring = await MemoryBuild.of(
        regional,
        [
            {
                kind: "setting",
                kindPackageId: settingPackage.id,
                name: region.name,
                description: { ...describeSetting(region), package: regional },
            },
        ],
        fixture.environment.crypto,
    );
    const notes = await installer.installation.create({
        scope: ids.space,
        requestId: RequestId.create(fixture.machine.environment),
        packageId: ids.package,
        ...(await unbuilt(fixture)),
        name: "notes",
    });

    // refuse its submission while the space places no region
    const submitted = await refusal(
        deployBuild(fixture, notes.id, await fixture.recordBuild(declaring)),
    );
    expect([submitted, (await readInstalled(fixture.database, notes.id)).targetRevision]).toEqual([
        [
            "PRECONDITION_FAILED",
            "SETTING_BLOCKED",
            `cannot read setting '${ids.package}/region': it has no default and is not set`,
        ],
        null,
    ]);
});
