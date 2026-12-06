import { TerminalSize } from "@destack/environment";
import { testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { TerminalFixture } from "../test/terminal.ts";
import { Plan } from "@destack/resource";
import { DEPLOY_CONDITION, installationRevision } from "@destack/installation/object";
import { PROVISION_CONDITION, SYNCED } from "@destack/object";
import { InstallationStatus } from "./status.ts";

/** The approval a waiting plan's change request asks. */
const APPROVAL = schema
    .identifier("approval")
    .parse("approval-01996ab0-0000-7000-8000-000000000009");

/** A space the rendered results belong to. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

test("render a plan", async () => {
    const { crypto } = testSimulation().environment("cli");

    const plan: Plan = {
        steps: [
            { action: "create", target: "resource/main", risk: "safe", detail: "declare" },
            {
                action: "update",
                target: "resource/files",
                risk: "safe",
                detail: "change declared fields",
                fields: { retention: { before: "delete", after: "forever" } },
            },
            {
                action: "replace",
                target: "resource/main/table/notes__note",
                risk: "destructive",
                detail: "rebuild table: drop body",
            },
            {
                action: "delete",
                target: "network-policy/open",
                risk: "destructive",
                detail: "retire",
            },
        ],
        deferred: "binding main waits for resource main",
    };

    expect(
        InstallationStatus.renderPlan(
            plan,
            await Plan.digest(plan, crypto),
            TerminalFixture.terminal(TerminalSize.VT100),
        ).join("\n"),
    ).toBe(
        [
            "  + resource/main                    safe                  declare",
            "  ~ resource/files                   safe                  change declared fields",
            '      retention: "delete" → "forever"',
            "  ± resource/main/table/notes__note  destructive           rebuild table: drop body",
            "  - network-policy/open              destructive           retire",
            `  1 to create, 1 to update, 1 to delete, 1 to replace, destructive, plan ${await Plan.digest(plan, crypto)}`,
            "  deferred  binding main waits for resource main",
        ].join("\n"),
    );
    expect(
        InstallationStatus.renderPlan(
            { steps: [] },
            await Plan.digest({ steps: [] }, crypto),
            TerminalFixture.terminal(TerminalSize.VT100),
        ),
    ).toEqual(["  no changes"]);
});

/** Describe a status judged at a generation, synced there once nothing holds it back. */
function judged(observedGeneration: number, reason: string | null, message = "") {
    return {
        status: reason === null ? "true" : "unknown",
        reason: reason ?? SYNCED,
        message,
        observedGeneration,
        changedAt: 0,
    } as const;
}

test("render resource readiness", async () => {
    const { crypto } = testSimulation().environment("cli");

    const installed = {
        id: schema
            .identifier("installation")
            .parse("installation-01996ab0-0000-7000-8000-000000000003"),
        name: "notes",
        scope: spaceId,
        generation: 1,
        revisionId: schema
            .identifier("installation-revision")
            .parse("installation-revision-01996ab0-0000-7000-8000-000000000002"),
        targetRevision: null,
        appliedRevision: null,
        servedRevision: null,
        conditions: { [DEPLOY_CONDITION]: judged(1, "WaitingForResources") },
    };
    const resources: InstallationStatus["resources"] = [
        { type: "database", id: "database-main", name: "main", cause: null },
        {
            type: "vault",
            id: "vault-credentials",
            name: "credentials",
            cause: { name: PROVISION_CONDITION, progress: "waiting", condition: null },
        },
        {
            type: "database",
            id: "database-notes",
            name: "notes",
            cause: {
                name: PROVISION_CONDITION,
                progress: "approval",
                condition: judged(1, "AwaitingApproval", "waiting for approval of 2 steps"),
            },
        },
    ];
    const waiting: Plan = {
        steps: [
            {
                action: "delete",
                target: "resource/notes/table/notes__draft",
                risk: "destructive",
                detail: "drop table",
            },
        ],
    };

    const digest = await Plan.digest(waiting, crypto);
    expect(
        new InstallationStatus({
            installation: installed,
            version: "2026.10.0 · pinned",
            resources,
            plan: { plan: waiting, digest, approval: APPROVAL },
        }).render(TerminalFixture.terminal(TerminalSize.VT100)),
    ).toBe(
        [
            "   Pending  installation 'notes' WaitingForResources",
            "  version   2026.10.0 · pinned",
            "  revision  -",
            "",
            "  ● main",
            "  ◐ credentials",
            "  ◐ notes        waiting for approval of 2 steps  AwaitingApproval",
            "",
            "  - resource/notes/table/notes__draft  destructive           drop table",
            `  1 to delete, destructive, plan ${digest}`,
            `      next  destack approve notes --plan ${digest}`,
        ].join("\n"),
    );
});

test("render a pending grant", async () => {
    const { crypto } = testSimulation().environment("cli");
    const revisionId = schema
        .identifier("installation-revision")
        .parse("installation-revision-01996ab0-0000-7000-8000-000000000004");
    const waiting: Plan = {
        steps: [
            {
                action: "grant",
                target: "installation/notes/access/space/package-01996ab0-0000-7000-8000-000000000005/space/read",
                risk: "privileged",
                detail: "request read on space",
            },
        ],
    };
    const digest = await Plan.digest(waiting, crypto);
    const status = new InstallationStatus({
        installation: {
            id: schema
                .identifier("installation")
                .parse("installation-01996ab0-0000-7000-8000-000000000006"),
            name: "notes",
            scope: spaceId,
            generation: 2,
            targetRevision: installationRevision.reference(spaceId, revisionId),
            appliedRevision: installationRevision.reference(spaceId, revisionId),
            servedRevision: null,
            conditions: {
                [DEPLOY_CONDITION]: judged(
                    2,
                    "AwaitingApproval",
                    "waiting for approval of 2 steps",
                ),
            },
        },
        version: "latest · updates automatically",
        resources: [],
        plan: { plan: waiting, digest, approval: APPROVAL },
    });

    // wait on the approval, and show the grant with the command approving it by the installation's name
    expect({
        progress: status.progress,
        rendered: status.render(TerminalFixture.terminal(TerminalSize.VT100)),
    }).toEqual({
        progress: "approval",
        rendered: [
            `   Pending  installation 'notes': waiting for approval of 2 steps AwaitingApproval`,
            "  version   latest · updates automatically",
            `  revision  ${revisionId}`,
            "",
            "  ! installation/notes/access/space/package-01996ab0-0000-7000-8000-000000000005/space/read  privileged            request read on space",
            `  1 to grant, privileged, plan ${digest}`,
            `      next  destack approve notes --plan ${digest}`,
        ].join("\n"),
    });
});
