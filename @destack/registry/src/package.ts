import { t } from "@destack/locale";
import { defineMount, definePackage } from "@destack/object";
import { RegistryError } from "./error/error.ts";
import { channel, packageObject, reference, release, repository } from "./object/index.ts";

/** The registry protocol: packages, releases, channels, repositories, references and builds. */
export default definePackage({
    title: t.context("title")`Registry`,
    description: t`Publish and resolve packages, releases and channels, and push builds and Git, through the registry a space installs.`,
    icon: "app/packages",
    color: "orange",
    objects: [repository, reference, packageObject, release, channel],
    mounts: [
        defineMount({ name: "builds", path: "/builds" }),
        defineMount({ name: "npm", path: "/.npm" }),
        defineMount({ name: "git", path: "/git" }),
    ],
    errors: RegistryError,
});
