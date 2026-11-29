import { greet, type Greeting } from "@destack/build-member-library-fixture";

/** Greet the world, through the library. */
export function greetWorld(): Greeting {
    return greet("world");
}
