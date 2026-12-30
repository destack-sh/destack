import { type DirectorySnapshot, MemoryContentStore } from "@destack/resource";
import { canonicalize } from "@destack/schema";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/object/test";
import { fileURLToPath } from "node:url";
import { git, temporary, Worktree } from "../test/index.ts";
import { GitReference } from "../storage/index.ts";
import { GitStorage } from "./storage.ts";

/** The host the repositories live on, a world's node over the host's files and git. */
const host = testSimulation().environment("storage");

/** The date of each copy. */
const DATE = "2026-12-29";

/** Open a storage in a directory of its own. */
async function openStorage(): Promise<GitStorage> {
    return new GitStorage(await temporary("destack-storage-"), host);
}

test("copy a repository during pushes", async () => {
    // start with a commit
    const source = await openStorage();
    const target = await openStorage();
    const store = new MemoryContentStore(host.crypto);
    const remote = await source.create("site");
    const directory = fileURLToPath(remote);
    const worktree = await Worktree.open();
    const commits = [await worktree.commit("README.md", "0\n")];
    await worktree.push(remote, "main");

    // push commits to two branches in turn, and collect garbage beside them
    const pushing = new AbortController();
    const push = async () => {
        try {
            for (let index = 1; index <= 3; index += 1) {
                commits.push(await worktree.commit("README.md", `${index}\n`));
                await worktree.push(remote, "main:refs/heads/first");
                await worktree.push(remote, "main:refs/heads/second");
            }
        } finally {
            pushing.abort();
        }
    };
    const collect = async () => {
        try {
            while (!pushing.signal.aborted) {
                await git(directory, "gc", "--quiet");
            }
        } finally {
            pushing.abort();
        }
    };
    const copies = new Map<string, DirectorySnapshot>();
    const copy = async () => {
        try {
            while (!pushing.signal.aborted) {
                const snapshot = (await source.snapshot("site", store)) ?? {};
                copies.set(canonicalize(snapshot), snapshot);
            }
        } finally {
            pushing.abort();
        }
    };
    await Promise.all([push(), collect(), copy()]);

    // restore each distinct copy, whose second branch is one push behind the first or none
    const check = async (snapshot: DirectorySnapshot, index: number) => {
        const name = `copy-${index}`;
        await target.restore(name, snapshot, store, DATE);
        const restored = fileURLToPath((await target.open(name, "read")).url);
        await git(restored, "fsck", "--full", "--strict");
        const { references } = await target.references(name);
        const position = (branch: string) => {
            const found = references.find((each) => each.name === `refs/heads/${branch}`);

            return found === undefined ? 0 : commits.indexOf(found.object);
        };

        return position("first") - position("second");
    };
    const behind = new Set(await Promise.all([...copies.values()].map(check)));
    expect([...behind.difference(new Set([0, 1]))]).toEqual([]);
});

test("add the missing references of a snapshot", async () => {
    // copy a repository with branches, a tag and a checkout
    const storage = await openStorage();
    const store = new MemoryContentStore(host.crypto);
    const remote = await storage.create("site");
    const worktree = await Worktree.open();
    const checkout = GitReference.checkout("machine-1", "checkout-1");
    const branches = ["other", "lost", "docs", "deep/draft", "behind"];
    const base = await worktree.commit("README.md", "one\n");

    const first = await worktree.commit("README.md", "more\n");
    await worktree.push(remote, "main", ...branches.map((each) => `main:refs/heads/${each}`));
    await worktree.push(remote, `main:${checkout}`);
    const tag = await worktree.tag("v1");
    await worktree.push(remote, "v1");
    const { references: before } = await storage.references("site");
    const snapshot = (await storage.snapshot("site", store)) ?? {};

    // commit to a branch, delete two and a tag, and make others anew with another history
    const second = await worktree.commit("README.md", "two\n");
    await worktree.push(remote, "main", "main:refs/heads/later");
    const deleted = [
        "heads/lost",
        "heads/behind",
        "heads/other",
        "heads/docs",
        "heads/deep/draft",
        "tags/v1",
    ];
    await worktree.push(remote, ...deleted.map((each) => `:refs/${each}`));
    await worktree.push(remote, `${base}:refs/heads/behind`);
    const anew = await Worktree.open();
    const third = await anew.commit("README.md", "anew\n");
    await anew.push(
        remote,
        "main:refs/heads/other",
        "main:refs/heads/docs/new",
        "main:refs/heads/deep",
    );
    await git(anew.directory, "push", "--quiet", "--force", remote, `main:${checkout}`);
    await git(fileURLToPath(remote), "gc", "--quiet", "--prune=now");

    // restore the copy twice, which leaves no other directory
    await storage.restore("site", snapshot, store, DATE);
    const { references } = await storage.references("site");
    await storage.restore("site", snapshot, store, DATE);
    await git(fileURLToPath(remote), "fsck", "--full", "--strict");
    expect({
        references: references.map(({ name, object }) => [name, object]),
        again: (await storage.references("site")).references,
        files: await host.files.readDirectory(storage.directory),
    }).toEqual({
        references: [
            ["refs/checkouts/machine-1/checkout-1", third],
            ["refs/heads/behind", first],
            ["refs/heads/deep", third],
            ["refs/heads/deep-2026-12-29/draft", first],
            ["refs/heads/docs-2026-12-29", first],
            ["refs/heads/docs/new", third],
            ["refs/heads/later", second],
            ["refs/heads/lost", first],
            ["refs/heads/main", second],
            ["refs/heads/other", third],
            ["refs/heads/other-2026-12-29", first],
            ["refs/tags/v1", tag],
        ],
        again: references,
        files: [{ name: "site.git", kind: "directory" }],
    });

    // bring the whole repository back
    await storage.delete("site");
    await storage.restore("site", snapshot, store, DATE);
    expect((await storage.references("site")).references).toEqual(before);
});

test("refuse a hook in a snapshot", async () => {
    const storage = await openStorage();
    const store = new MemoryContentStore(host.crypto);
    const digest = await store.write(new Blob(["#!/bin/sh\n"]).stream());
    const restored = storage.restore("site", { HEAD: digest, "hooks/update": digest }, store, DATE);
    expect(await refusal(restored)).toEqual([
        "BAD_REQUEST",
        "SNAPSHOT_INVALID",
        "snapshot of repository 'site' is invalid: has 'hooks/update'",
    ]);
});

test("mark each push", async () => {
    // push a commit, then another one of the same size
    const storage = await openStorage();
    const remote = await storage.create("site");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "0\n");
    await worktree.push(remote, "main");
    const before = await storage.mark("site");
    const same = await storage.mark("site");
    await worktree.commit("README.md", "1\n");
    await worktree.push(remote, "main");
    const after = await storage.mark("site");

    // change with the push alone
    expect(same).toEqual(before);
    expect(after).not.toEqual(before);
    expect(await storage.mark("absent")).toBeUndefined();
});
