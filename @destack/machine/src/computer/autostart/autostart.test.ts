import type { OperatingSystem } from "@destack/environment";
import { Health, type HealthState } from "@destack/object/server";
import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { Autostart } from "./autostart.ts";
import { LaunchAgent } from "./launchd.ts";
import { SystemdService } from "./systemd.ts";
import { testSimulation } from "@destack/test/world";
import { testHost } from "@destack/test/host";
import { Uuid } from "@destack/schema";
import { join } from "node:path";

/** A machine directory with native configuration metacharacters. */
const DIRECTORY = '/tmp/destack & "dev" %state';

/** A machine executable with native configuration metacharacters. */
const EXECUTABLE = "/Applications/Destack & Dev.app/Contents/Helpers/destack";

/** Locate the machine's registration on a host of an operating system, with the host. */
async function autostart(os: OperatingSystem) {
    // run on a world whose host reports the operating system, with only the variables the systems read
    const host = {
        os,
        architecture: "arm64",
        version: "1",
        hostname: "host",
        home: "/home/ada",
    } as const;
    const simulation = testSimulation({ seed: 1, start: 0, host });
    const environment = simulation.environment("host");
    const variables = { APPDATA: "C:/Users/ada/AppData/Roaming" };

    const commands = { ...environment, process: { ...environment.process, variables } };

    return { autostart: await Autostart.of(DIRECTORY, commands), commands };
}

