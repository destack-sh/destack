import { dirname, join } from "node:path";
import type { Bucket } from "@destack/bucket";
import { BucketError } from "@destack/bucket/error";
import { FileSystemError, Pipe } from "@destack/environment";
import { schema, Uuid } from "@destack/schema";
import { GitReference } from "../storage/index.ts";
import { GitError } from "../error/index.ts";
import { Git } from "./git.ts";
import type { GitEnvironment } from "./storage.ts";

/** File inside a local bare repository recording the bucket manifest ETag it matches. */
const MANIFEST_ETAG_FILE = ".manifest-etag";

/** Prefix of temporary staging directories created during hydration. */
const STAGING_PREFIX = ".create-";

/** Prefix of directories moved aside before removal. */
const DELETION_PREFIX = ".delete-";

/** Manifest stored at `<prefix>/<repo>/manifest.json` recording authoritative refs and objects. */
export const GitManifest = schema.object({
    /** Contents of HEAD. */
    head: schema.string(),
    /** Authoritative refs from `git for-each-ref`, mapping full ref name to object id. */
    references: schema.record(schema.string(), schema.string()),
    /** Pack and index files stored under `objects/pack/`. */
    packs: schema.array(schema.string()),
    /** Loose object paths stored under `objects/`. */
    loose: schema.array(schema.string()),
});

/** Manifest stored at `<prefix>/<repo>/manifest.json` recording authoritative refs and objects. */
export type GitManifest = schema.Infer<typeof GitManifest>;

/** Syncs bare Git repositories between local disk and a regional bucket by manifest ETag. */
export class GitBucketStorage {
    /** Directory holding local bare repositories. */
    readonly #directory: string;
    /** Host environment providing files and processes. */
    readonly #environment: GitEnvironment;
    /** Regional bucket persisting manifests, packs and loose objects. */
    readonly #bucket: Bucket;
    /** Key prefix inside the regional bucket for this storage. */
    readonly #prefix: string;
    /** Repository config appended when initializing a hydrated bare repository. */
    readonly #configuration: string;

    /** Create a bucket sync helper for one local repository directory. */
    constructor(options: {
        readonly directory: string;
        readonly environment: GitEnvironment;
        readonly bucket: Bucket;
        readonly prefix: string;
        readonly configuration: string;
    }) {
        // store the repository root, environment, bucket, prefix and config
        this.#directory = options.directory;
        this.#environment = options.environment;
        this.#bucket = options.bucket;
        this.#prefix = options.prefix;
        this.#configuration = options.configuration;
    }

