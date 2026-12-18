import { TestDistribution } from "./distribution.ts";
import setup from "./setup.ts";

// warm the distribution builds, layer, space images, and scenario images
await TestDistribution.warm(setup);
