// Checks the Morning Briefing template before a push, with the very code the workflow runs.
//   npm run test:morning                                   check the template and the saved results
//   npm run test:morning -- --live <context> [--day YYYY-MM-DD] [--sampling 100]
//                                                          run every query with dtctl for that KST day
//                                                          (default: yesterday), save, then check
// What it checks:
// 1. morningBriefingQueries.ts matches morning-queries/*.dql (scripts/gen-morning-queries.mjs).
// 2. The workflow builds: task positions, no "{{" in a script (the workflow would read it as an
//    expression), no double quote in the language line (it sits in a Jinja string).
// 3. Every saved result set (morning-tests/fixtures/<set>/) renders in both languages without
//    undefined/NaN/[object Object] - the briefing as the notebook would show it, in tmp/morning-check.
// 4. The AI summary check keeps a summary with the candidates' numbers and drops one with a new number.
// Saved results are tenant data and stay out of git (.gitignore).
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { baseSampling, forDay, generate, QUERY_NAMES, readQuery } from "./gen-morning-queries.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = join(root, "tmp", "morning-check");
const fixtures = join(root, "morning-tests", "fixtures");
mkdirSync(work, { recursive: true });

let failures = 0;
const fail = (message) => {
  failures++;
  console.error("  FAIL " + message);
};
const ok = (message) => console.log("  ok   " + message);
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
};

