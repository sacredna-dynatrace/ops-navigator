/**
 * Software lifecycle (S/W 수명주기) for the Security page: which runtimes and OS versions running now
 * are past their end of support, or reach it within a year - from security-queries/lifecycle.dql.
 *
 * No runtime imports (types only), like securitySignals.ts: the weekly briefing can take it as plain
 * JavaScript later. The briefing does not report it yet.
 *
 * What tenant D's dashboard taught (2026-12-22), the one this replaces:
 * - the table was copied into fifteen tiles and had drifted - Node.js 26 missing on 18 hosts, Temurin 17
 *   ending 2027-10 where Adoptium says 2029-01, nginx 1.30 given an end date nobody announced (128 rows
 *   "within six months");
 * - Java's vendor decides its date (Corretto 17 ends 2029-10, Oracle's Premier Support 2026-09), and
 *   the version is often missing where the dashboard looked (34 Corretto hosts dropped silently).
 * So the table is here once, from endoflife.date, and a version found nowhere is shown, not dropped.
 */
import type { SecFinding, SecLanguage, SecRecord, SecSeverity } from "./securitySignals";

/** When the table below was taken from endoflife.date: the bundled fallback for a tenant that cannot reach it. */
export const LIFECYCLE_AS_OF = "2026-12-22";

/**
 * End of support per product and release cycle (endoflife.date, LIFECYCLE_AS_OF): [eol, extended].
 * eol null: no end announced (or, for .NET Framework 4.7+, the Windows it runs on). extended: paid
 * support after it (Oracle Extended, RHEL ELS, Ubuntu Pro, Windows ESU, Debian LTS).
 */
