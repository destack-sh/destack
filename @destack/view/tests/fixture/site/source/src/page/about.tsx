import { t } from "@destack/locale";
import { useLocale } from "@destack/view";
import { Page } from "./page.tsx";

/** Render the about page, its title in the page's language. */
export default function About() {
    const locale = useLocale();

    return <Page title={locale().render(t.context("title")`About`)} />;
}
