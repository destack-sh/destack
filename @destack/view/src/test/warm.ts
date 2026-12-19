import { present } from "@destack/schema";
import { testHost } from "@destack/test/host";
import { ScenarioServer } from "./memory.ts";

// warm the given package's scenario page and its dependencies in the shared build store
await ScenarioServer.warm(
    present(testHost().process.arguments[0], "the package directory to warm"),
);
