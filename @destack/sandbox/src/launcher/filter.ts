import type { Architecture } from "@destack/environment";
import { SandboxError } from "../error/index.ts";

/** A Linux system call with its number on each architecture, undefined where it has none. */
interface Syscall {
    /** The call's name. */
    readonly name: string;
    /** Its number on arm64, by the kernel's generic table. */
    readonly arm64: number | undefined;
    /** Its number on x64, by the kernel's `syscall_64.tbl`. */
    readonly x64: number | undefined;
}

/**
 * The calls every process may make: the default profile of container runtimes, further reduced.
 *
 * It leaves out kernel AIO, System V IPC, POSIX message queues, Landlock, file handles and clocks.
 */
const SYSCALLS: readonly Syscall[] = [
    { name: "accept", arm64: 202, x64: 43 },
    { name: "accept4", arm64: 242, x64: 288 },
    { name: "access", arm64: undefined, x64: 21 },
    { name: "alarm", arm64: undefined, x64: 37 },
    { name: "arch_prctl", arm64: undefined, x64: 158 },
    { name: "bind", arm64: 200, x64: 49 },
    { name: "brk", arm64: 214, x64: 12 },
    { name: "cachestat", arm64: 451, x64: 451 },
    { name: "capget", arm64: 90, x64: 125 },
    { name: "capset", arm64: 91, x64: 126 },
    { name: "chdir", arm64: 49, x64: 80 },
    { name: "chmod", arm64: undefined, x64: 90 },
    { name: "chown", arm64: undefined, x64: 92 },
    { name: "clock_getres", arm64: 114, x64: 229 },
    { name: "clock_gettime", arm64: 113, x64: 228 },
    { name: "clock_nanosleep", arm64: 115, x64: 230 },
    { name: "close", arm64: 57, x64: 3 },
    { name: "close_range", arm64: 436, x64: 436 },
    { name: "connect", arm64: 203, x64: 42 },
    { name: "copy_file_range", arm64: 285, x64: 326 },
    { name: "creat", arm64: undefined, x64: 85 },
    { name: "dup", arm64: 23, x64: 32 },
    { name: "dup2", arm64: undefined, x64: 33 },
    { name: "dup3", arm64: 24, x64: 292 },
    { name: "epoll_create", arm64: undefined, x64: 213 },
    { name: "epoll_create1", arm64: 20, x64: 291 },
    { name: "epoll_ctl", arm64: 21, x64: 233 },
    { name: "epoll_pwait", arm64: 22, x64: 281 },
    { name: "epoll_pwait2", arm64: 441, x64: 441 },
    { name: "epoll_wait", arm64: undefined, x64: 232 },
    { name: "eventfd", arm64: undefined, x64: 284 },
    { name: "eventfd2", arm64: 19, x64: 290 },
    { name: "execve", arm64: 221, x64: 59 },
    { name: "execveat", arm64: 281, x64: 322 },
    { name: "exit", arm64: 93, x64: 60 },
    { name: "exit_group", arm64: 94, x64: 231 },
    { name: "faccessat", arm64: 48, x64: 269 },
    { name: "faccessat2", arm64: 439, x64: 439 },
    { name: "fadvise64", arm64: 223, x64: 221 },
    { name: "fallocate", arm64: 47, x64: 285 },
    { name: "fchdir", arm64: 50, x64: 81 },
    { name: "fchmod", arm64: 52, x64: 91 },
    { name: "fchmodat", arm64: 53, x64: 268 },
    { name: "fchmodat2", arm64: 452, x64: 452 },
    { name: "fchown", arm64: 55, x64: 93 },
    { name: "fchownat", arm64: 54, x64: 260 },
    { name: "fcntl", arm64: 25, x64: 72 },
    { name: "fdatasync", arm64: 83, x64: 75 },
    { name: "fgetxattr", arm64: 10, x64: 193 },
    { name: "flistxattr", arm64: 13, x64: 196 },
    { name: "flock", arm64: 32, x64: 73 },
    { name: "fork", arm64: undefined, x64: 57 },
    { name: "fremovexattr", arm64: 16, x64: 199 },
    { name: "fsetxattr", arm64: 7, x64: 190 },
    { name: "fstat", arm64: 80, x64: 5 },
    { name: "fstatfs", arm64: 44, x64: 138 },
    { name: "fsync", arm64: 82, x64: 74 },
    { name: "ftruncate", arm64: 46, x64: 77 },
    { name: "futex", arm64: 98, x64: 202 },
    { name: "futex_requeue", arm64: 456, x64: 456 },
    { name: "futex_wait", arm64: 455, x64: 455 },
    { name: "futex_waitv", arm64: 449, x64: 449 },
    { name: "futex_wake", arm64: 454, x64: 454 },
    { name: "futimesat", arm64: undefined, x64: 261 },
    { name: "get_robust_list", arm64: 100, x64: 274 },
    { name: "getcpu", arm64: 168, x64: 309 },
    { name: "getcwd", arm64: 17, x64: 79 },
    { name: "getdents", arm64: undefined, x64: 78 },
    { name: "getdents64", arm64: 61, x64: 217 },
    { name: "getegid", arm64: 177, x64: 108 },
    { name: "geteuid", arm64: 175, x64: 107 },
    { name: "getgid", arm64: 176, x64: 104 },
    { name: "getgroups", arm64: 158, x64: 115 },
    { name: "getitimer", arm64: 102, x64: 36 },
    { name: "getpeername", arm64: 205, x64: 52 },
    { name: "getpgid", arm64: 155, x64: 121 },
    { name: "getpgrp", arm64: undefined, x64: 111 },
    { name: "getpid", arm64: 172, x64: 39 },
    { name: "getppid", arm64: 173, x64: 110 },
    { name: "getpriority", arm64: 141, x64: 140 },
    { name: "getrandom", arm64: 278, x64: 318 },
    { name: "getresgid", arm64: 150, x64: 120 },
    { name: "getresuid", arm64: 148, x64: 118 },
    { name: "getrlimit", arm64: 163, x64: 97 },
    { name: "getrusage", arm64: 165, x64: 98 },
    { name: "getsid", arm64: 156, x64: 124 },
    { name: "getsockname", arm64: 204, x64: 51 },
    { name: "getsockopt", arm64: 209, x64: 55 },
    { name: "gettid", arm64: 178, x64: 186 },
    { name: "gettimeofday", arm64: 169, x64: 96 },
    { name: "getuid", arm64: 174, x64: 102 },
    { name: "getxattr", arm64: 8, x64: 191 },
    { name: "inotify_add_watch", arm64: 27, x64: 254 },
    { name: "inotify_init", arm64: undefined, x64: 253 },
    { name: "inotify_init1", arm64: 26, x64: 294 },
    { name: "inotify_rm_watch", arm64: 28, x64: 255 },
    { name: "ioctl", arm64: 29, x64: 16 },
    { name: "ioprio_get", arm64: 31, x64: 252 },
    { name: "ioprio_set", arm64: 30, x64: 251 },
    { name: "kill", arm64: 129, x64: 62 },
    { name: "lchown", arm64: undefined, x64: 94 },
    { name: "lgetxattr", arm64: 9, x64: 192 },
    { name: "link", arm64: undefined, x64: 86 },
    { name: "linkat", arm64: 37, x64: 265 },
    { name: "listen", arm64: 201, x64: 50 },
    { name: "listxattr", arm64: 11, x64: 194 },
    { name: "llistxattr", arm64: 12, x64: 195 },
    { name: "lremovexattr", arm64: 15, x64: 198 },
    { name: "lseek", arm64: 62, x64: 8 },
    { name: "lsetxattr", arm64: 6, x64: 189 },
    { name: "lstat", arm64: undefined, x64: 6 },
    { name: "madvise", arm64: 233, x64: 28 },
    { name: "membarrier", arm64: 283, x64: 324 },
    { name: "memfd_create", arm64: 279, x64: 319 },
    { name: "mincore", arm64: 232, x64: 27 },
    { name: "mkdir", arm64: undefined, x64: 83 },
    { name: "mkdirat", arm64: 34, x64: 258 },
    { name: "mknod", arm64: undefined, x64: 133 },
    { name: "mknodat", arm64: 33, x64: 259 },
    { name: "mlock", arm64: 228, x64: 149 },
    { name: "mlock2", arm64: 284, x64: 325 },
    { name: "mlockall", arm64: 230, x64: 151 },
    { name: "mmap", arm64: 222, x64: 9 },
    { name: "mprotect", arm64: 226, x64: 10 },
    { name: "mremap", arm64: 216, x64: 25 },
    { name: "mseal", arm64: 462, x64: 462 },
    { name: "msync", arm64: 227, x64: 26 },
    { name: "munlock", arm64: 229, x64: 150 },
    { name: "munlockall", arm64: 231, x64: 152 },
    { name: "munmap", arm64: 215, x64: 11 },
    { name: "nanosleep", arm64: 101, x64: 35 },
    { name: "newfstatat", arm64: 79, x64: 262 },
    { name: "open", arm64: undefined, x64: 2 },
    { name: "openat", arm64: 56, x64: 257 },
    { name: "openat2", arm64: 437, x64: 437 },
    { name: "pause", arm64: undefined, x64: 34 },
    { name: "pidfd_open", arm64: 434, x64: 434 },
    { name: "pidfd_send_signal", arm64: 424, x64: 424 },
    { name: "pipe", arm64: undefined, x64: 22 },
    { name: "pipe2", arm64: 59, x64: 293 },
    { name: "pkey_alloc", arm64: 289, x64: 330 },
    { name: "pkey_free", arm64: 290, x64: 331 },
    { name: "pkey_mprotect", arm64: 288, x64: 329 },
    { name: "poll", arm64: undefined, x64: 7 },
    { name: "ppoll", arm64: 73, x64: 271 },
    { name: "prctl", arm64: 167, x64: 157 },
    { name: "pread64", arm64: 67, x64: 17 },
    { name: "preadv", arm64: 69, x64: 295 },
    { name: "preadv2", arm64: 286, x64: 327 },
    { name: "prlimit64", arm64: 261, x64: 302 },
    { name: "pselect6", arm64: 72, x64: 270 },
    { name: "pwrite64", arm64: 68, x64: 18 },
    { name: "pwritev", arm64: 70, x64: 296 },
    { name: "pwritev2", arm64: 287, x64: 328 },
    { name: "read", arm64: 63, x64: 0 },
    { name: "readahead", arm64: 213, x64: 187 },
    { name: "readlink", arm64: undefined, x64: 89 },
    { name: "readlinkat", arm64: 78, x64: 267 },
    { name: "readv", arm64: 65, x64: 19 },
    { name: "recvfrom", arm64: 207, x64: 45 },
    { name: "recvmmsg", arm64: 243, x64: 299 },
    { name: "recvmsg", arm64: 212, x64: 47 },
    { name: "removexattr", arm64: 14, x64: 197 },
    { name: "rename", arm64: undefined, x64: 82 },
    { name: "renameat", arm64: 38, x64: 264 },
    { name: "renameat2", arm64: 276, x64: 316 },
    { name: "restart_syscall", arm64: 128, x64: 219 },
    { name: "rmdir", arm64: undefined, x64: 84 },
    { name: "rseq", arm64: 293, x64: 334 },
    { name: "rt_sigaction", arm64: 134, x64: 13 },
    { name: "rt_sigpending", arm64: 136, x64: 127 },
    { name: "rt_sigprocmask", arm64: 135, x64: 14 },
    { name: "rt_sigqueueinfo", arm64: 138, x64: 129 },
    { name: "rt_sigreturn", arm64: 139, x64: 15 },
    { name: "rt_sigsuspend", arm64: 133, x64: 130 },
    { name: "rt_sigtimedwait", arm64: 137, x64: 128 },
    { name: "rt_tgsigqueueinfo", arm64: 240, x64: 297 },
    { name: "sched_get_priority_max", arm64: 125, x64: 146 },
    { name: "sched_get_priority_min", arm64: 126, x64: 147 },
    { name: "sched_getaffinity", arm64: 123, x64: 204 },
    { name: "sched_getattr", arm64: 275, x64: 315 },
    { name: "sched_getparam", arm64: 121, x64: 143 },
    { name: "sched_getscheduler", arm64: 120, x64: 145 },
    { name: "sched_rr_get_interval", arm64: 127, x64: 148 },
    { name: "sched_setaffinity", arm64: 122, x64: 203 },
    { name: "sched_setattr", arm64: 274, x64: 314 },
    { name: "sched_setparam", arm64: 118, x64: 142 },
    { name: "sched_setscheduler", arm64: 119, x64: 144 },
    { name: "sched_yield", arm64: 124, x64: 24 },
    { name: "select", arm64: undefined, x64: 23 },
    { name: "sendfile", arm64: 71, x64: 40 },
    { name: "sendmmsg", arm64: 269, x64: 307 },
    { name: "sendmsg", arm64: 211, x64: 46 },
    { name: "sendto", arm64: 206, x64: 44 },
    { name: "set_robust_list", arm64: 99, x64: 273 },
    { name: "set_tid_address", arm64: 96, x64: 218 },
    { name: "setfsgid", arm64: 152, x64: 123 },
    { name: "setfsuid", arm64: 151, x64: 122 },
    { name: "setgid", arm64: 144, x64: 106 },
    { name: "setgroups", arm64: 159, x64: 116 },
    { name: "setitimer", arm64: 103, x64: 38 },
    { name: "setpgid", arm64: 154, x64: 109 },
    { name: "setpriority", arm64: 140, x64: 141 },
    { name: "setregid", arm64: 143, x64: 114 },
    { name: "setresgid", arm64: 149, x64: 119 },
    { name: "setresuid", arm64: 147, x64: 117 },
    { name: "setreuid", arm64: 145, x64: 113 },
    { name: "setrlimit", arm64: 164, x64: 160 },
    { name: "setsid", arm64: 157, x64: 112 },
    { name: "setsockopt", arm64: 208, x64: 54 },
    { name: "setuid", arm64: 146, x64: 105 },
    { name: "setxattr", arm64: 5, x64: 188 },
    { name: "shutdown", arm64: 210, x64: 48 },
    { name: "sigaltstack", arm64: 132, x64: 131 },
    { name: "signalfd", arm64: undefined, x64: 282 },
    { name: "signalfd4", arm64: 74, x64: 289 },
    { name: "socketpair", arm64: 199, x64: 53 },
    { name: "splice", arm64: 76, x64: 275 },
    { name: "stat", arm64: undefined, x64: 4 },
    { name: "statfs", arm64: 43, x64: 137 },
    { name: "statx", arm64: 291, x64: 332 },
    { name: "symlink", arm64: undefined, x64: 88 },
    { name: "symlinkat", arm64: 36, x64: 266 },
    { name: "sync", arm64: 81, x64: 162 },
    { name: "sync_file_range", arm64: 84, x64: 277 },
    { name: "syncfs", arm64: 267, x64: 306 },
    { name: "sysinfo", arm64: 179, x64: 99 },
    { name: "tee", arm64: 77, x64: 276 },
    { name: "tgkill", arm64: 131, x64: 234 },
    { name: "time", arm64: undefined, x64: 201 },
    { name: "timer_create", arm64: 107, x64: 222 },
    { name: "timer_delete", arm64: 111, x64: 226 },
    { name: "timer_getoverrun", arm64: 109, x64: 225 },
    { name: "timer_gettime", arm64: 108, x64: 224 },
    { name: "timer_settime", arm64: 110, x64: 223 },
    { name: "timerfd_create", arm64: 85, x64: 283 },
    { name: "timerfd_gettime", arm64: 87, x64: 287 },
    { name: "timerfd_settime", arm64: 86, x64: 286 },
    { name: "times", arm64: 153, x64: 100 },
    { name: "tkill", arm64: 130, x64: 200 },
    { name: "truncate", arm64: 45, x64: 76 },
    { name: "umask", arm64: 166, x64: 95 },
    { name: "uname", arm64: 160, x64: 63 },
    { name: "unlink", arm64: undefined, x64: 87 },
    { name: "unlinkat", arm64: 35, x64: 263 },
    { name: "utime", arm64: undefined, x64: 132 },
    { name: "utimensat", arm64: 88, x64: 280 },
    { name: "utimes", arm64: undefined, x64: 235 },
    { name: "vfork", arm64: undefined, x64: 58 },
    { name: "vmsplice", arm64: 75, x64: 278 },
    { name: "wait4", arm64: 260, x64: 61 },
    { name: "waitid", arm64: 95, x64: 247 },
    { name: "write", arm64: 64, x64: 1 },
    { name: "writev", arm64: 66, x64: 20 },
];

