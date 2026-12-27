import {
    GrantDeclaration,
    type PermissionEntry,
    PermissionReference,
    PermissionSet,
    principal,
    WILDCARD,
} from "@destack/access";
import { ConsentRequest, NORMAL_PERMISSIONS } from "@destack/account/authentication";
import { Account, HOME_INSTALLATION, type Space } from "@destack/account/object";
import { InstallationError } from "@destack/installation/error";
import type { Installation } from "@destack/installation/object";
import { PackageDescription } from "@destack/object";
import type { Identifier } from "@destack/schema";

/** What an installation asks of the person opening it, in the scopes it applies in. */
export class PermissionRequest {
    /** The installation. */
    readonly installation: Installation;
    /** The person. */
    readonly person: Identifier<"user">;
    /** The person's home. */
    readonly home: Identifier<"space">;
    /** The description of the package the installation runs. */
    readonly #package: PackageDescription | undefined;
    /** The installation's space. */
    readonly #space: Space;

    /** Describe a person opening an installation of a space. */
    constructor(
        installation: Installation,
        description: PackageDescription | undefined,
        person: Identifier<"user">,
        space: Space,
    ) {
        // store what is opened, by whom and where
        this.installation = installation;
        this.home = Account.home(Account.personal(person));
        this.#package = description;
        this.person = person;
        this.#space = space;
    }

    /** List what the installation asks on install, everything in the space for a trusted one. */
    install(): PermissionEntry[] {
        const asked = PackageDescription.grants(this.#package, "install").user ?? {};

        return this.#place(
            this.installation.trust === "trusted" ? { ...asked, space: WILDCARD } : asked,
        );
    }

    /** List where the package asks a permission, on install or on use, refusing any other. */
    permission(permission: PermissionReference): PermissionEntry[] {
        // keep the permission where the package asks it
        const key = PermissionReference.key(permission);
        const set =
            GrantDeclaration.merge([
                PackageDescription.grants(this.#package, "install"),
                PackageDescription.grants(this.#package, "use"),
            ]).user ?? {};
        const asked = PermissionSet.only(set, permission);
        if (Object.keys(asked).length === 0) {
            throw InstallationError.of(
                "PERMISSION_DENIED",
                `permission '${key}' is forbidden: never asked by '${this.installation.name}'`,
            );
        }

        return this.#place(asked);
    }

    /** Place asked permissions in the scopes of the person and the space. */
    #place(asked: PermissionSet): PermissionEntry[] {
        // ask as Home in another account's space for the space, and for what every page reads
        const { installation } = this;
        const { scope: accountId } = this.#space;
        const isOwn = accountId === Account.personal(this.person);
        const isGuest = !isOwn && installation.name === HOME_INSTALLATION;
        const set = isGuest ? { ...NORMAL_PERMISSIONS, space: asked.space ?? [] } : asked;
        const granted = PermissionSet.grant(set, {
            space: installation.scope,
            home: [this.person, this.home],
            account: accountId,
            installation: installation.id,
            package: installation.packageId,
        });

        // ask with everything in the space for the space itself, a row of its account
        const itself =
            isGuest && asked.space === WILDCARD ? ConsentRequest.onSpace(this.#space) : [];
        const wanted = [
            ...granted,
            ...itself.map((permission) => ({ within: "account" as const, permission })),
        ];

        // leave out what only an installation in the person's own account may have
        const delegate = principal.installation.reference(installation.scope, installation.id);

        return wanted.filter(
            ({ permission, within }) =>
                isOwn ||
                !ConsentRequest.isPersonal({ delegate, account: accountId }, permission, within),
        );
    }
}