export type LifecycleTable = Record<string, Record<string, [string | null, string?]>>;
export const LIFECYCLE_TABLE: LifecycleTable = {
  "nodejs": { "26": ["2029-04-30"], "25": ["2026-06-01"], "24": ["2028-04-30"], "23": ["2025-06-01"], "22": ["2027-04-30"], "21": ["2024-06-01"], "20": ["2026-04-30"], "19": ["2023-06-01"], "18": ["2025-04-30"], "17": ["2022-06-01"], "16": ["2023-09-11"], "15": ["2021-06-01"], "14": ["2023-04-30"], "13": ["2020-06-01"], "12": ["2022-04-30"], "11": ["2019-06-30"], "10": ["2021-04-30"], "9": ["2018-06-30"], "8": ["2019-12-31"], "7": ["2017-06-30"], "6": ["2019-04-30"], "5": ["2016-06-30"], "4": ["2018-04-30"] },
  "php": { "8.6": ["2030-12-31"], "8.5": ["2029-12-31"], "8.4": ["2028-12-31"], "8.3": ["2027-12-31"], "8.2": ["2026-12-31"], "8.1": ["2025-12-31"], "8.0": ["2023-11-26"], "7.4": ["2022-11-28"], "7.3": ["2021-12-06"], "7.2": ["2020-11-30"], "7.1": ["2019-12-01"], "7.0": ["2019-01-10"], "5.6": ["2018-12-31"], "5.5": ["2016-07-21"], "5.4": ["2015-09-14"], "5.3": ["2014-08-14"], "5.2": ["2011-01-06"], "5.1": ["2006-08-24"], "4.4": ["2008-08-07"], "5.0": ["2005-09-05"], "4.3": ["2005-03-31"], "4.2": ["2002-09-06"], "4.1": ["2002-03-12"], "4.0": ["2001-06-23"] },
  "nginx": { "1.31": [null], "1.30": [null], "1.29": ["2026-05-13"], "1.28": ["2026-04-14"], "1.27": ["2025-06-24"], "1.26": ["2025-04-23"], "1.25": ["2024-05-29"], "1.24": ["2024-04-23"], "1.23": ["2023-05-23"], "1.22": ["2023-04-11"], "1.21": ["2022-06-21"], "1.20": ["2022-05-24"], "1.19": ["2021-05-25"], "1.18": ["2021-04-20"], "1.17": ["2020-05-26"], "1.16": ["2020-04-20"], "1.15": ["2019-05-21"], "1.14": ["2019-04-23"], "1.13": ["2018-06-05"], "1.12": ["2018-04-17"], "1.11": ["2017-04-25"], "1.10": ["2017-04-12"], "1.9": ["2016-05-24"], "1.8": ["2016-04-26"], "1.7": ["2015-04-28"], "1.6": ["2015-04-21"], "1.5": ["2014-04-24"], "1.4": ["2014-04-24"], "1.3": ["2013-05-07"], "1.2": ["2013-04-24"], "1.1": ["2012-05-15"], "1.0": ["2012-04-23"] },
  "python": { "3.15": ["2031-10-31"], "3.14": ["2030-10-31"], "3.13": ["2029-10-31"], "3.12": ["2028-10-31"], "3.11": ["2027-10-31"], "3.10": ["2026-10-01"], "3.9": ["2025-10-31"], "3.8": ["2024-10-07"], "3.7": ["2023-06-27"], "3.6": ["2021-12-23"], "3.5": ["2020-09-30"], "3.4": ["2019-03-18"], "3.3": ["2017-09-29"], "3.2": ["2016-02-20"], "2.7": ["2020-01-01"], "3.1": ["2012-04-09"], "3.0": ["2009-06-27"], "2.6": ["2013-10-29"], "2.5": ["2011-05-26"], "2.4": ["2008-12-19"], "2.3": ["2008-03-11"], "2.2": ["2003-05-30"], "2.1": ["2002-04-09"] },
  "tomcat": { "11.0": [null], "10.1": [null], "10.0": ["2022-10-31"], "9.0": ["2027-03-31"], "8.5": ["2024-03-31"], "8.0": ["2018-06-30"], "7": ["2021-03-31"], "6": ["2016-12-31"], "5": ["2012-09-30"], "4": ["2009-06-25"] },
  "apache-http-server": { "2.4": [null], "2.2": ["2017-07-11"], "2.0": ["2013-07-10"], "1.3": ["2010-02-03"] },
  "dotnet": { "11": ["2028-11-14"], "10": ["2028-11-14"], "9": ["2026-11-10"], "8": ["2026-11-10"], "7": ["2024-05-14"], "6": ["2024-11-12"], "5": ["2022-05-10"], "3.1": ["2022-12-13"], "3.0": ["2020-03-03"], "2.2": ["2019-12-23"], "2.1": ["2021-08-21"], "2.0": ["2018-10-01"], "1.1": ["2019-06-27"], "1.0": ["2019-06-27"] },
  "dotnetfx": { "4.8.1": [null], "4.8": [null], "4.7.2": [null], "4.7.1": [null], "4.7": [null], "4.6.2": ["2027-01-12"], "4.6.1": ["2022-04-26"], "4.6": ["2022-04-26"], "4.5.2": ["2022-04-26"], "4.5.1": ["2016-01-12"], "4.5": ["2016-01-12"], "4.0": ["2016-01-12"], "3.5-sp1": ["2029-01-09"] },
  "amazon-corretto": { "27": ["2027-04-30"], "26": ["2026-10-31"], "25": ["2032-10-31"], "24": ["2025-10-31"], "23": ["2025-04-30"], "22": ["2024-10-15"], "21": ["2030-10-31"], "20": ["2023-10-17"], "19": ["2023-04-19"], "18": ["2022-10-18"], "17": ["2029-10-31"], "16": ["2021-10-19"], "15": ["2021-04-20"], "11": ["2032-01-31"], "8": ["2030-12-31"] },
  "oracle-jdk": { "27": ["2027-03-31"], "26": ["2026-09-18"], "25": ["2030-09-30", "2033-09-30"], "24": ["2025-09-16"], "23": ["2025-03-18"], "22": ["2024-09-17"], "21": ["2028-09-30", "2031-09-30"], "20": ["2023-09-19"], "19": ["2023-03-21"], "18": ["2022-09-20"], "17": ["2026-09-30", "2029-09-30"], "16": ["2021-09-14"], "15": ["2021-03-16"], "14": ["2020-09-16"], "13": ["2020-03-17"], "12": ["2019-09-17"], "11": ["2023-09-30", "2032-01-31"], "10": ["2018-09-25"], "9": ["2018-03-20"], "8": ["2022-03-31", "2030-12-31"], "7": ["2019-07-31", "2022-07-19"], "6": ["2018-12-31"], "5": ["2009-10-30"], "1.4": ["2008-10-30"], "1.3": ["2006-03-31"], "1.2": ["2003-11-30"], "1.1": ["2002-10-09"], "1.0": ["1996-05-07"] },
  "eclipse-temurin": { "27": ["2027-03-09"], "26": ["2026-09-22"], "25": ["2033-09-30"], "24": ["2025-09-22"], "23": ["2025-03-18"], "22": ["2024-09-17"], "21": ["2031-09-30"], "20": ["2023-09-19"], "19": ["2023-03-31"], "18": ["2022-09-30"], "17": ["2029-01-31"], "11": ["2032-01-31"], "16": ["2021-09-30"], "8": ["2032-12-31"] },
  "rhel": { "10": ["2035-05-31", "2039-05-31"], "9": ["2032-05-31", "2036-05-31"], "8": ["2029-05-31", "2033-05-31"], "7": ["2024-06-30", "2029-05-31"], "6": ["2020-11-30", "2024-06-30"], "5": ["2017-03-31", "2020-11-30"], "4": ["2012-02-29", "2017-03-31"] },
  "centos": { "8": ["2021-12-31"], "7": ["2024-06-30"], "6": ["2020-11-30"], "5": ["2017-03-31"] },
  "centos-stream": { "10": ["2030-05-31"], "9": ["2027-05-31"], "8": ["2024-05-31"] },
  "rocky-linux": { "10": ["2035-05-31"], "9": ["2032-05-31"], "8": ["2029-05-31"] },
  "almalinux": { "10": ["2035-05-31"], "9": ["2032-05-31"], "8": ["2029-05-31"] },
  "oracle-linux": { "10": ["2035-06-30", "2038-06-30"], "9": ["2032-06-30", "2035-06-30"], "8": ["2029-07-31", "2032-07-31"], "7": ["2024-12-31", "2029-07-31"], "6": ["2021-03-31", "2024-12-31"] },
  "amazon-linux": { "2023": ["2029-06-30"], "2": ["2026-06-30"], "2018.03": ["2023-12-31"], "2017.09": ["2023-12-31"], "2017.03": ["2023-12-31"], "2016.09": ["2023-12-31"], "2016.03": ["2023-12-31"], "2015.09": ["2023-12-31"], "2015.03": ["2023-12-31"], "2014.09": ["2023-12-31"], "2014.03": ["2023-12-31"], "2013.09": ["2023-12-31"], "2013.03": ["2023-12-31"], "2012.09": ["2023-12-31"], "2012.03": ["2023-12-31"], "2011.09": ["2023-12-31"], "2010.11": ["2023-12-31"] },
  "ubuntu": { "26.10": ["2027-07-15"], "26.04": ["2031-05-29", "2036-04-23"], "25.10": ["2026-07-09"], "25.04": ["2026-01-15"], "24.10": ["2025-07-10"], "24.04": ["2029-05-31", "2034-04-25"], "23.10": ["2024-07-12"], "23.04": ["2024-01-20"], "22.10": ["2023-07-20"], "22.04": ["2027-06-01", "2032-04-21"], "21.10": ["2022-07-14"], "21.04": ["2022-01-20"], "20.10": ["2021-07-22"], "20.04": ["2025-05-31", "2030-04-23"], "19.10": ["2020-07-06"], "19.04": ["2020-01-23"], "18.10": ["2019-07-18"], "18.04": ["2023-05-31", "2028-04-26"], "17.10": ["2018-07-19"], "17.04": ["2018-01-13"], "16.10": ["2017-07-20"], "16.04": ["2021-04-02", "2026-04-02"], "15.10": ["2016-07-28"], "15.04": ["2016-02-04"], "14.10": ["2015-07-23"], "14.04": ["2019-04-02", "2024-04-02"], "13.10": ["2014-07-17"], "13.04": ["2014-01-27"], "12.10": ["2014-05-16"], "12.04": ["2017-04-28", "2019-04-26"], "11.10": ["2013-05-09"], "11.04": ["2012-10-28"], "10.10": ["2012-04-10"], "10.04": ["2013-05-09"], "9.10": ["2011-04-30"], "9.04": ["2010-10-23"], "8.10": ["2010-04-30"], "8.04": ["2013-05-09"], "7.10": ["2009-04-18"], "7.04": ["2008-10-19"], "6.10": ["2008-04-26"], "6.06": ["2011-06-01"], "5.10": ["2007-04-13"], "5.04": ["2006-10-31"], "4.10": ["2006-04-30"] },
  "debian": { "13": ["2030-06-30", "2035-06-30"], "12": ["2028-06-30", "2033-06-30"], "11": ["2026-08-31", "2031-06-30"], "10": ["2024-06-30", "2029-06-30"], "9": ["2022-07-01", "2027-06-30"], "8": ["2020-06-30", "2025-06-30"], "7": ["2018-05-31", "2020-06-30"], "6": ["2016-02-29"], "5": ["2012-02-06"], "4": ["2010-02-15"], "3.1": ["2008-03-31"], "3.0": ["2006-06-30"], "2.2": ["2003-06-30"], "2.1": ["2000-10-30"], "2.0": ["1999-02-15"], "1.3": ["1998-12-08"], "1.2": ["1997-10-23"], "1.1": ["1996-12-12"] },
  "sles": { "16.1": ["2028-11-30", "2031-11-30"], "16.0": ["2027-11-30", "2030-11-30"], "15.7": ["2031-07-31", "2034-07-31"], "15.6": ["2025-12-31", "2028-12-31"], "15.5": ["2024-12-31", "2027-12-31"], "15.4": ["2023-12-31", "2026-12-31"], "15.3": ["2022-12-31", "2025-12-31"], "15.2": ["2021-12-31", "2024-12-31"], "12.5": ["2024-10-31", "2027-10-31"], "15.1": ["2021-01-31", "2024-01-31"], "12.4": ["2020-06-30", "2023-06-30"], "15.0": ["2019-12-31", "2022-12-31"], "12.3": ["2019-06-30", "2022-06-30"], "12.2": ["2018-03-31", "2021-03-31"], "12.1": ["2017-05-31", "2020-05-31"], "11.4": ["2019-03-31", "2022-03-31"], "12.0": ["2016-06-30", "2019-07-01"], "11.3": ["2016-01-31", "2019-01-30"], "11.2": ["2014-01-31", "2017-01-30"], "10.4": ["2013-07-31", "2016-07-30"], "11.1": ["2012-08-31", "2015-08-30"], "10.3": ["2011-10-11", "2014-10-31"], "11.0": ["2010-12-31", "2010-12-31"], "10.2": ["2010-04-11", "2013-04-10"], "10.1": ["2008-11-30", "2010-12-31"], "10.0": ["2007-12-31", "2007-12-31"] },
  "windows-server": { "2025": ["2034-11-14"], "23h2-ac": ["2026-05-12"], "2022": ["2031-10-14"], "20h2-sac": ["2022-08-09"], "2004-sac": ["2021-12-14"], "1909-sac": ["2021-05-11"], "1903-sac": ["2020-12-08"], "1809-sac": ["2020-11-10"], "2019": ["2029-01-09"], "1803-sac": ["2019-11-12"], "1709-sac": ["2019-04-09"], "2016": ["2027-01-12", "2030-01-08"], "2012-r2": ["2023-10-10", "2026-10-13"], "2012": ["2023-10-10", "2026-10-13"], "2008-r2-sp1": ["2020-01-14", "2023-01-10"], "2008-sp2": ["2020-01-14", "2023-01-10"], "2003-sp2": ["2015-07-14"], "2003-sp1": ["2009-04-14"], "2003": ["2007-04-10"], "2000": ["2010-07-13"] },
};

