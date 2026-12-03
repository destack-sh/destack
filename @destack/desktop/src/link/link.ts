import type { Profile } from "@destack/update/release";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { Address } from "@destack/object";
import { TOKEN_PARAMETER, ViewAddress, ViewAddressParts } from "@destack/view/declare";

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

    /** Read the name an address shows under: its installation for a view, else the address. */
    static title(address: Address): string {
        return ViewAddress.parts(address)?.installation ?? address;
    }

    /** Read the view a location shows on its installation's origin below a domain. */
    static view(url: URL, domain?: string): Address | undefined {
        // read the host's installation
        const origin = InstallationOrigin.parse(url.hostname, domain);
        if (origin === undefined || origin.branch !== undefined || origin.digest !== undefined) {
            return undefined;
        }

        // split the view from its location, dropping the launch token
        const [, view = "", ...rest] = url.pathname.split("/");
        const search = new URLSearchParams(url.search);
        search.delete(TOKEN_PARAMETER);
        const query = search.size === 0 ? "" : `?${search.toString()}`;
        const parts = ViewAddressParts.safeParse({
            space: SpaceAddress.of(origin),
            installation: origin.name,
            ...(view === "" ? {} : { view }),
            path: `/${rest.join("/")}${query}`,
        });

        return parts.success ? ViewAddress.of(parts.data) : undefined;
    }

    /** Read the view a location shows on an origin beside another: its scheme, port and domain. */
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
