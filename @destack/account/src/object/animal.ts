import type { Icon } from "@destack/object";
import { pick } from "@destack/schema";

/** A glyph of the icon set, as an icon names it. */
type Glyph = Extract<Icon, { readonly icon: unknown }>;

/** The animals people start with, each a face or shape that reads from one feature. */
const ANIMALS = [
    "axolotl",
    "badger",
    "bear",
    "beaver",
    "capybara",
    "cat",
    "chameleon",
    "chick",
    "crocodile",
    "dog",
    "dragon",
    "elephant",
    "fox",
    "frog",
    "giraffe",
    "hamster",
    "hedgehog",
    "highland-cow",
    "hippo",
    "koala",
    "lemur",
    "lion",
    "llama",
    "manta-ray",
    "moose",
    "narwhal",
    "octopus",
    "otter",
    "owl",
    "panda",
    "parrot",
    "peacock",
    "penguin",
    "platypus",
    "pufferfish",
    "rabbit",
    "raccoon",
    "ram",
    "red-panda",
    "rhino",
    "seal",
    "shark",
    "sheep",
    "skunk",
    "sloth",
    "t-rex",
    "tiger",
    "unicorn",
    "walrus",
    "whale",
    "wolf",
    "zebra",
] as const satisfies readonly Glyph["icon"][];

/** An animal a person starts with as their picture. */
export const Animal = {
    /** Pick the animal of a person by their id, the same one each time it is asked. */
    of(userId: string): (typeof ANIMALS)[number] {
        return pick(ANIMALS, userId);
    },
};