type ProductText = { Korean: string; English: string };
type Product = { label: string; basis: string; os?: boolean; note?: ProductText; extended?: ProductText };

/** How each product is named ({v} is the cycle), whose dates the table has, and what to know about it. */
const PRODUCTS: Record<string, Product> = {
  nodejs: { label: "Node.js {v}", basis: "Node.js release schedule" },
  php: { label: "PHP {v}", basis: "php.net" },
  nginx: { label: "nginx {v}", basis: "nginx.org", note: { Korean: "nginx는 다음 stable이 나오면 이전 버전의 지원을 끝냅니다(짝수가 stable, 홀수가 mainline).", English: "nginx ends a version when the next stable comes out (even minors are stable, odd ones mainline)." } },
  python: { label: "Python {v}", basis: "python.org" },
  tomcat: { label: "Tomcat {v}", basis: "tomcat.apache.org" },
  "apache-http-server": { label: "Apache httpd {v}", basis: "httpd.apache.org" },
  dotnet: { label: ".NET {v}", basis: "Microsoft .NET support policy" },
  dotnetfx: { label: ".NET Framework {v}", basis: "Microsoft .NET Framework lifecycle", note: { Korean: ".NET Framework 4.7 이상은 설치된 Windows의 지원 기간을 따릅니다.", English: ".NET Framework 4.7 and later follow the Windows they run on." } },
  "amazon-corretto": { label: "Java {v} (Amazon Corretto)", basis: "Amazon Corretto support calendar" },
  "oracle-jdk": { label: "Java {v} (Oracle)", basis: "Oracle Java SE Premier Support",
    note: { Korean: "공급사가 Oracle로 보고된 Java입니다. Oracle의 무료 OpenJDK 빌드(jdk.java.net)도 같은 이름으로 보고되며, 그 빌드는 다음 버전이 나오면 업데이트가 끝납니다.", English: "Java reported with Oracle as its vendor. Oracle's free OpenJDK builds (jdk.java.net) report the same name, and those get no updates once the next version is out." },
    extended: { Korean: "Oracle Extended Support", English: "Oracle Extended Support" } },
  "eclipse-temurin": { label: "Java {v}", basis: "Eclipse Temurin (Adoptium)" },
  rhel: { label: "RHEL {v}", basis: "Red Hat", os: true, extended: { Korean: "ELS(유료 연장 지원)", English: "Extended Life Cycle Support (paid)" } },
  centos: { label: "CentOS {v}", basis: "CentOS Project", os: true },
  "centos-stream": { label: "CentOS Stream {v}", basis: "CentOS Project", os: true },
  "rocky-linux": { label: "Rocky Linux {v}", basis: "Rocky Enterprise Software Foundation", os: true },
  almalinux: { label: "AlmaLinux {v}", basis: "AlmaLinux OS Foundation", os: true },
  "oracle-linux": { label: "Oracle Linux {v}", basis: "Oracle Linux lifetime support", os: true, extended: { Korean: "Extended Support", English: "Extended Support" } },
  "amazon-linux": { label: "Amazon Linux {v}", basis: "AWS", os: true },
  ubuntu: { label: "Ubuntu {v}", basis: "Canonical", os: true, extended: { Korean: "Ubuntu Pro(ESM)", English: "Ubuntu Pro (ESM)" } },
  debian: { label: "Debian {v}", basis: "Debian security support", os: true, extended: { Korean: "Debian LTS", English: "Debian LTS" } },
  sles: { label: "SLES {v}", basis: "SUSE", os: true, extended: { Korean: "LTSS(유료)", English: "LTSS (paid)" } },
  "windows-server": { label: "Windows Server {v}", basis: "Microsoft lifecycle", os: true, extended: { Korean: "ESU(유료 보안 업데이트)", English: "Extended Security Updates (paid)" } },
};

