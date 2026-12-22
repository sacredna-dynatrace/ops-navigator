/**
 * The Security page's S/W 수명주기 reference table, fresh from endoflife.date: one request per product
 * (https://endoflife.date/api/<product>.json), converted to the table's rows by the same code the page
 * judges with. The page keeps the answer in app state and asks again when it is a week old.
 *
 * Runs in the Dynatrace JavaScript runtime because a browser page may not call an outside address. If
 * the tenant limits outbound connections (Settings > General > External requests), endoflife.date must
 * be on its list; otherwise every product fails and the page keeps judging by the bundled table.
 */
import { LIFECYCLE_PRODUCTS, tableFromEndoflife } from "../ui/app/securityLifecycle";

const API = "https://endoflife.date/api/";

type Answer = { asOf: string; tables: Record<string, Record<string, [string | null, string?]>>; failed: Record<string, string> };

export default async function (): Promise<Answer> {
  const tables: Answer["tables"] = {};
  const failed: Answer["failed"] = {};
  await Promise.all(LIFECYCLE_PRODUCTS.map(async (product) => {
    try {
      const response = await fetch(`${API}${product}.json`, { headers: { accept: "application/json" } });
      if (!response.ok) {
        failed[product] = `HTTP ${response.status}`;
        return;
      }
      const rows = tableFromEndoflife(await response.json());
      if (rows) tables[product] = rows;
      else failed[product] = "unexpected answer";
    } catch (reason) {
      failed[product] = reason instanceof Error ? reason.message : String(reason);
    }
  }));
  return { asOf: new Date().toISOString().slice(0, 10), tables, failed };
}
