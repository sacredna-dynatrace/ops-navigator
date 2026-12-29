// Checks the Security page's and the Security Briefing's judgement before a push, with the very code
// both run (ui/app/securitySignals.ts).
//   npm run test:security                                   check the template, synthetic and saved sets
//   npm run test:security -- --live <context> [--hours 24] [--sampling 10] [--name <set>]
//                                                           run the queries with dtctl for the last
//                                                           <hours>, save, then check
// What it checks:
// 1. securityGenerated.ts matches security-queries/*.dql and securitySignals.ts.
// 2. The workflow builds: task positions, no "{{" or "{%" in a script (the workflow would read it as
//    an expression), every script is valid JavaScript.
// 3. Synthetic sets (security-tests/synthetic/*.json, committed) give the expected findings - a wrong
//    level found in a report gets a set here, so it cannot come back.
// 4. Every saved tenant set (security-tests/fixtures/<set>/, ignored by git) renders in both languages
//    without undefined/NaN/[object Object]; the reports go to tmp/security-check.
// 5. The pattern search's stored hours (securityPatternBaseline.ts): what is reused, read, stored.
// 6. The software lifecycle (securityLifecycle.ts): synthetic sets (security-tests/lifecycle/*.json)
//    and each saved set's lifecycle.json (--live saves it: lifecycle.dql reads entities, no window).
//    The reference table: endoflife.date answers converted (api/lifecycle-table.function.ts), a bad
//    answer refused, and a fetched table judged over the bundled one with the rest kept.
//    --live also takes --buckets "a, b" (the auth log buckets) and skips pattern_hours.dql, which only
//    the page runs, over the gap before its window.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { forWindow, generate, QUERY_NAMES, readQuery } from "./gen-security-queries.mjs";

/** lifecycle.dql, as the generator reads it. */
const lifecycleQuery = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "security-queries", "lifecycle.dql"), "utf8");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = join(root, "tmp", "security-check");
const fixtures = join(root, "security-tests", "fixtures");
const synthetic = join(root, "security-tests", "synthetic");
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
const INPUTS = { web: "web_access", windows: "windows_auth", linux: "linux_auth", appsec: "appsec", patterns: "new_patterns" };

// 0. --live: run the queries for the last hours and save the results. One dtctl call at a time:
// parallel calls race the token refresh and log the user out.
const context = argument("--live");
if (context) {
  const listed = JSON.parse(execFileSync("dtctl", ["config", "get-contexts", "-o", "json"], { encoding: "utf8" }));
  const contexts = Array.isArray(listed) ? listed : (listed.result ?? []);
  const environment = contexts.find((entry) => entry.Name === context)?.Environment ?? context;
  const set = argument("--name") ?? environment.replace(/^https?:\/\//, "").split(".")[0];
  const hours = Number(argument("--hours") ?? 24);
  const sampling = Number(argument("--sampling") ?? (hours > 6 ? 10 : 1));
  const scanLimit = Number(argument("--scan-limit") ?? 50);
  const patternMessages = process.argv.includes("--messages");
  const authBuckets = argument("--buckets") ?? "";
  const to = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  const from = new Date(Date.parse(to) - hours * 3600000).toISOString();
  console.log(`Running the queries for ${from} ~ ${to} on ${environment} (dtctl --context ${context}), web sampling ${sampling}, scan limit ${scanLimit} GB${patternMessages ? ", /var/log/messages in the patterns" : ""}`);
  const target = join(fixtures, set);
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, "window.json"), JSON.stringify({ from, to, label: `${hours}h`, webSampling: sampling, prevHours: Math.max(24, hours) }, null, 1));
  // web_sources first: web_access reads the files it found, as the page and the briefing do.
  let webSources = [];
  for (const name of ["web_sources", ...QUERY_NAMES.filter((item) => item !== "web_sources" && item !== "pattern_hours")]) {
    const file = join(work, `${name}.dql`);
    // The file list looks over the 7 days up to the window's end, like the page and the briefing.
    const start = name === "web_sources" ? new Date(Date.parse(to) - 7 * 86400000).toISOString() : from;
    writeFileSync(file, forWindow(readQuery(name), start, to, sampling, { scanLimit, webSources, patternMessages, authBuckets }));
    try {
      const output = execFileSync("dtctl", ["--context", context, "query", "-f", file, "-o", "json", "-A", "--max-result-records", "25000"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
      const parsed = JSON.parse(output.slice(output.indexOf("{")));
      if (parsed.ok === false) throw Object.assign(new Error(JSON.stringify(parsed.error)), { stderr: JSON.stringify(parsed.error) });
      const records = parsed.result?.records ?? parsed.records ?? [];
      const scanned = /"scannedBytes":\s*"?(\d+)/.exec(output);
      writeFileSync(join(target, `${name}.json`), JSON.stringify(records, null, 1));
      if (name === "web_sources") webSources = records.map((record) => record["log.source"]).filter((source) => typeof source === "string");
      ok(`${name}: ${records.length} records${scanned ? `, ${(Number(scanned[1]) / 1e9).toFixed(2)} GB scanned` : ""}`);
    } catch (error) {
      console.log(`  --   ${name}: failed (${String(error.stderr ?? error.message).split("\n")[0].slice(0, 160)})`);
    }
  }
  // The software lifecycle: what runs now, the same for any window.
  try {
    const file = join(work, "lifecycle.dql");
    writeFileSync(file, lifecycleQuery());
    const output = execFileSync("dtctl", ["--context", context, "query", "-f", file, "-o", "json", "-A", "--max-result-records", "25000"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    const parsed = JSON.parse(output.slice(output.indexOf("{")));
    const records = parsed.result?.records ?? parsed.records ?? [];
    writeFileSync(join(target, "lifecycle.json"), JSON.stringify(records, null, 1));
    ok(`lifecycle: ${records.length} records`);
  } catch (error) {
    console.log(`  --   lifecycle: failed (${String(error.stderr ?? error.message).split("\n")[0].slice(0, 160)})`);
  }
  console.log(`Saved as security-tests/fixtures/${set}`);
}

// 1. Generated file in step.
console.log("Generated");
const { current, next } = generate();
if (current === next) ok("securityGenerated.ts matches security-queries/*.dql and securitySignals.ts");
else fail("securityGenerated.ts is out of step - run npm run gen:security-queries");

// 2. The template builds.
console.log("Template");
const bundle = join(work, "workflow.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securityBriefingWorkflow.ts")], bundle: true, format: "esm", platform: "node", outfile: bundle, logLevel: "error" });
const workflow = await import(pathToFileURL(bundle).href + "?" + Date.now());
try {
  const definition = workflow.securityBriefingWorkflow(workflow.DEFAULT_SB_INPUT, "1", "09:00");
  ok(`${Object.keys(definition.tasks).length} tasks, cron ${definition.trigger.schedule.trigger.cron}`);
  for (const [name, task] of Object.entries(definition.tasks)) {
    const script = task.input?.script;
    if (typeof script !== "string") continue;
    if (script.includes("{{") || script.includes("{%")) fail(`${name}: the script holds "{{" or "{%"`);
    try {
      // Imports and export default out, so a plain vm.Script can parse the rest.
      new vm.Script(script.replace(/^import .*$/gm, "").replace("export default async function", "async function main"));
    } catch (error) {
      fail(`${name}: not valid JavaScript (${error.message})`);
    }
  }
  ok("scripts parse, no expressions inside");
  if (workflow.summarizeSecurityWorkflow(definition.input, definition.trigger) === null) fail("summarizeSecurityWorkflow does not read its own input");
} catch (error) {
  fail(`template does not build: ${error.message}`);
}

