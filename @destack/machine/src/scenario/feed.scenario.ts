import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Feed } from "@destack/sync/dataflow";
import { machineInteraction } from "./interaction.ts";
import { home } from "./home.ts";

/** The members, their devices and the writes. */
const PARAMETERS = { members: 2, devices: 2, writes: 10 };

/** Install the apps and join the members. */
const JOINED = [
    { publish: "apps" },
    { install: "apps" },
    { join: { members: "{members}", devices: "{devices}" } },
] as const;

/** Create a team. */
const CREATE_TEAM = {
    call: "team.create",
    as: "owner",
    input: { name: "Platform" },
    bind: "team",
    times: 1,
    then: [
        {
            spans: { name: "destack.replica.apply", host: "member*.device*" },
            atMost: "{members * devices}",
        },
        { count: "team", on: "member0.device0", is: 0 },
    ],
} as const;

/** Grant every member the team. */
const GRANT_TEAM = {
    call: "team.grant",
    as: "owner",
    input: { id: "$team", relation: "member", subject: "@member{n}" },
    bind: "grants",
    times: "{members}",
    then: [{ spans: { name: "destack.replica.apply", host: "member*.device*" }, atMost: 19 }],
} as const;

/** Create the team's issues. */
const CREATE_ISSUES = {
    call: "issue.create",
    as: "member0",
    input: { parent: { id: "$team" }, title: "Issue {n}" },
    bind: "issue",
    times: "{writes}",
    then: [
        {
            spans: { name: "destack.replica.apply", host: "member*.device*" },
            atMost: "{members * devices}",
        },
    ],
} as const;

/** Comment on the last issue. */
const CREATE_COMMENTS = {
    call: "comment.create",
    as: "member1",
    input: { parent: { id: "$issue" }, text: "Comment {n}" },
    times: "{writes}",
    then: [
        {
            spans: { name: "destack.replica.apply", host: "member*.device*" },
            atMost: "{members * devices}",
        },
    ],
} as const;

/** Mark each issue done. */
const UPDATE_ISSUES = {
    call: "issue.update",
    as: "member0",
    input: { id: "$issue.{n}", state: "done" },
    times: "{writes}",
    then: [
        {
            spans: { name: "destack.replica.apply", host: "member*.device*" },
            atMost: "{members * devices}",
        },
    ],
} as const;

/** List the issues. */
const LIST_ISSUES = {
    call: "issue.list",
    as: "member1",
    input: {},
    times: "{writes}",
    then: [{ spans: { name: "destack.replica.apply", host: "member*.device*" }, count: 0 }],
} as const;

/** Revoke the first member's grant. */
const REVOKE_TEAM = {
    call: "team.revoke",
    as: "owner",
    input: { id: "$team", relationshipId: "$grants.0" },
    times: 1,
    then: [{ spans: { name: "destack.replica.apply", host: "member*.device*" }, atMost: 19 }],
} as const;

/** Join the members on their devices to the installed apps. */
export const joined = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "joined",
    description: t`Join the members on their devices to the installed apps.`,

    from: home,
    parameters: PARAMETERS,
    when: JOINED,
});

/** Create a team while the members' devices follow. */
export const createTeam = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "createTeam",
    description: t`Create a team while the members' devices follow.`,

    from: joined,
    parameters: PARAMETERS,
    when: [{ operation: "team.create", ...CREATE_TEAM }],
});

// NOTE #Robustness: chain only through prefixes whose operations repeat by no structural parameter,
//  as a test sets each parameter its operations repeat by to one, and so does the prefix's image
/** Share a team's issues with every member. */
export const issued = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "issued",
    description: t`Share a team's issues with every member.`,

    from: createTeam,
    parameters: PARAMETERS,
    when: [GRANT_TEAM, CREATE_ISSUES],
});

/** Grant every member a team. */
export const grantTeam = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "grantTeam",
    description: t`Grant every member a team.`,

    from: createTeam,
    parameters: PARAMETERS,
    when: [{ operation: "team.grant", ...GRANT_TEAM }],
});

/** Create a shared team's issues. */
export const createIssue = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "createIssue",
    description: t`Create a shared team's issues.`,

    from: createTeam,
    parameters: PARAMETERS,
    when: [GRANT_TEAM, { operation: "issue.create", ...CREATE_ISSUES }],
});

/** Comment on a shared team's issue. */
export const createComment = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "createComment",
    description: t`Comment on a shared team's issue.`,

    from: issued,
    parameters: PARAMETERS,
    when: [{ operation: "comment.create", ...CREATE_COMMENTS }],
});

/** Mark a shared team's issues done. */
export const updateIssue = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "updateIssue",
    description: t`Mark a shared team's issues done.`,

    from: issued,
    parameters: PARAMETERS,
    when: [{ operation: "issue.update", ...UPDATE_ISSUES }],
});

/** List a shared team's issues. */
export const listIssues = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "listIssues",
    description: t`List a shared team's issues.`,

    from: issued,
    parameters: PARAMETERS,
    when: [{ operation: "issue.list", ...LIST_ISSUES }],
});

