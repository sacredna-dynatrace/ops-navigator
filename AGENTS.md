# AI Coding Agent Instructions

## DQL - Dynatrace Query Language

Before writing any DQL query, the agent must always use the knowledge base (`get_dql_knowledgebase` tool) to search for relevant DQL documentation, syntax, and examples, whenever the tool is available.

## UI Components - Strato

Before using any Strato UI component, the agent must always use the knowledge base tools to search for relevant component documentation and usage examples, whenever the tools are available:

- Use the `list_strato_components` tool to search for available Strato components by name or keyword.
- Use the `get_strato_component` tool to retrieve detailed documentation, props, and code examples for a specific component.
- Use the `get_strato_usecases` tool to get code for specific component use cases and patterns.

## Build Quality Rules

- **Important**: Use Strato Design System components wherever possible!
- **Important**: `npm run build` must pass without errors!
- **Important**: `npm run lint` must pass without errors!

## Project Overview

This repository contains a **Dynatrace App** built with the Dynatrace App Toolkit "dt-app", running on **Dynatrace AppEngine**. Use the **App Toolkit** during development and CI (`dt-app dev`, `dt-app build`, `dt-app deploy`, `dt-app publish`).

## Core Concepts

### Dynatrace Apps

- UI is **TypeScript/React** using **Strato Design System** components for consistent Dynatrace UX.
- Backend logic runs inside the **Dynatrace JavaScript runtime**. Let the app execute backend code, primarily to call external URLs (e.g., third‑party APIs) that shouldn't be invoked directly from the browser.
- Apps can use **Intents** for cross-app communication
- Apps can provide **Actions** and **Widgets** to extend Dynatrace.

### Grail

- **Grail** stores observability data (logs, metrics, events, traces, business events).
- **DQL** is used to query Grail.

### DQL (Dynatrace Query Language)

DQL is a **pipeline-style query language** for Grail: you start with a data source (e.g., `fetch logs` or `timeseries` for metrics), then add pipe‑separated commands like `filter`, `summarize`, `sort`, and `makeTimeseries` to transform and aggregate results. Typical patterns include counting events, building time series, and grouping by dimensions (e.g., host or status).

### Platform Services

A set of services are available to Dynatrace Apps to read and write data. Every service provides a typescript **client sdk** to interact with it. Common services include:

- **Grail Query Service**: Query Dynatrace Grail data using DQL. Prefer using the `useDql` React hook from `@dynatrace-sdk/react-hooks` in UI code, but the low‑level client `@dynatrace-sdk/client-query` is also available.
- **Document Service** (a.k.a. document store): CRUD API for storing **app-generated, user-created content** such as dashboards and notebooks. Protected by IAM; each document lives in the context of an SSO user. Supports sharing and optional history/snapshots. Apps can also ship **ready-made documents**. Use `@dynatrace-sdk/client-document` to interact with it.
- **(User) App State Service**: Store and retrieve user‑specific or app‑specific key/value data. Used for caching or user preferences. Use `@dynatrace-sdk/client-state` to interact with it.

## Strato Design System

The **Strato Design System** is Dynatrace's official design system and component library. It provides React components, design tokens (colors, borders, shadows), and icons to build consistent UIs that align with Dynatrace's look and feel.

Available packages:

- `@dynatrace/strato-components` — React component library. Includes stable primitives (Button, ProgressBar, ProgressCircle, Skeleton, SkeletonText, AppRoot, Container, Divider, Flex, Grid, Surface, Heading, Link, List, Paragraph, Strikethrough, Strong, Text, TextEllipsis) as well as Charts (TimeseriesChart, HistogramChart, HoneycombChart, SingleValue, PieChart, ...), Content (Accordion, Chip, HealthIndicator, MessageContainer, ...), Editors (CodeEditor, DQLEditor), Filters (FilterBar, FilterField, SegmentSelector, TimeframeSelector), Forms (Checkbox, Radio, Select, Switch, TextInput, ...), Layouts (AppHeader, HelpMenu, InputGroup, Page, TitleBar), Navigation (AppLink, Breadcrumbs, Menu, Tabs), Overlays (Modal, Overlay, Sheet, Tooltip), Tables (DataTable, SimpleTable)
- `@dynatrace/strato-design-tokens` — design tokens (colors, spacing, typography) for consistent styling.
- `@dynatrace/strato-geo` — map visualization primitives.
- `@dynatrace/strato-icons` — Strato icon library.

### Working with Table components

