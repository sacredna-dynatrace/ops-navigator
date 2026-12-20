import { Button } from "@dynatrace/strato-components/buttons";
import { AppRoot } from "@dynatrace/strato-components/core";
import { FormField, Label, NumberInputV2, Switch } from "@dynatrace/strato-components/forms";
import { Divider, Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph } from "@dynatrace/strato-components/typography";
import { appSettingsObjectsClient } from "@dynatrace-sdk/client-app-settings-v2";
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * Every Ops Navigator setting in one Settings app entry. A schema alone shows nothing there: the
 * Settings app renders an app's settings through a widget like this one, and this one widget edits
 * two schemas, kept apart so values saved before they shared a widget still apply:
 * - pages (settings/schemas/pages.schema.json): which pages appear, read by usePageSettings.ts
 * - security (settings/schemas/security.schema.json): what the Security page may read, read by useSecuritySettings.ts
 *
 * One object per schema (multiObject: false). One Save button writes only the schemas that changed.
 * Saving needs the user's own permission to write app settings; a user without it gets the error
 * back and the form returns to the saved values.
 */
const DEFAULT_LIMIT = 50;

type Saved = { objectId: string; version: string } | null;
type Pages = { showStarfield: boolean };
type Security = { scanLimitGB: number; patternMessages: boolean };
type Item<T> = { objectId: string; version: string; value?: Partial<Record<keyof T, unknown>> } | undefined;

const DEFAULT_PAGES: Pages = { showStarfield: true };
const DEFAULT_SECURITY: Security = { scanLimitGB: DEFAULT_LIMIT, patternMessages: false };

const errorText = (error: unknown) => String((error as Error)?.message ?? error);

async function readFirst<T>(schemaId: string): Promise<Item<T>> {
  const list = await appSettingsObjectsClient.getAppSettingsObjects({ schemaId, addFields: "value" });
  return list.items[0] as Item<T>;
}

function write(schemaId: string, saved: Saved, value: Pages | Security) {
  return saved
    ? appSettingsObjectsClient.putAppSettingsObjectByObjectId({ objectId: saved.objectId, optimisticLockingVersion: saved.version, body: { value } })
    : appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId, value } });
}

const OpsNavigatorSettingsWidget = () => {
  const [pages, setPages] = useState<Pages>(DEFAULT_PAGES);
  const [storedPages, setStoredPages] = useState<Pages>(DEFAULT_PAGES);
  const [savedPages, setSavedPages] = useState<Saved>(null);
  const [security, setSecurity] = useState<Security>(DEFAULT_SECURITY);
  const [storedSecurity, setStoredSecurity] = useState<Security>(DEFAULT_SECURITY);
  const [savedSecurity, setSavedSecurity] = useState<Saved>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "saving">("loading");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const [pageItem, securityItem] = await Promise.all([readFirst<Pages>("pages"), readFirst<Security>("security")]);
    setSavedPages(pageItem ? { objectId: pageItem.objectId, version: pageItem.version } : null);
    const nextPages = { showStarfield: pageItem?.value?.showStarfield !== false };
    setPages(nextPages);
    setStoredPages(nextPages);
    setSavedSecurity(securityItem ? { objectId: securityItem.objectId, version: securityItem.version } : null);
    const limit = Number(securityItem?.value?.scanLimitGB);
    const nextSecurity = { scanLimitGB: Number.isFinite(limit) && limit >= 1 ? limit : DEFAULT_LIMIT, patternMessages: securityItem?.value?.patternMessages === true };
    setSecurity(nextSecurity);
    setStoredSecurity(nextSecurity);
  }, []);

  useEffect(() => {
    load()
      .then(() => setStatus("ready"))
      .catch((error: unknown) => {
        setMessage(`Could not read the settings: ${errorText(error)}`);
        setStatus("ready");
      });
  }, [load]);

  const valid = Number.isInteger(security.scanLimitGB) && security.scanLimitGB >= 1 && security.scanLimitGB <= 5000;
  const pagesChanged = pages.showStarfield !== storedPages.showStarfield;
  const securityChanged = security.scanLimitGB !== storedSecurity.scanLimitGB || security.patternMessages !== storedSecurity.patternMessages;
  const disabled = status !== "ready";

  const save = () => {
    setStatus("saving");
    setMessage("");
    const writes = [
      ...(pagesChanged ? [write("pages", savedPages, pages)] : []),
      ...(securityChanged ? [write("security", savedSecurity, security)] : []),
    ];
    Promise.all(writes)
      .then(load)
      .then(() => setMessage("Saved. Users see the change when they next open or reload Ops Navigator."))
      .catch(async (error: unknown) => {
        setMessage(`Not saved: ${errorText(error)}`);
        await load().catch(() => undefined);
      })
      .finally(() => setStatus("ready"));
  };

  return (
    <Flex flexDirection="column" gap={16} alignItems="flex-start">
      <Paragraph>Ops Navigator settings for everyone in this environment.</Paragraph>

      <Heading level={4}>Pages</Heading>
      <FormField>
        <Label>Show the Starfield page</Label>
        <Switch value={pages.showStarfield} onChange={(checked) => setPages({ showStarfield: checked })} disabled={disabled}>
          {pages.showStarfield ? "Shown" : "Hidden"}
        </Switch>
      </FormField>
      <Paragraph>
        Starfield is the response-time scatter of individual requests; it reads root spans (request names and durations).
        Hidden, it leaves the header and a link to it opens Blast radius instead.
      </Paragraph>

      <Divider />

      <Heading level={4}>Security page</Heading>
      <Paragraph>How much log data the Security page may read in this environment. Grail bills log queries by the data they read.</Paragraph>
      <FormField>
        <Label>Scan limit per query (GB)</Label>
        <NumberInputV2 value={security.scanLimitGB} min={1} max={5000} step={1} disabled={disabled} onChange={(next) => setSecurity((current) => ({ ...current, scanLimitGB: next ?? DEFAULT_LIMIT }))} />
      </FormField>
      <Paragraph>
        Each query stops after reading this much and the page shows what it read, with a notice that the result may be incomplete.
        The page shows the last 6 hours by default; on a large environment that read about 30 GB over all its queries.
        The Security Briefing card asks for its own limit, since a week reads more.
      </Paragraph>
      <FormField>
        <Label>Include /var/log/messages in &quot;patterns not seen before&quot;</Label>
        <Switch value={security.patternMessages} onChange={(checked) => setSecurity((current) => ({ ...current, patternMessages: checked }))} disabled={disabled}>
          {security.patternMessages ? "Included" : "Not included"}
        </Switch>
      </FormField>
      <Paragraph>
        Some Linux distributions write sshd, sudo and audit lines only to /var/log/messages. That file is read whole - on a large environment 15 GB a day,
        read for the window and the 3 days before it. Off, the search reads /var/log/secure and /var/log/auth.log; the other Security signals read /var/log/messages either way.
      </Paragraph>

      <Button variant="emphasized" color="primary" disabled={disabled || !(pagesChanged || securityChanged) || !valid} onClick={save}>
        {status === "saving" ? "Saving…" : "Save"}
      </Button>
      {message && <Paragraph>{message}</Paragraph>}
    </Flex>
  );
};

// Settings widgets are their own entry point - they mount themselves into `#root`.
const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <AppRoot>
      <OpsNavigatorSettingsWidget />
    </AppRoot>,
  );
}

export default OpsNavigatorSettingsWidget;
