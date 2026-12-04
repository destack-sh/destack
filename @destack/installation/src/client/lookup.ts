import {
    type GrantClaim,
    GrantPermission,
    type PermissionReference,
    principal,
} from "@destack/access";
import { SpaceAddress, SpaceName } from "@destack/account/address";
import { RequestedPermission } from "@destack/account/authentication";
import type { Session, UserIdentity } from "@destack/account/client";
import { Account, account, PlacementEndpoint, space, user } from "@destack/account/object";
import { Address, type AddressParts, CallError, Claim, type Location } from "@destack/object";
import { ObjectStoreDescription } from "@destack/object/client";
import { PackageId } from "@destack/package";
import {
    type ViewCategory,
    ViewDescription,
    ViewPresentationPriority,
    ViewPath,
} from "@destack/package/manifest";
import { type Identifier, present, schema, Text } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import {
    TARGET_PARAMETER,
    TOKEN_PARAMETER,
    VIEW_KIND,
    VIEW_PARAMETER,
    PATH_PARAMETER,
    type ViewDeclaration,
    ViewAddress,
} from "@destack/view/declare";
import { InstallationError } from "../error/index.ts";
import { type Installation, installation, InstallationView } from "../object/index.ts";
import registryPackage from "@destack/registry/package";
import { packageObject } from "@destack/registry/object";
import installationPackage from "../package.ts";
import accountPackage from "@destack/account/package";

/** A person's lookup of the universe: what addresses resolve to, and the pages they open. */
export class Lookup {
    /** The person's calls, with their tokens and grants. */
    readonly session: Session<UserIdentity>;
    /** Find where a space is placed, as the host knows it. */
    readonly #locate: (space: Identifier<"space"> | SpaceAddress) => Promise<PlacementEndpoint>;

    /** Look up as a person, finding spaces as the host does. */
    constructor(
        session: Session<UserIdentity>,
        locate: (space: Identifier<"space"> | SpaceAddress) => Promise<PlacementEndpoint>,
    ) {
        this.session = session;
        this.#locate = locate;
    }

