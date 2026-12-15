import { httpStatus, useLocale } from "@destack/view";
import { ViewState } from "@destack/view/declare";
import { Page } from "./page.tsx";

/** Render the missing page in the page's language, answering not found. */
export default function Missing() {
    const locale = useLocale();
    httpStatus(404);

    return <Page title={locale().render(ViewState.describe("not-found").title)} />;
}
