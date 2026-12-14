import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { Feed } from "./feed.ts";
import { feedInteraction } from "../scenario/interaction.ts";

/** Snapshot thousands of rows of every query set into memory, and into a replica database. */
export const snapshotThousandsOfRows = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "snapshotThousandsOfRows",
    description: t`Snapshot thousands of rows of every query set into memory, and into a replica database.`,

    parameters: { rows: 4000 },
    when: [
        { seed: "{rows}" },
        {
            snapshot: "snapshot",
            operation: "feed.snapshot",
            times: 1,
            warmup: 1,
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 22 },
            ],
        },
        {
            replicate: "snapshot",
            operation: "replica.snapshot",
            times: 1,
            warmup: 1,
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 74 },
            ],
        },
    ],
    then: [{ count: "snapshot", is: 3798 }],
});

/** Write rows a hundred followers of one audience follow. */
export const writeToHundredSubscribers = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "writeToHundredSubscribers",
    description: t`Write rows a hundred followers of one audience follow, each until all have it.`,

    parameters: { rows: 500, followers: 100, warmup: 20, writes: 40 },
    when: [
        { seed: "{rows}" },
        { follow: "filters-windows", followers: "{followers}" },
        {
            write: {},
            operation: "row.write",
            times: "{writes}",
            warmup: "{warmup}",
            then: [
                {
                    metric: { name: "db.client.operation.duration", host: "database" },
                    atMost: 6.25,
                },
            ],
        },
    ],
    then: [{ count: "stale", is: 0 }],
});

/** Rank one task a thousand direct subscribers follow. */
export const writeToThousandRowSubscribers = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "rankForThousandSubscribers",
    description: t`Rank one task anew while a thousand direct subscribers follow it.`,

    parameters: { rows: 200, subscribers: 1000, warmup: 20, writes: 40 },
    when: [
        { seed: "{rows}" },
        { subscribe: "filters-windows", subscribers: "{subscribers}" },
        {
            rank: "s1",
            operation: "task.rank",
            times: "{writes}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 5.1 },
            ],
        },
    ],
});

/** Write rows three hundred followers of fifty distinct audiences follow. */
export const writeAcrossDistinctAccess = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "writeAcrossDistinctAccess",
    description: t`Write rows three hundred followers of fifty distinct audiences follow.`,

    parameters: { rows: 500, followers: 300, audiences: 50, warmup: 20, writes: 40 },
    when: [
        { seed: "{rows}" },
        { follow: "filters-windows", followers: "{followers}", audiences: "{audiences}" },
        {
            write: {},
            operation: "row.write",
            times: "{writes}",
            warmup: "{warmup}",
            then: [
                {
                    metric: { name: "db.client.operation.duration", host: "database" },
                    atMost: 6.25,
                },
            ],
        },
    ],
    then: [{ count: "stale", is: 0 }],
});

/** Rename a project back and forth, flipping its tasks in and out of a lookup. */
export const flipRowsThroughLookup = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "flipRowsThroughLookup",
    description: t`Rename a project back and forth, flipping its fifteen hundred tasks in and out of a lookup.`,

    parameters: { tasks: 1500, warmup: 20, flips: 6 },
    when: [
        { file: "{tasks}", project: "p0" },
        { follow: "lookups", followers: 1 },
        {
            rename: "p0",
            operation: "project.rename",
            times: "{flips}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 6.5 },
            ],
        },
    ],
    then: [{ count: "stale", is: 0 }],
});

/** Write rows one follower of every query set follows at scale. */
export const followEveryQuerySet = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "followEveryQuerySet",
    description: t`Write rows one follower of every query set follows over three thousand rows.`,

    parameters: { rows: 3000, warmup: 20, writes: 48 },
    when: [
        { seed: "{rows}" },
        { follow: "everything", followers: 1 },
        {
            write: {},
            operation: "row.write",
            times: "{writes}",
            warmup: "{warmup}",
            then: [
                {
                    metric: { name: "db.client.operation.duration", host: "database" },
                    atMost: 8.55,
                },
            ],
        },
    ],
    then: [{ count: "stale", is: 0 }],
});

/** Comment on tasks a window of the ten most commented among ten thousand follows. */
export const reorderTasksByRollup = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "reorderTasksByRollup",
    description: t`Comment on tasks a window of the ten most commented among ten thousand follows.`,

    parameters: { tasks: 10_000, warmup: 20, comments: 60, among: 40 },
    when: [
        { file: "{tasks}" },
        { follow: "discussed", followers: 1 },
        {
            comment: { among: "{among}" },
            operation: "comment.create",
            times: "{comments}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 6 },
            ],
        },
    ],
    then: [{ count: "followed", is: 10 }],
});

/** Resume a replicated follower after commits land while it is stopped. */
export const resumeAfterWrites = defineScenario({
    of: Feed,
    interaction: feedInteraction,
    name: "resumeAfterWrites",
    description: t`Resume a replicated follower after commits land while it is stopped.`,

    parameters: { rows: 500, writes: 10, warmup: 2, resumes: 5 },
    when: [
        { seed: "{rows}" },
        {
            replicate: "filters-windows",
            writes: "{writes}",
            operation: "replica.resume",
            times: "{resumes}",
            warmup: "{warmup}",
            then: [
                { metric: { name: "db.client.operation.duration", host: "database" }, atMost: 70 },
            ],
        },
    ],
});
