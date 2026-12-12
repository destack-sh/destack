import type { Crypto } from "@destack/environment";
import { Derivation, type Deriver } from "@destack/identity";

/** The bytes of an installation root: a 256-bit secret. */
const ROOT_BYTES = 32;

/** The label an installation's root derives under from its space's identity. */
const INSTALLATION_ROOT_LABEL = "@destack/object/installation-root";

/** The root an installation's secrets and keys derive from, rooted in its space's identity. */
export const InstallationRoot = {
    /** Derive an installation's root from its space's identity, as its host does. */
    derive(space: Pick<Deriver, "derive">, installation: string): Promise<Uint8Array<ArrayBuffer>> {
        return space.derive({ label: INSTALLATION_ROOT_LABEL, context: installation });
    },

    /** Open an installation's root as the deriver of its keys, on an environment's WebCrypto. */
    async open(root: Uint8Array<ArrayBuffer>, crypto: Crypto): Promise<Deriver> {
        if (root.length !== ROOT_BYTES) {
            throw new TypeError(`an installation root has ${ROOT_BYTES} bytes, not ${root.length}`);
        }

        return Derivation.of(await Derivation.root(root, crypto), crypto);
    },

    /** Derive and open an installation's root on first use, reusing it thereafter. */
    lazy(space: Pick<Deriver, "derive">, installation: string, crypto: Crypto): Deriver {
        // derive once on the first call, clearing a failed derivation so a retry can succeed
        let opened: Promise<Deriver> | undefined;
        const open = () => {
            if (opened === undefined) {
                opened = InstallationRoot.derive(space, installation)
                    .then((bytes) => InstallationRoot.open(bytes, crypto))
                    .catch((error: unknown) => {
                        opened = undefined;
                        throw error;
                    });
            }

            return opened;
        };

        return {
            derive: async (label) => (await open()).derive(label),
            derivePrivateKey: async (label) => (await open()).derivePrivateKey(label),
        };
    },
};
