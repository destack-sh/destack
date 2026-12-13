import { copyRequest } from "@destack/environment";
import { OriginPath } from "@destack/package";

/** The path a host mounts each package under. */
const MOUNTED = /^\/(package-[^/]+)(\/.*)?$/u;

/** The path a machine serves each space under. */
const SPACE = /^\/spaces\/([^/]+)(\/.*)?$/u;

/** The path where a machine takes calls to its computer's device. */
const DEVICE = /^\/devices\/([^/]+)(\/.*)?$/u;

/** The path where a machine takes calls to each installation it serves. */
const INSTALLED = /^\/spaces\/([^/]+)\/installations\/([^/]+)(\/.*)?$/u;

/** A scope: the universe, or an identifier such as `space-<uuid>`. */
const SCOPE_SEGMENT =
    /^(?:universe|[a-z][a-z0-9]*(?:-[a-z0-9]+)*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;

/** The paths hosts serve packages at, one mount per package. */
export const PackageMount = {
    /** Build the path a package is mounted at. */
    path(packageId: string): `/${string}` {
        return `/${packageId}`;
    },

    /** Build the URL of a package on a host's origin. */
    url(origin: string, packageId: string): string {
        return new URL(PackageMount.path(packageId), origin).href;
    },

    /** Split a path into the mounted package and the path below its mount. */
    parse(pathname: string): { readonly packageId: string; readonly path: string } | undefined {
        const [, packageId, path] = MOUNTED.exec(pathname) ?? [];

        return packageId === undefined ? undefined : { packageId, path: path ?? "/" };
    },

    /** Split a request into the mounted package and the request below its mount. */
    of(request: Request): { readonly packageId: string; readonly request: Request } | undefined {
        // find the mount the path selects
        const url = new URL(request.url);
        const mounted = PackageMount.parse(url.pathname);
        if (mounted === undefined) {
            return undefined;
        }

        // take the request below the mount
        url.pathname = mounted.path;

        return { packageId: mounted.packageId, request: copyRequest(request, {}, url.href) };
    },
};

/** The same-origin path of a scope, below which a page calls its packages. */
export const ScopePath = {
    /** Write a scope's path, such as `/.destack/space-<uuid>`, the packages' mounts below it. */
    of(scope: string): `${typeof OriginPath.root}/${string}` {
        return `${OriginPath.root}/${scope}`;
    },

    /** Write the path of a package's mount below a scope's path, where its store serves. */
    package(scope: string, packageId: string): string {
        return `${ScopePath.of(scope)}${PackageMount.path(packageId)}`;
    },

    /** Read the scope a path addresses and the path below it, absent for another reserved path. */
    parse(pathname: string): { readonly scope: string; readonly path: string } | undefined {
        // take the first segment below the root as a scope, refusing the other reserved names
        if (!pathname.startsWith(`${OriginPath.root}/`)) {
            return undefined;
        }
        const [scope = "", ...rest] = pathname.slice(OriginPath.root.length + 1).split("/");

        return SCOPE_SEGMENT.test(scope) ? { scope, path: `/${rest.join("/")}` } : undefined;
    },
};

/** The paths machines serve their spaces at, one per space. */
export const SpaceMount = {
    /** Build the path a space is served at. */
    path(spaceId: string): `/spaces/${string}` {
        return `/spaces/${spaceId}`;
    },

    /** Build the URL of a space on the endpoint of the machine serving it. */
    url(endpoint: string, spaceId: string): string {
        return new URL(SpaceMount.path(spaceId), endpoint).href;
    },

    /** Split a path into the space and the path below its mount, absent outside any space. */
    parse(pathname: string): { readonly spaceId: string; readonly path: string } | undefined {
        const [, spaceId, path] = SPACE.exec(pathname) ?? [];

        return spaceId === undefined ? undefined : { spaceId, path: path ?? "/" };
    },
};

/** The paths where machines take calls to the local objects of their computer's device. */
export const DeviceMount = {
    /** Build the path a device's local objects are served at. */
    path(deviceId: string): `/devices/${string}` {
        return `/devices/${deviceId}`;
    },

    /** Split a path into the device and the path below its mount, absent outside any device. */
    parse(pathname: string): { readonly deviceId: string; readonly path: string } | undefined {
        const [, deviceId, path] = DEVICE.exec(pathname) ?? [];

        return deviceId === undefined ? undefined : { deviceId, path: path ?? "/" };
    },
};

/** The paths where machines take calls to their installations. */
export const InstallationMount = {
    /** Build the path an installation of a space is served at, by its identifier or its name. */
    path(spaceId: string, installation: string): `/spaces/${string}/installations/${string}` {
        return `${SpaceMount.path(spaceId)}/installations/${installation}`;
    },

    /** Build the URL of an installation on its machine's endpoint. */
    url(endpoint: string, spaceId: string, installation: string): string {
        return new URL(InstallationMount.path(spaceId, installation), endpoint).href;
    },

    /** Split a request into the space, the installation and the request below its mount. */
    of(
        request: Request,
    ):
        | { readonly spaceId: string; readonly installation: string; readonly request: Request }
        | undefined {
        // find the space and the installation the path selects
        const url = new URL(request.url);
        const [, spaceId, installation, path] = INSTALLED.exec(url.pathname) ?? [];
        if (spaceId === undefined || installation === undefined) {
            return undefined;
        }

        // take the request below the mount
        url.pathname = path ?? "/";

        return { spaceId, installation, request: copyRequest(request, {}, url.href) };
    },
};
