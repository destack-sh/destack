import { TerminalSize } from "@destack/environment";
import { testSimulation } from "@destack/object/test";
import { expect, test } from "@destack/test";
import { schema } from "@destack/schema";
import { TestCli } from "../test/cli.ts";
import { Plan } from "@destack/resource";
import { DEPLOY_CONDITION, installationRevision } from "@destack/installation/object";
import { SYNCED } from "@destack/object";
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
            TestCli.terminal(TerminalSize.VT100),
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
            TestCli.terminal(TerminalSize.VT100),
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
            desired: installationRevision.reference(spaceId, revisionId),
            current: installationRevision.reference(spaceId, revisionId),
            conditions: {
                [DEPLOY_CONDITION]: judged(
                    2,
                    "AwaitingApproval",
                    "waiting for approval of 2 steps",
                ),
            },
        },
        version: "latest · updates automatically",
        plan: { plan: waiting, digest, approval: APPROVAL },
    });

    // wait on the approval, and show the grant with the command approving it by the installation's name
    expect({
        progress: status.progress,
        rendered: status.render(TestCli.terminal(TerminalSize.VT100)),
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
