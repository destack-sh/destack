import { present } from "@destack/schema";

/** The ports URLs of each scheme connect to when they name none. */
const DEFAULT_PORTS: Readonly<Record<string, number>> = {
    "http:": 80,
    "https:": 443,
    "ws:": 80,
    "wss:": 443,
};

/** The private and reserved IPv4 networks by address and prefix (RFC 6890). */
const PRIVATE_IPV4: readonly (readonly [number, number])[] = [
    // this network, private, shared and loopback
    [0x00_00_00_00, 8],
    [0x0a_00_00_00, 8],
    [0x64_40_00_00, 10],
    [0x7f_00_00_00, 8],

    // link local, private, protocol assignments, private and benchmarking
    [0xa9_fe_00_00, 16],
    [0xac_10_00_00, 12],
    [0xc0_00_00_00, 24],
    [0xc0_a8_00_00, 16],
    [0xc6_12_00_00, 15],

    // multicast and reserved
    [0xe0_00_00_00, 3],
];

/** The special networks in global unicast IPv6, by first 32 bits and prefix (RFC 6890). */
const SPECIAL_IPV6: readonly (readonly [number, number])[] = [
    // protocol assignments with Teredo, documentation, 6to4 and documentation
    [0x20_01_00_00, 23],
    [0x20_01_0d_b8, 32],
    [0x20_02_00_00, 16],
    [0x3f_ff_00_00, 20],
];

/** Format a 128-bit IPv6 network and prefix length as CIDR notation. */
function formatIpv6Range(network: bigint, length: number): string {
    // split the 128-bit address into eight 16-bit hexadecimal groups
    const groups: string[] = [];
    for (let index = 7; index >= 0; index -= 1) {
        groups.push(((network >> BigInt(index * 16)) & 0xff_ffn).toString(16));
    }

    return `${groups.join(":")}/${length}`;
}

/** Subtract one CIDR block from another in 128-bit IPv6 space, returning exact disjoint CIDRs. */
function subtractIpv6Cidr(
    baseNetwork: bigint,
    baseLength: number,
    excludedNetwork: bigint,
    excludedLength: number,
): readonly (readonly [bigint, number])[] {
    // return unchanged when the excluded block does not fall inside the base block
    const shift = BigInt(128 - baseLength);
    if (baseLength > excludedLength || baseNetwork >> shift !== excludedNetwork >> shift) {
        return [[baseNetwork, baseLength]];
    }
    if (baseLength === excludedLength) {
        return [];
    }

    // bisect the base block down to excludedLength, keeping every sibling half
    const kept: [bigint, number][] = [];
    let current = baseNetwork;
    for (let length = baseLength + 1; length <= excludedLength; length += 1) {
        const bit = 1n << BigInt(128 - length);
        const isHigh = (excludedNetwork & bit) !== 0n;
        kept.push([isHigh ? current : current | bit, length]);
        current = isHigh ? current | bit : current;
    }

    return kept;
}

/** Build exact non-global IPv6 CIDRs outside `2000::/3`, excluding IPv4-mapped and NAT64. */
function nonGlobalIpv6Cidrs(): string[] {
    // start with 0000::/3, 4000::/2 and 8000::/1, then subtract ::ffff:0:0/96 and 64:ff9b::/96
    const mappedPrefix = BigInt(IPV4_MAPPED) << 32n;
    const nat64Prefix = (BigInt(NAT64) << 112n) | (0xff_9bn << 96n);
    let blocks: readonly (readonly [bigint, number])[] = [
        [0n, 3],
        [0x4000n << 112n, 2],
        [0x8000n << 112n, 1],
    ];
    blocks = blocks.flatMap(([net, len]) => subtractIpv6Cidr(net, len, mappedPrefix, 96));
    blocks = blocks.flatMap(([net, len]) => subtractIpv6Cidr(net, len, nat64Prefix, 96));

    return blocks.map(([net, len]) => formatIpv6Range(net, len));
}

/** Format an IPv4 `[network, prefixLength]` entry as CIDR notation. */
function formatIpv4Cidr([network, length]: readonly [number, number]): string {
    // split the 32-bit network address into four decimal octets
    const first = (network >>> 24) & 0xff;
    const second = (network >>> 16) & 0xff;
    const third = (network >>> 8) & 0xff;
    const fourth = network & 0xff;

    return `${first}.${second}.${third}.${fourth}/${length}`;
}