/** The table a judgment uses and where it came from: the bundled one, or endoflife.date fetched by the app function. */
export type LifecycleReference = { asOf: string; source: "bundled" | "endoflife.date"; table: LifecycleTable; failed: string[] };
export const LIFECYCLE_BUNDLED: LifecycleReference = { asOf: LIFECYCLE_AS_OF, source: "bundled", table: LIFECYCLE_TABLE, failed: [] };
/** The endoflife.date products the table holds: the app function fetches each one. */
export const LIFECYCLE_PRODUCTS = Object.keys(LIFECYCLE_TABLE);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * One product's endoflife.date answer (https://endoflife.date/api/<product>.json) as the table's rows:
 * eol false is "not announced" (null), eol true without a date is left out (ended, date unknown),
 * extendedSupport a date is kept. Null when the answer does not look like that API: the bundled rows stay.
 */
export function tableFromEndoflife(rows: unknown): Record<string, [string | null, string?]> | null {
  if (!Array.isArray(rows)) return null;
  const table: Record<string, [string | null, string?]> = {};
  for (const row of rows) {
    if (!isObject(row)) return null;
    const cycle = str(row.cycle);
    const eol = row.eol;
    const extended = row.extendedSupport;
    if (!cycle || eol === true) continue;
    if (eol !== false && !(typeof eol === "string" && DATE.test(eol))) return null;
    table[cycle] = typeof extended === "string" && DATE.test(extended) ? [eol === false ? null : eol, extended] : [eol === false ? null : eol];
  }
  return Object.keys(table).length > 0 ? table : null;
}

/** Stored rows (the app function's answer, kept in app state) when every one is [date|null, date?]. */
const storedRows = (rows: unknown): Record<string, [string | null, string?]> | null => {
  if (!isObject(rows) || Object.keys(rows).length === 0) return null;
  const ok = Object.values(rows).every((value) => Array.isArray(value) && value.length >= 1 && value.length <= 2
    && (value[0] === null || (typeof value[0] === "string" && DATE.test(value[0])))
    && (value.length === 1 || (typeof value[1] === "string" && DATE.test(value[1]))));
  return ok ? (rows as Record<string, [string | null, string?]>) : null;
};