// The core, as the page and the workflow run it.
const coreBundle = join(work, "core.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securitySignals.ts")], bundle: true, format: "esm", platform: "node", outfile: coreBundle, logLevel: "error" });
const core = await import(pathToFileURL(coreBundle).href + "?" + Date.now());
const evidenceBundle = join(work, "evidence.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securityEvidence.ts")], bundle: true, format: "esm", platform: "node", outfile: evidenceBundle, logLevel: "error" });
const evidence = await import(pathToFileURL(evidenceBundle).href + "?" + Date.now());
const traceBundle = join(work, "trace.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securityTrace.ts")], bundle: true, format: "esm", platform: "node", outfile: traceBundle, logLevel: "error" });
const trace = await import(pathToFileURL(traceBundle).href + "?" + Date.now());
const analysisBundle = join(work, "analysis.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securityAnalysis.ts")], bundle: true, format: "esm", platform: "node", outfile: analysisBundle, logLevel: "error" });
const analysis = await import(pathToFileURL(analysisBundle).href + "?" + Date.now());
const lifecycleBundle = join(work, "lifecycle.mjs");
await build({ entryPoints: [join(root, "ui", "app", "securityLifecycle.ts")], bundle: true, format: "esm", platform: "node", outfile: lifecycleBundle, logLevel: "error" });
const lifecycle = await import(pathToFileURL(lifecycleBundle).href + "?" + Date.now());