/** Format an IPv6 `[first32Bits, prefixLength]` entry as CIDR notation. */
function formatIpv6Cidr([prefix, length]: readonly [number, number]): string {
    const high = ((prefix >>> 16) & 0xff_ff).toString(16);
    const low = (prefix & 0xff_ff).toString(16);

    return `${high}:${low}::/${length}`;
}

/** The 16-bit groups of an IPv6 address. */
const IPV6_GROUPS = 8;

/** The IPv6 prefix of IPv4 addresses mapped into IPv6 (RFC 4291 2.5.5.2). */
const IPV4_MAPPED = 0xff_ff;

/** The first group of the NAT64 prefix embedding IPv4 addresses (RFC 6052). */
const NAT64 = 0x00_64;

/** Private, loopback, link-local and non-global CIDR ranges matching `HostAddress.isPublic`. */
const PRIVATE_NETWORKS: readonly string[] = [
    ...PRIVATE_IPV4.map(formatIpv4Cidr),
    ...nonGlobalIpv6Cidrs(),
    ...SPECIAL_IPV6.map(formatIpv6Cidr),
];

/** The prefix Bun writes an IPv4 peer mapped into IPv6 with (RFC 4291 2.5.5.2). */
const MAPPED_PREFIX = "::ffff:";

/** The IPv4 loopback network 127.0.0.0, as a number (RFC 1122 3.2.1.3). */
const LOOPBACK_IPV4 = 0x7f_00_00_00;

/** The 16-bit groups of an IPv6 network, the /64 a subscriber is assigned (RFC 6177). */
const IPV6_NETWORK_GROUPS = 4;

/** The prefix length of the IPv4 loopback network, 127.0.0.0/8. */
const LOOPBACK_PREFIX_LENGTH = 8;

/** A TCP endpoint: a host name or IP address and a port. */
export interface HostAddress {
    /** The host name or IP address. */
    readonly hostname: string;
    /** The port. */
    readonly port: number;
}

/** The TCP endpoints URLs connect to. */
export const HostAddress = {
    /** Private, loopback, link-local, special and non-global CIDR ranges refused by `isPublic`. */
    privateNetworks: PRIVATE_NETWORKS,

    /** Read the endpoint a URL connects to, at its scheme's default port unless it names one. */
    of(url: URL): HostAddress {
        const port = url.port === "" ? DEFAULT_PORTS[url.protocol] : Number(url.port);

        return { hostname: url.hostname, port: present(port, `the port of ${url.protocol} URLs`) };
    },

    /** Report whether a host name or IP address lies outside this computer and private networks. */
    isPublic(host: string): boolean {
        // read the address without brackets or a trailing dot
        const name = host
            .toLowerCase()
            .replace(/^\[|\]$/gu, "")
            .replace(/\.$/u, "");
        const ipv4 = ipv4Number(name);
        const ipv6 = name.includes(":") ? ipv6Groups(name) : undefined;

        // check an IPv4 address against the private networks
        if (ipv4 !== undefined) {
            return !PRIVATE_IPV4.some(([network, length]) => sameNetwork(ipv4, network, length));
        }
        // check an IPv6 address, an embedded IPv4 one as itself
        else if (ipv6 !== undefined) {
            return isPublicIpv6(ipv6);
        }
        // refuse an unreadable address
        else if (name.includes(":")) {
            return false;
        }

        // refuse numeric last labels that are not four plain decimal octets
        const lastLabel = name.split(".").at(-1) ?? "";
        if (/^(?:\d+|0x[0-9a-f]+)$/u.test(lastLabel)) {
            return false;
        }

        // take a name outside localhost as public until resolved
        return name !== "localhost" && !name.endsWith(".localhost");
    },

    /** Read the network a client address counts in for limits: an IPv4 address, else its /64. */
    network(address: string): string {
        // drop the brackets and the port of an IPv6 node, and the port of an IPv4 one
        const bracketed = /^\[([^\]]+)\](?::\d+)?$/u.exec(address)?.[1];
        const name = bracketed ?? address.replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/u, "$1");

        // keep an IPv4 address, an IPv6 one mapped from IPv4 as that address, else the IPv6 /64
        const groups = name.includes(":") ? ipv6Groups(name.toLowerCase()) : undefined;
        if (groups === undefined) {
            return name;
        }
        const mapped = name.toLowerCase().startsWith(MAPPED_PREFIX)
            ? name.slice(MAPPED_PREFIX.length)
            : undefined;
        if (mapped !== undefined && ipv4Number(mapped) !== undefined) {
            return mapped;
        }

        return `${groups
            .slice(0, IPV6_NETWORK_GROUPS)
            .map((group) => group.toString(16))
            .join(":")}::/64`;
    },

    /** Report whether an IP address is this computer's own: 127.0.0.0/8 or ::1, even mapped. */
    isLoopback(address: string): boolean {
        // read the address without brackets, an IPv4 address mapped into IPv6 as itself
        const name = address.toLowerCase().replace(/^\[|\]$/gu, "");
        const mapped = name.startsWith(MAPPED_PREFIX) ? name.slice(MAPPED_PREFIX.length) : name;
        const ipv4 = ipv4Number(mapped);

        return (
            name === "::1" ||
            (ipv4 !== undefined && sameNetwork(ipv4, LOOPBACK_IPV4, LOOPBACK_PREFIX_LENGTH))
        );
    },

    /** Report whether a host name is this computer's: localhost or a loopback address. */
    isLoopbackName(hostname: string): boolean {
        const name = hostname.toLowerCase();

        return name === "localhost" || name.endsWith(".localhost") || HostAddress.isLoopback(name);
    },
};

