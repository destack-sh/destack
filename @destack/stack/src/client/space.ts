import {
    type GrantClaim,
    GrantPermission,
    type PermissionReference,
    principal,
} from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { RequestedPermission } from "@destack/account/authentication";
import type { Session, UserIdentity } from "@destack/account/client";
import type { PlacementEndpoint } from "@destack/account/object";
import { createClient, ObjectStoreDescription } from "@destack/object/client";
import { PackageId } from "@destack/package";
import {
    type ViewCategory,
    ViewDescription,
    ViewPresentationPriority,
} from "@destack/package/manifest";
import { type Identifier, type schema, Text } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    type Address,
    TARGET_PARAMETER,
    TOKEN_PARAMETER,
    VIEW_KIND,
    ViewAddress,
} from "@destack/view/declare";
import { StackError } from "../error/index.ts";
import { type Installation, InstallationView } from "../object/index.ts";
import stackPackage from "../package.ts";

/** The origin of a client before the machine it calls, never resolving (RFC 2606). */
const UNRESOLVED_ORIGIN = "https://unresolved.invalid";

/** A person's connection to one space where it is placed: its views, and the pages they open. */
export class Space {
    /** The person's calls, with their tokens and grants. */
    readonly session: Session<UserIdentity>;
    /** Where the space is placed and the machine serving it. */
    readonly place: PlacementEndpoint;
    /** The space's address: its name and its account's handle. */
    readonly address: SpaceAddress;

    /** Connect a person to a space where it is placed. */
    constructor(session: Session<UserIdentity>, place: PlacementEndpoint, address: SpaceAddress) {
        this.session = session;
        this.place = place;
        this.address = address;
    }

    /** The space's identifier. */
    get id(): Identifier<"space"> {
        return this.place.placement.space;
    }

    /** Open a view under the person's grant, with what its page's calls further request. */
    async open(
        address: Address,
        further: readonly PermissionReference[] = [],
    ): Promise<{
        readonly url: string;
        readonly target: Identifier<"installation">;
        readonly space: Identifier<"space">;
    }> {
        // use the person's grant including what the view asks, growing it once they decided already
        const requested = await this.#request(address, further);
        const { view, installation: found, delegate, permissions, granted } = requested;
        let grant: GrantClaim;
        if (granted !== undefined && GrantPermission.includes(granted.permissions, permissions)) {
            grant = granted;
        } else if (this.#isDecided(requested)) {
            grant = await this.session.grant(delegate, permissions);
        }
        // ask the person otherwise, each permission as they read it
        else {
            throw StackError.of(
                "GRANT_DENIED",
                `${view.space} '${view.installation}' is forbidden: it asks the person for a grant`,
                {
                    data: {
                        delegate,
                        installation: view.installation,
                        package: requested.opened.package,
                        space: view.space,
                        permissions: requested.described,
                    },
                },
            );
        }

        // exchange the person's token for the installation's package acting under the grant in the space
        const token = await this.session.credential.token(PackageId.parse(found.packageId), {
            partition: this.id,
            grants: [grant.id],
        });
        const url = new URL(ViewAddress.url(view, await this.origin(view.installation)));
        url.searchParams.set(TOKEN_PARAMETER, token);

        return { url: url.href, target: found.id, space: this.id };
    }

    /** Address the page of a view, or of the view presenting an object, at its origin. */
    async url(address: Address): Promise<string> {
        const view = await this.#view(address);

        return ViewAddress.url(view, await this.origin(view.installation));
    }

    /** Write the origin an installation of the space answers at, where the space serves. */
    async origin(installation: string): Promise<string> {
        const universe = await this.session.credential.issuer.universe();

        return universe.installation(
            { ...SpaceAddress.origin(this.address), name: installation },
            this.place.url,
        );
    }

    /** Find the view of a category the space serves at a path, the first by installation. */
    async view(category: ViewCategory, path = "/"): Promise<ViewAddress> {
        // take the view of the category among the views the space's installations declare
        const [found] = (await this.views())
            .filter(({ description }) => description.categories.includes(category))
            .toSorted(
                (left, right) =>
                    Text.compare(left.installation, right.installation) ||
                    Text.compare(left.view, right.view),
            );
        if (found === undefined) {
            throw StackError.of(
                "VIEW_NOT_FOUND",
                `'${category}' view of '${this.address}' not found`,
            );
        }

        return { space: this.address, installation: found.installation, view: found.view, path };
    }

