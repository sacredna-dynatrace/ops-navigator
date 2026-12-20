import { Button } from "@dynatrace/strato-components/buttons";
import { AppRoot } from "@dynatrace/strato-components/core";
import { FormField, Label, NumberInputV2, Switch } from "@dynatrace/strato-components/forms";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Paragraph } from "@dynatrace/strato-components/typography";
import { appSettingsObjectsClient } from "@dynatrace-sdk/client-app-settings-v2";
import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

/**
 * The Security page settings of Ops Navigator, shown in the Settings app: how much each Security page
 * query may read, and whether "patterns not seen before" reads /var/log/messages. The page and the
 * Security Briefing card read them; the customer's administrator decides what the checks may cost.
 *
 * One object for the schema (multiObject: false). Saving needs the user's own permission to write
 * app settings; a user without it gets the error back and the form returns to the saved values.
 */
const SCHEMA_ID = "security";
const DEFAULT_LIMIT = 50;

type Saved = { objectId: string; version: string } | null;
type Value = { scanLimitGB: number; patternMessages: boolean };

const SecuritySettingsWidget = () => {
  const [value, setValue] = useState<Value>({ scanLimitGB: DEFAULT_LIMIT, patternMessages: false });
  const [stored, setStored] = useState<Value>({ scanLimitGB: DEFAULT_LIMIT, patternMessages: false });
  const [saved, setSaved] = useState<Saved>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "saving">("loading");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const list = await appSettingsObjectsClient.getAppSettingsObjects({ schemaId: SCHEMA_ID, addFields: "value" });
    const item = list.items[0] as { objectId: string; version: string; value?: { scanLimitGB?: unknown; patternMessages?: unknown } } | undefined;
    setSaved(item ? { objectId: item.objectId, version: item.version } : null);
    const limit = Number(item?.value?.scanLimitGB);
    const next = { scanLimitGB: Number.isFinite(limit) && limit >= 1 ? limit : DEFAULT_LIMIT, patternMessages: item?.value?.patternMessages === true };
    setValue(next);
    setStored(next);
  }, []);

  useEffect(() => {
    load()
      .then(() => setStatus("ready"))
      .catch((error: unknown) => {
        setMessage(`Could not read the settings: ${String((error as Error)?.message ?? error)}`);
        setStatus("ready");
      });
  }, [load]);

  const valid = Number.isInteger(value.scanLimitGB) && value.scanLimitGB >= 1 && value.scanLimitGB <= 5000;
  const changed = value.scanLimitGB !== stored.scanLimitGB || value.patternMessages !== stored.patternMessages;

  const save = () => {
    setStatus("saving");
    setMessage("");
    const request = saved
      ? appSettingsObjectsClient.putAppSettingsObjectByObjectId({ objectId: saved.objectId, optimisticLockingVersion: saved.version, body: { value } })
      : appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId: SCHEMA_ID, value } });
    request
      .then(load)
      .then(() => setMessage("Saved. Users get the new limit when they next open or reload the Security page."))
      .catch(async (error: unknown) => {
        setMessage(`Not saved: ${String((error as Error)?.message ?? error)}`);
        await load().catch(() => undefined);
      })
      .finally(() => setStatus("ready"));
  };

  return (
    <Flex flexDirection="column" gap={16} alignItems="flex-start">
      <Paragraph>How much log data the Security page may read in this environment. Grail bills log queries by the data they read.</Paragraph>
      <FormField>
        <Label>Scan limit per query (GB)</Label>
        <NumberInputV2 value={value.scanLimitGB} min={1} max={5000} step={1} disabled={status !== "ready"} onChange={(next) => setValue((current) => ({ ...current, scanLimitGB: next ?? DEFAULT_LIMIT }))} />
      </FormField>
      <Paragraph>
        Each query stops after reading this much and the page shows what it read, with a notice that the result may be incomplete.
        The page shows the last 6 hours by default; on a large environment that read about 30 GB over all its queries.
        The Security Briefing card asks for its own limit, since a week reads more.
      </Paragraph>
      <FormField>
        <Label>Include /var/log/messages in &quot;patterns not seen before&quot;</Label>
        <Switch value={value.patternMessages} onChange={(checked) => setValue((current) => ({ ...current, patternMessages: checked }))} disabled={status !== "ready"}>
          {value.patternMessages ? "Included" : "Not included"}
        </Switch>
      </FormField>
      <Paragraph>
        Some Linux distributions write sshd, sudo and audit lines only to /var/log/messages. That file is read whole - on a large environment 15 GB a day,
        read for the window and the 3 days before it. Off, the search reads /var/log/secure and /var/log/auth.log; the other Security signals read /var/log/messages either way.
      </Paragraph>
      <Button variant="emphasized" color="primary" disabled={status !== "ready" || !changed || !valid} onClick={save}>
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
      <SecuritySettingsWidget />
    </AppRoot>,
  );
}

export default SecuritySettingsWidget;
