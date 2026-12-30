import type { OperatingSystem } from "@destack/environment";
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
AmbientCapabilities=CAP_NET_BIND_SERVICE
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
AmbientCapabilities=CAP_NET_BIND_SERVICE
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
