import type { Architecture } from "@destack/environment";
import { expect, refusal, test } from "@destack/test";
import { SyscallFilter } from "./filter.ts";

/** The architectures as the kernel reports them. */
const AUDIT = { arm64: 0xc00000b7, x64: 0xc000003e } as const;

/** Run a filter on a call as the kernel's classic BPF machine does. */
function answer(
    architecture: Architecture,
    number: number,
    argument = 0,
    audit: number = AUDIT[architecture],
): string {
    // place the call's words at their offsets in `seccomp_data`
    const words: Record<number, number> = { 0: number, 4: audit, 16: argument };
    const bytes = new SyscallFilter(architecture).encode();
    const view = new DataView(bytes.buffer);

    // step through the instructions until an answer
    let loaded: number | undefined;
    for (let offset = 0; offset < bytes.byteLength; offset += 8) {
        const operation = view.getUint16(offset, true);
        const value = view.getUint32(offset + 4, true);
        if (operation === 0x20) {
            loaded = words[value];
        } else if (operation === 0x06) {
            return value.toString(16);
        } else {
            const word = loaded ?? Number.NaN;
            const isTrue = operation === 0x15 ? word === value : (word & value) !== 0;
            offset += 8 * view.getUint8(offset + (isTrue ? 2 : 3));
        }
    }
    throw new Error("the filter ended without an answer");
}

test("answer system calls", () => {
    // call by the numbers of each architecture
    const numbers = {
        arm64: { read: 63, clone: 220, socket: 198, unshare: 97, trace: 117, ring: 425 },
        x64: { read: 0, clone: 56, socket: 41, unshare: 272, trace: 101, ring: 425 },
    };
    const answers = (["arm64", "x64"] as const).map((architecture) => {
        const { read, clone, socket, unshare, trace, ring } = numbers[architecture];

        return {
            read: answer(architecture, read),
            // start a thread and a process, then one in a user namespace
            thread: answer(architecture, clone, 0x003d0f00),
            process: answer(architecture, clone, 17),
            namespace: answer(architecture, clone, 0x10000011),
            // open an IPv6 and a kernel crypto socket
            network: answer(architecture, socket, 10),
            crypto: answer(architecture, socket, 38),
            unlisted: [unshare, trace, ring].map((number) => answer(architecture, number)),
            // call by the x32 numbers and by another architecture
            other: answer(architecture, 0x40000000 + read),
            foreign: answer(architecture, read, 0, 0x40000003),
        };
    });

    // expect the same answers on both, ENOSYS for each unlisted call
    const expected = {
        read: "7fff0000",
        thread: "7fff0000",
        process: "7fff0000",
        namespace: "50001",
        network: "7fff0000",
        crypto: "50061",
        unlisted: ["50026", "50026", "50026"],
        other: "50026",
        foreign: "80000000",
    };
    expect(answers).toEqual([expected, expected]);
});

test("attach the filter to bubblewrap", async () => {
    // attach it to the direct command, and to the one reading its mounts from a file
    const profile = `/bin/sh -c 'exec 9<"$1" && shift && exec "$@"' srt-args /proc/7/fd/4`;
    const attached = ["bwrap", `${profile} bwrap`].map((start) =>
        SyscallFilter.attach(`${start} --new-session --die-with-parent -- sh`, "'/tmp/filter'"),
    );
    const refused = await refusal(async () => SyscallFilter.attach("sh -c true", "'/tmp/filter'"));

    expect({ attached, refused }).toEqual({
        attached: [
            "bwrap --seccomp 8 --new-session --die-with-parent -- sh 8<'/tmp/filter'",
            `${profile} bwrap --seccomp 8 --new-session --die-with-parent -- sh 8<'/tmp/filter'`,
        ],
        refused: [
            "INTERNAL_SERVER_ERROR",
            "START_BROKEN",
            "system call filter cannot apply: missing bubblewrap arguments",
        ],
    });
});
