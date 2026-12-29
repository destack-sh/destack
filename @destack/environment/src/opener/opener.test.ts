import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import type { OperatingSystem } from "../host/host.ts";
import { ProcessError } from "../process/error.ts";
import type { Process } from "../process/process.ts";
import { ProcessOpener } from "./opener.ts";

/** The address each test opens. */
const ADDRESS = "https://destack.test/sign-in?state=1";

/** Open the address with some variables, listing the commands run in place of a browser. */
async function open(variables: Process["variables"], os: OperatingSystem, code = 0) {
    // record each command and exit with the code
    await using simulation = testSimulation();
    const { process } = simulation.environment("test");
    const commands: (readonly string[])[] = [];
    const opener = new ProcessOpener(
        {
            variables,
            spawn: (command, options) => {
                commands.push(command);

                return process.spawn(["/bin/sh", "-c", `exit ${code}`], options);
            },
        },
        os,
    );
    await opener.openUrl(ADDRESS);

    return commands;
}

test("open a URL in BROWSER", async () => {
    // run the variable's executable on each operating system
    for (const os of ["darwin", "linux", "win32"] as const) {
        expect(await open({ BROWSER: "/opt/my browser" }, os)).toEqual([
            ["/opt/my browser", ADDRESS],
        ]);
    }

    // run the operating system's command without one
    expect(await open({ BROWSER: "" }, "darwin")).toEqual([["/usr/bin/open", ADDRESS]]);
    expect(await open({}, "linux")).toEqual([["xdg-open", ADDRESS]]);
});

test("refuse a failed browser", async () => {
    const refused = ProcessError.of(
        "PROCESS_BROKEN",
        `the opener exited with code 3 for '${ADDRESS}'`,
    );
    await expect(open({ BROWSER: "/bin/browser" }, "darwin", 3)).rejects.toEqual(refused);
});