/** The call creating processes and threads, allowed without new namespaces. */
const CLONE: Syscall = { name: "clone", arm64: 220, x64: 56 };

/** The flags of `clone` that create namespaces, as container runtimes refuse them. */
const NAMESPACE_FLAGS = 0x7e020000;

/** The call creating sockets, allowed for the families in use. */
const SOCKET: Syscall = { name: "socket", arm64: 198, x64: 41 };

/** The socket families in use: Unix, IPv4, IPv6 and netlink, which lists network interfaces. */
const SOCKET_FAMILIES = [1, 2, 10, 16] as const;

/** The architectures as `seccomp_data.arch` has them, from the kernel's `audit.h`. */
const AUDIT_ARCHITECTURES: Readonly<Record<Architecture, number>> = {
    arm64: 0xc00000b7,
    x64: 0xc000003e,
};

/** The offsets in `seccomp_data`: the call's number, the architecture, the first argument. */
const OFFSETS = { number: 0, architecture: 4, argument: 16 } as const;

/** The classic BPF operations a filter consists of, from the kernel's `bpf_common.h`. */
const OPERATIONS = { load: 0x20, equal: 0x15, some: 0x45, answer: 0x06 } as const;

/** The answers to a call, from the kernel's `seccomp.h`, a refusal with its error number. */
const ANSWERS = {
    allow: 0x7fff0000,
    kill: 0x80000000,
    // EPERM, as a process without the right to namespaces gets
    forbidden: 0x00050001,
    // ENOSYS, as an older kernel answers, so libraries use another call
    missing: 0x00050026,
    // EAFNOSUPPORT, as a kernel without the socket family answers
    unsupported: 0x00050061,
} as const;

