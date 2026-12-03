import { useSettingsV2 } from "@dynatrace-sdk/react-hooks";

/** The app settings schema in settings/schemas/pages.schema.json. */
export const PAGES_SCHEMA_ID = "pages";

export type PageSettings = {
  /** Whether the Starfield page is in the header and its route opens. */
  showStarfield: boolean;
  /** True until the settings came back (or failed), so a hidden page does not flash in the header. */
  isLoading: boolean;
};

/**
 * The environment-wide page switches an administrator sets in the app's settings. Every user reads
 * them (app-settings:objects:read); only users allowed to write app settings can change them.
 *
 * A failed read keeps every page: the settings exist to hide a page on request, and a missing
 * permission or a schema not yet deployed must not take one away from everyone.
 */
export const usePageSettings = (): PageSettings => {
  const { data, isLoading, error } = useSettingsV2({ schemaId: PAGES_SCHEMA_ID });
  const value = data?.items[0]?.value as { showStarfield?: unknown } | undefined;
  return {
    showStarfield: error !== undefined || value?.showStarfield !== false,
    isLoading: isLoading && error === undefined,
  };
};
