import type { Sqlite3Static, WasmPointer } from "@sqlite.org/sqlite-wasm";
import { type Environment, SpanPath } from "@destack/environment";

/** The milliseconds in a second, as span totals count seconds. */
const MILLISECONDS = 1000;

/** The largest contiguous run passed in one `xWrite` below, keeping single writes within 64 KB. */
const MAX_RUN_BYTES = 65_536;

/** The control SQLite sends a database's file once a transaction committed (sqlite3.h). */
const COMMITTED_CONTROL = 22;

/** The members of a VFS the buffered VFS passes to the VFS below as they are. */
const VFS_MEMBERS = [
    "xDelete",
    "xAccess",
    "xFullPathname",
    "xRandomness",
    "xSleep",
    "xCurrentTime",
    "xGetLastError",
    "xCurrentTimeInt64",
] as const;

/** The members of a file's methods the buffered VFS takes from the VFS below unchanged. */
const FILE_MEMBERS = [
    "xLock",
    "xUnlock",
    "xCheckReservedLock",
    "xSectorSize",
    "xDeviceCharacteristics",
] as const;

/** A file method of the VFS below, called with the arguments SQLite passes it. */
type Method = (...values: readonly (number | bigint)[]) => number;

/** The file methods of the VFS below that the buffered VFS calls. */
interface Below {
    /** Write bytes from the heap at an offset. */
    readonly xWrite: Method;
    /** Read bytes into the heap from an offset. */
    readonly xRead: Method;
    /** Make the written bytes durable. */
    readonly xSync: Method;
    /** Read the file's size. */
    readonly xFileSize: Method;
    /** Cut the file to a size. */
    readonly xTruncate: Method;
    /** Take a control of the file, such as a committed transaction. */
    readonly xFileControl: Method;
    /** Close the file. */
    readonly xClose: Method;
}

/** A write a file holds back: its bytes at an offset. */
interface Write {
    /** The offset in the file. */
    readonly offset: number;
    /** The bytes written. */
    readonly bytes: Uint8Array;
}

/** Buffered writes for one open file with their total byte count. */
interface WriteBuffer {
    /** Buffered writes in arrival order. */
    writes: Write[];
    /** Total buffered bytes across `writes`. */
    bytes: number;
}

/** A VFS over another that joins the writes of a transaction into runs of up to 64 KB. */
export class BufferedVfs {
    /** The name SQLite opens databases under. */
    readonly name: string;
    /** The runtime. */
    readonly #sqlite: Sqlite3Static;
    /** The telemetry whose running spans total the reads, writes and syncs below. */
    readonly #telemetry: Pick<Environment["telemetry"], "context" | "monotonic">;
    /** The buffered writes of each open file, by file. */
    readonly #buffers = new Map<WasmPointer, WriteBuffer>();
    /** The file methods below and this VFS's own over them, once the first file opens. */
    #files: { readonly below: Below; readonly methods: WasmPointer } | undefined;

