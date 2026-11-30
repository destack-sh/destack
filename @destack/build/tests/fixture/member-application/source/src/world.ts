import { greet, type Greeting } from "@example/build-member-library";

/** Greet the world, through the library. */
export function greetWorld(): Greeting {
    return greet("world");
}
