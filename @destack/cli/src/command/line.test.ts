import { expect, test } from "@destack/test";
import { COMPLETE } from "../device/completion.ts";
import { CommandLine } from "./line.ts";

test("send only a noun's words to the machine", () => {
    // send nouns and their verbs, keep root commands, flags, the version and completion here
    const lines = [
        ["cards"],
        ["--space", "home", "card", "create", "--title", "Plans"],
        ["card", "--help"],
        ["login"],
        ["whoami", "--json"],
        ["new", "app"],
        ["--help"],
        ["--version"],
        ["cards", "--version"],
        [COMPLETE, "car"],
        [],
    ];
    expect(lines.map((words) => [words.join(" "), CommandLine.read(words).isNoun])).toEqual([
        ["cards", true],
        ["--space home card create --title Plans", true],
        ["card --help", true],
        ["login", false],
        ["whoami --json", false],
        ["new app", false],
        ["--help", false],
        ["--version", false],
        ["cards --version", false],
        [`${COMPLETE} car`, false],
        ["", false],
    ]);
});