When using table components from Strato, prefer `DataTable` from `@dynatrace/strato-components/tables` for advanced features like sorting, filtering, pagination, and selection. Use `SimpleTable` for basic tabular data without interactivity, mostly used for Markdown rendering.

Table API:

- Tables require the `data` and `columns` props
- Column definitions must include `id`, `header`, and `accessor` (string path or function)

### Importing Strato Components

When importing Strato components, follow these guidelines to ensure optimal bundle size and performance:

1. **Never** import from `@dynatrace/strato-components` package root
2. **Always** import from the specific category subdirectory (e.g., `/layouts`, `/typography`, `/tables`)
3. **Wrong**: `import { Flex, Heading } from "@dynatrace/strato-components";`
4. **Correct**:

   ```typescript
   import { Flex } from "@dynatrace/strato-components/layouts";
   import { Heading } from "@dynatrace/strato-components/typography";
   ```

**TypeScript Definitions**: All Strato packages have TypeScript definitions located directly in the package root under each component folder. For example:

- `node_modules/@dynatrace/strato-components/forms/select/Select.d.ts` - Main Select component
- `node_modules/@dynatrace/strato-components/forms/select/SelectOption.d.ts` - Select.Option component
- Pattern: `node_modules/@dynatrace/strato-components/<category>/<component>/<Component>.d.ts`

**Important**: Always check the `.d.ts` files directly in `node_modules/@dynatrace/strato-components/` to understand component APIs. Do NOT look for a separate `types/` subdirectory.

## Client SDKs

Dynatrace provides TypeScript client SDKs to interact with platform services. Each service has its own package, for example: `@dynatrace-sdk/client-query`, `@dynatrace-sdk/client-document`, `@dynatrace-sdk/client-state`. Those packages are autogenerated from the service OpenAPI specs and have the following characteristics:

- Exported clients to call service endpoints, eg. `queryClient` or `documentClient`.
- Example:

  ```typescript
  const result = await queryClient.queryExecute({ body: { query: 'fetch logs | count' }});
  ```

**Important**: Prefer using the higher‑level React hooks from `@dynatrace-sdk/react-hooks` in UI code, as they encapsulate state management, polling, and error handling.

## Other SDKs

- React hooks — `@dynatrace-sdk/react-hooks`: React hooks for DQL (useDql), documents, app state, settings and other platform services. Prefer using these in UI code. Request and response types match the low‑level client SDKs. Example:

  ```typescript
  const { data, error, isLoading } = useDocument({ id: documentId });
  ```

-- Common React Hooks:
--- `useDql(query: string)` - Execute DQL queries
--- `useDocument({ id: string })` - Fetch a single document
--- `useListDocuments(params)` - List all documents (requires `document:documents:read` scope)
--- `useAppState({ key: string })` and `useUserAppState({ key: string })` - Read app (user) state
--- `useSetAppState()` and `useSetUserAppState()` - Write app (user) state. Returns an execute function.
--- `useAppFunction({ name: string, data: any })` - Call backend functions
-- All update/set/POST hooks return an execute function that you can call to perform the action.

- Units & formatting — `@dynatrace-sdk/units`: Convert values to human‑readable strings (e.g., bytes → KiB/MB) and ensure consistent unit formatting across UI and functions.
- App Environment — `@dynatrace-sdk/app-environment`: Read app/environment context (IDs, URLs, current user) directly in the app
- User Preferences — `@dynatrace-sdk/user-preferences`: Retrieve the logged‑in user's theme, language, regional format, and timezone to adapt UI/formatting. Can not be used to store custom user settings. Use the App State service for that.

## Development Workflow

### Commands

```bash
npm run start            # Start dev server with hot reload (opens browser automatically)
npm run build            # Compile and bundle the app into dist/
npm run deploy           # Build and deploy to the environment in app.config.json
npm run lint             # Run ESLint across the entire project
npm run create:function  # Scaffold a new backend function (Dynatrace JS runtime)
npm run create:action    # Scaffold a new Action (extends Dynatrace platform actions)
npm run update           # Update dt-app and SDK dependencies to latest compatible versions
```

### Configuration

- **App Metadata**: `app.config.json` defines app name, ID, version, and required scopes
- **Environment URL**: Set `environmentUrl` in `app.config.json` to target Dynatrace environment
- **Scopes**: Add required permissions to `app.config.json` `scopes` array (e.g., `storage:logs:read`, `document:documents:read`, `document:documents:write`, `state:app-states:read`, `state:app-states:write`)

