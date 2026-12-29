import { join } from "node:path";
import type { Provider, ResourceRecord, Snapshotter } from "@destack/resource";
import { GitStorageKind } from "../storage/index.ts";
import { StorageSnapshot } from "./snapshot.ts";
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
            snapshot: async (resource, _desired, store) => {
                // copy each repository, passing one deleted since it was listed
                const storage = new GitStorage(path(resource), environment);
                const repositories: StorageSnapshot = {};
                for (const name of await storage.list()) {
                    try {
                        repositories[name] = await storage.snapshot(name, store);
                    } catch (error) {
                        const remaining = await storage.list();
                        if (remaining.includes(name)) {
                            throw error;
                        }
                    }
                }

                return await StorageSnapshot.write(store, repositories);
            },
            restore: async (resource, _desired, digest, store) => {
                // restore each repository
                const storage = new GitStorage(path(resource), environment);
                const repositories = await StorageSnapshot.read(store, digest);
                for (const [name, repository] of Object.entries(repositories)) {
                    await storage.restore(name, repository, store);
                }

                // delete those the snapshot lacks
                for (const name of await storage.list()) {
                    if (repositories[name] === undefined) {
                        await storage.delete(name);
                    }
                }
            },
        },
    };
}
