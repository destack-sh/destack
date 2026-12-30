import { onTestFinished } from "@destack/test";

/** Mark the page as inside or outside its person's gesture until the test finishes. */
export function activate(isActive: boolean): void {
    Object.defineProperty(navigator, "userActivation", { value: { isActive }, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "userActivation"));
}
