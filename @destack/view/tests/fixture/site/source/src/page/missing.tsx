import { httpStatus } from "@destack/view";
import { Page } from "./page.tsx";

/** Render the missing page, answering not found. */
export default function Missing() {
    httpStatus(404);

    return <Page title="Missing" />;
}
