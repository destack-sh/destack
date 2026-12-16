import type { Profile } from "@destack/update/release";
import { InstallationOrigin, SpaceAddress, SpaceOrigin } from "@destack/account/address";
import { Address } from "@destack/object";
import { TOKEN_PARAMETER, ViewAddress } from "@destack/view/declare";

/** The deep links to addresses under a universe's desktop scheme. */
export class Link {
    /** The URL scheme the system routes to the profile's desktop: its command. */
    readonly scheme: string;

    /** Write and read links under a scheme. */
    constructor(scheme: string) {
        this.scheme = scheme;
    }

    /** Write and read the links of a profile's desktop. */
    static of(profile: Profile): Link {
        return new Link(profile.command);
    }

    /** Read the address of a link, or nothing for a link of another scheme. */
    parse(href: string): Address | undefined {
        // require this universe's scheme, then read the address after it
        const prefix = `${this.scheme}:`;
        const address = href.startsWith(prefix)
            ? Address.safeParse(href.slice(prefix.length))
            : undefined;

        return address?.success === true ? address.data : undefined;
    }

    /** Read the name an address shows under: its installation for a page, else the address. */
    static title(address: Address): string {
        return ViewAddress.from(address)?.installation ?? address;
    }

    /** Read the page a location shows on an origin below a domain. */
    static view(url: URL, domain?: string): Address | undefined {
        // drop the launch token
        const search = new URLSearchParams(url.search);
        search.delete(TOKEN_PARAMETER);
        const query = search.size === 0 ? "" : `?${search.toString()}`;
        const path = `${url.pathname}${query}`;

        // read the origin's space or installation
        const space = SpaceOrigin.parse(url.hostname, domain);
        const origin = InstallationOrigin.parse(url.hostname, domain);

        // read a path of the space's shell
        if (space !== undefined && space.branch === undefined) {
            const page = ViewAddress.at(SpaceAddress.of(space), path);

            return page === undefined ? undefined : ViewAddress.of(page);
        }
        // read a path of an installation
        else if (
            origin !== undefined &&
            origin.branch === undefined &&
            origin.digest === undefined
        ) {
            const page = ViewAddress.safeParse({
                space: SpaceAddress.of(origin),
                installation: origin.name,
                path,
            });

            return page.success ? ViewAddress.of(page.data) : undefined;
        }
        // refuse a branch's or a digest's origin
        else {
            return undefined;
        }
    }

    /** Read the page a location shows on an origin beside another: its scheme, port and domain. */
    static beside(origin: URL, url: URL): Address | undefined {
        // read the domain below the origin's label, requiring a label, its scheme and its port
        const dot = origin.hostname.indexOf(".");
        const isBeside = dot !== -1 && url.protocol === origin.protocol && url.port === origin.port;

        return isBeside ? Link.view(url, origin.hostname.slice(dot + 1)) : undefined;
    }

    /** Write the link of an address. */
    format(address: Address): string {
        return `${this.scheme}:${address}`;
    }
}