/** The size of an encoded instruction, the kernel's `sock_filter`. */
const INSTRUCTION_BYTES = 8;

/** The descriptor bubblewrap reads the filter from, apart from its arguments' own. */
const FILTER_DESCRIPTOR = 8;

/** The first arguments of every bubblewrap command that sandbox-runtime writes. */
const BUBBLEWRAP_ARGUMENTS = " --new-session --die-with-parent ";

/** A classic BPF instruction. */
interface Instruction {
    /** The operation. */
    readonly operation: number;
    /** The operand. */
    readonly value: number;
    /** The instructions to skip when a comparison holds. */
    readonly onTrue?: number;
    /** The instructions to skip when a comparison does not hold. */
    readonly onFalse?: number;
}

/** The Linux system calls a sandboxed process may make, as a seccomp filter. */
export class SyscallFilter {
    /** The architecture whose calls it allows. */
    readonly architecture: Architecture;

    /** Create the filter of an architecture. */
    constructor(architecture: Architecture) {
        this.architecture = architecture;
    }

    /** Encode the filter as the kernel's little-endian `sock_filter` array. */
    encode(): Uint8Array {
        // write each instruction at its offset
        const instructions = this.#instructions();
        const bytes = new Uint8Array(instructions.length * INSTRUCTION_BYTES);
        const view = new DataView(bytes.buffer);
        for (const [index, instruction] of instructions.entries()) {
            const offset = index * INSTRUCTION_BYTES;
            view.setUint16(offset, instruction.operation, true);
            view.setUint8(offset + 2, instruction.onTrue ?? 0);
            view.setUint8(offset + 3, instruction.onFalse ?? 0);
            view.setUint32(offset + 4, instruction.value, true);
        }

        return bytes;
    }

