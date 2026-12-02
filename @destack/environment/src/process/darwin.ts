import { dlopen, ptr } from "bun:ffi";
import { nth } from "@destack/schema";
import { ProcessError } from "./error.ts";

/** The page counts macOS reclaims for new work: free, speculative, purgeable and file pages. */
const RECLAIMABLE = [
    "vm.page_free_count",
    "vm.page_speculative_count",
    "vm.page_purgeable_count",
    "vm.page_pageable_external_count",
] as const;

/** The sysctl of the size of a page in bytes. */
const PAGE_SIZE = "vm.pagesize";

/** The bytes of a 64-bit sysctl value, the widest one read here. */
const WIDE_BYTES = 8;

/** The mask of a 32-bit sysctl value's bytes, read from the low half on a little-endian host. */
const NARROW_MASK = 0xffff_ffffn;

/** The memory of a macOS machine, read through `sysctlbyname`. */
export class DarwinMemory {
    /** The bound libSystem call. */
    readonly #system = dlopen("/usr/lib/libSystem.B.dylib", {
        sysctlbyname: { args: ["ptr", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
    });

    /** Read the bytes new work may take: the pages macOS reclaims for it. */
    available(): number {
        const pages = RECLAIMABLE.reduce((total, name) => total + this.#read(name), 0);

        return pages * this.#read(PAGE_SIZE);
    }

    /** Read an integer sysctl by name, refusing a failed call. */
    #read(name: string): number {
        // ask for the value into a buffer as wide as a 64-bit integer
        const key = Buffer.from(`${name}\0`);
        const value = new BigUint64Array(1);
        const size = new BigUint64Array([BigInt(WIDE_BYTES)]);
        const status = this.#system.symbols.sysctlbyname(ptr(key), ptr(value), ptr(size), null, 0);
        if (status !== 0) {
            throw ProcessError.of(
                "PROCESS_BROKEN",
                `sysctl '${name}' failed with status ${status}`,
            );
        }

        // take a 32-bit value's low half
        const read = nth([...value], 0);
        const isWide = nth([...size], 0) === BigInt(WIDE_BYTES);

        return Number(isWide ? read : read & NARROW_MASK);
    }
}
