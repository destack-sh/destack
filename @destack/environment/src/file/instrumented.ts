import { SpanPath } from "../telemetry/span.ts";
import type { Telemetry } from "../telemetry/telemetry.ts";
import type { FileSystem } from "./file.ts";

/** The work a file system's verbs do, which the running spans total by count and elapsed time. */
type FileWork = "read" | "write" | "lock";

/** A file system totalling its verbs' count and elapsed milliseconds in the running spans. */
export class InstrumentedFileSystem implements FileSystem {
    /** The file system the verbs go to. */
    readonly source: FileSystem;
    /** The telemetry whose running spans total the verbs. */
    readonly #telemetry: Telemetry;

    /** Instrument a file system on a telemetry. */
    constructor(source: FileSystem, telemetry: Telemetry) {
        this.source = source;
        this.#telemetry = telemetry;
    }

    /** Read the uninstrumented file system below one, itself when uninstrumented. */
    static sourceOf(files: FileSystem): FileSystem {
        return files instanceof InstrumentedFileSystem ? files.source : files;
    }

    /** Run a verb, adding its count and elapsed milliseconds to the running spans' totals. */
    async #total<Value>(work: FileWork, run: () => Promise<Value>): Promise<Value> {
        // time the verb on the monotonic clock
        const context = this.#telemetry.context.active();
        const { monotonic } = this.#telemetry;
        const started = monotonic.now();
        try {
            return await run();
        }
        // total it, failed or not
        finally {
            const elapsed = monotonic.now() - started;
            SpanPath.add(context, {
                [`destack.file.${work}.count`]: 1,
                [`destack.file.${work}.elapsed`]: elapsed,
            });
        }
    }

    /** Read a file's bytes. */
    readonly readFile: FileSystem["readFile"] = (path) =>
        this.#total("read", () => this.source.readFile(path));

    /** Read a file's text. */
    readonly readTextFile: FileSystem["readTextFile"] = (path) =>
        this.#total("read", () => this.source.readTextFile(path));

    /** List a directory's entries. */
    readonly readDirectory: FileSystem["readDirectory"] = (path, options) =>
        this.#total("read", () => this.source.readDirectory(path, options));

    /** Report whether a path exists. */
    readonly exists: FileSystem["exists"] = (path) =>
        this.#total("read", () => this.source.exists(path));

    /** Read a path's status. */
    readonly stat: FileSystem["stat"] = (path) => this.#total("read", () => this.source.stat(path));

    /** Read a path's own status, not following a link. */
    readonly lstat: FileSystem["lstat"] = (path) =>
        this.#total("read", () => this.source.lstat(path));

    /** Resolve a path through its links. */
    readonly realPath: FileSystem["realPath"] = (path) =>
        this.#total("read", () => this.source.realPath(path));

    /** Read a link's target. */
    readonly readLink: FileSystem["readLink"] = (path) =>
        this.#total("read", () => this.source.readLink(path));

    /** Write a file's bytes. */
    readonly writeFile: FileSystem["writeFile"] = (path, data, options) =>
        this.#total("write", () => this.source.writeFile(path, data, options));

    /** Write a file's text. */
    readonly writeTextFile: FileSystem["writeTextFile"] = (path, text, options) =>
        this.#total("write", () => this.source.writeTextFile(path, text, options));

    /** Create a directory. */
    readonly mkdir: FileSystem["mkdir"] = (path, options) =>
        this.#total("write", () => this.source.mkdir(path, options));

    /** Create a fresh temporary directory. */
    readonly makeTemporaryDirectory: FileSystem["makeTemporaryDirectory"] = (prefix, options) =>
        this.#total("write", () => this.source.makeTemporaryDirectory(prefix, options));

    /** Remove a path. */
    readonly remove: FileSystem["remove"] = (path, options) =>
        this.#total("write", () => this.source.remove(path, options));

    /** Move a path. */
    readonly rename: FileSystem["rename"] = (from, to) =>
        this.#total("write", () => this.source.rename(from, to));

    /** Copy a file. */
    readonly copyFile: FileSystem["copyFile"] = (from, to) =>
        this.#total("write", () => this.source.copyFile(from, to));

    /** Copy a file or a tree. */
    readonly copy: FileSystem["copy"] = (from, to) =>
        this.#total("write", () => this.source.copy(from, to));

    /** Link a path to a target. */
    readonly symlink: FileSystem["symlink"] = (target, path) =>
        this.#total("write", () => this.source.symlink(target, path));

    /** Hard-link a path to a target. */
    readonly link: FileSystem["link"] = (target, path) =>
        this.#total("write", () => this.source.link(target, path));

    /** Flush a file's contents or a directory's entries. */
    readonly sync: FileSystem["sync"] = (path, target) =>
        this.#total("write", () => this.source.sync(path, target));

    /** Change a path's mode. */
    readonly chmod: FileSystem["chmod"] = (path, mode) =>
        this.#total("write", () => this.source.chmod(path, mode));

    /** Wait for a file's lock. */
    readonly lock: FileSystem["lock"] = (path, mode, options) =>
        this.#total("lock", () => this.source.lock(path, mode, options));

    /** Lock a file now, absent while another holder has it. */
    readonly tryLock: FileSystem["tryLock"] = (path, mode) =>
        this.#total("lock", () => this.source.tryLock(path, mode));

    /** Join path names. */
    readonly join: FileSystem["join"] = (directory, ...names) =>
        this.source.join(directory, ...names);

    /** Open a file. */
    readonly open: FileSystem["open"] = (path, options) => this.source.open(path, options);

    /** Watch a path's changes. */
    readonly watch: FileSystem["watch"] = (path, options) => this.source.watch(path, options);

    /** Find the person's runtime directory. */
    readonly runtimeDirectory: FileSystem["runtimeDirectory"] = () =>
        this.source.runtimeDirectory();

    /** Find the person's cache directory. */
    readonly cacheDirectory: FileSystem["cacheDirectory"] = () => this.source.cacheDirectory();
}