/** The fetched products over the bundled ones: a product missing or malformed keeps the bundled rows and is listed. */
export function mergeReference(asOf: string, tables: unknown): LifecycleReference {
  const table: LifecycleTable = { ...LIFECYCLE_TABLE };
  const failed: string[] = [];
  for (const product of LIFECYCLE_PRODUCTS) {
    const rows = storedRows(isObject(tables) ? tables[product] : undefined);
    if (rows) table[product] = rows;
    else failed.push(product);
  }
  return { asOf, source: "endoflife.date", table, failed };
}

/** The runtimes judged, as OneAgent names them. CLR is left out: the DOTNET entry carries the same version. */
const RUNTIMES = ["JAVA", "NODE_JS", "PHP", "NGINX", "PYTHON", "APACHE_TOMCAT", "DOTNET", "APACHE_HTTP_SERVER"];
const RUNTIME_NAMES: Record<string, string> = { JAVA: "Java", NODE_JS: "Node.js", PHP: "PHP", NGINX: "nginx", PYTHON: "Python", APACHE_TOMCAT: "Tomcat", DOTNET: ".NET", APACHE_HTTP_SERVER: "Apache httpd" };

/** Within a year: medium within six months, low after that. Past its end: high. */
const DUE_DAYS = 365;
const SOON_DAYS = 180;
const DAY = 86400000;

const str = (value: unknown): string => (value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value));
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const known = (value: string) => (value === "null" ? "" : value);

type Tech = { type: string; edition: string; version: string };

const techList = (value: unknown): Tech[] =>
  (Array.isArray(value) ? value : []).filter(isObject).map((item) => ({ type: str(item.type), edition: known(str(item.edition)), version: known(str(item.version)) }));

/** The classic entity's "type:JAVA,edition:Amazon.com Inc.,version:21.0.12". */
const classicList = (value: unknown): Tech[] =>
  (Array.isArray(value) ? value : []).map(str).flatMap((item) => {
    const match = /^type:([^,]*),edition:(.*),version:(.*)$/.exec(item);
    return match ? [{ type: match[1], edition: known(match[2]), version: known(match[3]) }] : [];
  });