    /** List every repository present in the regional bucket by manifest ETag. */
    async list(): Promise<ReadonlyMap<string, string>> {
        // paginate through manifest objects under this storage prefix
        const prefix = `${this.#prefix}/`;
        const suffix = "/manifest.json";
        const found = new Map<string, string>();
        let cursor: string | undefined;
        for (;;) {
            const page = await this.#bucket.list({
                prefix,
                ...(cursor === undefined ? {} : { cursor }),
            });
            for (const file of page.files) {
                if (!file.key.startsWith(prefix) || !file.key.endsWith(suffix)) {
                    continue;
                }
                const id = file.key.slice(prefix.length, -suffix.length);
                if (id !== "" && !id.includes("/")) {
                    found.set(id, file.etag);
                }
            }
            if (!page.truncated || page.cursor === undefined) {
                break;
            }
            cursor = page.cursor;
        }

        return found;
    }

    /** Read a repository's manifest and ETag from the regional bucket without hydrating. */
    async readManifest(
        id: string,
    ): Promise<{ readonly etag: string; readonly manifest: GitManifest } | undefined> {
        const object = await this.#bucket.get(`${this.#prefix}/${id}/manifest.json`);
        if (object === null) {
            return undefined;
        }

        return {
            etag: object.etag,
            manifest: GitManifest.parse(JSON.parse(await object.text())),
        };
    }

    /** Ensure the local bare repository matches the current bucket manifest, returning its ETag. */
    async syncFromBucket(
        id: string,
        repository: string,
    ): Promise<{ readonly etag: string | null; readonly manifest: GitManifest | undefined }> {
        // read the authoritative manifest from the bucket and compare against local ETag
        const { files } = this.#environment;
        const base = `${this.#prefix}/${id}`;
        const manifestObject = await this.#bucket.get(`${base}/manifest.json`);
        const localExists = await files.exists(repository);
        const localEtag = localExists ? await this.#readLocalEtag(repository) : undefined;

        // if the bucket has no manifest, remove any previously synced local repo that was deleted
        if (manifestObject === null) {
            if (localExists && localEtag !== undefined) {
                await this.#removeDirectory(repository);
            }

            return { etag: null, manifest: undefined };
        }

        // fast path: local bare repo already matches the bucket manifest ETag
        const manifest = GitManifest.parse(JSON.parse(await manifestObject.text()));
        if (localExists && localEtag === manifestObject.etag) {
            return { etag: manifestObject.etag, manifest };
        }

        // hydrate into a staging directory, retrying once if a concurrent repack replaced the manifest
        try {
            await this.#hydrate(id, repository, manifest, manifestObject.etag);

            return { etag: manifestObject.etag, manifest };
        } catch (error) {
            if (!GitError.is(error, "REMOTE_BROKEN")) {
                throw error;
            }
            const refreshed = await this.#bucket.get(`${base}/manifest.json`);
            if (refreshed === null || refreshed.etag === manifestObject.etag) {
                throw error;
            }
            const nextManifest = GitManifest.parse(JSON.parse(await refreshed.text()));
            await this.#hydrate(id, repository, nextManifest, refreshed.etag);

            return { etag: refreshed.etag, manifest: nextManifest };
        }
    }

    /** Upload new packs/loose objects and publish the manifest guarded by `synced.etag`. */
    async syncToBucket(
        id: string,
        repository: string,
        synced: { readonly etag: string | null; readonly manifest: GitManifest | undefined },
    ): Promise<string> {
        // capture HEAD and every live reference before scanning objects
        const { files } = this.#environment;
        const base = `${this.#prefix}/${id}`;
        const manifestKey = `${base}/manifest.json`;
        const head = await files.readTextFile(join(repository, "HEAD"));
        const references = await this.readReferences(repository);

        // upload only packs and loose objects missing from the remembered manifest, streaming from disk
        const knownPacks = new Set(synced.manifest?.packs ?? []);
        const knownLoose = new Set(synced.manifest?.loose ?? []);
        const allObjects = await this.#walkFiles(join(repository, "objects"));
        const packs: string[] = [];
        const loose: string[] = [];
        for (const relative of allObjects) {
            if (relative.startsWith("pack/")) {
                const packName = relative.slice("pack/".length);
                if (
                    !packName.startsWith("pack-") ||
                    (!packName.endsWith(".pack") && !packName.endsWith(".idx"))
                ) {
                    continue;
                }
                packs.push(packName);
                if (!knownPacks.has(packName)) {
                    await this.#uploadFile(
                        join(repository, "objects", relative),
                        `${base}/objects/${relative}`,
                    );
                }
            } else if (/^[0-9a-f]{2}\/[0-9a-f]{38,}$/u.test(relative)) {
                loose.push(relative);
                if (!knownLoose.has(relative)) {
                    await this.#uploadFile(
                        join(repository, "objects", relative),
                        `${base}/objects/${relative}`,
                    );
                }
            }
        }

        // publish the manifest guarded by the remembered ETag so concurrent or stale writers fail
        const manifest: GitManifest = {
            head,
            references,
            packs: packs.toSorted(),
            loose: loose.toSorted(),
        };
        let writtenEtag: string;
        try {
            const written = await this.#bucket.put(manifestKey, JSON.stringify(manifest), {
                httpMetadata: { contentType: "application/json" },
                onlyIf:
                    synced.etag === null ? { etagDoesNotMatch: "*" } : { etagMatches: synced.etag },
            });
            writtenEtag = written.etag;
        } catch (error) {
            if (BucketError.is(error, "PRECONDITION_BLOCKED")) {
                throw GitError.of(
                    "REMOTE_BROKEN",
                    `git repository '${id}' changed concurrently in the regional bucket`,
                );
            }
            throw error;
        }

        // record the new manifest ETag locally and remove superseded packs from the bucket
        await this.#writeLocalEtag(repository, writtenEtag);
        const currentPacks = new Set(packs);
        const superseded = [...knownPacks]
            .filter((packName) => !currentPacks.has(packName))
            .map((packName) => `${base}/objects/pack/${packName}`);
        if (superseded.length > 0) {
            await this.#bucket.delete(superseded);
        }

        return writtenEtag;
    }

    /** Delete the repository manifest first, then its objects in the regional bucket. */
    async deleteFromBucket(id: string): Promise<void> {
        // delete manifest first so a crash cannot resurrect the repo on next open
        const base = `${this.#prefix}/${id}`;
        await this.#bucket.delete(`${base}/manifest.json`);

        // delete remaining objects under this repository prefix; bucket versioning retains them 30 days
        const prefix = `${base}/`;
        let cursor: string | undefined;
        for (;;) {
            const page = await this.#bucket.list({
                prefix,
                ...(cursor === undefined ? {} : { cursor }),
            });
            if (page.files.length > 0) {
                await this.#bucket.delete(page.files.map((entry) => entry.key));
            }
            if (!page.truncated) {
                break;
            }
            cursor = page.cursor;
        }
    }

    /** Read every live reference of a bare repository into a name-to-oid map. */
    async readReferences(repository: string): Promise<Record<string, string>> {
        // list every reference with its object id
        const listed = await Git.run(
            repository,
            ["for-each-ref", "--format=%(refname) %(objectname)"],
            this.#environment,
        );
        const references: Record<string, string> = {};
        for (const line of listed.split("\n")) {
            if (line === "") {
                continue;
            }
            const [referenceName, oid] = line.split(" ");
            if (referenceName !== undefined && oid !== undefined) {
                references[referenceName] = oid;
            }
        }

        return references;
    }

    /** Restore local references to a pre-push snapshot after a failed bucket upload. */
    async restoreReferences(
        repository: string,
        before: Readonly<Record<string, string>>,
    ): Promise<void> {
        // compute exact update-ref commands to revert created, updated, and deleted refs
        const after = await this.readReferences(repository);
        const commands: string[] = [];
        for (const [referenceName, oid] of Object.entries(before)) {
            if (after[referenceName] !== oid) {
                commands.push(`update ${referenceName} ${oid}`);
            }
        }
        for (const referenceName of Object.keys(after)) {
            if (!(referenceName in before)) {
                commands.push(`delete ${referenceName}`);
            }
        }
        if (commands.length === 0) {
            return;
        }
        await Git.run(repository, ["update-ref", "--stdin"], this.#environment, {
            input: `${commands.join("\n")}\n`,
        });
    }

    /** Hydrate a bare repository from a bucket manifest, updating in place when already present. */
    async #hydrate(
        id: string,
        repository: string,
        manifest: GitManifest,
        etag: string,
    ): Promise<void> {
        // order loose objects first, then packfiles, then pack indexes last
        const { files, random } = this.#environment;
        const base = `${this.#prefix}/${id}`;
        const packData = manifest.packs.filter((name) => !name.endsWith(".idx"));
        const packIndexes = manifest.packs.filter((name) => name.endsWith(".idx"));
        const requiredObjects = [
            ...manifest.loose.map((loosePath) => `objects/${loosePath}`),
            ...packData.map((packName) => `objects/pack/${packName}`),
            ...packIndexes.map((packName) => `objects/pack/${packName}`),
        ];
        if (await files.exists(repository)) {
            // remove stale temporary files left in objects/pack by an interrupted hydrate
            const packDirectory = join(repository, "objects/pack");
            if (await files.exists(packDirectory)) {
                const entries = await files.readDirectory(packDirectory);
                for (const entry of entries) {
                    if (entry.name.startsWith(STAGING_PREFIX)) {
                        await files.remove(join(packDirectory, entry.name), { force: true });
                    }
                }
            }
            for (const relative of requiredObjects) {
                const destination = join(repository, relative);
                if (await files.exists(destination)) {
                    continue;
                }
                const temporary = join(dirname(destination), `${STAGING_PREFIX}${Uuid.v4(random)}`);
                try {
                    await this.#downloadFile(`${base}/${relative}`, temporary, id);
                    await files.rename(temporary, destination);
                } catch (error) {
                    await files.remove(temporary, { force: true });
                    throw error;
                }
            }
            await this.restoreReferences(repository, manifest.references);
            const headPath = join(repository, "HEAD");
            const headTemporary = join(repository, `${STAGING_PREFIX}${Uuid.v4(random)}`);
            try {
                await files.writeTextFile(headTemporary, manifest.head);
                await files.sync(headTemporary, "device");
                await files.rename(headTemporary, headPath);
            } catch (error) {
                await files.remove(headTemporary, { force: true });
                throw error;
            }
            await this.#writeLocalEtag(repository, etag);

            return;
        }

        // initialize an absent bare repo in staging and rename it into place once complete
        const staging = join(this.#directory, `${STAGING_PREFIX}${Uuid.v4(random)}`);
        try {
            await files.mkdir(staging, { recursive: true });
            await Git.run(
                this.#directory,
                ["init", "--bare", "--quiet", `--initial-branch=${GitReference.initial}`, staging],
                this.#environment,
            );
            const configuration = join(staging, "config");
            const initial = await files.readTextFile(configuration);
            await files.writeTextFile(configuration, `${initial}${this.#configuration}`);
            for (const relative of requiredObjects) {
                await this.#downloadFile(`${base}/${relative}`, join(staging, relative), id);
            }

            // write HEAD and packed-refs so refs match the manifest exactly
            const headPath = join(staging, "HEAD");
            await files.writeTextFile(headPath, manifest.head);
            await files.sync(headPath, "device");
            const packedLines = Object.entries(manifest.references)
                .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
                .map(([refName, oid]) => `${oid} ${refName}`);
            if (packedLines.length > 0) {
                const packedPath = join(staging, "packed-refs");
                await files.writeTextFile(packedPath, `${packedLines.join("\n")}\n`);
                await files.sync(packedPath, "device");
            }

            // record the manifest ETag and rename staging into place
            await this.#writeLocalEtag(staging, etag);
            await files.sync(staging, "device");
            await files.rename(staging, repository);
            await files.sync(this.#directory, "device");
        } catch (error) {
            await files.remove(staging, { recursive: true, force: true });
            throw error;
        }
    }

    /** Stream one local file into the regional bucket without buffering it in memory. */
    async #uploadFile(sourcePath: string, key: string): Promise<void> {
        // open the file and stream it directly to the bucket
        const { files } = this.#environment;
        const stat = await files.stat(sourcePath);
        await using handle = await files.open(sourcePath, { read: true });
        await this.#bucket.put(key, handle.readable(), { contentLength: stat.size });
    }

    /** Stream one object from the regional bucket directly onto disk. */
    async #downloadFile(key: string, targetPath: string, id: string): Promise<void> {
        // read the object and stream it to disk
        const { files } = this.#environment;
        const object = await this.#bucket.get(key);
        if (object === null) {
            throw GitError.of(
                "REMOTE_BROKEN",
                `git repository '${id}' is broken: missing object '${key}' in bucket`,
            );
        }
        await files.mkdir(dirname(targetPath), { recursive: true });
        await using target = await files.open(targetPath, {
            write: true,
            create: true,
            truncate: true,
        });
        await Pipe.to(object.body, target.writable());
        await files.sync(targetPath, "device");
    }

    /** Read the local manifest ETag recorded inside a bare repository, absent if never synced. */
    async #readLocalEtag(repository: string): Promise<string | undefined> {
        try {
            return (
                await this.#environment.files.readTextFile(join(repository, MANIFEST_ETAG_FILE))
            ).trim();
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return undefined;
            }
            throw error;
        }
    }

    /** Clear the local manifest ETag before a push mutates refs so a crash forces re-hydration. */
    async clearLocalEtag(repository: string): Promise<void> {
        await this.#environment.files.remove(join(repository, MANIFEST_ETAG_FILE), {
            force: true,
        });
    }

    /** Atomically record the manifest ETag inside a bare repository. */
    async #writeLocalEtag(repository: string, etag: string): Promise<void> {
        // write, fsync and rename the local ETag marker
        const { files, random } = this.#environment;
        const target = join(repository, MANIFEST_ETAG_FILE);
        const temporary = `${target}.${Uuid.v4(random)}`;
        await files.writeTextFile(temporary, etag);
        await files.sync(temporary, "device");
        await files.rename(temporary, target);
    }

    /** Move a local bare repository away and delete it. */
    async #removeDirectory(repository: string): Promise<void> {
        // rename aside before removing recursively
        const { files, random } = this.#environment;
        const trash = join(this.#directory, `${DELETION_PREFIX}${Uuid.v4(random)}`);
        try {
            await files.rename(repository, trash);
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return;
            }
            throw error;
        }
        await files.remove(trash, { recursive: true, force: true });
    }

    /** List relative file paths below a directory, empty when the directory is absent. */
    async #walkFiles(root: string, prefix = ""): Promise<string[]> {
        // walk the directory recursively and collect relative paths
        const { files } = this.#environment;
        if (!(await files.exists(root))) {
            return [];
        }
        const entries = await files.readDirectory(root);
        const listed: string[] = [];
        for (const entry of entries) {
            const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
            if (entry.kind === "directory") {
                listed.push(...(await this.#walkFiles(join(root, entry.name), relative)));
            } else if (entry.kind === "file") {
                listed.push(relative);
            }
        }

        return listed;
    }
}
