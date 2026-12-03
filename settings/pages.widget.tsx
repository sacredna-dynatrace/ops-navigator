import { AppRoot } from "@dynatrace/strato-components/core";
import { FormField, Label, Switch } from "@dynatrace/strato-components/forms";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { appSettingsObjectsClient } from "@dynatrace-sdk/client-app-settings-v2";
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * The Pages settings of Ops Navigator, shown in the Settings app. A schema alone shows nothing
 * there: the Settings app renders an app's settings through a widget like this one.
 *
 * One object for the schema (multiObject: false). Saving needs the user's own permission to write
 * app settings; a user without it gets the error back and the switch returns to the saved value.
 */
const SCHEMA_ID = "pages";

type Saved = { objectId: string; version: string } | null;

const PagesSettingsWidget = () => {
  const [showStarfield, setShowStarfield] = useState(true);
  const [saved, setSaved] = useState<Saved>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "saving">("loading");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const list = await appSettingsObjectsClient.getAppSettingsObjects({ schemaId: SCHEMA_ID, addFields: "value" });
    const item = list.items[0] as { objectId: string; version: string; value?: { showStarfield?: unknown } } | undefined;
    setSaved(item ? { objectId: item.objectId, version: item.version } : null);
    setShowStarfield(item?.value?.showStarfield !== false);
  }, []);

  useEffect(() => {
    load()
      .then(() => setStatus("ready"))
      .catch((error: unknown) => {
        setMessage(`Could not read the settings: ${String((error as Error)?.message ?? error)}`);
        setStatus("ready");
      });
  }, [load]);

  const change = (checked: boolean) => {
    setShowStarfield(checked);
    setStatus("saving");
    setMessage("");
    const value = { showStarfield: checked };
    const request = saved
      ? appSettingsObjectsClient.putAppSettingsObjectByObjectId({ objectId: saved.objectId, optimisticLockingVersion: saved.version, body: { value } })
      : appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId: SCHEMA_ID, value } });
    request
      .then(load)
      .then(() => setMessage("Saved. Users see the change when they next open or reload Ops Navigator."))
      .catch(async (error: unknown) => {
        setMessage(`Not saved: ${String((error as Error)?.message ?? error)}`);
        await load().catch(() => undefined);
      })
      .finally(() => setStatus("ready"));
  };

  return (
    <Flex flexDirection="column" gap={16} alignItems="flex-start">
      <Paragraph>Which Ops Navigator pages appear for everyone in this environment.</Paragraph>
      <FormField>
        <Label>Show the Starfield page</Label>
        <Switch value={showStarfield} onChange={change} disabled={status !== "ready"}>
          {showStarfield ? "Shown" : "Hidden"}
        </Switch>
      </FormField>
      <Paragraph>
        Starfield is the response-time scatter of individual requests; it reads root spans (request names and durations).
        Hidden, it leaves the header and a link to it opens Blast radius instead.
      </Paragraph>
      {message && <Paragraph>{message}</Paragraph>}
    </Flex>
  );
};

// Settings widgets are their own entry point - they mount themselves into `#root`.
const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <AppRoot>
      <PagesSettingsWidget />
    </AppRoot>,
  );
}

export default PagesSettingsWidget;
