// Writes ui/app/morningBriefingQueries.ts from morning-queries/*.dql - the queries are edited and run as
// plain DQL files ({FROM} and {TO} for the day, {PREV_FROM} and {PREV_TO} for the same weekday a week
// before, {SAMPLING} for the logs), and the app gets them as
// JSON strings. The doc comment at the top of the TS file is kept as it is.
//   node scripts/gen-morning-queries.mjs          write the file
//   node scripts/gen-morning-queries.mjs --check  fail when the file is out of step with the .dql files
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "ui", "app", "morningBriefingQueries.ts");

// The order the workflow lays the query tasks out in, section by section.
export const QUERY_NAMES = [
  "problems",
  "problem_history",
  "services",
  "log_levels",
  "log_errors",
  "log_baseline",
  "log_error_baseline",
  "host_cpu",
  "process_events",
  "davis_events",
  "deployments",
  "rum",
  "rum_segments",
  "rum_vitals",
  "rum_errors",
  "bizevents",
];

export const readQuery = (name) => readFileSync(join(root, "morning-queries", `${name}.dql`), "utf8").replace(/\r\n/g, "\n").trimEnd();

/** The 7-day log baseline reads ten times sparser than the day: 7 days cost 0.7 of one. */
export const baseSampling = (sampling) => Math.min(10000, sampling * 10);

/** The query for one KST day: 2026-11-28 -> 2026-11-27T15:00:00Z to 2026-11-28T15:00:00Z, compared with 2026-11-21. */
export const forDay = (query, day, sampling) => {
  const start = Date.parse(`${day}T00:00:00+09:00`);
  const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  const values = { FROM: iso(start), TO: iso(start + 864e5), PREV_FROM: iso(start - 7 * 864e5), PREV_TO: iso(start - 6 * 864e5), SAMPLING: String(sampling), BASE_SAMPLING: String(baseSampling(sampling)) };
  return query.replace(/\{(FROM|TO|PREV_FROM|PREV_TO|SAMPLING|BASE_SAMPLING)\}/g, (_, key) => values[key]);
};

export const generate = () => {
  const current = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  const start = current.indexOf("export const MB_QUERIES = {");
  if (start < 0) throw new Error("MB_QUERIES not found in " + target);
  const header = current.slice(0, start);
  const body = QUERY_NAMES.map((name) => `  ${name}: ${JSON.stringify(readQuery(name))},`).join("\n");
  return { current, next: `${header}export const MB_QUERIES = {\n${body}\n} as const;\n\nexport type MbQueryName = keyof typeof MB_QUERIES;\n` };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { current, next } = generate();
  if (process.argv.includes("--check")) {
    if (current !== next) {
      console.error("ui/app/morningBriefingQueries.ts is out of step with morning-queries/*.dql - run npm run gen:morning-queries");
      process.exit(1);
    }
    console.log("morningBriefingQueries.ts matches morning-queries/*.dql");
  } else {
    writeFileSync(target, next);
    console.log(`wrote ${QUERY_NAMES.length} queries to ui/app/morningBriefingQueries.ts`);
  }
}