    /** Register a VFS over a registered one, named after it, totalling its I/O on running spans. */
    constructor(
        sqlite: Sqlite3Static,
        below: string,
        telemetry: Pick<Environment["telemetry"], "context" | "monotonic">,
    ) {
        // read the VFS below
        const { capi, wasm } = sqlite;
        const pointer = capi.sqlite3_vfs_find(below);
        if (pointer === 0) {
            throw new TypeError(`vfs '${below}' is not registered`);
        }
        const base = new capi.sqlite3_vfs(pointer);
        const open = BufferedVfs.#function(sqlite, base, "xOpen");
        this.name = `${below}-buffered`;
        this.#sqlite = sqlite;
        this.#telemetry = telemetry;

        // take the VFS below's members, opening each file below and routing its methods here
        const vfs = new capi.sqlite3_vfs();
        vfs.$iVersion = base.$iVersion;
        vfs.$szOsFile = base.$szOsFile;
        vfs.$mxPathname = base.$mxPathname;
        vfs.pAppData = base.pAppData;
        const members = Object.fromEntries(
            VFS_MEMBERS.map((member) => {
                // call the VFS below as itself, as it finds its state by its own pointer
                const method = BufferedVfs.#function(sqlite, base, member);

                return [
                    member,
                    (_vfs: WasmPointer, ...values: (number | bigint)[]) =>
                        method(pointer, ...values),
                ];
            }),
        );
        vfs.installMethods({
            ...members,
            xOpen: (
                _vfs: WasmPointer,
                name: WasmPointer,
                file: WasmPointer,
                flags: number,
                outFlags: WasmPointer,
            ) => {
                // open the file below, failing as it fails
                const opened = open(pointer, name, file, flags, outFlags);
                if (opened !== 0) {
                    return opened;
                }

                // route its methods here, the VFS below serving every file one struct
                this.#files ??= this.#over(wasm.peekPtr(file));
                wasm.pokePtr(file, this.#files.methods);
                this.#buffers.set(file, { writes: [], bytes: 0 });

                return 0;
            },
        });
        sqlite.vfs.installVfs({ vfs: { struct: vfs, name: this.name, methods: {} } });
    }

    /** Build file methods over the ones below, holding writes back until flush or budget limit. */
    #over(pointer: WasmPointer): { readonly below: Below; readonly methods: WasmPointer } {
        // read the methods below
        const sqlite = this.#sqlite;
        const { capi, wasm } = sqlite;
        const base = new capi.sqlite3_io_methods(pointer);
        const below: Below = {
            xWrite: this.#measured("write", BufferedVfs.#function(sqlite, base, "xWrite")),
            xRead: this.#measured("read", BufferedVfs.#function(sqlite, base, "xRead")),
            xSync: this.#measured("sync", BufferedVfs.#function(sqlite, base, "xSync")),
            xFileSize: BufferedVfs.#function(sqlite, base, "xFileSize"),
            xTruncate: BufferedVfs.#function(sqlite, base, "xTruncate"),
            xFileControl: BufferedVfs.#function(sqlite, base, "xFileControl"),
            xClose: BufferedVfs.#function(sqlite, base, "xClose"),
        };

        // pass the locks and controls down as they are
        const methods = new capi.sqlite3_io_methods();
        Reflect.set(methods, "$iVersion", 1);
        for (const member of FILE_MEMBERS) {
            methods.installMethod(member, BufferedVfs.#pointer(base, member));
        }

        // hold each write back up to MAX_RUN_BYTES, flushing before a sync, overlapping read, size,
        //  cut or close, and every file once a transaction commits, as its worker can end any time
        methods.installMethods({
            xWrite: (file: WasmPointer, source: WasmPointer, length: number, offset: bigint) => {
                // buffer the write and flush once the file reaches MAX_RUN_BYTES
                const bytes = wasm.heap8u().slice(source, source + length);
                const held = this.#writes(file);
                held.writes.push({ offset: Number(offset), bytes });
                held.bytes += bytes.length;
                if (held.bytes >= MAX_RUN_BYTES) {
                    return this.#flush(file);
                }

                return 0;
            },
            xSync: (file: WasmPointer, flags: number) =>
                this.#flush(file) || below.xSync(file, flags),
            xRead: (file: WasmPointer, target: WasmPointer, length: number, offset: bigint) =>
                (this.#overlaps(file, Number(offset), length) ? this.#flush(file) : 0) ||
                below.xRead(file, target, length, offset),
            xFileSize: (file: WasmPointer, size: WasmPointer) =>
                this.#flush(file) || below.xFileSize(file, size),
            xTruncate: (file: WasmPointer, size: bigint) =>
                this.#flush(file) || below.xTruncate(file, size),
            xFileControl: (file: WasmPointer, control: number, argument: WasmPointer) =>
                (control === COMMITTED_CONTROL ? this.#flushAll() : 0) ||
                below.xFileControl(file, control, argument),
            xClose: (file: WasmPointer) => {
                const flushed = this.#flush(file);
                this.#buffers.delete(file);

                return flushed || below.xClose(file);
            },
        });

        return { below, methods: methods.pointer };
    }

    /** Total a method below on the running spans: its calls, seconds and bytes moved. */
    #measured(kind: "read" | "write" | "sync", method: Method): Method {
        const { context, monotonic } = this.#telemetry;

        return (...values) => {
            // run it, then add it to the running spans
            const started = monotonic.now();
            const code = method(...values);
            SpanPath.add(context.active(), {
                [`destack.storage.${kind}.count`]: 1,
                [`destack.storage.${kind}.duration`]: (monotonic.now() - started) / MILLISECONDS,
                ...(kind === "sync"
                    ? {}
                    : { [`destack.storage.${kind}.bytes`]: Number(values[2]) }),
            });

            return code;
        };
    }

    /** Pass the held writes of every file down, answering the first failure's code. */
    #flushAll(): number {
        for (const file of this.#buffers.keys()) {
            const flushed = this.#flush(file);
            if (flushed !== 0) {
                return flushed;
            }
        }

        return 0;
    }

    /** Pass a file's held writes down in order, one per run, answering the code below. */
    #flush(file: WasmPointer): number {
        // take the held writes
        const held = this.#writes(file);
        if (held.writes.length === 0) {
            return 0;
        }
        const pending = held.writes;
        held.writes = [];
        held.bytes = 0;

        // join each write that continues the one before into its run, bounded to MAX_RUN_BYTES
        const runs: { readonly writes: Write[]; length: number }[] = [];
        for (const write of pending) {
            const run = runs.at(-1);
            const last = run?.writes.at(-1);
            const isContinued =
                run !== undefined &&
                last !== undefined &&
                last.offset + last.bytes.length === write.offset &&
                run.length + write.bytes.length <= MAX_RUN_BYTES;
            if (isContinued) {
                run.writes.push(write);
                run.length += write.bytes.length;
            } else {
                runs.push({ writes: [write], length: write.bytes.length });
            }
        }

        // write each run from one heap buffer, stopping at a failure
        const { wasm } = this.#sqlite;
        const below = BufferedVfs.#required(this.#files, "the file methods below").below;
        for (const { writes, length } of runs) {
            const offset = BufferedVfs.#required(writes[0], "a run's first write").offset;
            const buffer = wasm.alloc(length);
            try {
                let at = buffer;
                for (const write of writes) {
                    wasm.heap8u().set(write.bytes, at);
                    at += write.bytes.length;
                }
                const written = below.xWrite(file, buffer, length, BigInt(offset));
                if (written !== 0) {
                    return written;
                }
            } finally {
                wasm.dealloc(buffer);
            }
        }

        return 0;
    }

