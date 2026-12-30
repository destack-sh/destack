import { expect, test } from "@destack/test";
import { Forwarded, HostAddress } from "./index.ts";

test("roundtrip RFC 7239 forms", () => {
    // read the RFC's examples and a quoted escape, skipping by and unknown parameters
    const parsed = [
        Forwarded.parse('for="_gazonk"'),
        Forwarded.parse('For="[2001:db8:cafe::17]:4711"'),
        Forwarded.parse("for=192.0.2.60;proto=http;by=203.0.113.43"),
        Forwarded.parse("for=192.0.2.43, for=198.51.100.17"),
        Forwarded.parse('host="notes--ada.destack.space";proto=https;secret="a\\"b"'),
        Forwarded.parse(null),
    ];

    // write a quoted IPv6 node and a token host, and read them back
    const written = Forwarded.format([
        { for: "[2001:db8::1]", host: "example.com", proto: "https" },
    ]);

    expect({ parsed, written, read: Forwarded.parse(written) }).toEqual({
        parsed: [
            [{ for: "_gazonk" }],
            [{ for: "[2001:db8:cafe::17]:4711" }],
            [{ for: "192.0.2.60", proto: "http" }],
            [{ for: "192.0.2.43" }, { for: "198.51.100.17" }],
            [{ host: "notes--ada.destack.space", proto: "https" }],
            [],
        ],
        written: 'for="[2001:db8::1]";host=example.com;proto=https',
        read: [{ for: "[2001:db8::1]", host: "example.com", proto: "https" }],
    });
});

test("replace a client's own header", () => {
    // send a forged header, then replace it as a front door does
    const request = new Request("https://example.com/", {
        headers: { forwarded: "for=10.0.0.1;host=other.example" },
    });
    const replaced = Forwarded.replace(request, { for: "192.0.2.43" });

    expect([Forwarded.first(replaced), replaced.headers.get("forwarded")]).toEqual([
        { for: "192.0.2.43" },
        "for=192.0.2.43",
    ]);
});

test("restore the forwarded host", () => {
    // forward a client's request to a machine's own host, and send another directly
    const forwarded = new Request(
        "http://eu-central--platform.destack.computer/bucket-1?list-type=2",
        {
            headers: { forwarded: "for=192.0.2.43;host=s3--x.destack.space;proto=https" },
        },
    );
    const direct = new Request("http://s3--x.localhost:4102/bucket-1");
    const restored = Forwarded.restore(forwarded);

    expect([
        Forwarded.host(forwarded),
        Forwarded.host(direct),
        restored.url,
        restored.headers.get("host"),
        Forwarded.restore(direct) === direct,
    ]).toEqual([
        "s3--x.destack.space",
        "s3--x.localhost:4102",
        "https://s3--x.destack.space/bucket-1?list-type=2",
        "s3--x.destack.space",
        true,
    ]);
});

test("trust local peers' headers", () => {
    // receive one forged header from each kind of peer
    const received = ["127.0.0.1", "::ffff:127.0.0.2", "::1", "192.0.2.43", "2001:db8::1"].map(
        (peer) => {
            const sent = new Request("https://example.com/", {
                headers: { forwarded: "for=10.0.0.1" },
            });

            return Forwarded.first(
                Forwarded.receive(sent, peer, (each) => HostAddress.isLoopback(each)),
            );
        },
    );

    expect(received).toEqual([
        { for: "10.0.0.1" },
        { for: "10.0.0.1" },
        { for: "10.0.0.1" },
        { for: "192.0.2.43" },
        { for: "2001:db8::1" },
    ]);
});

test("keep the last local hop", () => {
    const appended = new Request("https://example.com/", {
        headers: { forwarded: "for=10.0.0.1;host=forged.example, for=192.0.2.43" },
    });
    const received = Forwarded.receive(appended, "127.0.0.1", (peer) =>
        HostAddress.isLoopback(peer),
    );

    expect(received.headers.get("forwarded")).toBe("for=192.0.2.43");
});

test("recognize local hosts", () => {
    expect(
        [
            "localhost",
            "notes.space.localhost",
            "127.0.0.1",
            "127.8.0.3",
            "[::1]",
            "localhost.example",
            "192.0.2.43",
            "example.com",
        ].map((name) => HostAddress.isLoopbackName(name)),
    ).toEqual([true, true, true, true, true, false, false, false]);
});

test("count clients by address", () => {
    expect(
        [
            "192.0.2.43",
            "192.0.2.43:4711",
            "[2001:db8:cafe:17:1::9]:4711",
            "2001:db8:cafe:17::1",
            "::ffff:192.0.2.7",
        ].map((address) => HostAddress.network(address)),
    ).toEqual([
        "192.0.2.43",
        "192.0.2.43",
        "2001:db8:cafe:17::/64",
        "2001:db8:cafe:17::/64",
        "192.0.2.7",
    ]);
});

test("read cf-connecting-ip from Cloudflare peers alone, dropping forged Forwarded", () => {
    // build a request carrying both Forwarded and cf-connecting-ip, and one missing cf-connecting-ip
    const both = new Request("http://127.0.0.1/tasks", {
        headers: {
            forwarded: "for=10.0.0.9;host=evil.example;proto=http",
            "cf-connecting-ip": "198.51.100.7",
            "x-forwarded-proto": "https",
            host: "tasks.destack.space",
        },
    });
    const missing = new Request("http://127.0.0.1/tasks", {
        headers: { forwarded: "for=10.0.0.9;host=evil.example" },
    });
    // check Cloudflare with both headers, Cloudflare without header, loopback, and untrusted peer
    const fromCloudflare = Forwarded.first(
        Forwarded.receive(
            both,
            "173.245.48.1",
            (peer) => HostAddress.isLoopback(peer),
            (peer) => peer === "173.245.48.1",
        ),
    );
    const fromCloudflareMissing = Forwarded.first(
        Forwarded.receive(
            missing,
            "173.245.48.1",
            (peer) => HostAddress.isLoopback(peer),
            (peer) => peer === "173.245.48.1",
        ),
    );
    const fromLoopback = Forwarded.first(
        Forwarded.receive(
            both,
            "127.0.0.1",
            (peer) => HostAddress.isLoopback(peer),
            (peer) => peer === "173.245.48.1",
        ),
    );
    const fromUntrusted = Forwarded.first(
        Forwarded.receive(
            both,
            "203.0.113.9",
            (peer) => HostAddress.isLoopback(peer),
            (peer) => peer === "173.245.48.1",
        ),
    );

    expect({
        fromCloudflare,
        fromCloudflareMissing,
        fromLoopback,
        fromUntrusted,
    }).toEqual({
        fromCloudflare: { for: "198.51.100.7", host: "tasks.destack.space", proto: "https" },
        fromCloudflareMissing: { for: "173.245.48.1" },
        fromLoopback: { for: "10.0.0.9", host: "evil.example", proto: "http" },
        fromUntrusted: { for: "203.0.113.9" },
    });
});
