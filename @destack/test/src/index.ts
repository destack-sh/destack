export {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    expectTypeOf,
    onTestFailed,
    onTestFinished,
    test,
    vi,
} from "vitest";
export { inject } from "./project/inject.ts";
export type { ProvidedContext, TestAnnotation, TestArtifact, TestContext } from "vitest";
export type { TestProject } from "vitest/node";
export { refusal, type Refusal } from "./refusal/index.ts";
export { single } from "./single/index.ts";
export { testOn, testTarget, type TestMatrix } from "./project/index.ts";
export { FILES_VARIABLE, OPEN_SOCKET, OPEN_VARIABLE, SPACE_VARIABLE } from "./config/variable.ts";