    /** Report whether a file holds back a write within a range, which a read of it must see. */
    #overlaps(file: WasmPointer, offset: number, length: number): boolean {
        // scan held writes for any range overlap
        const { writes } = this.#writes(file);
        const end = offset + length;
        for (const write of writes) {
            if (write.offset < end && offset < write.offset + write.bytes.length) {
                return true;
            }
        }

        return false;
    }

    /** Read the write buffer of an open file. */
    #writes(file: WasmPointer): WriteBuffer {
        const buffer = this.#buffers.get(file);
        if (buffer === undefined) {
            throw new TypeError(`missing the writes of file '${file}'`);
        }

        return buffer;
    }

    /** Read a function pointer member of a struct as a function. */
    static #function(
        sqlite: Sqlite3Static,
        struct: { readonly pointer: WasmPointer },
        member: string,
    ): Method {
        const entry = sqlite.wasm.functionEntry(BufferedVfs.#pointer(struct, member));
        if (entry === undefined) {
            throw new TypeError(`struct member '${member}' is no function`);
        }

        return (...values) => Number(Reflect.apply(entry, undefined, values));
    }

    /** Read a function pointer member of a struct. */
    static #pointer(struct: { readonly pointer: WasmPointer }, member: string): WasmPointer {
        // read the member as the struct binder exposes it, with a dollar sign
        const fields: Readonly<Record<string, unknown>> = struct;
        const value = fields[`$${member}`];
        if (typeof value !== "number") {
            throw new TypeError(`struct member '${member}' is no pointer`);
        }

        return value;
    }

    /** Require a value an invariant of this VFS promises. */
    static #required<Value>(value: Value | undefined, what: string): Value {
        if (value === undefined) {
            throw new TypeError(`value '${what}' is missing`);
        }

        return value;
    }
}