## Source Structure

```text
app.config.json              # App metadata: name, ID, version, environmentUrl, scopes
settings/schemas/pages.schema.json  # App settings an admin sets per environment (showStarfield); read by ui/app/hooks/usePageSettings.ts
settings/schemas/security.schema.json # The Security page's scan limit per query and /var/log/messages switch and auth log buckets (settings/general.widget.tsx, one Settings entry with pages); read by useSecuritySettings.ts
package.json                 # npm scripts and dependencies
eslint.config.mjs            # ESLint flat config (security + Strato import rules)
ui/
  main.tsx                   # React app entry point (ReactDOM.createRoot)
  tsconfig.json              # TypeScript config for UI code
  app/
    App.tsx                  # Root component: router setup and route definitions
    components/
      Header.tsx             # Top nav bar: app title and navigation links
      ServiceFlowView.tsx    # Topology's Service flow view — every service a RUM app or service reaches, by call depth (classic `calls`)
      ServiceFlowOverview.tsx # Its Overview canvas — every service as a small block, for tenants too large to draw node by node
      TrafficOverview.tsx    # The traffic map's Overview and Fit to width: every node with a relationship, on the service flow's canvases (Top N is TopologyGraph)
      InfraMapView.tsx       # Topology's Infra map view — switches between its layers and carries the selection from one to the other
      InfraServers.tsx       # Servers layer: every host and Kubernetes node, by cluster, host group, zone or tag
      InfraWorkloads.tsx     # Kubernetes layer: every workload against its own limits
      InfraProcesses.tsx     # Processes layer: every process group outside Kubernetes, by technology or by its servers' tags
      InfraPanel.tsx         # What the layers share: frame, red rule control, details column
      InfraBlocks.tsx        # Their canvas: packs the boxes, sizes the blocks to the panel
      NodeAnalyze.tsx        # "Analyze with Assist" in the topology's details panels: why it is red, the evidence, the prompt
    hooks/useInfraMapData.ts # Servers layer's queries; useInfraWorkloads.ts and useInfraProcesses.ts have the other layers'
    hooks/useSegmentMembers.ts # Which services/servers/workloads/process groups the selected segment keeps (Service flow, Infra map)
    hooks/useInfraTags.ts    # The Infra map's tag list and matching: tags of hosts, nodes and process groups
    hooks/useFlowViewport.ts # Zoom (wheel, buttons), drag and measured size for the Service flow and Infra map canvases
    pages/
      BlastRadius.tsx        # "/blast-radius" route (landing page; "/" redirects here) — a Davis problem drawn as rings around its root cause
      Home.tsx               # "/topology" route — topology map, its Service flow view (?view=flow) and its Infra map (?view=infra; "/service-flow" redirects here)
      Security.tsx           # "/security" route — security signals from logs by owner group, with shared triage state
      Automation.tsx         # "/automation" route (rightmost nav item) — cards that create ready-made workflows
  assets/                    # Static images and SVGs bundled with the app
  app/problemAnalysis.ts     # Analyze-problem prompt (no imports) - shared by the page and the action
  app/nodeAnalysis.ts        # Node analysis (no SDK imports): evidence queries per node kind, evidence lines, the Assist prompt
actions/
  build-analysis-prompt.action.ts  # Workflow action: builds the Analyze-problem prompt for a Davis problem
ui/app/analyzeWorkflow.ts          # Analyze Problem workflows (SRE agent): template, create intent, run event, result
ui/app/infraOptimizationWorkflow.ts # Infrastructure Optimization Agent template (no SDK imports): email/notebook delivery, Korean/English
ui/app/infraReportText.ts          # Its report text: finding meanings, table notes, the report writer and the key-action ranking
ui/app/infraOptimizationQueries.ts  # Its DQL as generated JSON strings - do not edit; generated from infra-queries/*.dql
infra-queries/*.dql                 # The infra template's queries, one file each (npm run gen:infra-queries)
scripts/infra-check.mjs             # npm run test:infra - checks the infra template on saved and live query results
infra-tests/                        # Synthetic sets and number-check cases (committed); fixtures/ holds tenant results (ignored)
ui/app/automationWorkflows.ts       # Automation page: create intent, finding workflows this app made
ui/app/githubIssueWorkflow.ts       # Problem → GitHub Issue template: SRE agent report + error logs filed as an issue, one per problem
ui/app/securitySignals.ts           # Security findings and the weekly report (no imports): judged once for the page and the workflow
ui/app/securityEvidence.ts          # A finding's log lines (shown on a click) and its Investigations queries (view-multi-query intent)
ui/app/securityTrace.ts             # "IP 행적 보기" on a finding (no SDK imports): its IPs' requests and logons over six hours, read at once, web_access.dql's head reused; components/SecurityTrace.tsx shows it in a sheet
ui/app/securityAnalysis.ts          # "Assist로 분석" on a finding: the panel's evidence, addresses masked, as an Assist prompt (no SDK imports)
ui/app/securityLifecycle.ts         # The Security page's S/W 수명주기 tile: runtimes and OS past or near end of support, one endoflife.date table (no runtime imports); lifecycle.dql feeds it (LIFECYCLE_QUERY)
api/lifecycle-table.function.ts     # App function: fetches the lifecycle table from endoflife.date (outbound list must allow it); ui/app/hooks/useLifecycleReference.ts keeps it in app state, a week at a time, bundled table as fallback
ui/app/securityGenerated.ts         # Its DQL and the core as plain JS - do not edit; npm run gen:security-queries
security-queries/*.dql              # The security queries with {FROM} {TO} {PREV_FROM} {BASE_FROM} {WEB_SAMPLING} {SCAN_LIMIT} {WEB_SOURCES} {PATTERN_MESSAGES}; new_patterns.dql runs on a click and weekly only; pattern_hours.dql is its head counted per hour (the page's stored span, securityPatternBaseline.ts + securityPatternScan.ts); {AUTH_BUCKETS} limits the auth queries to buckets; web_sources.dql finds the access log files web_access.dql reads by exact name
ui/app/securityBriefingWorkflow.ts  # Security Briefing template: last 7 KST days by owner group, weekly cron, notebook/email
ui/app/hooks/useSecuritySignals.ts  # The Security page's queries; useSecurityTriage.ts keeps triage (app state + a Grail bizevent per change) and prefs (user app state); useSecuritySettings.ts the admin's limits and the access log file list (app state)
scripts/security-check.mjs          # npm run test:security [-- --live <ctx> --hours 24] - synthetic sets (security-tests/synthetic) and saved results
ui/app/morningBriefingWorkflow.ts   # Morning Briefing template: yesterday (KST) in five sections, daily schedule, notebook/email
ui/app/morningBriefingQueries.ts    # Its DQL as generated JSON strings - do not edit; generated from morning-queries/*.dql
morning-queries/*.dql               # The briefing's queries with {FROM} {TO} {PREV_FROM} {PREV_TO} {SAMPLING} (npm run gen:morning-queries)
scripts/morning-check.mjs           # npm run test:morning [-- --live <ctx> --day YYYY-MM-DD] - renders saved tenant results (morning-tests/fixtures, ignored)
```