test("describe autostart entries", async () => {
    // describe the machine as a launchd agent, a systemd unit and a startup shortcut
    const [mac, gnu, windows] = await Promise.all([
        autostart("darwin"),
        autostart("linux"),
        autostart("win32"),
    ]);
    const darwin = mac.autostart;
    const linux = gnu.autostart;
    expect({
        name: darwin.name,
        paths: [darwin.path, linux.path, windows.autostart.path],
        launchd: new LaunchAgent(darwin.name, DIRECTORY, mac.commands).describe(EXECUTABLE),
        systemd: new SystemdService(linux.name, DIRECTORY, gnu.commands).describe(EXECUTABLE),
        supervised: [darwin.isSupervised, linux.isSupervised, windows.autostart.isSupervised],
    }).toEqual({
        name: linux.name,
        paths: [
            `/home/ada/Library/LaunchAgents/${darwin.name}.plist`,
            `/home/ada/.config/systemd/user/${linux.name}.service`,
            `C:/Users/ada/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/${windows.autostart.name}.lnk`,
        ],
        launchd: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${darwin.name}</string>
<key>ProgramArguments</key><array><string>/Applications/Destack &amp; Dev.app/Contents/Helpers/destack</string><string>--process=machine</string></array>
<key>EnvironmentVariables</key><dict><key>DESTACK_DIRECTORY</key><string>/tmp/destack &amp; &quot;dev&quot; %state</string></dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ExitTimeOut</key><integer>20</integer>
<key>StandardOutPath</key><string>/tmp/destack &amp; &quot;dev&quot; %state/machine.log</string>
<key>StandardErrorPath</key><string>/tmp/destack &amp; &quot;dev&quot; %state/machine.log</string>
</dict></plist>
`,
        systemd: `[Unit]
Description=Destack machine

[Service]
Type=exec
ExecStart=:"/Applications/Destack & Dev.app/Contents/Helpers/destack" "--process=machine"
Environment="DESTACK_DIRECTORY=/tmp/destack & \\"dev\\" %%state"
Restart=on-failure
RestartSec=2
TimeoutStopSec=20

[Install]
WantedBy=default.target
`,
        supervised: [true, true, false],
    });
});

test("describe system systemd units for machine and universe", async () => {
    // render system units for machine and universe processes
    const { commands } = await autostart("linux");
    const machine = new SystemdService("destack-machine", "/var/lib/destack", commands, {
        scope: "system",
        process: "machine",
        environment: {
            DESTACK_CONFIG_FILE: "/etc/destack/machine.json",
        },
    });
    const universe = new SystemdService("destack-universe", "/var/lib/destack", commands, {
        scope: "system",
        process: "universe",
        environment: {
            DESTACK_CONFIG_FILE: "/etc/destack/universe.json",
        },
    });

    expect({
        paths: [machine.path, universe.path],
        machine: machine.describe("/opt/destack/current/bin/destack"),
        universe: universe.describe("/opt/destack/current/bin/destack"),
    }).toEqual({
        paths: [
            "/etc/systemd/system/destack-machine.service",
            "/etc/systemd/system/destack-universe.service",
        ],
        machine: `[Unit]
Description=Destack machine
After=network-online.target local-fs.target
Wants=network-online.target
RequiresMountsFor=/var/lib/destack
StartLimitIntervalSec=0

[Service]
Type=exec
User=destack
Group=destack
WorkingDirectory=/var/lib/destack
ExecStart=:"/opt/destack/current/bin/destack" "--process=machine"
Environment="DESTACK_DIRECTORY=/var/lib/destack"
Environment="DESTACK_CONFIG_FILE=/etc/destack/machine.json"
Restart=always
RestartSec=5
TimeoutStopSec=30
LimitNOFILE=65536
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/destack
Delegate=memory cpu pids
DelegateSubgroup=server

[Install]
WantedBy=multi-user.target
`,
        universe: `[Unit]
Description=Destack universe
After=network-online.target local-fs.target
Wants=network-online.target
RequiresMountsFor=/var/lib/destack
StartLimitIntervalSec=0

[Service]
Type=exec
User=destack
Group=destack
WorkingDirectory=/var/lib/destack
ExecStart=:"/opt/destack/current/bin/destack" "--process=universe"
Environment="DESTACK_DIRECTORY=/var/lib/destack"
Environment="DESTACK_CONFIG_FILE=/etc/destack/universe.json"
Restart=always
RestartSec=5
TimeoutStopSec=30
LimitNOFILE=65536
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=/var/lib/destack
Environment="NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt"
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
`,
    });
});

test.skipIf(testHost().host.os !== "darwin")(
    "start a launchd job again right after its stop",
    async () => {
        // register a job of its own name whose process needs a second to end
        const system = testHost();
        const { files, random, clock } = system;
        const home = await files.makeTemporaryDirectory("destack-launchd-");
        onTestFinished(() => files.remove(home, { recursive: true, force: true }));
        const environment = { ...system, host: { ...system.host, home } };
        await files.mkdir(join(home, "Library/LaunchAgents"), { recursive: true });
        const starts = join(home, "starts");
        const program = join(home, "program");
        await files.writeTextFile(
            program,
            `#!/bin/sh\necho started >> '${starts}'\ntrap 'sleep 1; exit 0' TERM\nwhile :; do sleep 0.1; done\n`,
            { mode: 0o700 },
        );
        const agent = new LaunchAgent(`test.destack.${Uuid.v4(random)}`, home, environment);
        await agent.install(program, join(home, "temporary"));
        onTestFinished(() => agent.stop());
        const count = async () => {
            const text = (await files.exists(starts)) ? await files.readTextFile(starts) : "";

            return text.split("\n").filter((line) => line !== "").length;
        };

        // start it, then stop it twice at once and start it without a wait between
        await agent.start();
        await expect.poll(count).toBe(1);
        const stopping = clock.now();
        await Promise.all([agent.stop(), agent.stop()]);
        const isWaited = clock.now() - stopping >= 1000;
        await agent.start();

        // expect a second process, and a stop of a stopped job to do nothing
        await expect.poll(count).toBe(2);
        await agent.stop();
        await agent.stop();
        expect(isWaited).toBe(true);
    },
);

/** Create a system systemd service with a simulated clock, probe handler and restart counter. */
async function probeService(
    answer: (elapsed: number) => HealthState,
    restarts: (elapsed: number) => string = () => "0",
) {
    // build a simulated linux host whose clock advances on sleep and whose systemctl answers NRestarts
    const { commands } = await autostart("linux");
    let now = 0;
    const clock = Object.assign(commands.clock, {
        now: () => now,
        sleep: async (milliseconds: number) => {
            now += milliseconds;
        },
    });
    const network = Object.assign(commands.network, {
        fetch: async (request: Request | string | URL) =>
            present(
                Health.probe(
                    request instanceof Request ? request : new Request(String(request)),
                    answer(now),
                ),
                "the readiness probe response",
            ),
    });
    const process = Object.assign(commands.process, {
        spawn: () => ({
            pid: 1,
            exited: Promise.resolve(0),
            stdin: undefined,
            stdout: new Response(`${restarts(now)}\n`).body ?? undefined,
            stderr: new Response("").body ?? undefined,
            kill: () => {},
        }),
    });
    const service = new SystemdService(
        "destack-machine",
        "/var/lib/destack",
        { ...commands, clock, network, process },
        { scope: "system", process: "machine" },
    );

    return { service, elapsed: () => now };
}

test("wait through starting until ready", async () => {
    // answer starting for 60 s, then up
    const { service, elapsed } = await probeService((now) =>
        now < 60_000
            ? { status: "starting", reason: "space s1: it starts" }
            : { status: "up", reason: "ok" },
    );

    await service.waitReady("http://127.0.0.1:443/readyz");
    expect(elapsed()).toBe(60_000);
});

test("fail waitReady on down", async () => {
    // fail immediately when the probe reports down
    const { service, elapsed } = await probeService(() => ({
        status: "down",
        reason: "sandbox check failed",
    }));

    await expect(service.waitReady("http://127.0.0.1:443/readyz")).rejects.toThrow(
        "is 'down': 'sandbox check failed'",
    );
    expect(elapsed()).toBe(0);
});

test("fail waitReady on restart", async () => {
    // fail as soon as NRestarts grows during startup
    let calls = 0;
    const { service } = await probeService(
        () => ({ status: "starting", reason: "it starts" }),
        () => (calls++ >= 2 ? "1" : "0"),
    );

    await expect(service.waitReady("http://127.0.0.1:443/readyz")).rejects.toThrow(
        "service 'destack-machine' restarted during startup: '1'",
    );
});

test("fail waitReady on invalid restart count", async () => {
    // fail loudly when systemctl returns a non-numeric restart count
    const { service } = await probeService(
        () => ({ status: "up", reason: "ok" }),
        () => "not-a-number",
    );

    await expect(service.waitReady("http://127.0.0.1:443/readyz")).rejects.toThrow(
        "invalid restart count for 'destack-machine': 'not-a-number'",
    );
});

test("fail waitReady after starting cap", async () => {
    // fail once the 10 minute starting cap expires
    const { service, elapsed } = await probeService(() => ({
        status: "starting",
        reason: "space s1: it starts",
    }));

    await expect(service.waitReady("http://127.0.0.1:443/readyz")).rejects.toThrow(
        "is 'starting': 'space s1: it starts'",
    );
    expect(elapsed()).toBe(599_000);
});
