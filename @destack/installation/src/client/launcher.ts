import {
    type GrantClaim,
    GrantPermission,
    type PermissionReference,
    principal,
} from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { RequestedPermission } from "@destack/account/authentication";
import type { Session, UserIdentity } from "@destack/account/client";
import { PlacementEndpoint, space } from "@destack/account/object";
import { Address, Location, type ViewPage } from "@destack/object";
import { type ObjectConnection, ObjectStoreDescription } from "@destack/object/client";
import objectPackage from "@destack/object/package";
import { PackageId } from "@destack/package";
import { type ViewCategory, ViewPath } from "@destack/package/manifest";
import { type Identifier, Ordinal, present } from "@destack/schema";
import { Subject } from "@destack/sync";
import {
    TOKEN_PARAMETER,
    VIEW_KIND,
    ViewAddress,
    type ViewAddressParts,
} from "@destack/view/declare";
import { InstallationError } from "../error/index.ts";
import { type Installation, InstallationView } from "../object/index.ts";
import installationPackage from "../package.ts";

/** Launch a person's pages: the view that shows a location, under their grant, at its origin. */
export class Launcher {
    /** The person's calls, with their tokens and grants. */
    readonly session: Session<UserIdentity>;
    /** Find where a space is placed, as the host knows it. */
    readonly #locate: (space: Identifier<"space"> | SpaceAddress) => Promise<PlacementEndpoint>;

    /** Launch as a person, finding spaces as the host does. */
    constructor(
        session: Session<UserIdentity>,
        locate: (space: Identifier<"space"> | SpaceAddress) => Promise<PlacementEndpoint>,
    ) {
        this.session = session;
        this.#locate = locate;
    }

    /** Open a location's view under the person's grant, with what its calls further request. */
    async open(
        location: Location,
        further: readonly PermissionReference[] = [],
    ): Promise<{
        readonly url: string;
        readonly target: Identifier<"installation">;
        readonly space: Identifier<"space">;
    }> {
        // use the person's grant including what the view asks, growing it once they decided already
        const place = await this.#locate(Launcher.#space(location));
        const spaceId = place.placement.space;
        const requested = await this.#request(location, further, place);
        const { view, installation: found, delegate, permissions, granted } = requested;
        let grant: GrantClaim;
        if (granted !== undefined && GrantPermission.includes(granted.permissions, permissions)) {
            grant = granted;
        } else if (Launcher.#isDecided(requested, spaceId, this.session.credential.subject)) {
            grant = await this.session.grant(delegate, permissions);
        }
        // ask the person otherwise, each permission as they read it
        else {
            throw InstallationError.of(
                "GRANT_DENIED",
                `${view.space} '${view.installation}' is forbidden: asks the person for a grant`,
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
            partition: spaceId,
            grants: [grant.id],
        });
        const origin = await this.origin(view.space, view.installation, place);
        const url = new URL(ViewAddress.url(view, origin));
        url.searchParams.set(TOKEN_PARAMETER, token);

        return { url: url.href, target: found.id, space: spaceId };
    }

    /** Address the page of the view a location opens at its origin, in the space it opens in. */
    async url(
        location: Location,
    ): Promise<{ readonly url: string; readonly space: Identifier<"space"> }> {
        // find where the space runs, then the view the location opens there
        const place = await this.#locate(Launcher.#space(location));
        const view = await this.#view(location, place);
        const origin = await this.origin(view.space, view.installation, place);

        return { url: ViewAddress.url(view, origin), space: place.placement.space };
    }

    /** Write the origin an installation of the space answers at, where the space serves. */
    async origin(address: SpaceAddress, name: string, place: PlacementEndpoint): Promise<string> {
        const universe = await this.session.credential.issuer.universe();

        return universe.installation({ ...SpaceAddress.origin(address), name }, place.url);
    }

    /** List the views each named installation's build declares. */
    static async #views(store: ObjectConnection["store"]) {
        // read the description, then each installation's views from its build
        const description = await ObjectStoreDescription.read(store);
        const installed = description.packages.flatMap((served) =>
            served.installation === null ? [] : [{ served, name: served.installation.name }],
        );
        const listed = await Promise.all(
            installed.map(async ({ served, name }) =>
                (await description.declarations(served, VIEW_KIND)).map((declared) => ({
                    installation: name,
                    ...declared,
                })),
            ),
        );