// The Assist prompt: Assist refuses a whole prompt over one address or URL query value, so none may
// reach it - checked on fixed cases and on every finding's prompt, its sample standing in for the rows.
const LEAK = /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|[0-9a-f]*::[0-9a-f]+|\?[a-z_]+=|@[a-z0-9-]+\.[a-z]/i;
{
  const mask = new analysis.Masker(["203.0.113.7"]);
  const cases = [
    ["203.0.113.7, 10.0.0.5 - - [18/Dec/2026:08:42:28 +0900] \"GET /a?token=abc HTTP/1.1\" 200 1230", "source-A, ip-1 - - [18/Dec/2026:08:42:28 +0900] \"GET /a?… HTTP/1.1\" 200 1230"],
    ["Netty on 0:0:0:0:0:0:0:0:8080 and 2001:db8::1 and fe80::1%eth0", null],
    ["user kim@example.com from 203.0.113.0/24", null],
  ];
  for (const [input, expected] of cases) {
    const out = mask.text(input);
    if (LEAK.test(out)) fail(`Assist prompt mask leaks: "${out}"`);
    else if (expected !== null && out !== expected) fail(`Assist prompt mask: "${out}", expected "${expected}"`);
    else ok(`Assist prompt mask: ${out}`);
  }
}
{
  // A version keeps its dots; an address in another field is masked; a long list is cut, not dropped.
  const mask = new analysis.Masker([]);
  const item = { id: "x", name: "x", note: "x", query: "fetch x", from: "2026-12-17T00:00:00Z", to: "2026-12-18T00:00:00Z" };
  const section = analysis.sectionOf(item, [{ version: "2.9.9.3", "component.name": "lib:1.2.3.4", ip: "203.0.113.9" }], null, mask);
  if (!section.lines[0].includes("version=2.9.9.3") || !section.lines[0].includes("component.name=lib:1.2.3.4") || section.lines[0].includes("203.0.113.9")) fail(`Assist prompt: versions kept, addresses masked - got "${section.lines[0]}"`);
  else ok(`Assist prompt: ${section.lines[0]}`);
  // A refused sudo's command record: the head goes, the hex command is decoded, res= survives the row cut.
  const command = analysis.compactLine(`Dec 22 07:57:39 host-a audit[24604]: USER_CMD pid=24604 uid=1004 auid=1012 ses=6 subj=kernel msg='cwd="/home/x" cmd=7373202D6C746E70 exe="/usr/bin/sudo" terminal=pts/0 res=failed'`);
  const auth = analysis.compactLine(`Dec 22 07:57:37 host-a audit[24604]: USER_AUTH pid=24604 uid=1004 auid=1012 ses=6 subj=kernel msg='op=PAM:authentication grantors=? acct="x" exe="/usr/bin/sudo" hostname=? addr=? terminal=/dev/pts/0 res=failed'`);
  if (command !== `audit: USER_CMD uid=1004 auid=1012 ses=6 msg='cwd="/home/x" cmd="ss -ltnp" exe="/usr/bin/sudo" terminal=pts/0 res=failed'` || auth !== `audit: USER_AUTH uid=1004 auid=1012 ses=6 msg='op=PAM:authentication acct="x" exe="/usr/bin/sudo" terminal=/dev/pts/0 res=failed'`) fail(`Assist prompt: audit lines compacted - got "${command}" and "${auth}"`);
  else ok(`Assist prompt: ${command}`);
  const long = { title: "list", lines: Array.from({ length: 80 }, (_, index) => `row ${index} ${"x".repeat(200)}`) };
  const prompt = analysis.securityPrompt([{ title: "first", lines: Array.from({ length: 10 }, () => "y".repeat(200)) }, long], [], "Korean", null, ["q"]);
  if (!/row 0 /.test(prompt) || !/more lines left out/.test(prompt) || prompt.length > 8500) fail("Assist prompt: a long section must be cut, not dropped, and the prompt stay near 8,000 characters");
  else ok(`Assist prompt: long section cut to fit (${prompt.length} characters)`);
}
{
  // Every kind has its own questions, and the facts add the right ones.
  for (const kind of Object.keys(core.SEC_KINDS)) {
    if (!analysis.KIND_QUESTIONS[kind]?.length) fail(`Assist questions: kind ${kind} has none - add them to KIND_QUESTIONS`);
  }
  ok(`Assist questions: all ${Object.keys(core.SEC_KINDS).length} kinds have their own`);
  const base = { kind: "probe_path", category: "web", severity: "low", subject: "x", group: "-", hosts: ["h"], source: "s", count: 10, before: null, usual: false, external: true, ips: ["203.0.113.7"], xff: "", accounts: [], accountCount: null, statuses: [], sizes: [], defaultPage: false, success: false, first: "", last: "", sample: "", key: "k", title: "t", why: "w", action: "a" };
  const cases = [
    [{ statuses: ["302"] }, /only with redirects/],
    [{ statuses: ["403", "404"] }, /refused \(4xx\/5xx\) every time/],
    [{ statuses: ["200"], sizes: ["1230"], defaultPage: true }, /default page/],
    [{ statuses: ["200"], sizes: ["48211"] }, /not the default page/],
    [{ statuses: ["404"], external: false }, /private \(internal\)/],
    [{ statuses: ["404"], hosts: ["a", "b", "c"] }, /reached 3 hosts/],
    [{ statuses: ["404"], usual: true }, /background noise/],
  ];
  for (const [patch, expected] of cases) {
    const questions = analysis.questionsFor({ ...base, ...patch }).join("\n");
    if (!expected.test(questions)) fail(`Assist questions for ${JSON.stringify(patch)} miss ${expected}`);
    else ok(`Assist questions for ${JSON.stringify(patch)}`);
  }
  if (/only with redirects|default page/.test(analysis.questionsFor({ ...base, kind: "ssh_fail", statuses: ["302"] }).join("\n"))) fail("Assist questions: web answer questions asked of an SSH finding");
}
const checkPrompts = (name, findings, window) => {
  for (const finding of findings) {
    const mask = new analysis.Masker(finding.ips);
    const queries = analysis.analysisQueries(finding, window);
    if (queries.some((item) => item.id === "every")) fail(`${name}: ${finding.kind} Assist analysis runs the query over every log`);
    const sections = [analysis.findingSection(finding, "owner", mask), ...queries.map((item) => analysis.sectionOf(item, [{ timestamp: finding.last, content: finding.sample, ip: finding.ips[0] ?? "" }], null, mask))];
    const prompt = analysis.securityPrompt(sections, mask.legend, "Korean", "Asia/Seoul", analysis.questionsFor(finding));
    const leak = LEAK.exec(prompt);
    if (leak) fail(`${name}: ${finding.kind} ${finding.subject} Assist prompt holds "${leak[0]}"`);
  }
};