    /** Resolve an address a person types to what it locates, a relative one within a space. */
    async resolve(address: Address, within: Identifier<"space"> | undefined): Promise<Location> {
        // read the account: by its handle, else the account of the space the address is read in
        const { account: named, path, state } = Address.parts(address);
        const accounts = this.session.client(accountPackage);
        let accountId: Identifier<"account">;
        let spaceId: Identifier<"space">;
        let below: readonly string[];
        if (named !== undefined) {
            const owner = await accounts.claim.owner(Claim.key(account, "handle", [named]));
            if (owner === null) {
                throw InstallationError.of("ADDRESS_NOT_FOUND", `account '@${named}' not found`);
            }
            accountId = account.identifier(owner.objectId);

            // locate the account itself, which no segment follows
            const [first, ...rest] = path;
            if (first === undefined) {
                const reference = account.reference(owner.owner, accountId);

                return { object: reference, state };
            }

            // read a name as the account's space, else its package, and anything else as its home's
            const home = Account.home(accountId);
            const isName = SpaceName.safeParse(first).success;
            const [found] = isName
                ? await accounts.space.findMany({ scope: accountId, where: { name: first } })
                : [];
            if (found !== undefined) {
                spaceId = space.identifier(found.id);
                below = rest;
            } else if (isName && rest.length === 0) {
                return { object: await this.#package(home, accountId, first, address), state };
            } else {
                spaceId = home;
                below = path;
            }
        } else {
            spaceId = present(within, `the space '${address}' is read in`);
            accountId = account.identifier((await this.#locate(spaceId)).placement.scope);
            below = path;
        }

        // locate the space itself, which no segment follows
        const [segment, ...deeper] = below;
        if (segment === undefined) {
            return { object: space.reference(accountId, spaceId), state };
        }

        // locate an installation of the space by its name, which only an address naming the space reaches
        const place = await this.#locate(spaceId);
        const stack = this.session.client(installationPackage, PlacementEndpoint.host(place));
        const [installed] = SpaceName.safeParse(segment).success
            ? await stack.installation.findMany({ scope: spaceId, where: { name: segment } })
            : [];

        // take the installation at the view and the location below it
        if (installed !== undefined) {
            const [view, ...rest] = deeper;
            const query = new URLSearchParams(state).toString();
            const location = `/${rest.join("/")}${query === "" ? "" : `?${query}`}`;
            const located = {
                ...(view === undefined ? {} : { [VIEW_PARAMETER]: view }),
                ...(location === "/" ? {} : { [PATH_PARAMETER]: location }),
            };

            return { object: installation.reference(spaceId, installed.id), state: located };
        }
        // refuse segments below any other object
        else if (deeper.length > 0) {
            throw InstallationError.of(
                "ADDRESS_NOT_FOUND",
                `address '${address}' is not found: nothing lies below '${segment}'`,
            );
        }
        // take the space's one object the segment identifies or keys
        else {
            return { object: await this.#object(place, segment, address), state };
        }
    }

    /** Find an account's package by its name's claim, read at its home's registry as the caller. */
    async #package(
        home: Identifier<"space">,
        accountId: Identifier<"account">,
        name: string,
        address: Address,
    ): Promise<ObjectReference> {
        // find the package claiming the name within the account
        const key = Claim.key(packageObject, "name", [accountId, name]);
        const claimed = await this.session.client(accountPackage).claim.owner(key);

        // read it at the home's registry as the caller, refusing a missing or hidden one
        const place = await this.#locate(home);
        const registry = this.session.client(registryPackage, PlacementEndpoint.host(place));
        const found =
            claimed === null
                ? undefined
                : await CallError.found(
                      registry.package.get({ scope: home, id: claimed.objectId }),
                  );
        if (found === undefined) {
            throw InstallationError.of(
                "ADDRESS_NOT_FOUND",
                `address '${address}' not found: no space or package of that name`,
            );
        }

        return { packageId: registryPackage.id, type: "package", scope: found.scope, id: found.id };
    }

    /** Find a placed space's one object a segment names: by its typed identifier, else its key. */
    async #object(
        place: PlacementEndpoint,
        segment: string,
        address: Address,
    ): Promise<ObjectReference> {
        // list the types the space's store serves
        const spaceId = place.placement.space;
        const connection = this.session.connection(installationPackage, spaceId, async () =>
            PlacementEndpoint.host(place),
        );
        try {
            const description = await ObjectStoreDescription.read(connection.store);
            const entries = description.packages.flatMap((served) => served.types);
            const types = await Promise.all(
                entries.map((entry) =>
                    description.type({ packageId: entry.packageId, type: entry.type }),
                ),
            );

            // ask the types a typed identifier names, else the keyed and numbered ones
            const identifying = types.filter((type) => type.identifies(segment));
            const candidates =
                identifying.length > 0
                    ? identifying
                    : types.filter(
                          (type) => type.keyed !== undefined || type.numbering !== undefined,
                      );

            // get the object each candidate's get method finds by the segment
            const found = await Promise.all(
                candidates.map(async (type) => {
                    // skip a type without a get method
                    const [get] =
                        Object.entries(type.describeMethods()).find(
                            ([, method]) => method.kind === "get",
                        ) ?? [];
                    if (get === undefined) {
                        return [];
                    }

                    // take the row it finds, none for a segment it does not know
                    const row = await connection
                        .run(type, get, { id: segment })
                        .catch((error: unknown) => {
                            if (CallError.of(error)?.code === "NOT_FOUND") {
                                return undefined;
                            }
                            throw error;
                        });
                    const id = schema.looseObject({ id: schema.string() }).safeParse(row);

                    return id.success
                        ? [{ ...type.typeReference, scope: spaceId, id: id.data.id }]
                        : [];
                }),
            );

            // take the one object, refusing none and several
            const [first, ...others] = found.flat();
            if (first === undefined) {
                throw InstallationError.of("ADDRESS_NOT_FOUND", `address '${address}' not found`);
            } else if (others.length > 0) {
                const kinds = [first, ...others].map((each) => each.type).join(", ");
                throw InstallationError.of(
                    "ADDRESS_INVALID",
                    `address '${address}' is invalid: '${segment}' names objects of '${kinds}', so use a typed identifier`,
                );
            }

            return first;
        } finally {
            connection.close();
        }
    }

    /** Write the shortest address of a location, relative to the space it is read within. */
    async address(location: Location, within: Identifier<"space"> | undefined): Promise<Address> {
        // address a person by the handle of their personal account
        const { object, state } = location;
        if (object.packageId === user.typeReference.packageId && object.type === user.name) {
            const { handle } = await this.session.personal(user.identifier(object.id));

            return Address.of({ account: handle, path: [], state });
        }
        // address an account by its handle
        else if (
            object.packageId === account.typeReference.packageId &&
            object.type === account.name
        ) {
            const items = await this.session.client(accountPackage).account.findMany({
                scope: object.scope,
                where: { id: account.identifier(object.id) },
            });
            const handle = present(items[0], `the account '${object.id}'`).handle;

            return Address.of({ account: handle, path: [], state });
        }

        // address the space the object belongs to, the home by its account alone but below an installation
        const spaceId =
            object.type === space.name
                ? space.identifier(object.id)
                : space.identifier(object.scope);
        const place = await this.#locate(spaceId);
        const origin = SpaceAddress.origin(await this.session.address(place));
        const isHome = spaceId === Account.home(place.placement.scope);
        const spaced = isHome && object.type !== installation.name ? [] : [origin.space];

        // name the installation with its view and location, else write the object's identifier
        // TODO #Incomplete: write an object by its key or numbered identifier where its type has one
        const written =
            object.type === space.name
                ? { path: [], state }
                : object.type === installation.name
                  ? await this.#installationPath(place, object.id, state)
                  : { path: [object.id], state };

        // write it relative within its space
        return within === spaceId && written.path.length > 0
            ? Address.of({ account: undefined, ...written })
            : Address.of({
                  account: origin.handle,
                  ...written,
                  path: [...spaced, ...written.path],
              });
    }

    /** Write the path below a space of an installation, its view and location, with their query. */
    async #installationPath(
        place: PlacementEndpoint,
        id: string,
        state: Location["state"],
    ): Promise<Pick<AddressParts, "path" | "state">> {
        // write the view's address in any space, then keep what lies below the space
        const name = await this.#installationName(place, id);
        const view = state[VIEW_PARAMETER];
        const written = ViewAddress.of({
            space: await this.session.address(place),
            installation: name,
            ...(view === undefined ? {} : { view }),
            path: ViewPath.parse(state[PATH_PARAMETER] ?? "/"),
        });
        const { path, state: query } = Address.parts(written);

        return { path: path.slice(1), state: query };
    }

    /** Read the name of an installation of a placed space. */
    async #installationName(place: PlacementEndpoint, id: string): Promise<string> {
        const stack = this.session.client(installationPackage, PlacementEndpoint.host(place));
        const items = await stack.installation.findMany({
            scope: place.placement.space,
            where: { id: installation.identifier(id) },
        });

        return present(
            present(items[0], `the installation '${id}'`).name,
            `the name of installation '${id}'`,
        );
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
        const place = await this.#locate(Lookup.#space(location));
        const spaceId = place.placement.space;
        const requested = await this.#request(location, further, place);
        const { view, installation: found, delegate, permissions, granted } = requested;
        let grant: GrantClaim;
        if (granted !== undefined && GrantPermission.includes(granted.permissions, permissions)) {
            grant = granted;
        } else if (Lookup.#isDecided(requested, spaceId, this.session.credential.subject)) {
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
        const place = await this.#locate(Lookup.#space(location));
        const view = await this.#view(location, place);
        const origin = await this.origin(view.space, view.installation, place);

        return { url: ViewAddress.url(view, origin), space: place.placement.space };
    }

    /** Write the origin an installation of the space answers at, where the space serves. */
    async origin(address: SpaceAddress, name: string, place: PlacementEndpoint): Promise<string> {
        const universe = await this.session.credential.issuer.universe();

        return universe.installation({ ...SpaceAddress.origin(address), name }, place.url);
    }

    /** Find the view of a category the space serves at a path, the first by installation. */
    async view(address: SpaceAddress, category: ViewCategory, path = "/"): Promise<Address> {
        // take the view of the category among the views the space's installations declare
        const [found] = (await this.views(await this.#locate(address)))
            .filter(({ description }) => description.categories.includes(category))
            .toSorted(
                (left, right) =>
                    Text.compare(left.installation, right.installation) ||
                    Text.compare(left.view, right.view),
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
            view: found.view,
            path: ViewPath.parse(path),
        });
    }

    /** Read the views the space's named installations serve, as its store describes them. */
    async views(place: PlacementEndpoint): Promise<SpaceView[]> {
        // list the store's packages with the views they declare, over a connection closed once it answered
        const connection = this.session.connection(
            installationPackage,
            place.placement.space,
            async () => PlacementEndpoint.host(place),
        );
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

    /** Read the view a location opens: an installation's, else the one presenting its object. */
    async #view(location: Location, place: PlacementEndpoint): Promise<Page> {
        // open an installation at the view its state asks for, else its main view
        const { object, state } = location;
        const address = await this.session.address(place);
        if (
            object.packageId === installation.typeReference.packageId &&
            object.type === installation.name
        ) {
            const name = await this.#installationName(place, object.id);
            const declared = (await this.views(place)).filter((each) => each.installation === name);
            const main = ViewDescription.main(
                Object.fromEntries(declared.map((each) => [each.view, each.description])),
            );
            const view = state[VIEW_PARAMETER] ?? main;
            if (view === undefined) {
                throw InstallationError.of("VIEW_NOT_FOUND", `main view of '${name}' not found`);
            }
            const path = ViewPath.parse(state[PATH_PARAMETER] ?? "/");

            return { space: address, installation: name, view, path };
        }

        // choose the view presenting the object among the views the space serves
        const presented = Lookup.#present(await this.views(place), object, state[VIEW_PARAMETER]);
        const query = new URLSearchParams({ [TARGET_PARAMETER]: JSON.stringify(object) });

        return { space: address, ...presented, path: `/?${query.toString()}` };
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

    /** Choose the view presenting an object most strongly among builds, or the view asked for. */
    static #present(
        views: readonly SpaceView[],
        object: ObjectReference,
        asked: string | undefined,
    ): { readonly installation: string; readonly view: string } {
        // rank each view of the name asked for presenting the object's type
        const presenters = views
            .filter(({ view }) => asked === undefined || view === asked)
            .flatMap(({ installation: name, view, description }) =>
                description.presents
                    .filter(
                        (presented) =>
                            presented.packageId === object.packageId &&
                            presented.type === object.type,
                    )
                    .map((presented) => ({
                        installation: name,
                        view,
                        priority: presented.priority,
                    })),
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
            throw InstallationError.of(
                "PRESENTER_NOT_FOUND",
                `presenter '${missing}' for ${object.type} objects of '${object.scope}' not found`,
            );
        }

        return { installation: chosen.installation, view: chosen.view };
    }
}

/** The page of a view a location opens: its space, installation, view and location within it. */
interface Page {
    /** The space's address. */
    readonly space: SpaceAddress;
    /** The installation's name. */
    readonly installation: string;
    /** The view's name. */
    readonly view: string;
    /** The location within the view. */
    readonly path: ViewPath;
}

/** A view a space's named installation serves, as its store describes it. */
export interface SpaceView {
    /** The installation's name. */
    readonly installation: string;
    /** The view's name. */
    readonly view: string;
    /** The view as its declaration describes it. */
    readonly description: ViewDeclaration;
}