/** Revoke a member's grant of a team. */
export const revokeTeam = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "revokeTeam",
    description: t`Revoke a member's grant of a team.`,

    from: issued,
    parameters: PARAMETERS,
    when: [
        CREATE_COMMENTS,
        UPDATE_ISSUES,
        LIST_ISSUES,
        { operation: "team.revoke", ...REVOKE_TEAM },
    ],
    then: [
        { count: "issue", is: "{writes}" },
        { count: "comment", is: "{writes}" },
        { count: "issue", on: "member1.device1", is: "{writes}" },
        { count: "issue", on: "member0.device0", is: 0 },
    ],
});

/** Send bursts of ten messages a second in a channel. */
export const sendMessageBurst = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "sendMessageBurst",
    description: t`Send bursts of ten messages a second in a channel.`,

    from: joined,
    parameters: { members: 2, devices: 2, burst: 10, bursts: 3 },
    when: [
        { call: "channel.create", as: "owner", input: { name: "general" }, bind: "channel" },
        {
            call: "channel.grant",
            as: "owner",
            input: { id: "$channel", relation: "member", subject: "@member{n}" },
            times: "{members}",
        },
        {
            call: "message.create",
            as: "member1",
            input: { parent: { id: "$channel" }, text: "Message {n}" },
            repeat: "{burst}",
            rate: "{burst}",
            operation: "message.burst",
            times: "{bursts}",
            then: [
                {
                    spans: { name: "destack.replica.apply", host: "member*.device*" },
                    atMost: "{burst * members * devices}",
                },
            ],
        },
    ],
    then: [
        { count: "message", is: "{burst * bursts}" },
        { count: "message", on: "member1.device1", is: "{burst * bursts}" },
    ],
});

/** Type into one page with two members at once. */
export const typePage = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "typePage",
    description: t`Type into one page with two members at once.`,

    from: joined,
    parameters: { members: 2, devices: 2, typists: 2, keys: 10 },
    when: [
        { call: "workspace.create", as: "owner", input: { name: "Docs" }, bind: "workspace" },
        {
            call: "workspace.grant",
            as: "owner",
            input: { id: "$workspace", relation: "member", subject: "@member{n}" },
            times: "{members}",
        },
        {
            call: "page.create",
            as: "owner",
            input: { parent: { id: "$workspace" }, title: "Meeting notes" },
            bind: "page",
        },
        {
            type: "page",
            on: "$page",
            field: "body",
            text: "a",
            members: "{typists}",
            operation: "page.type",
            times: "{keys}",
        },
    ],
    then: [
        { count: "page", is: 1 },
        { count: "page", on: "member1.device1", is: 1 },
    ],
});

/** The members, their devices and the drags. */
const SHAPE_PARAMETERS = { members: 2, devices: 2, moves: 60, drags: 3 };

/** Share a design file with a shape. */
const SHAPE_SHARED = [
    { call: "file.create", as: "owner", input: { name: "Design" }, bind: "file" },
    {
        call: "file.grant",
        as: "owner",
        input: { id: "$file", relation: "member", subject: "@member{n}" },
        times: "{members}",
    },
    { call: "shape.create", as: "owner", input: { parent: { id: "$file" } }, bind: "shape" },
] as const;

/** Drag the shape for a second at 60 moves. */
const DRAG_SHAPE = {
    broadcast: "shape",
    as: "member0",
    on: "$shape",
    event: { x: "{n}", y: "{n}" },
    repeat: "{moves}",
    rate: "{moves}",
    times: "{drags}",
    then: [{ spans: { name: "destack.replica.apply", host: "member*.device*" }, count: 0 }],
} as const;

/** The shape's end checks. */
const SHAPE_CHECKS = [
    { count: "shape", is: 1 },
    { count: "shape", on: "member1.device1", is: 1 },
] as const;

/** Drag a shape for a second at 60 Hz. */
export const dragShape = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "dragShape",
    description: t`Drag a shape for a second at 60 Hz.`,

    from: joined,
    parameters: SHAPE_PARAMETERS,
    when: [...SHAPE_SHARED, { operation: "shape.drag", ...DRAG_SHAPE }],
    then: SHAPE_CHECKS,
});

/** Drop a dragged shape. */
export const dropShape = defineScenario({
    of: Feed,
    interaction: machineInteraction,
    name: "dropShape",
    description: t`Drop a dragged shape.`,

    from: dragShape,
    parameters: SHAPE_PARAMETERS,
    when: [
        {
            call: "shape.update",
            as: "member0",
            input: { id: "$shape", x: "{n}", y: "{n}" },
            operation: "shape.drop",
            times: "{drags}",
            then: [
                {
                    spans: { name: "destack.replica.apply", host: "member*.device*" },
                    atMost: "{members * devices}",
                },
            ],
        },
    ],
    then: SHAPE_CHECKS,
});