## ESLint Enforcement

ESLint is configured in `eslint.config.mjs` using the flat config format. The following rules cause **CI failures** (set to `"error"`) and must not be violated:

- **No root Strato imports** — importing directly from `@dynatrace/strato-components` or `@dynatrace/strato-design-tokens` package roots is blocked. Always import from the specific subcategory path:

  ```typescript
  // Wrong — fails lint
  import { Flex } from "@dynatrace/strato-components";
  // Correct
  import { Flex } from "@dynatrace/strato-components/layouts";
  ```

- **No secrets** — `eslint-plugin-no-secrets` scans all source files for hardcoded credentials. A custom regex additionally detects Dynatrace API tokens (`dt0[a-zA-Z]{1}[0-9]{2}.\.[A-Z0-9]{8,24}\.[A-Z0-9]{64}`). Never commit tokens or keys.

- **No eval** — `no-eval` is enabled. Dynamic code execution is forbidden.

- **No deprecated APIs** — `@typescript-eslint/no-deprecated` flags calls to deprecated SDK methods or Strato component APIs.

**File-specific rule sets:**

| File pattern | Notes |
| --- | --- |
| `**/*.ts`, `**/*.tsx` (excluding `.action.*`, `.widget.*`, `.test.*`) | Full strict rule set including type-checked TypeScript rules |
| `**/*.action.ts`, `**/*.widget.tsx` | Same base rules; unsafe TypeScript access rules downgraded to warnings to accommodate the Dynatrace JS runtime environment |

Run `npm run lint` locally before pushing to catch violations early.

## Common Tasks

