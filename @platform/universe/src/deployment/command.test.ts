import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { seedPlatform } from "./command.ts";

test("refuse extra arguments to platform seed", async () => {
    // refuse arguments beyond the universe name
    const environment = testSimulation().environment("operator");
    await expect(seedPlatform(environment, ["production", "extra"])).rejects.toThrow(
        "platform seed takes a universe, then nothing more: 'extra'",
    );
});

test("start the user data with a shebang", async () => {
    // extract the indented user_data heredoc from modules/server/server.tf as OpenTofu strips it
    const environment = testHost();
    const serverTfPath = join(dirname(fileURLToPath(import.meta.url)), "modules/server/server.tf");
    const content = await environment.files.readTextFile(serverTfPath);
    const match = /user_data\s*=\s*<<-EOF\n([\s\S]*?)\n\s*EOF/u.exec(content);
    if (match === null) {
        throw new Error("expected user_data <<-EOF heredoc in modules/server/server.tf");
    }
    const rawLines = (match[1] ?? "").split("\n");
    const nonEmpty = rawLines.filter((line) => line.trim().length > 0);
    const minIndent = Math.min(...nonEmpty.map((line) => /^ */u.exec(line)?.[0].length ?? 0));
    const rendered = rawLines
        .map((line) => line.slice(Math.min(minIndent, line.length)))
        .join("\n")
        .replaceAll(/\$\{[^}]+\}/gu, "placeholder");

    // assert #!/bin/bash starts at byte 0 (no leading spaces) and syntax-check with bash -n
    const firstLine = rendered.split("\n")[0];
    const temporary = await environment.files.makeTemporaryDirectory("destack-userdata-");
    const scriptPath = join(temporary, "user_data.sh");
    try {
        await environment.files.writeTextFile(scriptPath, rendered);
        const child = environment.process.spawn(["bash", "-n", scriptPath], {
            stdout: "pipe",
            stderr: "pipe",
        });
        const exitCode = await child.exited;
        expect({ firstLine, exitCode }).toEqual({
            firstLine: "#!/bin/bash",
            exitCode: 0,
        });
    } finally {
        await environment.files.remove(temporary, { recursive: true, force: true });
    }
});