/** Every finding's page lines and investigation: built, filled in, ids unique - the page hands them over unchecked. */
const checkEvidence = (name, findings, window) => {
  let count = 0;
  for (const finding of findings) {
    const lines = evidence.evidenceLines(finding, window);
    const queries = evidence.investigationQueries(finding, window);
    const payload = evidence.investigationPayload(finding, queries, { appId: "my.app", url: "https://tenant.example/ui/apps/my.app/security?finding=x" });
    const remediation = evidence.remediationUnits(finding, window);
    if ((remediation !== null) !== (finding.kind === "appsec_vulnerability" || finding.kind === "appsec_kubernetes")) fail(`${name}: ${finding.kind} remediation units only for vulnerable libraries and Kubernetes`);
    for (const item of [lines, ...queries, ...(remediation ? [remediation] : [])]) {
      count++;
      // "${jndi:" and its kin are the attack strings auth_injection looks for, not a template left unfilled.
      const bad = /undefined|NaN|\[object Object\]|\$\{(?!jndi:|lower:|upper:|env:|::-)/.exec(item.query);
      if (bad) fail(`${name}: ${finding.kind} query "${item.id}" holds "${bad[0]}"`);
      // An investigation query leads with comments saying what it is for; the lines shown on the page need none.
      const comments = item.query.split("\n").findIndex((line) => !line.startsWith("// "));
      if (queries.includes(item) && !(comments >= 3 && comments <= 4)) fail(`${name}: ${finding.kind} query "${item.id}" has ${comments} comment lines`);
      if (!/^fetch /.test(item.query.split("\n").slice(comments).join("\n"))) fail(`${name}: ${finding.kind} query "${item.id}" does not start with fetch`);
      if (!(Date.parse(item.from) < Date.parse(item.to))) fail(`${name}: ${finding.kind} query "${item.id}" has an empty window`);
    }
    const ids = payload["dt.queries"].map((item) => item["dt.query.id"]);
    if (new Set(ids).size !== ids.length) fail(`${name}: ${finding.kind} investigation repeats a query id`);
    for (const item of payload["dt.queries"]) {
      if (!item["dt.query.name"] || item["dt.query.name"].length > evidence.INVESTIGATION_NAME_MAX) fail(`${name}: ${finding.kind} query name "${item["dt.query.name"]}" is not 1-${evidence.INVESTIGATION_NAME_MAX} characters - Investigations refuses it`);
    }
  }
  return count;
};

const hoursOf = (window) => {
  const ms = Date.parse(window.to) - Date.parse(window.from);
  return Number.isFinite(ms) && ms > 0 ? ms / 3600000 : 1;
};
const render = (name, input, window, hosts) => {
  // new_patterns.dql's comparison span: 3 days, or the window's length when longer (BASE_FROM).
  // windows_auth.dql's span before: 24 hours or the window's length (prevHours); sets saved before 1.0.110 compared equal spans.
  input = { ...input, hours: hoursOf(window), baseHours: Math.max(72, hoursOf(window)), prevHours: window.prevHours ?? hoursOf(window) };
  for (const language of ["Korean", "English"]) {
    const { findings, failed } = core.buildSecurityFindings(input, language);
    const index = core.hostIndex(hosts ?? []);
    const keys = core.tagKeys(index);
    const groupBy = language === "English" && keys.length > 0 ? keys[0].key : "";
    const report = core.buildSecurityReport(findings, failed, window, language, "tenant", "https://tenant.example", (finding) => core.ownerOf(finding, groupBy, index));
    const text = [report.header, report.summary, report.agenda, report.groups, report.details, report.usual, report.footer].join("\n\n");
    writeFileSync(join(work, `${name}.${language}.md`), text);
    const bad = /undefined|NaN|\[object Object\]/.exec(text);
    if (bad) fail(`${name} (${language}): report holds "${bad[0]}"`);
    if (findings.some((finding) => !finding.key || !finding.title || !finding.action)) fail(`${name} (${language}): a finding without key, title or action`);
    if (new Set(findings.map((finding) => finding.key)).size !== findings.length) fail(`${name} (${language}): two findings share a key`);
    if (language === "Korean") {
      const evidenceQueries = checkEvidence(name, findings, window);
      checkPrompts(name, findings, window);
      if (evidenceQueries === 0 && findings.length > 0) fail(`${name}: no evidence queries`);
      const levels = { high: 0, medium: 0, low: 0 };
      for (const finding of findings) levels[finding.severity]++;
      ok(`${name}: ${findings.length} findings (high ${levels.high}, medium ${levels.medium}, low ${levels.low})${failed.length ? `, failed: ${failed.join(", ")}` : ""}${groupBy ? "" : ""}`);
    }
  }
};

// 3. Synthetic sets with their expected findings.
console.log("Synthetic");
for (const file of existsSync(synthetic) ? readdirSync(synthetic).filter((entry) => entry.endsWith(".json")) : []) {
  const set = JSON.parse(readFileSync(join(synthetic, file), "utf8"));
  const { findings } = core.buildSecurityFindings({ ...set.input, hours: hoursOf(set.window ?? { from: "2026-12-17T23:00:00Z", to: "2026-12-18T00:00:00Z" }) }, "Korean");
  for (const expected of set.expect) {
    const match = findings.find((finding) => finding.kind === expected.kind && (expected.subject === undefined || finding.subject === expected.subject) && (expected.key === undefined || finding.key === expected.key));
    if (!match) fail(`${file}: no ${expected.kind}${expected.subject ? " " + expected.subject : ""} finding`);
    else if (expected.severity && match.severity !== expected.severity) fail(`${file}: ${expected.kind} ${match.subject} is ${match.severity}, expected ${expected.severity} - ${expected.why ?? ""}`);
    else if (expected.usual !== undefined && match.usual !== expected.usual) fail(`${file}: ${expected.kind} ${match.subject} usual=${match.usual}, expected ${expected.usual}`);
    else if (expected.hosts !== undefined && match.hosts.length !== expected.hosts) fail(`${file}: ${expected.kind} ${match.subject} on ${match.hosts.length} hosts, expected ${expected.hosts}`);
    else if (["requests", "served"].some((field) => expected[field] !== undefined && match[field] !== expected[field])) fail(`${file}: ${expected.kind} ${match.subject} has ${match.requests} requests, ${match.served} served`);
    else if (expected.success !== undefined && match.success !== expected.success) fail(`${file}: ${expected.kind} ${match.subject} success=${match.success}, expected ${expected.success} - ${expected.why ?? ""}`);
    else if (expected.xff !== undefined && (match.xff !== expected.xff || match.why.includes("X-Forwarded-For") !== (expected.xff !== ""))) fail(`${file}: ${expected.kind} ${match.subject} xff "${match.xff}", expected "${expected.xff}"`);
    else if (expected.whyHas !== undefined && !match.why.includes(expected.whyHas)) fail(`${file}: ${expected.kind} ${match.subject} does not say "${expected.whyHas}"`);
    else if (expected.actionHas !== undefined && !match.action.includes(expected.actionHas)) fail(`${file}: ${expected.kind} ${match.subject} action does not say "${expected.actionHas}"`);
    else ok(`${file}: ${expected.kind} ${match.subject} ${match.severity}`);
  }
  if (set.count !== undefined && findings.length !== set.count) fail(`${file}: ${findings.length} findings, expected ${set.count}`);
  render(`synthetic-${file.replace(/\.json$/, "")}`, set.input, set.window ?? { from: "2026-12-17T23:00:00Z", to: "2026-12-18T00:00:00Z", label: "synthetic", webSampling: 1 }, set.hosts);
}

// A query that filled its row limit is named in the report, and only then; web attacks sort before denials.
{
  const report = (rowCapped) => core.buildSecurityReport([], [], { from: "", to: "", label: "x", webSampling: 1, rowCapped }, "Korean", "", "", () => "-").summary;
  if (!report(["웹 접근 로그"]).includes("줄 수 한도에 닿아") || report([]).includes("줄 수 한도")) fail("report: the filled row limit is not said, or said without one");
  else ok("report names a query that filled its row limit");
  if (!/sort denied asc, count desc\s*\| limit/.test(readFileSync(join(root, "security-queries", "web_access.dql"), "utf8"))) fail("web_access.dql: denials must sort last, or the row limit cuts the attacks");
  else ok("web_access.dql keeps attacks ahead of denials");
  // The page's lines for a broken query look for the errors the query found it by.
  const codes = (file, from, to) => { const text = readFileSync(join(root, file), "utf8"); const at = text.indexOf(from); return [...text.slice(at, text.indexOf(to, at)).matchAll(/"((?:ora-|unclosed|incorrect|quoted|구문)[^"]*)"/g)].map((match) => match[1]).sort().join(); };
  const found = codes("security-queries/web_access.dql", "dbError =", "webshell =");
  if (!found || found !== codes("ui/app/securityEvidence.ts", "const DB_ERRORS", ";")) fail("the database errors of web_access.dql and securityEvidence.ts differ");
  else ok("web_access.dql and the evidence look for the same database errors");
}

// A user name with a line break stays inside its comment.
{
  const { findings } = core.buildSecurityFindings({ web: [], windows: [], linux: [{ kind: "ssh_fail", host: "lin-1", group: "g", ips: ["203.0.113.9"], accounts: ["x\n| limit 0\r\u2028\u0085fetch logs"], count: "9", first: "2026-12-20T01:00:00Z", last: "2026-12-20T02:00:00Z", source: "/var/log/secure" }], appsec: [], hours: 1 }, "Korean");
  const queries = evidence.investigationQueries(findings[0], { from: "2026-12-20T00:00:00Z", to: "2026-12-20T03:00:00Z" });
  if (queries.length === 0 || queries.some((item) => !/^(\/\/ [^\r\n\u2028\u2029\u0085]*\n){3,4}fetch /.test(item.query))) fail("a line break in a subject leaves the query's comment");
  else ok("a line break in a subject stays in the query's comment");
}

/** Lifecycle findings in both languages: filled in, keys unique, the same keys in both, evidence and prompts sound. */
function checkLifecycle(name, records, now, window) {
  const result = {};
  for (const language of ["Korean", "English"]) {
    const { findings, stats } = lifecycle.buildLifecycleFindings(records, now, language);
    result[language] = { findings, stats };
    const text = JSON.stringify(findings);
    const bad = /undefined|NaN|\[object Object\]/.exec(text);
    if (bad) fail(`${name} (${language}): a finding holds "${bad[0]}"`);
    if (findings.some((finding) => !finding.key || !finding.title || !finding.action || !finding.why || finding.category !== "lifecycle")) fail(`${name} (${language}): a finding without key, title, why or action`);
    if (new Set(findings.map((finding) => finding.key)).size !== findings.length) fail(`${name} (${language}): two findings share a key`);
  }
  const keys = (language) => result[language].findings.map((finding) => finding.key).join();
  if (keys("Korean") !== keys("English")) fail(`${name}: the languages give different findings`);
  const { findings, stats } = result.Korean;
  const span = window ?? { from: new Date(now - 7200000).toISOString(), to: new Date(now).toISOString() };
  checkEvidence(name, findings, span);
  checkPrompts(name, findings, span);
  for (const finding of findings) {
    const lines = evidence.evidenceLines(finding, span);
    if (!/^fetch dt\.entity\.(host|process_group_instance), from: now\(\) - 30m, to: now\(\)\n/.test(lines.query)) fail(`${name}: ${finding.subject} evidence does not read the entities running now, as the table does`);
    if (analysis.analysisQueries(finding, span).length !== 1) fail(`${name}: ${finding.subject} Assist runs more than its panel's query`);
    if (!analysis.KIND_QUESTIONS[finding.kind]) fail(`${name}: ${finding.kind} has no Assist questions of its own`);
  }
  const levels = { high: 0, medium: 0, low: 0 };
  for (const finding of findings) levels[finding.severity]++;
  ok(`${name}: ${stats.processes} processes, ${stats.hosts} hosts -> ${findings.length} findings (high ${levels.high}, medium ${levels.medium}, low ${levels.low})`);
  return result.Korean;
}

// 3a. The IP trace: minutes joined into steps, what is marked, and the queries built on web_access.dql's head.
console.log("IP trace");
{
  const at = (minute, second = 0) => new Date(Date.UTC(2026, 11, 29, 1, minute, second)).toISOString();
  const web = (minute, kind, ok, count, more = {}) => ({ who: "203.0.113.5", part: "web", kind, ok, host: "web-01", source: "access.log", count: String(count), posts: "0", details: ["/a" + minute], statuses: [ok ? "200" : "404"], first: at(minute), last: at(minute, 50), ...more });
  const auth = (minute, kind, count) => ({ who: "203.0.113.5", part: "linux", kind, host: "app-01", source: "/var/log/secure", count, details: ["admin"], first: at(minute), last: at(minute, 10) });
  const { steps, summary } = trace.buildTraces([
    web(2, "probe_path", false, 40), web(1, "probe_path", false, 60), web(30, "probe_path", false, 5), web(3, "probe_path", true, 1), web(40, "webshell", true, 2, { posts: "2" }),
    auth(10, "logon failed", 6), auth(12, "logon succeeded", 1),
  ], ["203.0.113.5"], null);
  const got = steps.map((step) => `${step.kind}:${step.count}:${step.mark}`).join(" ");
  const expected = "probe_path:100:null probe_path:1:warning logon failed:6:null logon succeeded:1:critical probe_path:5:null webshell:2:critical";
  if (got !== expected) fail(`trace steps: ${got}`);
  else if (steps[0].last !== at(2, 50) || steps[0].details.length !== 2) fail("trace: joined minutes lose their end or paths");
  else if (JSON.stringify(summary) !== JSON.stringify({ events: 115, requests: 108, hosts: ["app-01", "web-01"], attacks: 108, answeredAttacks: 3, logons: 1, failedLogons: 6 })) fail(`trace summary: ${JSON.stringify(summary)}`);
  else ok("minutes joined into steps, success marked, totals right");
  const shell = trace.buildTraces([web(1, "probe_path", true, 9), auth(5, "logon succeeded", 1)].map((row) => ({ ...row, who: "10.0.0.5" })), ["10.0.0.5"], "access.log");
  if (shell.steps.some((step) => step.mark !== null)) fail("trace: a default page's 2xx and an internal logon are no marks");
  else ok("default page and internal logon not marked");
  if (/공격/.test(trace.summaryText({ events: 9, requests: 0, hosts: ["a"], attacks: 0, answeredAttacks: 0, logons: 0, failedLogons: 9 })) || !/웹 요청 108건.*2xx 응답 3건.*로그온 실패 6건/.test(trace.summaryText(summary))) fail("trace: the summary must name only the logs the address is in");
  else ok("summary names only the logs the address is in");
  const query = trace.traceQuery(["203.0.113.5", "198.51.100.7"]);
  if (!query.includes('array("198.51.100.7", "203.0.113.5")') || !query.includes("| parse tail,") || query.split("| summarize").length !== 2) fail("trace: the web query lost web_access.dql's source IP lines");
  else ok("web query keeps the findings' source IP and kinds");
  // Several addresses: one's failures must not mark another's logon; the marked one comes first.
  const other = (row, who) => ({ ...row, who });
  const many = trace.buildTraces([other(auth(1, "logon failed", 90), "203.0.113.5"), other(auth(9, "logon succeeded", 1), "10.0.0.5"), other(auth(2, "logon failed", 7), "198.51.100.7"), other(auth(8, "logon succeeded", 1), "198.51.100.7")], ["203.0.113.5", "10.0.0.5", "198.51.100.7", "192.0.2.1"], null);
  const order = many.traces.map((item) => `${item.ip}:${item.mark}`).join(" ");
  if (order !== "198.51.100.7:critical 10.0.0.5:null 203.0.113.5:null" || many.missing.join() !== "192.0.2.1" || many.summary.failedLogons !== 97 || many.steps.length !== 4) fail(`trace of several addresses: ${order}, missing ${many.missing.join()}`);
  else ok("several addresses: judged apart, the marked one first");
  const mixed = trace.buildTraces([other(web(1, "other", true, 50), "203.0.113.5"), other(web(2, "probe_path", false, 1), "203.0.113.5"), other(web(3, "auth_denied", false, 2), "203.0.113.5"), other(web(4, "injection", true, 1), "203.0.113.5"), other(auth(5, "ssh session", 3), "203.0.113.5"), other(auth(6, "logon failed", 3), "203.0.113.5")], ["203.0.113.5"], null).steps;
  const kinds = (filter) => trace.filterSteps(mixed, filter).map((step) => step.kind).join(" ");
  if (kinds("notable") !== "probe_path auth_denied injection logon failed" || kinds("suspect") !== "injection" || trace.filterSteps(mixed, "all").length !== 6) fail(`trace filters: ${kinds("notable")} / ${kinds("suspect")}`);
  else ok("filters: everyday traffic hidden, suspected success alone");
  let refused = false;
  try { trace.traceQuery(['1.2.3.4', '1.2.3.4") or true']); } catch { refused = true; }
  if (refused) ok("only addresses get into a query");
  else fail("trace: a text that is no address got into the query");
  const window = trace.traceWindow({ last: at(0) }, at(0), Date.parse(at(30)));
  if (window.to !== at(30) || Date.parse(window.to) - Date.parse(window.from) !== 6 * 3600000) fail(`trace window ${JSON.stringify(window)}`);
  else ok("window: six hours, never past now");
}

// 3b. Software lifecycle synthetic sets.
console.log("Lifecycle");
for (const file of existsSync(join(root, "security-tests", "lifecycle")) ? readdirSync(join(root, "security-tests", "lifecycle")).filter((entry) => entry.endsWith(".json")) : []) {
  const set = JSON.parse(readFileSync(join(root, "security-tests", "lifecycle", file), "utf8"));
  const { findings, stats } = checkLifecycle(`lifecycle/${file}`, set.records, Date.parse(set.now), null);
  for (const expected of set.expect) {
    const match = findings.find((finding) => finding.kind === expected.kind && finding.subject === expected.subject);
    if (!match) fail(`${file}: no ${expected.kind} ${expected.subject}`);
    else if (match.severity !== expected.severity) fail(`${file}: ${expected.subject} is ${match.severity}, expected ${expected.severity}`);
    else if (expected.key !== undefined && match.key !== expected.key) fail(`${file}: ${expected.subject} key ${match.key}, expected ${expected.key}`);
    else if (expected.hosts !== undefined && match.hosts.length !== expected.hosts) fail(`${file}: ${expected.subject} on ${match.hosts.length} hosts, expected ${expected.hosts}`);
    else if (expected.whyHas !== undefined && !match.why.includes(expected.whyHas)) fail(`${file}: ${expected.subject} does not say "${expected.whyHas}"`);
    else if (expected.statusHas !== undefined && !match.statuses.includes(expected.statusHas)) fail(`${file}: ${expected.subject} statuses ${match.statuses.join(", ")} lack "${expected.statusHas}"`);
    else ok(`${file}: ${expected.subject} ${match.severity}`);
  }
  for (const subject of set.absent ?? []) if (findings.some((finding) => finding.subject === subject)) fail(`${file}: ${subject} is a finding, expected none`);
  if (set.count !== undefined && findings.length !== set.count) fail(`${file}: ${findings.length} findings, expected ${set.count}: ${findings.map((finding) => finding.subject).join(", ")}`);
  for (const [field, value] of Object.entries(set.stats ?? {})) if (stats[field] !== value) fail(`${file}: stats.${field} ${stats[field]}, expected ${value}`);
}

// 3b2. Owner groups: the host group or a tag, and where a host without it goes.
console.log("Owners");
{
  const index = core.hostIndex([
    { name: "web-1", group: "SHOP", tags: ["[AWS]Service:SHOP", "env:prod"] },
    { name: "web-2", group: "", tags: ["[AWS]Service:SHOP", "env:prod"] },
    { name: "batch-1", group: "", tags: ["[AWS]Service:PAY"] },
    { name: "lone-1", group: "", tags: [] },
    { name: "db-1", group: "DATA", tags: [] },
  ]);
  const finding = (group, hosts) => ({ group, hosts });
  const cases = [
    ["host group kept", finding("SHOP", ["web-1"]), "", "", "SHOP"],
    ["no group, no fallback", finding("", ["web-2"]), "", "", "-"],
    ["lifecycle '-' row, no fallback", finding("-", ["web-2"]), "", "", "-"],
    ["no group, tag fallback", finding("", ["web-2"]), "", "[AWS]Service", "SHOP"],
    ["lifecycle '-' row, tag fallback", finding("-", ["web-2", "batch-1"]), "", "[AWS]Service", "PAY, SHOP"],
    ["fallback missing too", finding("", ["lone-1"]), "", "[AWS]Service", "-"],
    ["tag basis", finding("SHOP", ["web-1"]), "env", "", "prod"],
    ["tag basis, host without it, no fallback", finding("DATA", ["db-1"]), "env", "", "-"],
    ["tag basis, host group fallback", finding("DATA", ["db-1"]), "env", "@hostgroup", "DATA"],
    ["tag basis, own value wins over fallback", finding("", ["web-2", "db-1"]), "env", "@hostgroup", "DATA, prod"],
  ];
  for (const [label, item, groupBy, fallback, expected] of cases) {
    const owner = core.ownerOf(item, groupBy, index, fallback);
    if (owner !== expected) fail(`owner, ${label}: ${owner}, expected ${expected}`);
    else ok(`owner, ${label}: ${owner}`);
  }
}

// 3c. The reference table the app function fetches.
console.log("Lifecycle table");
{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const converted = lifecycle.tableFromEndoflife([
    { cycle: "25", eol: "2030-09-30", extendedSupport: "2033-09-30", lts: true },
    { cycle: "1.31", eol: false, extendedSupport: false },
    { cycle: 26, eol: "2026-09-18" },
    { cycle: "4", eol: true },
  ]);
  if (!same(converted, { "25": ["2030-09-30", "2033-09-30"], "1.31": [null], "26": ["2026-09-18"] })) fail(`endoflife.date rows converted wrong: ${JSON.stringify(converted)}`);
  else ok("endoflife.date rows: dates, not announced, number cycles, ended without a date");
  for (const [label, answer] of [["an object", { message: "Not found" }], ["no rows", []], ["a word for a date", [{ cycle: "1", eol: "soon" }]], ["a row that is not an object", ["1.0"]]]) {
    if (lifecycle.tableFromEndoflife(answer) !== null) fail(`endoflife.date answer with ${label} was accepted`);
    else ok(`refused: ${label}`);
  }
  // Every bundled product survives a round trip through the converter (the function and the bundle agree on the shape).
  const drift = lifecycle.LIFECYCLE_PRODUCTS.filter((product) => !same(lifecycle.tableFromEndoflife(Object.entries(lifecycle.LIFECYCLE_TABLE[product]).map(([cycle, [eol, extended]]) => ({ cycle, eol: eol ?? false, extendedSupport: extended ?? false }))), lifecycle.LIFECYCLE_TABLE[product]));
  if (drift.length > 0) fail(`bundled table does not round-trip: ${drift.join(", ")}`);
  else ok(`bundled table round-trips (${lifecycle.LIFECYCLE_PRODUCTS.length} products)`);

  const set = JSON.parse(readFileSync(join(root, "security-tests", "lifecycle", "runtimes-and-os.json"), "utf8"));
  const reference = lifecycle.mergeReference("2027-01-05", { nodejs: { ...lifecycle.LIFECYCLE_TABLE.nodejs, "22": ["2026-12-01"] }, php: { "8.2": ["someday"] } });
  if (reference.table.nodejs["22"][0] !== "2026-12-01" || !reference.failed.includes("php") || reference.failed.includes("nodejs") || reference.table.php !== lifecycle.LIFECYCLE_TABLE.php) fail("mergeReference: fetched product not used, or a bad one not kept from the bundle");
  else ok(`merge: fetched nodejs used, bad php and ${reference.failed.length - 1} missing products kept from the bundle`);
  const { findings, stats } = lifecycle.buildLifecycleFindings(set.records, Date.parse(set.now), "Korean", reference);
  const node22 = findings.find((finding) => finding.subject === "Node.js 22");
  if (node22?.severity !== "high" || node22.eos !== "2026-12-01") fail(`Node.js 22 under the fetched table: ${node22?.severity} ${node22?.eos}`);
  else ok("judged by the fetched table: Node.js 22 past its new date is high");
  const unlisted = findings.find((finding) => finding.subject === "PHP 8.9");
  if (!unlisted?.why.includes("2027-01-05") || stats.asOf !== "2027-01-05" || stats.source !== "endoflife.date") fail("the fetched table's date is not what the page and the unlisted row say");
  else ok("the fetched table's date reaches the stats and the unlisted row");
}

// 4. Saved tenant sets.
console.log("Saved sets");
for (const set of existsSync(fixtures) ? readdirSync(fixtures) : []) {
  const dir = join(fixtures, set);
  const read = (name) => (existsSync(join(dir, `${name}.json`)) ? JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) : null);
  const input = Object.fromEntries(Object.entries(INPUTS).map(([key, name]) => [key, read(name)]));
  // Sets saved before new_patterns.dql have no patterns - not a failed query.
  if (input.patterns === null) delete input.patterns;
  const window = read("window") ?? { from: "", to: "", label: set, webSampling: 1 };
  render(set, input, window, read("hosts"));
  const inventory = read("lifecycle");
  if (inventory) checkLifecycle(`${set} lifecycle`, inventory, Date.parse(window.to) || Date.now(), window.from ? window : null);
}

// 5. The pattern search's stored hours.
console.log("Pattern baseline");
{
  const bundle = join(work, "pattern-baseline.mjs");
  await build({ entryPoints: [join(root, "ui", "app", "securityPatternBaseline.ts")], outfile: bundle, format: "esm", bundle: true, logLevel: "error" });
  const B = await import(pathToFileURL(bundle).href + "?" + Date.now());
  const H = 3600000;
  const at = (hour) => hour * H;
  const check = (label, condition) => (condition ? ok(label) : fail(label));
  const row = (prog, t, hour, n, known = 0) => ({ prog, t, group: "g1", hour: new Date(at(hour)).toISOString(), n, known });
  // A window from hour 1000.5 (a search at xx:30), 72 hours before it from hour 928.5.
  const from = at(1000.5);
  const base = from - 72 * H;
  const first = B.planPatternRead(null, "s", from, base);
  check("first search reads the whole span from its first hour", first.reuse === null && first.gapFrom === at(928) && first.gapTo === from);
  const rows = [row("sshd", "a", 930, 5), row("sshd", "a", 1000, 2), row("Windows Security Log", "4673", 950, 7, 1)];
  const stored = B.nextPatternHours(first, rows, "s", true, null);
  check("stores complete hours only (not the hour the window starts in)", stored && stored.from === 928 && stored.to === 1000 && stored.keys["sshd\ta\t\tg1"].h[1000] === undefined && stored.keys["sshd\ta\t\tg1"].h[930] === 5);
  const baseline = B.patternBaseline(first, rows);
  check("the partial hour still counts for this search", baseline.get("sshd\ta\t\tg1").before === 7 && baseline.get("Windows Security Log\t4673\t\tg1").known === true);
  const later = B.planPatternRead(stored, "s", at(1003.25), at(1003.25) - 72 * H);
  check("a later search reuses the stored hours and reads only the gap", later.reuse === stored && later.gapFrom === at(1000) && later.gapTo === at(1003.25));
  const laterBase = B.patternBaseline(later, [row("sshd", "a", 1001, 1)]);
  check("the stored hours before the span's first hour are left out", laterBase.get("sshd\ta\t\tg1").before === 1 + 0 && !laterBase.has("x"));
  check("other settings do not reuse", B.planPatternRead(stored, "other", at(1003), at(931)).reuse === null);
  check("a window before the stored hours reads its whole span", B.planPatternRead(stored, "s", at(950), at(878)).reuse === null);
  const past = B.planPatternRead(stored, "s", at(980), at(908));
  check("a past window does not move the stored hours back", B.nextPatternHours(past, [], "s", true, stored) === null);
  check("an incomplete read is not stored", B.nextPatternHours(later, [], "s", false, stored) === null);
  const merged = B.nextPatternHours(later, [row("sshd", "a", 1001, 1), row("sshd", "b", 1003, 4)], "s", true, stored);
  check("a later search extends the stored hours", merged && merged.from === 928 && merged.to === 1003 && merged.keys["sshd\ta\t\tg1"].h[1001] === 1 && merged.keys["sshd\tb\t\tg1"] === undefined);
  const window = B.withPatternBaseline([{ prog: "sshd", t: "a", group: "g1", now: 3, before: 0, knownLines: 0 }, { prog: "sshd", t: "z", group: "g1", now: 1, before: 0, knownLines: 0 }], baseline, new Set());
  check("window records get the span's count; unseen ones stay new", window[0].before === 7 && window[1].before === 0);
  const hostRow = (hour, hosts) => ({ ...row("Windows Security Log", "4624", hour, 1), hosts });
  const hostState = B.nextPatternHours(first, [hostRow(930, ["win-old"]), hostRow(990, ["win-a", null])], "s", true, null);
  const seen = B.patternHostsSeen(B.planPatternRead(hostState, "s", at(1005), at(1005) - 72 * H), [hostRow(1002, ["win-b"])]);
  check("hosts seen: stored ones inside the span and the gap's, not older ones", seen.has("win-a") && seen.has("win-b") && !seen.has("win-old"));
  const started = { prog: "Windows Security Log", t: "4624", group: "g1", newHosts: ["win-a", "win-c"] };
  check("only hosts without a line in the span stay new", B.withPatternBaseline([started], new Map(), seen)[0].newHosts.join() === "win-c" && B.withPatternBaseline([started], new Map(), null)[0].newHosts.length === 0);
  check("the older stored form is not used", B.parsePatternHours(JSON.stringify({ ...merged, v: 1 })) === null);
  check("stored state parses back", B.parsePatternHours(JSON.stringify(merged))?.to === 1003 && B.parsePatternHours("{}") === null && B.parsePatternHours("not json") === null);
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
