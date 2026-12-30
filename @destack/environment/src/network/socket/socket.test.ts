import { BlockList } from "node:net";
import { expect, test } from "@destack/test";
import { HostAddress } from "./socket.ts";

test("classify public addresses", () => {
    const hosts = [
        // public names and addresses
        "example.com",
        "8.8.8.8",
        "[2606:4700:4700::1111]",
        "64:ff9b::808:808",

        // loopback and local names, a trailing dot included
        "localhost",
        "localhost.",
        "home.localhost",
        "127.0.0.1",
        "[::1]",
        "[::]",

        // private, shared, link-local, reserved and multicast IPv4
        "0.1.2.3",
        "10.0.0.1",
        "100.64.0.1",
        "169.254.169.254",
        "169.254.43518",
        "0251.0376.0251.0376",
        "012.0.0.1",
        "0xa9fea9fe",
        "2852039166",
        "172.16.0.1",
        "192.168.1.1",
        "198.18.0.1",
        "224.0.0.1",
        "255.255.255.255",

        // IPv4 mapped or translated into IPv6, dotted or in hex
        "[::ffff:127.0.0.1]",
        "[::ffff:7f00:1]",
        "[::ffff:a9fe:a9fe]",
        "64:ff9b::a00:1",

        // unique local, link-local and multicast IPv6, and unreadable addresses
        "[fd00::1]",
        "[fe80::1]",
        "[ff02::1]",
        "[1::2::3]",

        // private IPv4 in a 6to4, Teredo, local NAT64 or translated address
        "2002:7f00:1::1",
        "2002:a9fe:a9fe::1",
        "2001:0:4136:e378:8000:63bf:f5ff:fffe",
        "64:ff9b:1:a00:1::808:808",
        "::ffff:0:7f00:1",

        // site-local, discard, segment routing and documentation IPv6
        "[fec0::1]",
        "[100::1]",
        "[5f00::1]",
        "[2001:db8::1]",
        "[3fff::1]",

        // the first and last global unicast networks
        "[2003::1]",
        "[2a00:1450:400a:80a::200e]",
        "[3ffe::1]",
        "[4000::1]",
    ];

    expect(hosts.map((host) => [host, HostAddress.isPublic(host)])).toEqual([
        ["example.com", true],
        ["8.8.8.8", true],
        ["[2606:4700:4700::1111]", true],
        ["64:ff9b::808:808", true],
        ["localhost", false],
        ["localhost.", false],
        ["home.localhost", false],
        ["127.0.0.1", false],
        ["[::1]", false],
        ["[::]", false],
        ["0.1.2.3", false],
        ["10.0.0.1", false],
        ["100.64.0.1", false],
        ["169.254.169.254", false],
        ["169.254.43518", false],
        ["0251.0376.0251.0376", false],
        ["012.0.0.1", false],
        ["0xa9fea9fe", false],
        ["2852039166", false],
        ["172.16.0.1", false],
        ["192.168.1.1", false],
        ["198.18.0.1", false],
        ["224.0.0.1", false],
        ["255.255.255.255", false],
        ["[::ffff:127.0.0.1]", false],
        ["[::ffff:7f00:1]", false],
        ["[::ffff:a9fe:a9fe]", false],
        ["64:ff9b::a00:1", false],
        ["[fd00::1]", false],
        ["[fe80::1]", false],
        ["[ff02::1]", false],
        ["[1::2::3]", false],
        ["2002:7f00:1::1", false],
        ["2002:a9fe:a9fe::1", false],
        ["2001:0:4136:e378:8000:63bf:f5ff:fffe", false],
        ["64:ff9b:1:a00:1::808:808", false],
        ["::ffff:0:7f00:1", false],
        ["[fec0::1]", false],
        ["[100::1]", false],
        ["[5f00::1]", false],
        ["[2001:db8::1]", false],
        ["[3fff::1]", false],
        ["[2003::1]", true],
        ["[2a00:1450:400a:80a::200e]", true],
        ["[3ffe::1]", true],
        ["[4000::1]", false],
    ]);
});

test("match privateNetworks to isPublic", () => {
    // load HostAddress.privateNetworks into Node's BlockList exactly as the sandbox proxy does
    const blocked = new BlockList();
    for (const cidr of HostAddress.privateNetworks) {
        const [address = "", lengthText = ""] = cidr.split("/");
        blocked.addSubnet(address, Number(lengthText), address.includes(":") ? "ipv6" : "ipv4");
    }
    const isBlocked = (address: string): boolean => {
        if (address.includes(":")) {
            if (blocked.check(address, "ipv6")) {
                return true;
            }
            const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(address);
            if (nat64 !== null) {
                const high = Number.parseInt(nat64[1] ?? "0", 16);
                const low = Number.parseInt(nat64[2] ?? "0", 16);
                const embedded = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

                return blocked.check(embedded, "ipv4");
            }

            return false;
        }

        return blocked.check(address, "ipv4");
    };

    // test boundary edges of IPv4, IPv6, IPv4-mapped IPv6 and NAT64 ranges
    const edges = [
        "0.0.0.0",
        "0.255.255.255",
        "1.0.0.0",
        "9.255.255.255",
        "10.0.0.0",
        "10.255.255.255",
        "11.0.0.0",
        "100.63.255.255",
        "100.64.0.0",
        "100.127.255.255",
        "100.128.0.0",
        "127.0.0.1",
        "169.254.169.254",
        "172.15.255.255",
        "172.16.0.0",
        "172.31.255.255",
        "172.32.0.0",
        "192.0.0.0",
        "192.0.0.255",
        "192.0.1.0",
        "192.168.0.0",
        "192.168.255.255",
        "198.18.0.0",
        "198.19.255.255",
        "198.20.0.0",
        "223.255.255.255",
        "224.0.0.0",
        "255.255.255.255",
        "::",
        "::1",
        "::ffff:8.8.8.8",
        "::ffff:10.0.0.1",
        "::ffff:169.254.169.254",
        "64:ff9b::808:808",
        "64:ff9b::a00:1",
        "1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
        "2000::",
        "2001::1",
        "2001:1ff:ffff::1",
        "2001:200::1",
        "2001:db8::1",
        "2002::1",
        "2003::1",
        "3ffe:ffff::1",
        "3fff::1",
        "4000::1",
        "fc00::1",
        "fe80::1",
        "fec0::1",
        "ff00::1",
    ];

    // generate 500 deterministic random IPv4 and 500 random IPv6 addresses
    let seed = 0x1234_5678;
    const next = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

        return seed;
    };
    const samples = [...edges];
    for (let index = 0; index < 500; index += 1) {
        const value = next();
        samples.push(
            `${(value >>> 24) & 0xff}.${(value >>> 16) & 0xff}.${(value >>> 8) & 0xff}.${value & 0xff}`,
        );
        const groups = Array.from({ length: 8 }, () => (next() & 0xff_ff).toString(16));
        samples.push(groups.join(":"));
    }

    const mismatches = samples.filter(
        (address) => HostAddress.isPublic(address) === isBlocked(address),
    );
    expect(mismatches).toEqual([]);
});
