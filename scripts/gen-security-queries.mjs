// Writes ui/app/securityGenerated.ts: the Security page's and the Security Briefing workflow's DQL
// from security-queries/*.dql ({FROM} {TO} {PREV_FROM} {BASE_FROM} for the windows, {WEB_SAMPLING} and
// {WEB_SOURCES} for the access logs, {SCAN_LIMIT} the cap per query, {PATTERN_MESSAGES} /var/log/messages,
// {AUTH_BUCKETS} the buckets the auth log queries read; pattern_hours.dql's {PATTERN_LINES} is new_patterns.dql's head), LIFECYCLE_QUERY (lifecycle.dql, the page's only), and SECURITY_CORE_JS - ui/app/securitySignals.ts as plain JavaScript for the workflow's
// scripts, so the report and the page judge the same records the same way.
//   node scripts/gen-security-queries.mjs          write the file
//   node scripts/gen-security-queries.mjs --check  fail when the file is out of step
import { transformSync } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "ui", "app", "securityGenerated.ts");

export const QUERY_NAMES = ["web_access", "windows_auth", "linux_auth", "appsec", "hosts", "new_patterns", "web_sources", "pattern_hours"];

/** new_patterns.dql's comparison span: the 3 days before the window, or the window's own length when longer. */
export const BASE_SPAN_MIN = 3 * 86400000;
/** windows_auth.dql's span before the window: 24 hours, or the window's length when longer. */
export const PREV_SPAN_MIN = 86400000;

/** web_access.dql's {WEB_SOURCES}: the file names as DQL strings; none matches nothing. */
export const sourceList = (sources) => (sources.length > 0 ? sources.map((source) => JSON.stringify(String(source))).join(", ") : '""');

const readFile = (name) => readFileSync(join(root, "security-queries", `${name}.dql`), "utf8").replace(/\r\n/g, "\n").trimEnd();

/** The line in new_patterns.dql up to which pattern_hours.dql shares its lines. */
const PATTERN_LINES_END = "// ---- pattern_hours.dql takes the lines above";

/** A query's text; pattern_hours.dql gets new_patterns.dql's lines (without its header) read from FROM. */
export const readQuery = (name) => {
  const query = readFile(name);
  if (name !== "pattern_hours") return query;
  const source = readFile("new_patterns");
  const end = source.indexOf(PATTERN_LINES_END);
  if (end < 0) throw new Error("new_patterns.dql lost its '" + PATTERN_LINES_END + "' line");
  const lines = source.slice(source.indexOf("\nfetch ") + 1, end).trimEnd().replace('from: "{BASE_FROM}"', 'from: "{FROM}"');
  return query.replace("{PATTERN_LINES}", () => lines);
};

/** {AUTH_BUCKETS}: the fetch's bucket list, or nothing for every bucket. Names that are not bucket names are left out. */
export const bucketNames = (value) => String(value ?? "").split(/[\s,]+/).filter((name) => /^[A-Za-z0-9_-]{1,100}$/.test(name));
export const bucketParameter = (value) => {
  const names = bucketNames(value);
  return names.length > 0 ? `, bucket: {${names.map((name) => JSON.stringify(name)).join(", ")}}` : "";
};

/** The queries for one window: from/to as ISO strings; options as the page's settings give them. */
export const forWindow = (query, from, to, webSampling, { scanLimit = 50, webSources = [], patternMessages = false, authBuckets = "" } = {}) => {
  const start = Date.parse(from);
  const end = Date.parse(to);
  const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  const values = { FROM: iso(start), TO: iso(end), PREV_FROM: iso(start - Math.max(PREV_SPAN_MIN, end - start)), BASE_FROM: iso(start - Math.max(BASE_SPAN_MIN, end - start)), WEB_SAMPLING: String(webSampling),
    SCAN_LIMIT: String(scanLimit), SOURCE_SAMPLING: "1000", WEB_SOURCES: sourceList(webSources), PATTERN_MESSAGES: patternMessages ? ', "/var/log/messages"' : "", AUTH_BUCKETS: bucketParameter(authBuckets) };
  return query.replace(/\{(FROM|TO|PREV_FROM|BASE_FROM|WEB_SAMPLING|SCAN_LIMIT|SOURCE_SAMPLING|WEB_SOURCES|PATTERN_MESSAGES|AUTH_BUCKETS)\}/g, (_, key) => values[key]);
};

export const coreJs = () => {
  const source = readFileSync(join(root, "ui", "app", "securitySignals.ts"), "utf8");
  const { code } = transformSync(source, { loader: "ts", format: "esm", target: "es2020", legalComments: "none" });
  // esbuild gathers the exports into one "export { ... };" at the end; the scripts need none of them.
  const plain = code.replace(/^export \{[^}]*\};?\s*$/m, "").replace(/^export (?=(const|function|let|class) )/gm, "");
  if (/^\s*(import|export)\b/m.test(plain)) throw new Error("securitySignals.ts must not import or re-export anything");
  if (plain.includes("{{")) throw new Error("securitySignals.ts compiles to '{{', which the workflow reads as an expression");
  return plain;
};

export const generate = () => {
  let current = "";
  try {
    current = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
  } catch {
    current = "";
  }
  const queries = QUERY_NAMES.map((name) => `  ${name}: ${JSON.stringify(readQuery(name))},`).join("\n");
  // The core is our own source, already scanned for secrets as securitySignals.ts; as one long string
  // its code reads like high-entropy text to no-secrets.
  const next = `/* eslint-disable noSecrets/no-secrets -- generated from ui/app/securitySignals.ts */
/**
 * Generated by scripts/gen-security-queries.mjs from security-queries/*.dql and ui/app/securitySignals.ts
 * - do not edit; run npm run gen:security-queries.
 */
export const SECURITY_QUERIES = {
${queries}
} as const;

export type SecurityQueryName = keyof typeof SECURITY_QUERIES;

/** lifecycle.dql: the page's software lifecycle - kept out of SECURITY_QUERIES, which the briefing carries whole. */
export const LIFECYCLE_QUERY = ${JSON.stringify(readFile("lifecycle"))};

/** ui/app/securitySignals.ts as plain JavaScript, for the Security Briefing workflow's scripts. */
export const SECURITY_CORE_JS = ${JSON.stringify(coreJs())};
`;
  return { current, next };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { current, next } = generate();
  if (process.argv.includes("--check")) {
    if (current !== next) {
      console.error("ui/app/securityGenerated.ts is out of step with security-queries/*.dql or securitySignals.ts - run npm run gen:security-queries");
      process.exit(1);
    }
    console.log("securityGenerated.ts matches security-queries/*.dql and securitySignals.ts");
  } else {
    writeFileSync(target, next);
    console.log(`wrote ${QUERY_NAMES.length} queries and the core script to ui/app/securityGenerated.ts`);
  }
}