const cleanVersion = (version: string) => version.replace(/^(nginx|apache)\//i, "").replace(/^v(?=\d)/i, "").trim();
/** A version as shown: four numeric parts read as an address (Assist refuses those), so "21.0.13.1" is "21.0.13+1" and "9.0.78.0" "9.0.78". */
const displayVersion = (version: string) => {
  const clean = cleanVersion(version);
  const numbers = clean.split(".");
  if (numbers.length < 4 || !numbers.every((part) => /^\d+$/.test(part))) return clean;
  const build = numbers.slice(3);
  return numbers.slice(0, 3).join(".") + (build.every((part) => Number(part) === 0) ? "" : "+" + build.join("."));
};
const parts = (version: string) => cleanVersion(version).split(/[._-]/).filter(Boolean);

/** Which product's dates apply: Java by its vendor, .NET by Framework or not. */
export function productOf(type: string, edition: string, version: string): { product: string; fallback: boolean } | null {
  switch (type) {
    case "NODE_JS": return { product: "nodejs", fallback: false };
    case "PHP": return { product: "php", fallback: false };
    case "NGINX": return { product: "nginx", fallback: false };
    case "PYTHON": return { product: "python", fallback: false };
    case "APACHE_TOMCAT": return { product: "tomcat", fallback: false };
    case "APACHE_HTTP_SERVER": return { product: "apache-http-server", fallback: false };
    case "DOTNET": return { product: /framework/i.test(edition) || parts(version)[0] === "4" ? "dotnetfx" : "dotnet", fallback: false };
    case "JAVA":
      if (/corretto|amazon/i.test(edition)) return { product: "amazon-corretto", fallback: false };
      if (/oracle/i.test(edition)) return { product: "oracle-jdk", fallback: false };
      // Temurin's dates for every other build (Red Hat, Azul, Microsoft, unknown): the vendor's own may differ.
      return { product: "eclipse-temurin", fallback: !/temurin|adoptium|eclipse/i.test(edition) };
    default: return null;
  }
}

/** The table's cycle for a version: "1.8.0_392" is Java 8, "10.1.31.0" Tomcat 10.1, ".NET 8.0.11" cycle 8. */
export function cycleOf(product: string, version: string, reference: LifecycleTable = LIFECYCLE_TABLE): { cycle: string; listed: boolean } | null {
  const p = parts(version);
  if (p.length === 0 || !/^\d+$/.test(p[0])) return null;
  const table = reference[product] ?? {};
  const candidates =
    product === "amazon-corretto" || product === "oracle-jdk" || product === "eclipse-temurin" ? [p[0] === "1" && p[1] ? p[1] : p[0]]
    : product === "nodejs" ? [p[0]]
    : product === "dotnetfx" ? (p[0] === "3" ? ["3.5-sp1"] : [p.slice(0, 3).join("."), p.slice(0, 2).join(".")])
    : product === "dotnet" || product === "tomcat" ? [p.slice(0, 2).join("."), p[0]]
    : [p.slice(0, 2).join(".")];
  const hit = candidates.find((candidate) => candidate in table);
  // Not in the table: named as its own line is - ".NET Framework 4.9", "Tomcat 12.0".
  return hit ? { cycle: hit, listed: true } : { cycle: product === "dotnetfx" ? candidates[candidates.length - 1] : candidates[0], listed: false };
}

/** A host's OS as the table names it; null for one it has no family for (a desktop Windows, Container-Optimized OS). */
export function osOf(osVersion: string): { product: string; cycle: string } | null {
  const v = osVersion;
  let m: RegExpExecArray | null;
  if (/Amazon Linux 2023/.test(v)) return { product: "amazon-linux", cycle: "2023" };
  if (/Amazon Linux 2(?!\d)/.test(v)) return { product: "amazon-linux", cycle: "2" };
  if ((m = /Amazon Linux AMI (\d{4}\.\d{2})/.exec(v))) return { product: "amazon-linux", cycle: m[1] };
  if ((m = /Red Hat Enterprise Linux\D*?(\d+)/.exec(v))) return { product: "rhel", cycle: m[1] };
  if ((m = /CentOS Stream\D*?(\d+)/.exec(v))) return { product: "centos-stream", cycle: m[1] };
  if ((m = /CentOS\D*?(\d+)/.exec(v))) return { product: "centos", cycle: m[1] };
  if ((m = /Rocky Linux\D*?(\d+)/.exec(v))) return { product: "rocky-linux", cycle: m[1] };
  if ((m = /AlmaLinux\D*?(\d+)/.exec(v))) return { product: "almalinux", cycle: m[1] };
  if ((m = /Oracle Linux\D*?(\d+)/.exec(v))) return { product: "oracle-linux", cycle: m[1] };
  if ((m = /Ubuntu (\d+\.\d+)/.exec(v))) return { product: "ubuntu", cycle: m[1] };
  if ((m = /Debian GNU\/Linux (\d+)/.exec(v))) return { product: "debian", cycle: m[1] };
  if ((m = /SUSE Linux Enterprise Server (\d+)(?: SP(\d+))?/.exec(v))) return { product: "sles", cycle: `${m[1]}.${m[2] ?? "0"}` };
  if ((m = /Windows Server (\d{4})( R2)?/.exec(v))) {
    const year = m[1];
    const r2 = m[2] !== undefined;
    const cycle = year === "2012" ? (r2 ? "2012-r2" : "2012") : year === "2008" ? (r2 ? "2008-r2-sp1" : "2008-sp2") : year === "2003" ? "2003-sp2" : year;
    return { product: "windows-server", cycle };
  }
  return null;
}

/** OS-installed Python (amazon-efs-mount-watchdog, dnf): the OS's own lifecycle covers it. */
const isOsPython = (type: string, exe: string, container: boolean) => type === "PYTHON" && !container && /^\/usr\/(bin|libexec|lib)\/(platform-)?python/.test(exe);

/** "Windows Server 2012 R2", ".NET Framework 3.5 SP1": the table's cycle ids as people write them. */
const label = (product: string, cycle: string) => (PRODUCTS[product]?.label ?? product + " {v}").replace("{v}", cycle.replace(/-r2/i, " R2").replace(/-sp(\d)/i, " SP$1"));

/** Days from now to the date's start (UTC); negative when past. */
const daysTo = (date: string, now: number) => Math.floor((Date.parse(date + "T00:00:00Z") - now) / DAY);

/** The cycles still supported for more than a year: the upgrade targets, newest first. */
const supportedCycles = (product: string, now: number, reference: LifecycleTable): string[] => {
  const table = reference[product] ?? {};
  const numeric = (cycle: string) => cycle.split(/[.-]/).map((part) => Number(part) || 0);
  const newer = (a: string, b: string) => {
    const x = numeric(a);
    const y = numeric(b);
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  };
  return Object.entries(table).filter(([, [eol]]) => eol === null || daysTo(eol, now) > DUE_DAYS).map(([cycle]) => cycle).sort(newer).slice(0, 3);
};

const TEXT = {
  Korean: {
    software: "OneAgent 기술 감지",
    os: "호스트 OS",
    eolTitle: "지원이 끝난 S/W",
    dueTitle: "지원 종료 임박 S/W",
    osEolTitle: "지원이 끝난 OS",
    osDueTitle: "지원 종료 임박 OS",
    unlistedTitle: "기준표에 없는 버전",
    unknownTitle: "버전 미확인 런타임",
    eolWhy: (what: string, basis: string, date: string) => `${basis} 기준으로 ${what}의 지원은 ${date}에 끝났습니다. 지원이 끝난 버전에는 보안 패치가 나오지 않아, 새 취약점이 알려져도 고칠 수 없습니다.`,
    dueWhy: (what: string, basis: string, date: string, days: number) => `${basis} 기준으로 ${what}의 지원이 ${date}에 끝납니다(${days}일 남음).`,
    extended: (name: string, date: string) => ` 유료 연장 지원(${name})은 ${date}까지입니다.`,
    fallback: "공급사별 기준이 없는 Java 빌드라 Eclipse Temurin의 날짜로 판단했습니다. 공급사(Red Hat, Azul, Microsoft 등)의 날짜는 다를 수 있습니다.",
    targets: (cycles: string[]) => (cycles.length > 0 ? ` 1년 넘게 지원되는 버전: ${cycles.join(", ")}.` : ""),
    eolAction: (targets: string) => `지원되는 버전으로 올리세요.${targets} 당장 못 올리면 연장 지원 계약이나 대체 통제(접근 제한, WAF)를 확인하고, 처리 상태에 예외 사유와 예정일을 남기세요.`,
    dueAction: (targets: string) => `지원 종료일 전에 업그레이드 일정을 잡으세요.${targets} 일정이 정해지면 처리 상태 메모에 남기세요.`,
    unlistedWhy: (what: string, asOf: string) => `기준표(endoflife.date, ${asOf})에 ${what}이(가) 없습니다. 표가 만들어진 뒤에 나온 새 버전이거나, 표에 없는 아주 오래된 버전입니다.`,
    unlistedAction: "공급사의 수명주기 페이지에서 지원 종료일을 확인하세요. 아주 오래된 버전이면 지원이 끝난 것으로 보고 올리세요.",
    unknownWhy: (tech: string) => `OneAgent가 ${tech} 프로세스를 감지했지만 버전을 알려 주지 않았습니다(Smartscape와 classic 엔티티 모두). 컨테이너 안의 앱이면 이미지에 든 런타임의 버전입니다.`,
    unknownAction: "서버나 컨테이너 이미지에서 버전을 확인하세요(python --version, dotnet --list-runtimes, java -version). 지원이 끝난 버전이면 올리세요. 해당 기술의 OneAgent deep monitoring을 켜면 버전이 잡힐 수 있습니다.",
    left: (days: number) => `${days}일 남음`,
    past: (days: number) => `${days}일 지남`,
    versions: (version: string, n: number) => `${version} (${n}대)`,
    unknownSubject: (tech: string) => `${tech} (버전 미확인)`,
  },
  English: {
    software: "OneAgent technology detection",
    os: "Host OS",
    eolTitle: "Software past end of support",
    dueTitle: "Software nearing end of support",
    osEolTitle: "OS past end of support",
    osDueTitle: "OS nearing end of support",
    unlistedTitle: "Version not in the lifecycle table",
    unknownTitle: "Runtime of unknown version",
    eolWhy: (what: string, basis: string, date: string) => `By ${basis}, support for ${what} ended on ${date}. A version out of support gets no security fixes: a new vulnerability stays open.`,
    dueWhy: (what: string, basis: string, date: string, days: number) => `By ${basis}, support for ${what} ends on ${date} (in ${days} days).`,
    extended: (name: string, date: string) => ` Paid extended support (${name}) runs until ${date}.`,
    fallback: "A Java build without vendor dates of its own: judged by Eclipse Temurin's. The vendor's (Red Hat, Azul, Microsoft) may differ.",
    targets: (cycles: string[]) => (cycles.length > 0 ? ` Supported for more than a year: ${cycles.join(", ")}.` : ""),
    eolAction: (targets: string) => `Upgrade to a supported version.${targets} If that cannot happen now, check for an extended support contract or compensating controls (restricted access, WAF), and record the exception and its date in the triage note.`,
    dueAction: (targets: string) => `Plan the upgrade before the end date.${targets} Record the date in the triage note once set.`,
    unlistedWhy: (what: string, asOf: string) => `The lifecycle table (endoflife.date, ${asOf}) has no ${what}: newer than the table, or older than anything it lists.`,
    unlistedAction: "Check the end date on the vendor's lifecycle page. A very old version is out of support: upgrade it.",
    unknownWhy: (tech: string) => `OneAgent detected ${tech} processes but reported no version (neither Smartscape nor the classic entity). For an app in a container, it is the runtime in its image.`,
    unknownAction: "Check the version on the server or in the image (python --version, dotnet --list-runtimes, java -version) and upgrade one out of support. Deep monitoring for the technology may let OneAgent report it.",
    left: (days: number) => `in ${days} days`,
    past: (days: number) => `${days} days ago`,
    versions: (version: string, n: number) => `${version} (${n} hosts)`,
    unknownSubject: (tech: string) => `${tech} (version unknown)`,
  },
};

/** One process's runtimes: the first version any list has, the most specific vendor name. */
const runtimesOf = (record: SecRecord): { type: string; edition: string; version: string }[] => {
  const own = techList(record.os);
  const modules = [...techList(record.java), ...techList(record.dotnet), ...techList(record.nodejs)];
  const classic = classicList(record.classicTechs);
  const all = [...own, ...modules, ...classic];
  const types = RUNTIMES.filter((type) => all.some((item) => item.type === type));
  return types.map((type) => {
    const of = (items: Tech[]) => items.filter((item) => item.type === type);
    const version = [...of(own), ...of(modules), ...of(classic)].map((item) => item.version).find(Boolean) ?? "";
    const edition = [...of(modules), ...of(own), ...of(classic)].map((item) => item.edition).find(Boolean) ?? "";
    return { type, edition, version };
  });
};

type Entry = { kind: string; product: string; cycle: string; type: string; group: string; fallback: boolean; hosts: Set<string>; versions: Map<string, Set<string>>; processes: string[] };

export type LifecycleStats = { processes: number; hosts: number; osPython: number; asOf: string; source: LifecycleReference["source"]; failed: string[] };

/**
 * The lifecycle findings of the inventory: one per product cycle and host group (one upgrade), plus
 * one per runtime of unknown version and group. Supported ones beyond a year are not findings.
 * `now` decides what is past and what is due, so the same records read the same on the same day.
 */
export function buildLifecycleFindings(records: SecRecord[], now: number, language: SecLanguage, reference: LifecycleReference = LIFECYCLE_BUNDLED): { findings: SecFinding[]; stats: LifecycleStats } {
  const text = TEXT[language];
  const table = reference.table;
  const hostRows = new Map<string, SecRecord>();
  for (const record of records) if (str(record.row) === "host" && str(record.host)) hostRows.set(str(record.host), record);
  const groupOf = (record: SecRecord) => str(record.group) || str(hostRows.get(str(record.host))?.group) || "-";
  const entries = new Map<string, Entry>();
  const add = (kind: string, product: string, cycle: string, type: string, group: string, fallback: boolean, host: string, version: string, process: string) => {
    const id = [kind, product, cycle, group].join("|");
    const entry = entries.get(id) ?? { kind, product, cycle, type, group, fallback, hosts: new Set<string>(), versions: new Map<string, Set<string>>(), processes: [] };
    entry.hosts.add(host);
    entry.versions.set(version, (entry.versions.get(version) ?? new Set<string>()).add(host));
    entry.processes.push(`${host} · ${version || "-"} · ${process}`);
    entries.set(id, entry);
  };

  let processes = 0;
  let osPython = 0;
  for (const record of records) {
    if (str(record.row) !== "process") continue;
    processes += 1;
    const host = str(record.host) || "-";
    const group = groupOf(record);
    const exe = str(record.exe);
    const container = record.container === true || str(record.container) === "true";
    for (const runtime of runtimesOf(record)) {
      if (!runtime.version) {
        if (isOsPython(runtime.type, exe, container)) osPython += 1;
        else add("lifecycle_unknown", runtime.type, "", runtime.type, group, false, host, "", str(record.name));
        continue;
      }
      const product = productOf(runtime.type, runtime.edition, runtime.version);
      const cycle = product ? cycleOf(product.product, runtime.version, table) : null;
      if (!product || !cycle) continue;
      add(cycle.listed ? "lifecycle_software" : "lifecycle_unlisted", product.product, cycle.cycle, runtime.type, group, product.fallback, host, displayVersion(runtime.version), str(record.name));
    }
  }
  for (const [host, record] of hostRows) {
    const osVersion = str(record.osVersion);
    if (!osVersion) continue;
    const os = osOf(osVersion);
    const version = osVersion.replace(/\s*\(kernel[^)]*\)/, "").trim();
    if (!os) add("lifecycle_unlisted", "os", version, "OS", groupOf(record), false, host, version, "");
    else add(os.cycle in (table[os.product] ?? {}) ? "lifecycle_os" : "lifecycle_unlisted", os.product, os.cycle, "OS", groupOf(record), false, host, version, "");
  }

  const findings: SecFinding[] = [];
  for (const entry of entries.values()) {
    const hosts = Array.from(entry.hosts).sort();
    const versions = Array.from(entry.versions.entries()).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));
    const isOs = entry.type === "OS";
    const base = {
      key: ["lifecycle", entry.kind === "lifecycle_unknown" ? "unknown" : isOs ? "os" : "software", entry.product, entry.cycle, entry.group].join("|"),
      kind: entry.kind, category: "lifecycle" as const, group: entry.group, hosts, source: isOs ? text.os : text.software, provider: "",
      count: isOs ? hosts.length : entry.processes.length, requests: null, served: null, before: null, usual: false, external: null, ips: [], xff: "", accounts: [], accountCount: null,
      sizes: [], defaultPage: false, success: false, first: "", sample: entry.processes.slice().sort().slice(0, 30).join("\n"),
    };
    const versionList = versions.slice(0, 5).map(([version, set]) => text.versions(version || "-", set.size));
    if (entry.kind === "lifecycle_unknown") {
      const tech = RUNTIME_NAMES[entry.type] ?? entry.type;
      findings.push({ ...base, severity: "low", title: text.unknownTitle, subject: text.unknownSubject(tech), statuses: [], last: "", why: text.unknownWhy(tech), action: text.unknownAction });
      continue;
    }
    const what = entry.product === "os" ? entry.cycle : label(entry.product, entry.cycle);
    if (entry.kind === "lifecycle_unlisted") {
      findings.push({ ...base, severity: "low", title: text.unlistedTitle, subject: what, statuses: versionList, last: "", why: text.unlistedWhy(what, reference.asOf), action: text.unlistedAction });
      continue;
    }
    const [eol, extended] = table[entry.product][entry.cycle];
    if (eol === null) continue;
    const days = daysTo(eol, now);
    if (days > DUE_DAYS) continue;
    const product = PRODUCTS[entry.product];
    const severity: SecSeverity = days < 0 ? "high" : days <= SOON_DAYS ? "medium" : "low";
    const notes = [
      extended ? text.extended(product.extended?.[language] ?? "Extended", extended) : "",
      product.note ? " " + product.note[language] : "",
      entry.fallback ? " " + text.fallback : "",
    ].join("");
    const why = (days < 0 ? text.eolWhy(what, product.basis, eol) : text.dueWhy(what, product.basis, eol, days)) + notes;
    const targets = text.targets(supportedCycles(entry.product, now, table).map((cycle) => label(entry.product, cycle)));
    findings.push({
      ...base,
      severity,
      title: isOs ? (days < 0 ? text.osEolTitle : text.osDueTitle) : days < 0 ? text.eolTitle : text.dueTitle,
      subject: what,
      statuses: ["EOS " + eol, days < 0 ? text.past(-days) : text.left(days), ...versionList],
      eos: eol,
      // Past its end, "last" is that day: an exception recorded before it comes back once the day has passed.
      last: days < 0 ? eol + "T00:00:00Z" : "",
      why,
      action: days < 0 ? text.eolAction(targets) : text.dueAction(targets),
    });
  }
  findings.sort((a, b) => ["high", "medium", "low"].indexOf(a.severity) - ["high", "medium", "low"].indexOf(b.severity) || b.hosts.length - a.hosts.length || a.key.localeCompare(b.key));
  return { findings, stats: { processes, hosts: hostRows.size, osPython, asOf: reference.asOf, source: reference.source, failed: reference.failed } };
}