    /** Read the views the space's named installations serve, as its store describes them. */
    async views(): Promise<SpaceView[]> {
        // list the store's packages with the views they declare, over a connection closed once it answered
        const connection = this.session.connection(stackPackage, this.id, async () => this.place);
        const description = await ObjectStoreDescription.read(connection.store, {
            kinds: [VIEW_KIND],
        }).finally(() => connection.close());

        return description.packages.flatMap((served) => {
            const name = served.installation?.name;

            return name === undefined
                ? []
                : description.declarations(served, VIEW_KIND).map((declared) => ({
                      installation: name,
                      view: declared.name,
                      description: declared.description,
                  }));
        });
    }

    /** Resolve a view, or the view presenting an object, and what it asks the person to lend. */
    async #request(address: Address, further: readonly PermissionReference[]) {
        // find the view the address opens, then the installation by its name
        const view = await this.#view(address);
        const stack = createClient(
            stackPackage,
            {
                url: UNRESOLVED_ORIGIN,
                fetch: (request: Request) =>
                    this.session.send(request, stackPackage.id, this.place),
            },
            this.session.environment,
        );
        const { items } = await stack.installation.list({
            scope: this.id,
            where: { name: view.installation },
        });
        const [found] = items;
        if (found === undefined) {
            throw StackError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${view.installation}' of '${view.space}' not found`,
            );
        }

        // open its view, and describe what they lend the installation and what its calls request
        const opened = InstallationView.parse(
            await stack.installation.open({
                scope: this.id,
                id: found.id,
                view: view.view,
                path: view.path,
            }),
        );
        const delegate = principal.installation.reference(this.id, found.id);
        const requested = await Promise.all(
            further.map((permission) =>
                stack.installation.request({ scope: this.id, id: found.id, permission }),
            ),
        );
        const described = [...opened.permissions, ...requested.flat()];
        const permissions = described.map((permission) =>
            RequestedPermission.permission(permission),
        );
        const granted = await this.session.granted(delegate);

        return {
            view,
            opened,
            described,
            installation: found,
            home: opened.home,
            delegate,
            permissions,
            granted,
        };
    }

    /** Read the view an address opens: the one it asks for, else the one presenting its object. */
    async #view(address: Address): Promise<ViewAddress> {
        // take the addressed view
        if (!("object" in address)) {
            return address;
        }

        // choose the view presenting the object among the views the space serves
        const presented = Space.#present(await this.views(), address.object, address.view);
        const query = new URLSearchParams({ [TARGET_PARAMETER]: JSON.stringify(address.object) });

        return { space: address.space, ...presented, path: `/?${query.toString()}` };
    }

    /** Report whether a person decided a view's grant already. */
    #isDecided(requested: {
        readonly installation: Pick<
            Installation,
            "createdByPackageId" | "createdByType" | "createdByScope" | "createdById"
        >;
        readonly home: Identifier<"space">;
        readonly permissions: readonly GrantPermission[];
    }): boolean {
        // decide for an installation in the person's home or one they installed
        const installer = ObjectReference.at("createdBy", requested.installation);
        const person = this.session.credential.subject;
        const isOwn = this.id === requested.home || Subject.same(installer, person);

        // decide for a view reaching only its space, where it sees what the person sees
        const isWithinSpace = requested.permissions.every((entry) => entry.scope === this.id);

        return isOwn || isWithinSpace;
    }

    /** Choose the view presenting an object most strongly among builds, or the view asked for. */
    static #present(
        views: readonly SpaceView[],
        object: ObjectReference,
        asked: string | undefined,
    ): { readonly installation: string; readonly view: string } {
        // rank each view of the name asked for presenting the object's type
        const presenters = views
            .filter(({ view }) => asked === undefined || view === asked)
            .flatMap(({ installation, view, description }) =>
                description.presents
                    .filter(
                        (presented) =>
                            presented.packageId === object.packageId &&
                            presented.type === object.type,
                    )
                    .map((presented) => ({ installation, view, priority: presented.priority })),
            );

        // choose the strongest, refusing none
        const [chosen] = presenters.toSorted(
            (left, right) =>
                ViewPresentationPriority.compare(left.priority, right.priority) ||
                Text.compare(left.installation, right.installation) ||
                Text.compare(left.view, right.view),
        );
        if (chosen === undefined) {
            const missing = asked === undefined ? "no view" : `no view ${asked}`;
            throw StackError.of(
                "PRESENTER_NOT_FOUND",
                `presenter '${missing}' for ${object.type} objects of '${object.scope}' not found`,
            );
        }

        return { installation: chosen.installation, view: chosen.view };
    }
}

/** A view a space's named installation serves, as its store describes it. */
export interface SpaceView {
    /** The installation's name. */
    readonly installation: string;
    /** The view's name. */
    readonly view: string;
    /** The view as its declaration describes it. */
    readonly description: schema.Infer<typeof ViewDescription.declaration>;
}