/** Read a dotted IPv4 address as a number, absent for any other text. */
function ipv4Number(text: string): number | undefined {
    // require four plain decimal octets without leading zeros
    const octets = text.split(".");
    const isDotted =
        octets.length === 4 &&
        octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/u.test(octet) && Number(octet) < 256);

    return isDotted ? octets.reduce((total, octet) => total * 256 + Number(octet), 0) : undefined;
}

/** Read an IPv6 address as its eight groups, absent for any other text. */
function ipv6Groups(text: string): number[] | undefined {
    // read an embedded IPv4 address in the last two groups
    const parts = text.split(":");
    const last = parts.at(-1) ?? "";
    const embedded = ipv4Number(last);
    const tail = embedded === undefined ? [] : [Math.floor(embedded / 65_536), embedded % 65_536];
    const hex = embedded === undefined ? parts : parts.slice(0, -1);

    // expand the one `::` to the missing zero groups
    const gap = hex.indexOf("");
    const written = hex.filter((part) => part !== "");
    const missing = IPV6_GROUPS - written.length - tail.length;
    const isValid =
        text.split("::").length <= 2 &&
        written.every((part) => /^[0-9a-f]{1,4}$/u.test(part)) &&
        (gap === -1 ? missing === 0 : missing > 0);
    if (!isValid) {
        return undefined;
    }
    const groups = written.map((part) => Number.parseInt(part, 16));

    return gap === -1
        ? [...groups, ...tail]
        : [
              ...hex
                  .slice(0, gap)
                  .filter((part) => part !== "")
                  .map((part) => Number.parseInt(part, 16)),
              ...Array.from({ length: missing }, () => 0),
              ...hex
                  .slice(gap)
                  .filter((part) => part !== "")
                  .map((part) => Number.parseInt(part, 16)),
              ...tail,
          ];
}

/** Report whether IPv6 groups lie in global unicast, outside its networks for special uses. */
function isPublicIpv6(groups: readonly number[]): boolean {
    // check an IPv4 address mapped or translated into IPv6 as itself
    const [first = 0, second = 0, , , , sixth = 0, seventh = 0, eighth = 0] = groups;
    const isMapped = groups.slice(0, 5).every((group) => group === 0) && sixth === IPV4_MAPPED;
    const isTranslated =
        first === NAT64 && second === 0xff_9b && groups.slice(2, 6).every((group) => group === 0);
    if (isMapped || isTranslated) {
        const embedded = seventh * 65_536 + eighth;

        return !PRIVATE_IPV4.some(([network, length]) => sameNetwork(embedded, network, length));
    }

    // refuse everything but global unicast, and the special networks in it
    const isGlobal = (first & 0xe0_00) === 0x20_00;
    const prefix = first * 65_536 + second;

    return (
        isGlobal && !SPECIAL_IPV6.some(([network, length]) => sameNetwork(prefix, network, length))
    );
}

