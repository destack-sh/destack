import { dirname, join, relative, sep } from "node:path";
import { type Environment, FileSystemError } from "@destack/environment";
import { Digest, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";

/** The mode git stores a symbolic link with, whose blob stores the link's target path. */
const LINK_MODE = "120000";

/** The hash functions of git's object formats. */
const ObjectFormat = schema.enum(["sha1", "sha256"]);

/** The start of a path up to the installed package it is in, below its last node_modules. */
const INSTALLATION = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/u;

/** The WebCrypto algorithm of each git object format. */
const OBJECT_ALGORITHMS = { sha1: "SHA-1", sha256: "SHA-256" } as const;

/** The most bytes a checkout's listing may print, 64 MiB: a million paths of 64 bytes. */
const LISTING_BYTES = 64 * 1024 * 1024;

/** The package paths no build reads or hashes: test modules, the tests directory and recipes. */
export const UNREAD_FILES: readonly RegExp[] = [
    /(?:^|\/)[^/]*\.test\.[^/]+$/u,
    /^tests\//u,
    /(?:^|\/)justfile$/u,
];

/** A file's size and modification time, absent when the path is missing. */
export interface FileStamp {
    /** The file's byte length. */
    readonly size: number;
    /** When the file last changed, in UTC epoch milliseconds. */
    readonly modifiedAt: number;
}

/** A directory's identified sources and the filesystem stamps taken when it was listed. */
export interface CheckoutSnapshot {
    /** The source digest. */
    readonly digest: Digest;
    /** Whether a tracked file already differed from its checkout blob when snapshotted. */
    readonly isStale: boolean;
    /** Each read file's stamp by absolute path, absent for deleted files. */
    readonly files: ReadonlyMap<string, FileStamp | undefined>;
    /** Each parent directory's modification time by absolute path. */
    readonly directories: ReadonlyMap<string, number | undefined>;
}

/**
 * The files of a git checkout: its tracked files and the untracked files git does not ignore.
 *
 * An installed package, such as the engine's in a toolchain, is its own checkout of all its files.
 */
export class Checkout {
    /** The checkout's top-level directory. */
    readonly root: string;
    /** The git blob id of each listed file by path, absent when git stores no current one. */
    readonly files: ReadonlyMap<string, string | undefined>;
    /** The hash function of the checkout's object format. */
    readonly #format: schema.Infer<typeof ObjectFormat>;
    /** The files and process the checkout reads through. */
    readonly #environment: Environment<"files" | "process">;

    /** Store a checkout's root, its listed files and its object format. */
    private constructor(
        root: string,
        files: ReadonlyMap<string, string | undefined>,
        format: schema.Infer<typeof ObjectFormat>,
        environment: Environment<"files" | "process">,
    ) {
        // store the root, the listing, the format and the environment
        this.root = root;
        this.files = files;
        this.#format = format;
        this.#environment = environment;
    }

    /** Report whether a package-relative path is excluded from build caching and compilation. */
    static isUnread(path: string): boolean {
        return !path.startsWith("../") && UNREAD_FILES.some((pattern) => pattern.test(path));
    }

    /** List the files of the git checkout enclosing a directory: all of them, or those below it. */
    static async list(
        directory: string,
        environment: Environment<"files" | "process">,
        scope: "checkout" | "directory" = "checkout",
    ): Promise<Checkout> {
        // list an installed package's own files, as git ignores them
        const installation = INSTALLATION.exec(directory.replaceAll(sep, "/"))?.[0];
        if (installation !== undefined) {
            const entries = await environment.files.readDirectory(installation, {
                recursive: true,
            });
            const paths = entries
                .filter(({ kind, name }) => kind === "file" && !name.includes("node_modules/"))
                .map(({ name }) => [name, undefined] as const);

            return new Checkout(installation, new Map(paths), "sha1", environment);
        }

        // find the checkout's top-level directory and object format
        const revision = ["rev-parse", "--show-toplevel", "--show-object-format"];
        const listed = await Checkout.#git(revision, directory, environment);
        const [root, format] = listed.split("\n");
        if (root === undefined || root === "") {
            throw BuildError.of("CHECKOUT_BROKEN", `'${directory}' is not a git checkout`);
        }

        // list the stored blobs
        const pathspec = scope === "directory" ? ["--", relativePath(root, directory) || "."] : [];
        const [stored, changed] = await Promise.all([
            Checkout.#git(["ls-files", "--stage", "-z", ...pathspec], root, environment),
            Checkout.#git(
                ["ls-files", "--others", "--modified", "--exclude-standard", "-z", ...pathspec],
                root,
                environment,
            ),
        ]);
        const files = new Map<string, string | undefined>();
        for (const entry of Checkout.#entries(stored)) {
            // take a regular file's blob, reading a link through to its target
            const [mode, blob] = entry.slice(0, entry.indexOf("\t")).split(" ");
            files.set(entry.slice(entry.indexOf("\t") + 1), mode === LINK_MODE ? undefined : blob);
        }
        for (const path of Checkout.#entries(changed)) {
            files.set(path, undefined);
        }

        return new Checkout(root, files, ObjectFormat.parse(format), environment);
    }

    /** Digest the files below a directory by path and git blob id, leaving out some paths. */
    async identify(directory: string, unread: readonly RegExp[] = []): Promise<Digest> {
        // select the read files below the directory
        const { prefix, selected } = this.#select(directory, unread);

        // key each file a build can read by its stored blob, else by the blob of its bytes, in path order
        const blobs = await Promise.all(
            selected.map(async ([path, blob]) => [
                path,
                blob ?? (await this.#hash(join(this.root, prefix, path))),
            ]),
        );

        return await Digest.json(blobs, this.#environment.crypto);
    }

    /** Digest a directory's read files and record their filesystem stamps. */
    async snapshot(directory: string, unread: readonly RegExp[] = []): Promise<CheckoutSnapshot> {
        // select the read files and their enclosing directories below the canonical package root
        const { prefix, selected } = this.#select(directory, unread);
        const root = join(this.root, prefix);
        const directories = new Set<string>([root]);
        const absolutePaths = selected.map(([path]) => {
            const full = join(root, path);
            for (
                let current = dirname(full);
                current.startsWith(root);
                current = dirname(current)
            ) {
                directories.add(current);
                if (current === root || dirname(current) === current) {
                    break;
                }
            }

            return full;
        });

        // hash live files against checkout blobs and stat read files and directories in parallel
        let isStale = false;
        const [blobs, fileStamps, directoryStamps] = await Promise.all([
            Promise.all(
                selected.map(async ([path, blob]) => {
                    const live = await this.#hash(join(root, path));
                    if (blob !== undefined && live !== blob) {
                        isStale = true;
                    }

                    return [path, blob ?? live] as const;
                }),
            ),
            Promise.all(
                absolutePaths.map(async (path) => [path, await this.#stamp(path)] as const),
            ),
            Promise.all(
                [...directories].map(
                    async (path) => [path, (await this.#stamp(path))?.modifiedAt] as const,
                ),
            ),
        ]);

        return {
            digest: await Digest.json(blobs, this.#environment.crypto),
            isStale,
            files: new Map(fileStamps),
            directories: new Map(directoryStamps),
        };
    }

    /** Report whether every stamped file and directory still has the same size and mtime. */
    async isUnchanged(snapshot: CheckoutSnapshot): Promise<boolean> {
        // reject a snapshot whose tracked files already diverged from the checkout listing
        if (snapshot.isStale) {
            return false;
        }

        // check directories and files in parallel
        const [directories, files] = await Promise.all([
            Promise.all(
                [...snapshot.directories].map(
                    async ([path, modifiedAt]) =>
                        (await this.#stamp(path))?.modifiedAt === modifiedAt,
                ),
            ),
            Promise.all(
                [...snapshot.files].map(async ([path, expected]) => {
                    const current = await this.#stamp(path);
                    if (expected === undefined || current === undefined) {
                        return expected === current;
                    }

                    return (
                        current.size === expected.size && current.modifiedAt === expected.modifiedAt
                    );
                }),
            ),
        ]);

        return directories.every(Boolean) && files.every(Boolean);
    }

    /** Select the sorted read files below a directory, refusing one without a listed manifest. */
    #select(
        directory: string,
        unread: readonly RegExp[],
    ): {
        readonly prefix: string;
        readonly selected: readonly (readonly [string, string | undefined])[];
    } {
        // take the files below the directory
        const below = relativePath(this.root, directory);
        const prefix = below === "" ? "" : `${below}/`;
        const files = [...this.files]
            .filter(([path]) => path.startsWith(prefix))
            .map(([path, blob]) => [path.slice(prefix.length), blob] as const);

        // refuse a package outside the checkout or ignored by it, whose listing lacks its manifest
        if (!files.some(([path]) => path === "package.json")) {
            throw BuildError.of("CHECKOUT_BROKEN", `git lists no package.json in '${directory}'`);
        }

        // filter out unread paths and sort deterministically
        const selected = files
            .filter(([path]) => !unread.some((pattern) => pattern.test(path)))
            .toSorted(([left], [right]) => (left < right ? -1 : 1));

        return { prefix, selected };
    }

    /** Read a path's size and modification time, absent when missing. */
    async #stamp(path: string): Promise<FileStamp | undefined> {
        const status = await this.#environment.files.stat(path).catch(FileSystemError.absent);

        return status === undefined
            ? undefined
            : { size: status.size, modifiedAt: status.modifiedAt };
    }

    /** Hash a file's bytes through its links as git hashes a blob, null for a deleted file. */
    async #hash(path: string): Promise<string | null> {
        // read the bytes, keying a deleted file as null and refusing a linked directory
        const { files } = this.#environment;
        const bytes = await files.readFile(path).catch(async (error: unknown) => {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return null;
            } else if ((await files.stat(path).catch(() => undefined))?.kind === "directory") {
                throw BuildError.of("CHECKOUT_BROKEN", `git lists the linked directory '${path}'`);
            }
            throw error;
        });
        if (bytes === null) {
            return null;
        }

        // put git's blob header before the bytes
        const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
        const object = new Uint8Array(header.byteLength + bytes.byteLength);
        object.set(header);
        object.set(bytes, header.byteLength);

        // hash the object as git hashes a blob
        const algorithm = OBJECT_ALGORITHMS[this.#format];
        const hash = await this.#environment.crypto.digest(algorithm, object);

        return new Uint8Array(hash).toHex();
    }

    /** Split git's NUL-separated output into its entries. */
    static #entries(output: string): string[] {
        return output.split("\0").filter((entry) => entry !== "");
    }

    /** Run git in a directory and read its standard output, refusing a failed run. */
    static async #git(
        command: readonly string[],
        directory: string,
        environment: Environment<"process">,
    ): Promise<string> {
        // run git, reading its bounded output and its diagnostics
        const child = environment.process.spawn(["git", ...command], {
            workingDirectory: directory,
            stdout: "pipe",
            stderr: "pipe",
        });
        const [output, diagnostics, code] = await Promise.all([
            Checkout.#bounded(child.stdout, () => child.kill()),
            new Response(child.stderr).text(),
            child.exited,
        ]);

        // refuse a failed run with git's diagnostics, and an output past the bound
        if (code !== 0) {
            const reason = diagnostics.trim();
            throw BuildError.of(
                "CHECKOUT_BROKEN",
                `git '${command[0]}' failed in '${directory}': '${reason}'`,
            );
        } else if (output === undefined) {
            throw BuildError.of(
                "CHECKOUT_BROKEN",
                `git '${command[0]}' printed over 64 MiB in '${directory}'`,
            );
        }

        return output;
    }

    /** Read a stream's text up to the listing bound, stopping its writer and absent past it. */
    static async #bounded(
        stream: ReadableStream<Uint8Array>,
        stop: () => void,
    ): Promise<string | undefined> {
        // decode the chunks until the bound
        const decoder = new TextDecoder();
        let text = "";
        let size = 0;
        for await (const chunk of stream) {
            size += chunk.byteLength;
            if (size > LISTING_BYTES) {
                stop();

                return undefined;
            }
            text += decoder.decode(chunk, { stream: true });
        }

        return text + decoder.decode();
    }
}

/** Write a file's path relative to a directory with forward slashes. */
function relativePath(directory: string, file: string): string {
    return relative(directory, file).split(sep).join("/");
}