        return listed.flat();
    }

    /** Find the view of a category the space serves at a path, the first by installation. */
    async view(address: SpaceAddress, category: ViewCategory, path = "/"): Promise<Address> {
        // list the views the space's named installations declare
        const place = await this.#locate(address);
        const connection = this.session.connection(objectPackage, place.placement.space, async () =>
            PlacementEndpoint.host(place),
        );
        const views = await Launcher.#views(connection.store).finally(() => connection.close());

        // take the view of the category, the first by installation and name
        const [found] = views
            .filter(({ description: declared }) => declared.categories.includes(category))
            .toSorted(
                (left, right) =>
                    Ordinal.compare(left.installation, right.installation) ||
                    Ordinal.compare(left.name, right.name),
            );
        if (found === undefined) {
            throw InstallationError.of(
                "VIEW_NOT_FOUND",
                `'${category}' view of '${address}' not found`,
            );
        }

        return ViewAddress.of({
            space: address,
            installation: found.installation,
            view: found.name,
            path: ViewPath.parse(path),
        });
    }

    /** Resolve the view a location opens, and what it asks the person to lend. */
    async #request(
        location: Location,
        further: readonly PermissionReference[],
        place: PlacementEndpoint,
    ) {
        // find the view the location opens, then the installation by its name
        const spaceId = place.placement.space;
        const view = await this.#view(location, place);
        const stack = this.session.client(installationPackage, PlacementEndpoint.host(place));
        const items = await stack.installation.findMany({
            scope: spaceId,
            where: { name: view.installation },
        });
        const [found] = items;
        if (found === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${view.installation}' of '${view.space}' not found`,
            );
        }

        // open its view, and describe what they lend the installation and what its calls request
        const opened = InstallationView.parse(
            await stack.installation.open({
                scope: spaceId,
                id: found.id,
                view: view.view,
                path: view.path,
            }),
        );
        const delegate = principal.installation.reference(spaceId, found.id);
        const requested = await Promise.all(
            further.map((permission) =>
                stack.installation.request({ scope: spaceId, id: found.id, permission }),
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

    /** Find the page of a view a location opens in its space, with the location's state. */
    async #view(location: Location, place: PlacementEndpoint): Promise<Required<ViewAddressParts>> {
        // ask the space's store for the page that shows it
        const spaceId = place.placement.space;
        const connection = this.session.connection(objectPackage, spaceId, async () =>
            PlacementEndpoint.host(place),
        );
        const page: ViewPage = await connection.store
            .page({ scope: spaceId, location })
            .finally(() => connection.close());

        // place it at the space's address, with the location's state as its query
        const query = new URLSearchParams(location.state).toString();
        const address = await this.session.spaceAddress(spaceId, this.#locate);

        return {
            space: address,
            installation: page.installation,
            view: page.view,
            path: ViewPath.parse(query === "" ? page.path : `${page.path}?${query}`),
        };
    }

    /** Read the space a location opens in: a space itself, else the space holding the object. */
    static #space(location: Location): Identifier<"space"> {
        const { object } = location;

        return space.identifier(object.type === space.name ? object.id : object.scope);
    }

    /** Report whether a person decided a view's grant already. */
    static #isDecided(
        requested: {
            readonly installation: Pick<Installation, "createdBy">;
            readonly home: Identifier<"space">;
            readonly permissions: readonly GrantPermission[];
        },
        spaceId: Identifier<"space">,
        person: Subject,
    ): boolean {
        // decide for an installation in the person's home or one they installed
        const installer = present(requested.installation.createdBy, "the installer");
        const isOwn = spaceId === requested.home || Subject.same(installer, person);

        // decide for a view reaching only its space, where it sees what the person sees
        const isWithinSpace = requested.permissions.every((entry) => entry.scope === spaceId);

        return isOwn || isWithinSpace;
    }
}