/** Report whether an address's first 32 bits lie in a network of a prefix length. */
function sameNetwork(address: number, network: number, length: number): boolean {
    const size = 2 ** (32 - length);

    return Math.floor(address / size) === Math.floor(network / size);
}

/** A Unix socket's endpoint: its path on this computer, as Bun's `unix` option has it. */
export interface UnixAddress {
    /** The socket's path. */
    readonly unix: string;
}

/** Where a stream socket connects or listens: a host and port over TCP, or a Unix socket. */
export type SocketAddress = HostAddress | UnixAddress;

/** How a connection protects its bytes: plain, in TLS, or plain until it starts TLS. */
export type SecureTransport = "off" | "on" | "starttls";

/** How a connection opens. */
export interface ConnectOptions {
    /** How it protects its bytes, plain by default and always for a Unix socket. */
    readonly secureTransport?: SecureTransport;
    /** The PEM certificates trusted as authorities instead of the system's. */
    readonly certificateAuthorities?: readonly string[];
    /** Whether to refuse a host resolving into this computer or a private network. */
    readonly isPublicOnly?: boolean;
}

/** A connection's byte streams, as the sockets of Cloudflare's `connect()` have them. */
export interface Socket {
    /** The bytes the peer sends. */
    readonly readable: ReadableStream<Uint8Array>;
    /** The bytes sent to the peer. */
    readonly writable: WritableStream<Uint8Array>;
    /** Settles once the connection opened, or fails as it could not. */
    readonly opened: Promise<void>;
    /** Settles once the connection closed. */
    readonly closed: Promise<void>;
    /** Close the connection. */
    readonly close: () => Promise<void>;
    /** Start TLS over a connection connected for it, answering the socket that replaces it. */
    readonly startTls: () => Socket;
    /** Let the process exit while the connection stays open, as Deno's `Conn.unref` does. */
    readonly unref: () => void;
}

/** Where a listener listens and what it accepts, as `Bun.listen` takes it. */
export type SocketListenOptions = (
    | {
          /** The host name it listens at, localhost by default. */
          readonly hostname?: string;
          /** The port it listens at, a free one for zero or none. */
          readonly port?: number;
          /** No Unix socket. */
          readonly unix?: never;
      }
    | {
          /** The Unix socket's path it listens at. */
          readonly unix: string;
          /** No host name. */
          readonly hostname?: never;
          /** No port. */
          readonly port?: never;
      }
) & {
    /** Take an accepted connection. */
    readonly accept: (socket: Socket) => void;
};

/** An open listener of stream sockets. */
export interface SocketListener {
    /** The address it listens at. */
    readonly address: SocketAddress;
    /** Stop listening, closing the connections it accepted. */
    readonly stop: () => Promise<void>;
    /** Let the process exit while it listens, as Deno's `Listener.unref` does. */
    readonly unref: () => void;
}

/** The readable of a socket end, with the controller its connection delivers through. */
export class SocketInbox {
    /** The bytes the end reads. */
    readonly readable: ReadableStream<Uint8Array>;
    /** The controller taking delivered bytes. */
    readonly controller: ReadableStreamDefaultController<Uint8Array>;

    /** Keep a readable and its controller. */
    private constructor(
        readable: ReadableStream<Uint8Array>,
        controller: ReadableStreamDefaultController<Uint8Array>,
    ) {
        this.readable = readable;
        this.controller = controller;
    }

    /** Open an empty inbox, calling back once its reader cancels. */
    static open(cancel: () => void): SocketInbox {
        let started: ReadableStreamDefaultController<Uint8Array> | undefined;
        const readable = new ReadableStream<Uint8Array>({
            start: (controller) => {
                started = controller;
            },
            cancel,
        });

        return new SocketInbox(readable, present(started, "the inbox's controller"));
    }
}

/** Write an address as people read it: its host and port, or the Unix socket's path. */
export function socketName(address: SocketAddress): string {
    return "unix" in address ? address.unix : `${address.hostname}:${address.port}`;
}

/** Refuse TLS toward a Unix socket, which has no server name to verify. */
export function refuseUnixTls(address: SocketAddress, options: ConnectOptions): void {
    if ("unix" in address && (options.secureTransport ?? "off") !== "off") {
        throw new TypeError("a Unix socket connection cannot use TLS");
    }
}
