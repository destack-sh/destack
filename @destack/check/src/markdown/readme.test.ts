import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { Toolchain } from "../toolchain/index.ts";
import { Readme } from "./readme.ts";

test("read TypeScript listings", () => {
    const markdown = [
        "# @destack/mail",
        "",
        "```ts",
        'export const outbound = defineMail({ name: "outbound" });',
        "```",
        "",
        "```sh",
        "destack install @destack/mail",
        "```",
        "",
        "```ts no_run",
        "const smtp = new SmtpTransport(client, { from });",
        "```",
        "",
    ].join("\n");

    expect(Readme.listings(markdown)).toEqual([
        { language: "ts", body: 'export const outbound = defineMail({ name: "outbound" });\n' },
        { language: "ts", body: "const smtp = new SmtpTransport(client, { from });\n" },
    ]);
});

test("require a README of libraries alone", async () => {
    // write an app and a library, neither with a README
    const host = testHost();
    const write = async (role: string) => {
        const directory = await host.files.makeTemporaryDirectory(`readme-${role}-`);
        onTestFinished(() => host.files.remove(directory, { recursive: true }));
        const definition = {
            $schema: "https://destack.app/schemas/2026.9.0/destack.json",
            id: "package-01a20874-9902-72d2-82c8-45c26af8a821",
            role,
            language: "typescript",
            runtimes: ["browser"],
        };
        await host.files.writeTextFile(`${directory}/destack.json`, JSON.stringify(definition));

        return directory;
    };
    const app = await write("app");
    const library = await write("library");

    // check the app's absent listings, and refuse the library
    const checked = await Readme.check(app, Toolchain.workspace(), host);
    const refused = await Readme.check(library, Toolchain.workspace(), host).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect({ checked, refused }).toEqual({
        checked: { code: 0, stdout: "", stderr: "" },
        refused: `package '${library}' is invalid: missing README.md`,
    });
});
