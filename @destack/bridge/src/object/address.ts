/** The scheme of calendar links. */
const CALENDAR_SCHEME = /^webcal:/iu;

/** The start of an address with a scheme. */
const SCHEME = /^[a-z][a-z\d+.-]*:/iu;

/** The maximum address length, as in common browsers and servers. */
const ADDRESS_LENGTH = 2048;

/** Public addresses as a person writes them. */
export const PublicAddress = {
    /** Parse an address, null for one that is not at the default https port or has a password. */
    parse(text: string): URL | null {
        // read each address as https
        const written = text.trim().replace(CALENDAR_SCHEME, "https:");
        const address = SCHEME.test(written) ? written : `https://${written}`;
        const url = address.length > ADDRESS_LENGTH ? null : URL.parse(address);

        // require https on its own port, without a password
        const isAllowed =
            url !== null &&
            url.protocol === "https:" &&
            url.port === "" &&
            url.username === "" &&
            url.password === "";
        if (!isAllowed) {
            return null;
        }
        url.hash = "";

        return url;
    },
} as const;
