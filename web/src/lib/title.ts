import { useEffect } from "react";

export const SITE_NAME = "Media Scan";
/** The home page's title, as in index.html. */
export const HOME_TITLE = "Media Scan for Parents";

/** "<page> – Media Scan", or the home page's title for none. */
export const pageTitle = (page: string | null | undefined) => (page ? `${page} – ${SITE_NAME}` : HOME_TITLE);

/** Sets the browser tab's title for the page showing: the page first, then the site's name. */
export function usePageTitle(page: string | null | undefined) {
  useEffect(() => {
    document.title = pageTitle(page);
  }, [page]);
}