    /** Make a wrapped command's bubblewrap apply the filter in a file, given as a shell word. */
    static attach(command: string, file: string): string {
        // require bubblewrap's arguments, as a command without them would run unfiltered
        if (!command.includes(BUBBLEWRAP_ARGUMENTS)) {
            throw SandboxError.of(
                "START_BROKEN",
                "system call filter cannot apply: missing bubblewrap arguments",
            );
        }

        // open the file for bubblewrap, which reads and closes it before the workload starts
        const filtered = command.replace(
            BUBBLEWRAP_ARGUMENTS,
            ` --seccomp ${FILTER_DESCRIPTOR}${BUBBLEWRAP_ARGUMENTS}`,
        );

        return `${filtered} ${FILTER_DESCRIPTOR}<${file}`;
    }

    /** List the instructions, answering each call by the first comparison that holds. */
    #instructions(): Instruction[] {
        // end a process that calls by another architecture's numbers
        const { architecture } = this;
        const { load, equal, some, answer } = OPERATIONS;
        const checked: Instruction[] = [
            { operation: load, value: OFFSETS.architecture },
            { operation: equal, value: AUDIT_ARCHITECTURES[architecture], onTrue: 1 },
            { operation: answer, value: ANSWERS.kill },
            { operation: load, value: OFFSETS.number },
        ];