// 0. --live: run the queries for one day and save the results.
const context = argument("--live");
if (context) {
  const listed = JSON.parse(execFileSync("dtctl", ["config", "get-contexts", "-o", "json"], { encoding: "utf8" }));
  const contexts = Array.isArray(listed) ? listed : (listed.result ?? []);
  const environment = contexts.find((entry) => entry.Name === context)?.Environment ?? context;
  const set = argument("--name") ?? environment.replace(/^https?:\/\//, "").split(".")[0];
  const kstNow = new Date(Date.now() + 9 * 3600000);
  const day = argument("--day") ?? new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate() - 1)).toISOString().slice(0, 10);
  const sampling = Number(argument("--sampling") ?? 100);
  console.log(`Running the queries for ${day} (KST) on ${environment} (dtctl --context ${context}), log sampling ${sampling}`);
  const target = join(fixtures, set);
  mkdirSync(target, { recursive: true });
  const start = Date.parse(`${day}T00:00:00+09:00`);
  const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  writeFileSync(join(target, "window.json"), JSON.stringify({ day, from: iso(start), to: iso(start + 864e5), prevFrom: iso(start - 7 * 864e5), prevTo: iso(start - 6 * 864e5), sampling, baseSampling: baseSampling(sampling) }, null, 1));
  for (const name of QUERY_NAMES) {
    const file = join(work, `${name}.dql`);
    writeFileSync(file, forDay(readQuery(name), day, sampling));
    try {
      // -A: the agent envelope carries the query's scanned bytes - the daily cost of each query.
      const output = execFileSync("dtctl", ["--context", context, "query", "-f", file, "-o", "json", "-A", "--max-result-records", "25000"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
      const parsed = JSON.parse(output.slice(output.indexOf("{")));
      if (parsed.ok === false) throw Object.assign(new Error(JSON.stringify(parsed.error)), { stderr: JSON.stringify(parsed.error) });
      const records = parsed.result?.records ?? parsed.records ?? [];
      const scanned = /"scannedBytes":\s*"?(\d+)/.exec(output);
      writeFileSync(join(target, `${name}.json`), JSON.stringify(records, null, 1));
      ok(`${name}: ${records.length} records${scanned ? `, ${(Number(scanned[1]) / 1e9).toFixed(2)} GB scanned` : ""}`);
    } catch (error) {
      // A failed query is a failed task in the workflow: no file, and the section says it failed.
      console.log(`  --   ${name}: failed (${String(error.stderr ?? error.message).split("\n")[0].slice(0, 160)})`);
    }
  }
  console.log(`Saved as morning-tests/fixtures/${set}`);
}

// 1. Queries in step with the .dql files.
console.log("Queries");
const { current, next } = generate();
if (current === next) ok("morningBriefingQueries.ts matches morning-queries/*.dql");
else fail("morningBriefingQueries.ts is out of step - run npm run gen:morning-queries");

// 2. The template builds.
console.log("Template");
await build({ entryPoints: [join(root, "ui", "app", "morningBriefingWorkflow.ts")], bundle: true, format: "esm", platform: "node", outfile: join(work, "workflow.mjs"), logLevel: "error" });
const template = await import(pathToFileURL(join(work, "workflow.mjs")).href + "?" + Date.now());
try {
  const workflow = template.morningBriefingWorkflow(template.DEFAULT_MB_INPUT, template.DEFAULT_MB_TIME);
  ok(`${Object.keys(workflow.tasks).length} tasks, template v${template.MB_TEMPLATE_VERSION}, schedule ${workflow.trigger.schedule.trigger.time} ${workflow.trigger.schedule.timezone}`);
  for (const [name, task] of Object.entries(workflow.tasks)) {
    const script = task.input.script;
    if (typeof script === "string" && script.includes("{{")) fail(`${name}: the script holds "{{", which the workflow reads as an expression`);
  }
  const instruction = workflow.tasks[template.MB_SUMMARY_TASK].input.instruction;
  const literals = [...instruction.matchAll(/\{\{ "(.*?)" if .*? else "(.*?)" \}\}/g)];
  if (literals.length === 1 && !literals[0][1].includes('"') && !literals[0][2].includes('"')) ok("the language line is one Jinja choice without double quotes");
  else fail("the summary instruction's language line does not parse as one Jinja choice");
} catch (error) {
  fail(`the workflow does not build: ${error.message}`);
}

const reportFile = join(work, "report.mjs");
writeFileSync(reportFile, template.morningReportScript() + "\nexport { buildBriefing, checkedSummary, TEXT };\n");
const report = await import(pathToFileURL(reportFile).href + "?" + Date.now());

// 3. Saved result sets.
console.log("Saved query results (morning-tests/fixtures)");
const sets = existsSync(fixtures) ? readdirSync(fixtures, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];
if (sets.length === 0) console.log("  --   none saved - run with --live <context> to save a set");
for (const set of sets) {
  const window = JSON.parse(readFileSync(join(fixtures, set, "window.json"), "utf8"));
  const byName = {};
  for (const name of QUERY_NAMES) {
    const file = join(fixtures, set, `${name}.json`);
    byName[name] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }
  for (const language of ["Korean", "English"]) {
    const briefing = report.buildBriefing(byName, window, language, "https://example.apps.dynatrace.com");
    const text = [briefing.top, briefing.kpi, briefing.actions, "## Candidates", briefing.candidates.map((line, index) => index + 1 + ". " + line).join("\n"), ...briefing.sections.map((section) => section.title + "\n\n" + section.body)].join("\n\n");
    writeFileSync(join(work, `${set}-${language}.md`), text);
    // Browser error messages quote "undefined" themselves ("Cannot read properties of undefined",
    // "TypeError: undefined is not an object" - tenant B's top RUM error, 2026-12-10).
    const scrubbed = text.replace(/`[^`\n]*`/g, "").replace(/\b(of|is|be) undefined\b|\bundefined is not\b/g, "");
    const bad = ["undefined", "NaN", "[object Object]", "Infinity"].filter((word) => scrubbed.includes(word));
    if (bad.length > 0) fail(`${set} (${language}): the briefing shows ${bad.join(", ")}`);
    else ok(`${set} (${language}): ${briefing.candidates.length} candidates, five sections (tmp/morning-check/${set}-${language}.md)`);
  }
}

// 3b. Where signals meet: a problem on a host and a crash on the same host under its full name must
// come together as one place - the host is "k8s-w1" in one table and "k8s-w1.hadaruns.internal" in another.
console.log("Signals meeting (synthetic)");
{
  const window = { day: "2026-11-28", from: "2026-11-27T15:00:00Z", to: "2026-11-28T15:00:00Z", sampling: 100, baseSampling: 1000 };
  const byName = {
    problems: [{ display_id: "P-1", event_id: "1_2V2", title: "Process unavailable", category: "AVAILABILITY", start: "2026-11-28T01:00:00Z", end: null, open_at_end: true, opened_in_window: true, duration_minutes: 840, affected_names: ["k8s-w1.hadaruns.internal"], root_cause: null, affected_users: 0 }],
    problem_history: [],
    process_events: [{ "event.type": "PGI_CRASHED_INFO", events: 2, previous: 0, previous_days: 0, process: "payment", host: "k8s-w1" }],
    services: [], log_levels: [{ total: 10, error: 0, warn: 0 }], log_errors: [], log_baseline: [{ total: 70, error: 0 }], log_error_baseline: [],
    host_cpu: [], davis_events: [], deployments: [], rum: [], bizevents: [],
  };
  const briefing = report.buildBriefing(byName, window, "Korean", "");
  if (briefing.top.includes("신호가 모인 곳") && briefing.top.includes("**k8s-w1**")) ok("a problem and a crash on k8s-w1 meet under one name");
  else fail("the problem and the crash on k8s-w1 did not meet:\n" + briefing.top);
  if (briefing.level === "critical") ok("a crash makes the call 'act now'");
  else fail(`a crash gave the call ${briefing.level}`);
}

// 3c. Users: the error rate leaves out other domains' requests (65% of tenant B's errors were analytics
// beacons), a bot-protection script's random path is one kind whatever release it comes from, and an
// own API failing for the first time is a new kind.
console.log("Users (synthetic)");
{
  const window = { day: "2026-11-28", from: "2026-11-27T15:00:00Z", to: "2026-11-28T15:00:00Z", sampling: 100, baseSampling: 1000 };
  const app = "shop.example.com";
  const byName = {
    problems: [], problem_history: [], services: [], log_levels: [{ total: 10, error: 0, warn: 0 }], log_errors: [], log_baseline: [{ total: 70, error: 0 }], log_error_baseline: [],
    host_cpu: [], process_events: [], davis_events: [], deployments: [], bizevents: [],
    rum: [{ application: app, requests: 100000, errors: 300, third_party_errors: 50000, users: 5000, sessions: 6000, satisfied: 800, tolerating: 150, frustrated: 50,
      hourly_requests: Array(24).fill(100000 / 24), hourly_errors: Array(24).fill(300 / 24),
      prev_requests: 100000, prev_errors: 300, prev_users: 5000, prev_sessions: 6000, prev_satisfied: 800, prev_tolerating: 150, prev_frustrated: 50 }],
    rum_segments: [],
    rum_vitals: [],
    rum_errors: [
      { application: app, period: "current", type: "request", provider: "third_party", reason: "abort", message: "analytics.google.com/g/collect", count: 500, pages: 9, page: "/", sampling: 100 },
      { application: app, period: "current", type: "request", provider: "first_party", reason: "-", message: "shop.example.com/H#xIOqKfnl/#QfuGXYQp#m/FQI", count: 20, pages: 1, page: "/", sampling: 100 },
      { application: app, period: "previous", type: "request", provider: "first_party", reason: "-", message: "shop.example.com/Ab#cDef/Gh#IjK/XYZ", count: 20, pages: 1, page: "/", sampling: 100 },
      { application: app, period: "current", type: "request", provider: "first_party", reason: "-", message: "shop.example.com/api/cart/checkout", count: 5, pages: 2, page: "/cart", sampling: 100 },
    ],
  };
  const briefing = report.buildBriefing(byName, window, "Korean", "");
  const users = briefing.sections.find((section) => section.key === "users").body;
  if (briefing.kpi.includes("| RUM 오류율 (자사) | 0.3% |")) ok("the own error rate leaves out the other domains' 50,000 errors");
  else fail("the RUM error rate counted other domains:\n" + briefing.kpi);
  if (briefing.candidates.some((line) => line.includes("새 오류") && line.includes("api/cart/checkout"))) ok("an own API failing for the first time is a new error kind");
  else fail("the new checkout error was not raised:\n" + briefing.candidates.join("\n"));
  if (!briefing.candidates.some((line) => line.includes("H#xIOqKfnl")) && users.includes("shop.example.com/*")) ok("a random script path is one kind across releases");
  else fail("the random path made a new kind:\n" + users);
  if (!briefing.candidates.some((line) => line.includes("analytics.google.com"))) ok("other domains' errors raise nothing");
  else fail("an analytics beacon was raised as a finding");
}

// 4. The AI summary check.
console.log("Summary check");
const candidates = ["[Logs] ERROR share 99.9% - check the mapping", "[Services] Kafka requests 215,791,785 -> 173,756,093 (-19.5%)"];
if (report.checkedSummary("- ERROR share 99.9%: check the mapping\n- Kafka fell to 173,756,093 requests", candidates)) ok("a summary with the candidates' numbers is kept");
else fail("a summary with the candidates' numbers was dropped");
if (!report.checkedSummary("- ERROR share 99.9%, about 41 million errors", candidates)) ok("a summary with a new number (41) is dropped");
else fail("a summary with a new number was kept");
// The first diw85600 run (2026-11-29) ended its key actions with Assist's English-only note after a rule.
const signedOff = report.checkedSummary("- [로그] ERROR 비율 99.9% 확인\n\n---\n\n**참고:** Dynatrace Assist는 공식적으로 영어로만 지원되며 영어 설명서를 기반으로 합니다.", candidates);
if (signedOff === "- [로그] ERROR 비율 99.9% 확인") ok("Assist's English-only note and the rule before it are removed");
else fail(`Assist's note was not removed: ${JSON.stringify(signedOff)}`);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
