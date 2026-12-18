import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { UniverseError } from "./error/error.ts";

/** The universe package: the universe's store and followed catalogue. */
export default definePackage({
    title: t.context("title")`Universe`,
    description: t`Run a universe: the account, object, setting and universe packages over one store at one origin.`,
    icon: "app/universe",
    color: "purple",
    errors: UniverseError,
});