        // allow each listed call
        const allowed = SYSCALLS.flatMap((call): Instruction[] => {
            const number = call[architecture];

            return number === undefined
                ? []
                : [
                      { operation: equal, value: number, onFalse: 1 },
                      { operation: answer, value: ANSWERS.allow },
                  ];
        });

        // refuse a process with new namespaces
        const cloned = this.#checked(CLONE, [
            { operation: some, value: NAMESPACE_FLAGS, onFalse: 1 },
            { operation: answer, value: ANSWERS.forbidden },
            { operation: answer, value: ANSWERS.allow },
        ]);

        // refuse a socket of another family
        const connected = this.#checked(SOCKET, [
            ...SOCKET_FAMILIES.flatMap((family): Instruction[] => [
                { operation: equal, value: family, onFalse: 1 },
                { operation: answer, value: ANSWERS.allow },
            ]),
            { operation: answer, value: ANSWERS.unsupported },
        ]);

        return [
            ...checked,
            ...cloned,
            ...connected,
            ...allowed,
            { operation: answer, value: ANSWERS.missing },
        ];
    }

    /** Answer a call by checks of its first argument, which end in an answer. */
    #checked(call: Syscall, checks: readonly Instruction[]): Instruction[] {
        // compare the call's number, then load the argument
        const number = call[this.architecture];
        const loaded = { operation: OPERATIONS.load, value: OFFSETS.argument };

        return number === undefined
            ? []
            : [
                  { operation: OPERATIONS.equal, value: number, onFalse: checks.length + 1 },
                  loaded,
                  ...checks,
              ];
    }
}
