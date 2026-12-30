import { join } from "node:path";
import {
    DirectorySnapshot,
    type Provider,
    type ResourceRecord,
    type Snapshotter,
} from "@destack/resource";
import { canonicalize, Digest, TimeZone } from "@destack/schema";
import { GitStorageKind } from "../storage/index.ts";
import { type GitEnvironment, GitStorage, LOCAL_PROVIDER } from "./storage.ts";

/** Store each Git storage resource as a directory of bare repositories below a host directory. */
export function gitProvider<Object>(
    directory: string,
    object: Object,
    environment: GitEnvironment,
): Provider<typeof GitStorageKind, Object> & {
    readonly snapshot: Snapshotter<typeof GitStorageKind>;
} {
    // locate a resource's directory
    const path = (resource: Pick<ResourceRecord, "id">) => join(directory, resource.id);

    return {
        kind: GitStorageKind,
        code: LOCAL_PROVIDER,
        object,
        provision: {
            provision: async (resource) => {
                // create the directory once, referenced below the provider's directory
                await environment.files.mkdir(path(resource), { recursive: true });

                return { reference: resource.id };
            },
            destroy: (resource) =>
                environment.files.remove(path(resource), { recursive: true, force: true }),
        },
        snapshot: {
            mark: async (resource) => {
                // digest the references of each repository, as each push changes one
                const storage = new GitStorage(path(resource), environment);
                const marks: [string, DirectorySnapshot | undefined][] = [];
                for (const name of await storage.list()) {
                    marks.push([name, await storage.mark(name)]);
                }

                return await Digest.of(
                    canonicalize(marks.map(([name, mark]) => [name, mark ?? null])),
                    environment.crypto,
                );
            },
            snapshot: async (resource, _desired, store) => {
                // copy the files of each repository below its name
                const storage = new GitStorage(path(resource), environment);
                const copied: [string, DirectorySnapshot[string]][] = [];
                for (const name of await storage.list()) {
                    const repository = (await storage.snapshot(name, store)) ?? {};
                    for (const [file, digest] of Object.entries(repository)) {
                        copied.push([`${name}/${file}`, digest]);
                    }
                }

                return await DirectorySnapshot.write(store, Object.fromEntries(copied));
            },
            compare: async (resource, digest, store, { copiedAt, rename }) => {
                // count the repositories that come back, whole or with some references
                const storage =
                    resource === undefined
                        ? undefined
                        : new GitStorage(path(resource.record), environment);
                const present = new Set(await storage?.list());
                const wanted = repositoriesOf(await DirectorySnapshot.read(store, digest), rename);
                const date = TimeZone.date("UTC", copiedAt ?? environment.clock.now());
                const counts = { added: 0, changed: 0, deleted: 0 };
                for (const [name, repository] of wanted) {
                    if (storage === undefined || !present.has(name)) {
                        counts.added += 1;
                    } else if (await storage.lacks(name, repository, store, date)) {
                        counts.changed += 1;
                    }
                }

                return counts;
            },
            restore: async (
                resource,
                _desired,
                digest,
                store,
                { base, mode, copiedAt, rename },
            ) => {
                // compare the repositories with those of the base
                const storage = new GitStorage(path(resource), environment);
                const wanted = repositoriesOf(await DirectorySnapshot.read(store, digest), rename);
                const present = repositoriesOf(
                    base === undefined ? {} : await DirectorySnapshot.read(store, base),
                );
                const isEqual = (name: string) =>
                    present.has(name) &&
                    canonicalize(present.get(name) ?? null) ===
                        canonicalize(wanted.get(name) ?? null);

                // delete those that differ, unless they get only what they lack
                if (mode === "replace") {
                    for (const name of await storage.list()) {
                        await (isEqual(name) ? undefined : storage.delete(name));
                    }
                }

                // add what the others lack
                const date = TimeZone.date("UTC", copiedAt ?? environment.clock.now());
                for (const [name, repository] of wanted) {
                    if (!isEqual(name)) {
                        await storage.restore(name, repository, store, date);
                    }
                }
            },
        },
    };
}

/** Group the files of a storage's snapshot by the name of their repository. */
function repositoriesOf(
    snapshot: DirectorySnapshot,
    rename: (name: string) => string = (name) => name,
): Map<string, DirectorySnapshot> {
    const repositories = new Map<string, DirectorySnapshot>();
    for (const [path, digest] of Object.entries(snapshot)) {
        const separator = path.indexOf("/");
        const name = rename(path.slice(0, separator));
        const repository = repositories.get(name) ?? {};
        repository[path.slice(separator + 1)] = digest;
        repositories.set(name, repository);
    }

    return repositories;
}
