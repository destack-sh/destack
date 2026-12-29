import { isAbsolute, join } from "node:path";
import type { FileSystem } from "./file.ts";

/** A file system whose relative paths start at a working directory. */
export class WorkingFileSystem implements FileSystem {
    /** The file system the verbs go to. */
    readonly #source: FileSystem;
    /** The directory relative paths start at. */
    readonly #directory: string;

    /** Read and write a file system from a working directory. */
    constructor(source: FileSystem, directory: string) {
        this.#source = source;
        this.#directory = directory;
    }

    /** Resolve a path against the working directory. */
    #resolve(path: string): string {
        return isAbsolute(path) ? path : join(this.#directory, path);
    }

    /** Read a file's bytes. */
    readonly readFile: FileSystem["readFile"] = (path) =>
        this.#source.readFile(this.#resolve(path));

    /** Read a file's text. */
    readonly readTextFile: FileSystem["readTextFile"] = (path) =>
        this.#source.readTextFile(this.#resolve(path));

    /** Write bytes to a file. */
    readonly writeFile: FileSystem["writeFile"] = (path, data, options) =>
        this.#source.writeFile(this.#resolve(path), data, options);

    /** Write text to a file. */
    readonly writeTextFile: FileSystem["writeTextFile"] = (path, text, options) =>
        this.#source.writeTextFile(this.#resolve(path), text, options);

    /** Report whether a path exists. */
    readonly exists: FileSystem["exists"] = (path) => this.#source.exists(this.#resolve(path));

    /** Read a path's status, following links. */
    readonly stat: FileSystem["stat"] = (path) => this.#source.stat(this.#resolve(path));

    /** Read a path's status without following a link. */
    readonly lstat: FileSystem["lstat"] = (path) => this.#source.lstat(this.#resolve(path));

    /** Read the absolute path a path resolves to, its links followed. */
    readonly realPath: FileSystem["realPath"] = (path) =>
        this.#source.realPath(this.#resolve(path));

    /** Join a directory and the names below it into one path. */
    readonly join: FileSystem["join"] = (directory, ...names) =>
        this.#source.join(directory, ...names);

    /** List a directory's entries. */
    readonly readDirectory: FileSystem["readDirectory"] = (path, options) =>
        this.#source.readDirectory(this.#resolve(path), options);

    /** Create a directory. */
    readonly mkdir: FileSystem["mkdir"] = (path, options) =>
        this.#source.mkdir(this.#resolve(path), options);

    /** Create a new empty directory with a prefix, in the temporary directory by default. */
    readonly makeTemporaryDirectory: FileSystem["makeTemporaryDirectory"] = (prefix, options) =>
        this.#source.makeTemporaryDirectory(
            prefix,
            options?.directory === undefined
                ? options
                : { ...options, directory: this.#resolve(options.directory) },
        );

    /** Remove a path. */
    readonly remove: FileSystem["remove"] = (path, options) =>
        this.#source.remove(this.#resolve(path), options);

    /** Move a path to another. */
    readonly rename: FileSystem["rename"] = (from, to) =>
        this.#source.rename(this.#resolve(from), this.#resolve(to));

    /** Copy a file to another path. */
    readonly copyFile: FileSystem["copyFile"] = (from, to) =>
        this.#source.copyFile(this.#resolve(from), this.#resolve(to));

    /** Copy a path to a new one, with everything inside a directory. */
    readonly copy: FileSystem["copy"] = (from, to) =>
        this.#source.copy(this.#resolve(from), this.#resolve(to));

    /** Create a symbolic link at a path, its target unchanged. */
    readonly symlink: FileSystem["symlink"] = (target, path) =>
        this.#source.symlink(target, this.#resolve(path));

    /** Read a symbolic link's target. */
    readonly readLink: FileSystem["readLink"] = (path) =>
        this.#source.readLink(this.#resolve(path));

    /** Create a hard link at a path to a file. */
    readonly link: FileSystem["link"] = (target, path) =>
        this.#source.link(this.#resolve(target), this.#resolve(path));

    /** Flush a file's contents or a directory's entries. */
    readonly sync: FileSystem["sync"] = (path, target) =>
        this.#source.sync(this.#resolve(path), target);

    /** Change a path's permission bits. */
    readonly chmod: FileSystem["chmod"] = (path, mode) =>
        this.#source.chmod(this.#resolve(path), mode);

    /** Open a file. */
    readonly open: FileSystem["open"] = (path, options) =>
        this.#source.open(this.#resolve(path), options);

    /** Watch a path for changes. */
    readonly watch: FileSystem["watch"] = (path, options) =>
        this.#source.watch(this.#resolve(path), options);

    /** Read the directory of the user's sockets and locks. */
    readonly runtimeDirectory: FileSystem["runtimeDirectory"] = () =>
        this.#source.runtimeDirectory();

    /** Read the directory of the user's caches. */
    readonly cacheDirectory: FileSystem["cacheDirectory"] = () => this.#source.cacheDirectory();

    /** Lock a path. */
    readonly lock: FileSystem["lock"] = (path, mode, options) =>
        this.#source.lock(this.#resolve(path), mode, options);

    /** Lock a path unless another holder has it. */
    readonly tryLock: FileSystem["tryLock"] = (path, mode) =>
        this.#source.tryLock(this.#resolve(path), mode);
}
