import { installation, declaration, installationRevision } from "@destack/installation/object";
import { t } from "@destack/locale";
import { client, space, user } from "@destack/account/object";
import { approval, definePackage } from "@destack/object";
import { command, start } from "./view/view.ts";
import { setting } from "@destack/setting/object";

/** The start page every person's home installs, granted what a start page reads. */
export default definePackage({
    title: t`Start`,
    description: t`Open the start page.`,
    icon: "house",
    color: "gray",
    capabilities: [
        {
            name: "main",
            reason: t`Read your settings, your profile and your spaces`,
            on: "install",
            sandbox: { network: { connect: ["api.example.org"] } },
            grants: {
                user: {
                    // read and change the person's settings, and register and bind the browser as their client
                    home: [
                        setting.permission("read"),
                        setting.permission("write"),
                        client.permission("create"),
                        client.permission("rotate"),
                        client.permission("verify"),
                    ],
                    // read the person's profile
                    universe: [user.permission("read")],
                    // list the account's spaces
                    account: [space.permission("list")],
                    // list, read and open the space's installations, with their revisions and declarations,
                    //  and decide its approvals
                    space: [
                        installation.permission("list"),
                        installation.permission("read"),
                        installation.permission("open"),
                        installationRevision.permission("read"),
                        declaration.permission("read"),
                        approval.permission("read"),
                        approval.permission("decide"),
                    ],
                },
            },
        },
    ],
    views: [start, command],
});
