import { t } from "@destack/locale";
import { principal } from "@destack/access";
import { BUILD_STORE_TABLES } from "@destack/build/table";
import { defineMount, definePackage } from "@destack/object";
import { catalog, declaration, module, symbol } from "./object/graph.ts";
import {
    backup,
    backupBlob,
    build,
    compile,
    deployment,
    installation,
    installationRevision,
    instance,
    restore,
    route,
    snapshot,
    socket,
    transfer,
    reading,
    usage,
} from "./object/index.ts";
import { InstallationError } from "./error/error.ts";
import { account } from "@destack/account/object";

/** The path of the space-move data plane below the stack package's mount. */
export const HANDOFF_PATH = "/handoff";

/** The path of machines' build uploads below the stack package's mount. */
export const PUSH_PATH = "/push";

/** The path of installations' handler sessions below the stack package's mount. */
export const HANDLER_PATH = "/handlers";

/** The path of the files of backups below the stack package's mount. */
export const EXPORT_PATH = "/exports";

/** The end of the name of a space's file. */
export const EXPORT_EXTENSION = ".destack";

/** The day that an export adds to a name, and the numbers of further files with it. */
const EXPORT_SUFFIX = /(?:-\d{4}-\d{2}-\d{2}(?:-\d+)?)?(?: ?\(\d+\))?(?:\.destack)?$/iu;

/** Read the title of a space from the name of its file. */
export function exportTitle(name: string): string {
    return name.replace(EXPORT_SUFFIX, "");
}

/** The handle spaces serve their stack through, and machines and people call it by. */
export default definePackage({
    title: t.context("title")`Stack`,
    description: t`Install apps in a space with their dependencies, and apply their resources, bindings and deployments.`,
    icon: "layers",
    color: "orange",
    objects: [
        installation,
        installationRevision,
        deployment,
        instance,
        transfer,
        snapshot,
        restore,
        backup,
        build,
        ...compile.objects,
        route,
        socket,
        module,
        declaration,
        symbol,
        catalog,
        reading,
        usage,
    ],
    // the index of the space's builds and the blobs of its backups, beside its objects
    tables: [...BUILD_STORE_TABLES, backupBlob],
    mounts: [
        defineMount({ name: "handoff", path: HANDOFF_PATH, callers: [principal.machine] }),
        defineMount({ name: "push", path: PUSH_PATH, callers: [principal.machine] }),
        defineMount({ name: "handler", path: HANDLER_PATH, callers: [principal.installation] }),
        defineMount({ name: "export", path: EXPORT_PATH, callers: [principal.user] }),
    ],
    capabilities: [
        {
            name: "main",
            reason: t`Add, update and remove apps in this space`,
            on: "install",
            grants: {
                // install, change and uninstall the space's declared and installed packages, as reconciling them does
                space: {
                    space: [
                        installation.permission("create"),
                        installation.permission("write"),
                        installation.permission("delete"),
                        installation.permission("control"),
                        installation.permission("approve"),
                    ],
                },
            },
        },
        {
            name: "publish",
            reason: t`Publish your builds under your account`,
            on: "use",
            grants: { user: { account: [account.permission("publish")] } },
        },
    ],
    errors: InstallationError,
});