- **Add Route**: Update `Routes` in [ui/app/App.tsx](ui/app/App.tsx) and add nav item to [ui/app/components/Header.tsx](ui/app/components/Header.tsx)
- **Query Data**: Use `useDql` hook with DQL query string (Dynatrace Query Language)
- **Style Components**: Import from `@dynatrace/strato-design-tokens/{colors,borders,box-shadows}` for design tokens

## Application topology dashboard

The app in `ui/app/` is a four-column topology map: RUM applications → Services → Kubernetes pods →
Infrastructure. [ui/app/hooks/useTopologyData.ts](ui/app/hooks/useTopologyData.ts) owns every query;
[ui/app/components/TopologyGraph.tsx](ui/app/components/TopologyGraph.tsx) owns the SVG.

**Read [docs/dynatrace-query-notes.md](docs/dynatrace-query-notes.md) before touching a query.** It
records platform behaviour that produces wrong numbers or empty results *without raising an error* —
silent permission failures, the 1000-record default, `scalar: true` semantics, the two entity models,
and the `smartscapeNodes`/`smartscapeEdges` traps. Each entry there cost a debugging cycle.

### Division of sources

| Concern | Source |
| --- | --- |
| Node inventory and rates | Metrics (`timeseries`) |
| Relationships between tiers | Smartscape (`smartscapeNodes` / `smartscapeEdges`) |
| Problems and impacted entities | `dt.davis.problems` (**not** `dt.davis.events`) |

No query reads raw spans or `user.events`. Both were removed: they do not scale (see
`JOIN_RIGHT_TABLE_SIZE` in the notes) and Smartscape covers the same relationships more completely.
Reintroducing a raw-record scan should be a deliberate decision, not a convenience.
The one deliberate exception is the Starfield page (`/starfield`), a response-time scatter that
needs each request's own duration: it reads root spans for a 5-15 minute window, capped at 25,000
records. See "Starfield" in the notes.
The second is the node analysis ("Analyze with Assist" in the topology's details panels): on a click
only, it groups one service's failed spans over at most two hours and counts error-log lines in one
scope. See "Node analysis" in the notes.
The third is the Security page (`/security`) and its weekly briefing: they read access logs line by
line, the Windows Security log and Linux auth logs, filtered on exact fields where Grail can prune.
See "Security signals" in the notes.

### The map is not the tiles

The tiles count **inventory** — every entity in the tenant. The map draws **relationships**, which
only exist where a traced path reached. On one tenant that is 419 pods against 1 the map can draw.
The two numbers are meant to differ; do not "fix" one to match the other.

The map anchors instead of ranking each column independently. Anchors are the top services, or the
selected node when there is one; other columns show what the anchors reach, ordered by where their
nearest already-placed neighbour sits. Ranking columns independently produced a map with almost no
edges, because the busiest services and the busiest hosts are different entities.

### Working rules for this app

- **Verify DQL against the live environment before shipping.** The notes explain how to run queries
  with the token in `.dt-app/.tokens.json`. A query that compiles is not a query that is correct.
- **Bump `app.config.json` version before every deploy** — versions are immutable.
- **`npm run build` and `npm run lint` must pass.**
- When a count disagrees with a Dynatrace app, compare against that app's own view before changing
  the query. Several past "bugs" were the dashboard measuring something different, not incorrectly.
- Queries report errors **per query** (`errors` from the hook), so one failure does not blank the
  page. Keep that when adding queries.
- **Caps are silent.** Every query has an entry in `QUERY_CAPS`; a result sitting on its cap raises
  the truncation banner. Keep that wiring when adding a query.
- Sorting is client-side and must stay instant. It only moves into the queries once something came
  back truncated — see the notes before changing that.
- Edits here hit large files with template literals and single-line JSX. Shell heredocs mangle
  backticks, and a short anchor like `  return {` matches the wrong occurrence. Use a Node script
  with a quoted heredoc, pick a unique anchor, and grep to confirm the edit landed.
- **Infra Optimization template:** edit the queries in `infra-queries/*.dql`, then
  `npm run gen:infra-queries`. Before a push, `npm run test:infra -- --live <dtctl context>` on
  every tenant at hand must pass: it saves each tenant's query results and checks them against each
  other (`checkData` - the same code the workflow runs), plus the synthetic sets and the number check.
  A bug found in a report gets a synthetic set or a number-check case, so it cannot come back.
  Fix a report problem in the query or the data check first; a prompt rule is the last resort.
  The reports are fixed sentences from the records (`infraReportText.ts`); the AI only words the key
  actions from `rank_actions`' candidates. A wrong meaning is fixed in `MEANINGS` once, not in a prompt.
