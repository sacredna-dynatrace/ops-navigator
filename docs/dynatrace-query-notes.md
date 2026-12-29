# Dynatrace query notes

Hard-won findings from building the Application topology dashboard. Every item here cost a
debugging cycle; several produced **wrong numbers or empty results without any error**, which is the
failure mode to watch for in this platform.

Verify DQL against a live environment before shipping. Most of the traps below return a clean
`200 OK` with a plausible-looking but wrong answer.

Measurements name the tenant they came from: "tenant A" to "tenant D" are customer environments,
kept anonymous; diw85600 is the development tenant in `app.config.json`.

---

## 1. Permissions fail silently

Grail permissions are **bucket × table**. Without `storage:buckets:read` a query succeeds and
returns **zero records** — no error, no warning.

The same query in a notebook works, because a notebook runs with the user's permissions, not the
app's. "Correct DQL, empty dashboard" almost always means a missing scope.

Every table needs its own scope. `user.events` is **not** covered by `storage:events:read`; it needs
`storage:user.events:read`. That one only surfaces as a real error:

```
NOT_AUTHORIZED_FOR_TABLE: Missing OAuth scope 'storage:user.events:read' on table 'user.events'
```

Scopes this app needs are listed in `app.config.json`. When adding a query, check the table it
reads against that list.

> Verifying with a broad-scoped developer token hides this class of bug entirely. The token used
> for local verification has far more scopes than the app.

## 2. Result limits

`maxResultRecords` defaults to **1000**. Removing `| limit` from a query is not enough; the service
truncates silently. This app passes `QUERY_LIMITS` on every `useDql` call.

### Truncation is silent, so the UI has to say it

A capped query returns its maximum and no error. Every query therefore has a declared cap in
`QUERY_CAPS` (`EDGE_LIMIT` for the edge queries, `maxResultRecords` for the rest), and a result
sitting exactly on its cap raises a banner. Without it a tile can report a fraction of the tenant
and nothing on the page looks wrong.

### Sorting does not re-run the queries - unless the data was capped

The inventory queries return the whole population, so the map sorts it in the browser and picks the
top ten. Re-running them with a different `sort` would return the same records in a different
order: no accuracy gained, fifteen queries spent, and an instant control turned into a two-second
reload.

That stops being true once a query hits its cap, because then the surviving rows are chosen by the
query rather than by the UI. So ordering is latched: `orderInQuery` flips on the first time
anything comes back truncated, and from then on the inventory queries carry the sort and re-issue
when it changes. Only `value` and `name` can be expressed that way - `problems` and `connections`
rank on other queries' data, so they keep the default order and the banner carries the caveat.

Note that re-running a query never fixes a **capped edge** ranking; the cap has to move or the query
has to aggregate. That is exactly what happened: a 546-service tenant sat on the 500-edge cap and
the "Most relationships" order was being computed from a fraction of the relationships, so `EDGE_LIMIT`
went to 5000. Edge rows are a handful of short fields, so the extra volume is negligible against
`maxResultBytes`. The map draws only edges joining two visible nodes, and the layout pass resolves
each node's column once rather than scanning per edge, so the higher cap does not cost render time. What it did fix is which rows get cut: the three edge queries that ended in a bare
`| limit` now sort first, so truncation is deterministic instead of arbitrary.

## 3. `timeseries` semantics

**No `by:` collapses everything into one record.** Summary tiles reported `1` regardless of how many
entities existed, because the query had no `by:` clause.

**`scalar: true` aggregates over the whole window**; without it you get an array of ~120 buckets.
Mixing the two breaks things:

- `sum(m, scalar: true)` then `arraySum(...)` — array function on a scalar.
- `avg(m)` then `arrayAvg(...)` — correct.

**A multi-metric `timeseries` drops a group that lacks one metric.** Adding balloon-pod requests (a
per-metric `filter:`) to the cluster CPU query emptied it on diw85600, which has no balloon pods: the
cluster had no series for that metric and left the result. Put an optional metric in a `lookup` of its
own (or use `union: TRUE` where every metric's nulls are handled).

**GKE Autopilot balloon pods are requests, not load.** `gke-system-balloon-*` pods hold spare capacity:
tenant E's two Autopilot clusters had 190-200 cores and 942 GiB requested by them, no use, 62-85% of all
requests - the infra report read "add nodes" at 2% CPU use. They are renamed as they come and go (9,966
"workloads" in 7 days). Autopilot nodes are `ek-*` instance types; GKE runs them and bills pod requests.

**Queries that are compared should end on the hour.** Two queries run seconds apart with `from: now()-7d,
to: now(), interval: 1h` disagreed by 3.5% when the run straddled an hour (15:01). `from: bin(now(), 1h)
- 7d, to: bin(now(), 1h)` gives both the same 168 buckets.

**Percentiles cannot be averaged.** `arrayAvg` over bucket-level p50s is not the window's p50. On a
low-traffic service where most buckets are empty it was off by ~300x:

| service | `arrayAvg` of bucket p50 | `scalar: true` | Services explorer |
| --- | --- | --- | --- |
| hello-world | 724.6 µs | **732.0 µs** | 732 µs |
| travel-advisor | 688 ms | **2.07 ms** | 2.07 ms |

**`percentile(gauge, p, rollup: max, scalar: true)` is the maximum, not the percentile.** On a gauge
metric (host CPU, disk used %, container usage, working set) the rollup takes each series down to its
single highest value first, so the "p90" is the window's peak - on all 630 hosts of tenant D, all 432
disks, and all 123 containers of diw85600. One spike to 99% made a host averaging 8% CPU
"under-provisioned" (168 of 220 hosts; 11 with a real p90). Take the percentile over buckets instead:

```
timeseries cpu = max(dt.host.cpu.usage), by: { dt.entity.host }, from: now()-30d, interval: 1h
| fieldsAdd cpu_p90 = arrayPercentile(cpu, 90)     // p90 of the hourly peaks
```

**Peaks or averages - pick per decision.** A `max` bucket is the highest raw sample in it, seconds long.
A batch host at 31% average CPU had an hourly peak over 80% in 139 of 721 hours, so "p90 of hourly peaks
> 80%" called it under-provisioned (tenant D). The infra template grows a host on the p90 of 30-minute
averages and shrinks it on the peaks, and sizes Kubernetes CPU requests on 10-minute averages; memory
stays on peaks, where going over is an OOM kill.

A response-time percentile (`dt.service.request.response_time`, table above) is a distribution
metric and does work with `scalar: true`. Interval: about 1500 buckets at most - `5m` over 7 days came
back as 10-minute buckets. `npm run test:infra` fails on a scalar percentile in `infra-queries/`.

**`default: 0` distorts averages.** It fills gap buckets with zeros, which `arrayAvg` then averages
in — a 30 mcore request read as 29.75, a desired container count of 1 read as 0.99. Leaving it out
lets `arrayAvg` skip nulls and return configured values exactly. Use `default: 0` only where a gap
genuinely means zero.

**`sum()` over nothing but nulls is 0, not null.** Summing per-container requests or limits to a
workload turned "no container sets a limit" into a limit of 0 - the infra template's NO_LIMIT_SET and
NO_REQUESTS_SET never fired, and ingress-nginx was told to "increase" a limit it did not have
(diw85600, 2026-11-16). Count the set values (`countIf(isNotNull(x))`) and keep the sum only when
that count is above 0; treat a configured 0 as none set.

**A percentile by workload is not the pod's value.** `percentile(container metric, 95, scalar: true)`
grouped by workload alone runs over every container's samples and returns one container's figure.
Group by container as well, then sum the containers - and the result is per pod: multiply by the
replicas (`dt.kubernetes.pods`, p95 of the hourly count) before comparing it with a cluster total. A
DaemonSet on 4 nodes otherwise counts once - 49% of a cluster's CPU requests read as analyzed for 75%.

**30 days of host data includes hosts that are gone.** Replaced Kubernetes nodes and stopped VMs keep
their 30-day percentiles. Check for data in the last 24 h (a `lookup` on a 24 h `timeseries`) before
advising on a host or its disks - diw85600 had 6 of 8 GKE node hosts gone, one at 100% CPU.

**Container series without `k8s.container.name` are init containers.** They carry requests and
limits but never usage - the Dynatrace operator's install-oneagent at 30m/100m CPU and 30/60 MiB.
Kubernetes does not add init containers to the running containers' requests, so summing them hid
unset requests and limits (diw85600: 20 workloads read as having CPU requests that only the init
container had) and gave harbor-database a 60 MiB "limit". Leave them out with
`filter: isNotNull(k8s.container.name)` - on the `timeseries` command when it reads container metrics
only, or on each container metric (`sum(..., filter: ...)`) when node metrics share the block.

**A multi-metric `timeseries { }` block intersects.** An entity missing any one metric drops out of
the result entirely rather than returning null for it. A pod with no CPU limit disappeared from pod
utilization until requests/limits were moved into separate `lookup`s. `nonempty: true` is accepted
at command level but does not fix this.

## 4. `lookup` vs `join`

- `lookup` is a **left outer join** — rows without a match survive with nulls. Use it for optional
  enrichment (container counts for a cluster with no Kubernetes metrics).
- `join` is inner and drops unmatched rows.

## 5. `JOIN_RIGHT_TABLE_SIZE`

```
The join command's subquery read too much data. Please continue to filter the subquery
or narrow its time range.
```

Raised when a join's **subquery** is too large. A span self-join (client span ↔ server span on
`trace.id`) works on a small tenant and fails outright at ~1.7M req/min. Anything joining raw
records whose volume scales with traffic will eventually hit this.

The fix is not to filter harder — it is to read the topology instead of the traffic. See §7.

## 6. Timeframes

The Strato timeframe selector emits its own expression dialect (`@d`, `-1d@d`, `now()-30m`). **`@d`
is not valid DQL** — DQL wants `now()@d`. Injecting selector values straight into a query silently
applies the wrong window.

`resolveTimeframe` in `useTopologyData.ts` resolves every bound to an absolute ISO timestamp with
`parseTimeAsTimeValue` from `@dynatrace-sdk/units`, which handles every form the selector produces.
That also makes the window length exact, so request rates no longer depend on regex-parsing an
expression.

For deep links into other Dynatrace apps, pass the **raw expression** as `tf=<from>;<to>` instead —
a relative range should stay relative on the far side.

## 7. Two entity models

This is the single biggest thing to understand.

| | Classic | Smartscape |
| --- | --- | --- |
| Query | `fetch dt.entity.service` | `smartscapeNodes SERVICE` |
| Relationships | `runs_on`, `calls`, `belongs_to` as record fields | `smartscapeEdges <type>` |
| ID form | `CLOUD_APPLICATION_INSTANCE-…`, `PROCESS_GROUP_INSTANCE-…` | `K8S_POD-…`, `CONTAINER-…`, `FRONTEND-…` |
| Coverage | OneAgent-instrumented workloads only | Includes OTLP-only workloads |
| Shown in the Smartscape app | no | yes |

An OTLP-only service is **absent from `dt.entity.service` entirely**. No relationship query against
the classic model can find it, which is why the map used to leave such services unconnected while
the Smartscape app drew them fine.

The `dt.entity.k8s_pod`, `dt.entity.frontend`, … tables exist as valid names but are **empty** —
they are not the way to reach the Smartscape model.

### `smartscapeNodes` / `smartscapeEdges` traps

**Default timeframe is narrow (~2h).** Pass it explicitly or short-lived entities are simply absent:

```dql
smartscapeNodes K8S_POD                     // kind-kind cluster: 0 pods
smartscapeNodes K8S_POD, from:now()-24h     // kind-kind cluster: 19 pods
```

**`source_id` / `target_id` are entity-id typed.** String functions against them return nothing and
do **not** error:

```dql
| filter startsWith(source_id, "SERVICE-")              // 0 records - wrong
| filter startsWith(toString(source_id), "SERVICE-")    // 427 records
| filter source_type == "SERVICE"                       // preferred
```

Prefer `source_type` / `target_type`.

**`entityName()` returns null for Smartscape IDs.** Get names by looking up the node table.

**Inventory and relationships are different populations.** `smartscapeNodes` returns every entity
observed in the window; `smartscapeEdges` only returns relationships a traced request path
produced. On the reference tenant that is 109 pods against 1 pod reachable from a service:

```dql
smartscapeNodes K8S_POD | summarize count()                                 // 109
smartscapeEdges runs_on
| filter source_type == "SERVICE" and target_type == "K8S_POD"
| summarize countDistinct(target_id)                                        // 1
```

Counting an edge query to fill a tile therefore understates the tenant badly - this is what made the
pod tile read `1/0` while the Kubernetes app showed 111. Tiles count inventory, the map draws
relationships, and the two numbers are expected to differ.

The map resolves that by drawing only what is reachable **outward from the service column**, one
tier at a time. Filtering on "has at least one edge" was tried first and was not enough: pods and
hosts wire to each other through the container topology, so a pod no service runs on still reached
the map through its host. Reachability has to be directional - service to pod to host, never host
back to pod.

**Node counts move with the timeframe.** `smartscapeNodes K8S_POD` returned 109 over 2h and 130
over 24h, because a pod that was replaced still counts as observed in the longer window. This is
"pods that existed in the window", not "pods running now" - unlike hosts, which are stable enough
that the distinction never shows.

### Edge shapes observed

```
FRONTEND  --calls------>  SERVICE
SERVICE   --runs_on---->  K8S_POD
SERVICE   --runs_on---->  CONTAINER
K8S_POD   --runs_on---->  K8S_NODE
K8S_POD   --belongs_to->  K8S_CLUSTER / K8S_NAMESPACE
K8S_POD   --is_part_of->  K8S_DEPLOYMENT / K8S_REPLICASET
CONTAINER --is_part_of->  K8S_POD
CONTAINER --runs_on---->  HOST
SERVICE   --runs_on---->  PROCESS
PROCESS   --runs_on---->  HOST / CONTAINER
PROCESS   --calls------>  PROCESS
OS_SERVICE --runs_on--->  PROCESS
```

`PROCESS` nodes carry `dt.process_group.id`, `dt.process_group.detected_name`, `host.name`,
`process.containerized` and `id_classic` (`PROCESS_GROUP_INSTANCE-…`). Smartscape `HOST` ids equal
the classic `HOST-…` ids. `SERVICE calls SERVICE` edges exist but are sparse - see "Service flow view".

There is **no direct pod→host edge**. Go through the container: `CONTAINER is_part_of K8S_POD` joined
with `CONTAINER runs_on HOST`. `K8S_NODE` is a different entity from the monitored `HOST` that the
infrastructure column is built from.

Nodes carry `id_classic`, which bridges back to classic IDs and therefore to the `dt.*` metrics.

`K8S_POD` nodes carry `k8s.cluster.name`, `k8s.namespace.name`, `k8s.node.name`,
`k8s.workload.name`, so column subtitles need no extra hop.

## 8. Metric coverage varies per host

`dt.host.net.nic.link_util_rx/tx` was reported by only **2 of 8 hosts** — NIC link utilization needs
a known link speed, which virtualized and cloud NICs generally do not report. The infrastructure
count was wrong until it moved to `dt.host.cpu.usage`, which every monitored host reports.

When a count disagrees with a Dynatrace app, check whether the chosen metric is universally
reported before assuming the query is wrong.

## 9. Davis problems

`dt.davis.problems` writes **one record per lifecycle state change**. A plain `count()` counts state
changes, not problems. Collapse by `display_id` first and drop `dt.davis.is_duplicate == true`.

For "does this entity currently have an alert", `dt.davis.problems.affected_entity_ids` is not
enough. An alert raised against an OS service names the custom device, not the host it runs on;
`dt.davis.events` carries `dt.entity.host` alongside `affected_entity_ids`, and the union of the two
is what matches the host rows in the Infrastructure app.

### A problem's state at a past moment comes from its start and end, not its records

For "open at midnight yesterday" the record history does not help: on tenant A, diw85600 and
tenant B (2026-11-29) each problem had **one** record, its latest state, written after the fact -
P-26111188 closed at 19:07Z with its only record at 19:09Z. `fetch dt.davis.problems, to: <T>`
still returned it for a window ending at 15:00Z (the window is matched against the problem's
lifetime, not the record time), with `event.status == "CLOSED"` - today's state. Filtering records to
`timestamp <= T` dropped it altogether. What works: take the latest record per `display_id` and judge
from `event.start < T` and `isNull(event.end) or event.end > T` (morning-queries/problems.dql).

Also filter to `event.status == "ACTIVE"` — a problem that opened and closed inside the window is
history, not current impact.

### `dt.entity.host` on `dt.davis.problems` is an array

It holds `["HOST-..."]`, not `"HOST-..."`. Wrapping it with `array(dt.entity.host)` nests it, so
`expand` yields the inner array and `toString` gives `["HOST-..."]` - matching no node, with no
error. The host rollup silently contributed nothing and a host whose only open problems name custom
devices (`kjw-lab-win`, 2 alerts) disappeared from the count. Concatenate it directly:

```dql
| fieldsAdd ids = arrayConcat(coalesce(affected_entity_ids, array()), coalesce(dt.entity.host, array()))
```

The same construct worked on `dt.davis.events`, which suggests the field is scalar there. Check the
shape per table rather than assuming.

### Problems on entities the traffic map does not draw

The map turns a node red when an open problem names its entity (`affected_entity_ids` or
`dt.entity.host`). Many problems name something the map never draws: an AWS RDS instance, a Lambda
function, a custom device, a whole Kubernetes cluster, a queue, a synthetic monitor. On tenant B an
Aurora reader replica was a problem's root cause and its only affected entity; no service has
`runs_on` to it, so nothing could turn red and the map looked healthy. Over 7 days: tenant B had
8 Lambda, 5 RDS and 1 environment problem; tenant A 13 Kubernetes workload, 2 custom device,
1 cluster and 1 queue problem.

Two things handle it (1.0.139):

- **Workloads count their own problems.** A Kubernetes workload problem names
  `CLOUD_APPLICATION-...`, never a pod. The service-to-workload query carries
  `dt.entity.cloud_application`, and a workload node counts the distinct problem ids of its pods and
  of its cloud applications, so one problem on both is counted once. Only workloads with service
  traffic in the window get the id: on tenant A, 2 of 5 workloads with problems had it.
- **A line under the map lists the rest.** The open-alerts query also collects `problem_ids` per
  entity; a problem none of whose entities is drawn is listed with the entity types and a link to
  Blast radius. A custom-device problem that also names its host is not listed when the host is
  drawn - the host is already red.

### `dt.davis.events` is not `dt.davis.problems`

`dt.davis.events` holds raw Davis events - "Process unavailable", "Monitoring not available" -
with `event.kind == "DAVIS_EVENT"` and a **null `display_id`**. Problems live in
`dt.davis.problems` and carry a `display_id` (P-xxxxx). Both tables answer "what is wrong", and
neither errors when you pick the wrong one.

The impacted-entity query read events, so on a 208-host tenant it reported 2 hosts with problems
against the Infrastructure app's 1: three `Process unavailable` events on one node group rolled up
through `dt.entity.host` and were counted as host problems. Checking `event.kind` and `display_id`
is the fastest way to tell which table you are actually in:

```dql
fetch dt.davis.events
| filter event.status == "ACTIVE"
| fields event.kind, display_id, event.name, affected_entity_types
```

All tile "impacted" counts and the map's red/green node dots read the same map, so getting this
wrong makes every red number on the page unexplainable by the Problems tile. Both now read
`dt.davis.problems` with the same `dt.davis.is_duplicate == false` filter, and collapse lifecycle
records with `countDistinct(display_id)`.

An affected entity id that `entityName()` resolves to null is an entity that is no longer
monitored. It never matches a node, so it silently drops out of the tile counts - which is correct,
but means the query can return more rows than the tile shows.

## 10. Units

| metric | unit |
| --- | --- |
| `dt.service.request.response_time` | microseconds |
| `dt.frontend.request.duration` | milliseconds |
| `dt.kubernetes.container.cpu_usage` | millicores |
| `dt.kubernetes.container.memory_working_set` | bytes |
| `dt.host.net.nic.bytes_rx/tx` | bytes over the window (divide for a rate) |
| `dt.process.network.bytes_rx/tx` | bytes over the window |

Sanity-check attribution: every process on a host should sum to less than that host's NIC total.

---

## Verifying DQL locally

`.dt-app/.tokens.json` holds an OAuth token from the last `dt-app` command. It can be refreshed and
used to run DQL directly against the environment:

```js
POST {environmentUrl}/platform/storage/query/v1/query:execute
Authorization: Bearer <access_token>
{ "query": "...", "requestTimeoutMilliseconds": 60000 }
```

Two caveats:

- Refresh tokens **rotate**. Write the refreshed pair back to `.dt-app/.tokens.json` or the next
  `dt-app` command has to re-authenticate.
- The SSO session expires server-side. Once it does, refresh fails with
  `UNSUCCESSFUL_OAUTH_REFRESH_TOKEN_MISSING_SESSION` and only an interactive login restores it.
  A headless alternative is `DT_APP_OAUTH_CLIENT_ID` / `DT_APP_OAUTH_CLIENT_SECRET`.

## Deploying

App versions are **immutable**. Redeploying the same version with changed content is rejected:

```
Cannot install app with version X because the same version is already installed
with a different checksum.
```

Bump `app.config.json` before every deploy. The UI reads the version from the manifest at runtime
via `getAppVersion()`, so there is nothing else to keep in sync.

Scope changes trigger a consent prompt on next open; the app returns empty data until it is granted.

## Map selection is anchored, not ranked per column

Ranking each column independently over the whole tenant produces a map with almost no edges. The
ten busiest services, the ten biggest pods and the ten hottest hosts are different entities, and an
edge only draws when both ends are on screen. On a 546-service tenant the rankings never coincide:
a service listed four `runs on` hosts in its details panel and had no line on the canvas.

So columns are anchored. With nothing selected the anchors are the top services - connected ones
first, because an unconnected service anchors nothing - and the other columns show what those
services reach. Selecting a node makes it the sole anchor, which is what makes a click mean "show
me this thing's pods and hosts". Within a column, nodes sort by hop distance before the chosen sort.

Traversal is monotonic in tier (rum 0, service 1, pod 2, host 3): from the anchor it goes outward or
inward but never turns around, so a host cannot drag in every other pod sharing it.

`hidden` (the "+N more not drawn" label) counts related nodes that did not fit, not the tenant.
Tenant totals belong to the summary tiles.

### Columns are ordered outward from the anchor

Only the anchor's column uses the chosen sort. Every other column orders by where its nearest
already-placed neighbour sits, filling outward from the anchor, so the busiest service's pods come
first and its hosts after them and the lines run across the map instead of crossing it.

This matters because most columns have nothing meaningful to sort on. Pod container counts are
almost always 1, so `value` ties and the column fell back to alphabetical - a pod list in name
order next to a service list in traffic order, with edges crossing between them.

### One column can hold two units

A service the request metrics do not cover used to get a node from the network-bytes query, carrying
`B/s` instead of `req/min`. Comparing the raw numbers ranked a 464 KB/s service above one serving
97,000 req/min. Values in the column's own unit sort first, and only same-unit values are compared.
The "Busiest service" panel picks from `req/min` services for the same reason. The network-bytes
query is gone (see below), but the unit rule stays: pods count containers, process groups processes.

## Services outside Kubernetes: process groups

The third column is "where the service runs". A service with a Kubernetes workload (Smartscape pod
edge or workload-tagged traffic) is drawn on its workload; any other service is drawn on its
**process group**, built from `SERVICE runs_on PROCESS` + `PROCESS runs_on HOST` (`serviceProcess`).
Kubernetes services also have `SERVICE runs_on PROCESS`, which is why the workload wins - otherwise
the same service would be placed twice.

**Smartscape does not have every service.** On diw85600 `[embedded]` (a `DATABASE_SERVICE` inside
the Spring Boot process, called by hello-world) has no Smartscape edge of any kind and no Smartscape
SERVICE node, while classic `dt.entity.service` still has `runs_on` its process group instance. So
`serviceProcess` reads the classic `runs_on[dt.entity.process_group_instance]`, maps it to PROCESS
via `id_classic`, and `append`s the Smartscape `SERVICE runs_on PROCESS` edges, deduplicated. Each
process is then followed to its pod (`PROCESS runs_on CONTAINER`, `CONTAINER is_part_of K8S_POD`):
a service whose process sits in a pod on the map is linked to that pod's workload, not to a process
group, so one process is never drawn as both.

**Smartscape's `SERVICE runs_on PROCESS` can point only at dead processes.** On tenant D (2026-12-03) the busiest nginx service `_:80` runs in Docker containers (not Kubernetes) whose
processes get new ids on every restart. In a 2-hour window it had 19 `runs_on` edges, every one to a
PROCESS whose lifetime ended two days earlier - so `smartscapeNodes PROCESS` for the window has no
such node, the `pg_id` lookup came back null and the row was dropped - and no edge to any of the 24
live nginx processes of its process group. Its classic `runs_on` names only the process group and
hosts, no process group instance. The service sat on the map with nothing in the third column.
`serviceProcess` now appends a fallback: a service whose request metric names a process group
(`dt.process_group.id`) and which has **no live process** from the Smartscape edges is placed on
every live process of that group. Restricted to those services so a big process group is not
repeated for every service already placed: tenant D went from 83 to 101 placed services, 169 -> 507
rows (cap 5000).

This replaced the service → host query built on `dt.process.network.bytes_*`. It drew an edge only
where that metric was non-zero, so on a tenant whose hosts did not report it a VM-hosted service
showed no host at all - a RUM app's services could be selected and the two right columns stayed
empty.

**"On a workload" means a workload drawn on the map.** A tenant with OneAgent inside containers but no
Kubernetes integration (pods tile 0, clusters 0, services named `nubf-svc-*`) puts
`dt.entity.cloud_application` on every request, so the workload-traffic fallback resolved a workload
for every service - and the placement then skipped the process group, while the workload band was
dropped because no such workload node exists. Those services reached neither column. Only flows
whose workload is on the map now count as a workload placement.

Bands into a process group come from `dt.service.request.count` split by `dt.process_group.id`
(verified). They are attached only to service -> process-group edges the placement drew, and a
service placed on a workload never gets one, so nothing is counted on both bands. (Filtering
workload-tagged requests out in the query instead dropped them from both bands on the tenant above.) Process groups exist only on the map; the pod tile is
unaffected. Verified on diw85600, where every service is in Kubernetes, so no process group is
drawn there - the effect has to be checked on a tenant with VM-hosted services.

## The pod column is grouped by workload

The map folds pods into `k8s.workload.name` (scoped by cluster and namespace) in
`groupPodsByWorkload`; the queries and the tiles stay per pod. Before this, one service with many
replicas filled all ten pod slots and fanned an edge to each - it looked like a join bug, but the
joins are by entity id and the fan was real. Edges into a workload are deduplicated and labelled with
how many pods carry them. A pod with no workload name stays a pod node.

A workload node has no entity id (the deployment entity is not fetched), so the details panel links
each member pod instead of the workload.

## Measured traffic and the external-callers node

Only two hops on the map have a measured volume, and only those are drawn as Sankey bands
(`isMeasured`: unit `req/min`, value > 0). Everything else stays a thin relationship line.

- **Service → workload.** `dt.service.request.count` carries `k8s.cluster.name`,
  `k8s.namespace.name` and `k8s.workload.name` (verified on diw85600; also `k8s.workload.kind`,
  `dt.smartscape.k8s_deployment`). It is generated from spans at ingest
  (`dt.metrics.source: openpipeline:spans`), so splitting by workload is a metric read, not a span
  scan.
  **The `k8s.*` dimensions are not on every tenant.** On one tenant the same metric carried only
  `k8s.namespace.name` and `k8s.cluster.uid`, plus the classic `dt.entity.cloud_application` (the
  Deployment) and `dt.entity.kubernetes_cluster` - no `k8s.workload.name`, no `k8s.cluster.name`.
  Filtering on `k8s.workload.name` dropped every request, so services in plain workloads got a
  relationship line. The query now falls back to
  `entityName(dt.entity.cloud_application)` / `entityName(dt.entity.kubernetes_cluster)` (equal to the
  `k8s.*` values on diw85600), and the map matches on namespace + workload when the cluster name
  differs and that pair is unique. Spans showed the workload on that tenant too, under the older
  `dt.kubernetes.*` attribute names - a trace having it says nothing about the metric having it.
- **Single placement, inferred.** Some tenants put no placement dimension on the metric at all: a
  VM-hosted Spring Boot service (`dt.system.monitoring_source: fullstack_container`) carried only
  `dt.entity.service`, `failed`, `endpoint.name`, `http.response.status_code`, `dt.service.name` -
  no process group, no Kubernetes. When a service has exactly one placement edge and nothing
  measured it, `inferSinglePlacement` gives that edge the service's own rate and failure rate,
  marked `inferred` (tooltip: "inferred: single placement", band drawn a shade lighter). Two or more
  placements stay relationship lines - there is no basis for dividing the rate.
- **External callers → entry service.** The band is the service's own request rate. That equals
  outside traffic only for an entry service, so the stand-in node attaches to services with no
  service caller and no RUM edge.

Entry services come from the classic `dt.entity.service` `called_by[dt.entity.service]`, because
**Smartscape holds only a fraction of the `SERVICE calls SERVICE` edges** - when this was written
diw85600 had none (only `PROCESS→PROCESS` and `HOST→HOST`); re-measured 2026-12-11 it had 14 against
18 classic, and see "Service flow view" for the other tenants. The classic model holds OneAgent services only, so an OTLP-only
service has no caller data. Those are included as candidates (their edge is labelled "callers
unknown (OTLP)") - excluding them left OTLP tenants with no front end. Unknown only counts once the
callers query has answered; while it loads or after it fails nothing is attached, otherwise every
service would look unknown.

On a OneAgent tenant all of the busiest services came back with callers (`called_by` 1-100), which
is why the bands land on smaller services further down: the busy ones are internal.

The node shows "N shown" (sum of drawn bands) above "N total req/min" (all entry services), because
most entry services fall outside the ten drawn.

Failed requests are drawn as red particles, in proportion to each band's failure share (rounded
to whole particles; the tooltip has the exact rate). Service → workload splits by the metric's own
`failed` dimension (observed as a boolean on `dt.service.request.count`) instead of adding a
filtered second metric to the block, because a multi-metric `timeseries` intersects and an edge
with no failures would vanish. External callers → service uses the service-wide rate from
`serviceHealth`, which for an entry service is the rate of exactly the traffic on that band.
The `failed` split was not re-verified live when it was added (token session had expired).

RUM → service still has no per-edge volume. Weighting it with the service rate would double-count a
service several frontends call, so it stays a relationship line.

The external-callers node lives in the map data only (`map` from the hook). It is never counted in
the tiles and carries no problems or entity link.

## Blast radius page

`/blast-radius` draws one Davis problem as rings around its root cause. Verified on tenant A (7 days):
353 problems, 147 with `root_cause_entity_id` (133 of them services, a few process groups and hosts);
the rest have none and are drawn with a dashed "problem" centre ringed by the affected entities.

- **Rings come from the call graph, not from time.** Every event in a problem carries the same
  start minute, so there is no propagation order to replay. Ring 1 is the root's `called_by`
  (classic `dt.entity.service`; Smartscape holds only a fraction of SERVICE calls SERVICE), or the services on a
  root host/process; ring 2 their callers; the last ring is RUM apps (Smartscape FRONTEND calls).
- **Confirmed vs exposed.** Davis's `affected_entity_ids` are red; the rest of the fan is muted.
  e.g. DB service hjesmn: 31 callers, 3 confirmed affected.
- **Sort nulls.** `dt.davis.affected_users_count` is often null, and a descending sort puts nulls
  first, so the list sorts on `coalesce(users, 0)`.
- `called_by` lists are capped by the platform (a warning, not an error), and OTLP-only services
  have none, so the rings can stop early.

### Problem origin: root, self, events

Problems on tenant A (30 days, 1,624): 660 with a root cause; of the 964 without one, **955 have a
single affected entity**. That is not "cause unknown" - nothing spread to the entity, the problem is
its own - so the page treats it as the origin (`self`) and draws its callers, exactly like a root
cause. The other ~9 group concurrent events Davis did not link: mostly one process failing on two
hosts (apache-tomcat-*, tomcat_mtms*, ContractApplication), once a host plus its nginx, twice
unrelated services. Those are drawn as events around the problem, first ring only, with no impact
colouring and no dependency fan. The Problems app shows "No root cause" for both kinds.

`dt.davis.affected_users_count` (set on 241 problems) comes from **RUM Classic**. RUM Classic does
not appear as Smartscape FRONTEND nodes or in `dt.frontend.*`, which is why the topology shows no
RUM on that tenant while Davis still counts users. It is a real user count, not a guess.

### Davis analysis and links

- **No replay.** A timeline replay was built and removed: on tenant A a steady sweep showed each
  problem for 0.19 s, and an incident-by-incident replay still did not earn its space.
- **Davis analysis** is `event.description` (English Markdown), fetched for the selected problem
  only; the display id is checked against `^P-d+$` before it goes into DQL. The panel shows a
  Korean summary built from the problem's fields (root cause, affected entities by type, users,
  impact level) with the English original collapsed. Sending customer problem text to an outside
  translator was ruled out.
- **Deep links** (copied from real tenant A URLs): problem by `event.id` (`…V2`, not the
  display id) with `from`/`to`; process via `PROCESS-<hex>` where the hex equals the
  `PROCESS_GROUP_INSTANCE` one; workload via its Smartscape id, which does **not** share the hex of
  the classic `CLOUD_APPLICATION-…` (e.g. CLOUD_APPLICATION-093B… is K8S_DEPLOYMENT-0226…), so it is
  looked up through `id_classic` across K8S_DEPLOYMENT/STATEFULSET/DAEMONSET/CRONJOB/JOB. Disks open through Infrastructure & Operations' `view_disk` intent and clusters on the Kubernetes
  app's cluster list, both on the problem's window ±30 min. Other infrastructure types without a
  verified link (process group, queue, …) link to the problem's host (`dt.entity.host`) when it names
  exactly one; with several, or none (custom devices), they stay unlinked.

### Analyze problem (Dynatrace Assist)

Dynatrace Assist (`dynatrace.davis.copilot`) declares an intent `ask-question` (`addonMode: overlay`;
properties `prompt` required, `execute` boolean, `contexts` [{type, value}]), read from its manifest
with `dtctl get app dynatrace.davis.copilot`. The page sends it with `sendIntent` from a Strato `Button`,
building the prompt **at click time**, with
`options: { recommendedAppId, recommendedIntentId }` - the three-argument `sendIntent` is deprecated
and fails lint - and the Problems app's own prompt. **Assist does not follow the user's language for
this app**: the same user and prompt got Korean from the Problems app and English from here. So the
prompt ends with "Please answer in <language>." from `getLanguage()` (user-preferences), mapped to
an English name with `Intl.DisplayNames` on the base code; nothing is added for English. `contexts` is not sent: its accepted types are undocumented. The overlay
only opens inside the Dynatrace shell, so check it on a deployed build, not the local dev server.

The prompt (`ui/app/assistPrompt.ts`) carries what the page knows: the problem window in UTC, the
origin as the page reads it (root / self / concurrent events), and up to 10 affected entities **by
id only**. Entity names are free text: "Netty on 0:0:0:0:0:0:0:0:*" made Assist reject the whole
prompt under its PII blocking (IP_ADDRESS). URL query values are blocked as well: a follow-up prompt
carrying the SRE agent's verdict with its entity link was rejected for "URL_PARAM_VALUE: 'performance'"
(`?perspective=performance`, tenant B), so `agentVerdict` keeps link text and drops URLs' queries.
Problem titles still go in; custom-alert titles can
name hosts ("(ec2-…) Host Memory …") - not blocked so far, but the same kind of risk. With only the display id, Assist first searched the last 72 hours, found nothing and searched
again. It asks for logs, metrics, traces and events from 30 minutes before the start to the end -
bounded on purpose, since an unbounded "all relevant data" invites broad log scans - and for a
timeline, evidence with the DQL used, impact, remediation and prevention, and "not supported by the
data" rather than a guess. Longest prompt on tenant A: 1,301 characters (31 affected entities).

**`getLanguage()` returns "en" until the runtime is ready.** The SDK falls back to "en" (with a
console warning) when `dtRuntime.userPreferences` is not there yet. With `IntentButton` the payload
was computed at render, so the first click after load sent no language line and Assist answered in
English; later clicks, after a re-render, were Korean. Reading it on click was not the whole story:
the user's Dynatrace language **is** English, and the Korean answers came from their **Assist
personalization** (custom instruction "Please provide answer in Korean"), which the app cannot read
and which the first prompt sent to a freshly opened Assist panel is answered without. So the page
has an answer-language selector (한국어 / English / Auto, default 한국어, remembered in localStorage) and
the prompt always states the language for the explicit choices. Auto tries the Dynatrace language,
then the regional format, then the browser, and says nothing if all are English.

**Times.** Assist answers in the zone the prompt uses, so a UTC prompt produced a UTC timeline while the
page shows local time. The prompt keeps UTC for the window (what Assist queries with) and adds the
browser's local time beside it - "2026-10-20T02:00Z (2026-10-20 11:00 Asia/Seoul)" - then asks for all
times in that zone with its offset at the problem's start (daylight saving included). A UTC browser
gets no zone line. The browser zone is used, not the Dynatrace user setting, by the user's choice.

**Same problem, two root causes.** Two Assist runs on one problem disagreed: one filtered logs by
`dt.entity.service`, got zero records and blamed DB pool exhaustion from metrics; the other filtered by
`k8s.namespace.name`, found 1,671 ERROR logs (PSQLException, "canceling statement") starting 26 minutes
before the problem, and named a query bug. **Logs carry no service id** - none of a 15-minute sample on
tenant A had `dt.entity.service`; most had `k8s.namespace.name` - and log levels vary (ERROR, SEVERE,
EMERGENCY, NONE). Assist cannot be made deterministic from an intent, so the prompt makes the evidence
the same: it says not to filter logs by service, lists the scope to filter on (the problem's
`k8s.namespace.name` / `k8s.workload.name` / `k8s.cluster.name` / `dt.entity.process_group`, set on 53
of 333 problems, plus the hosts and process instances of the services involved), defines what counts as
an error, and requires the checks run with their record counts (zero included) and the earliest anomaly
before the start. If runs still diverge, the next step is the app querying a fixed evidence set itself
and passing the summary.

**Compact prompt.** That prompt reached ~2,500 characters, mostly duplicated ids. It now names **one**
log scope - namespace and workload, else process group, else host - since several scopes let Assist pick
a broad one (a host) and drift; process instance ids are dropped (same logs as their process group);
lists stop at 5; times are UTC with one "Times in <zone>" line; rules are terse; and error logs are
checked first. On tenant A (333 problems) prompts are 765-941 characters, median 826.

**Guessed names read as "no data".** Assist reported no error spans and no failure-rate series for a
service that had 42 failed spans in the window (diw85600). It had filtered spans by `status.code` and
queried `dt.service.request.failure_rate` - neither exists, and both return zero rows without an error.
Verified names: failed spans are `span.status_code == "error"` / `request.is_failed == true`
(`span.status_code` is set **only on failed spans**); the service request metrics are
`dt.service.request.count`, `.failure_count`, `.response_time` (no failure-rate metric). The prompt
now states those, plus a general rule: do not guess names, and before treating zero rows as evidence
check the field has values with `countIf(isNotNull(...))` - a one-record sample of a healthy span would
"prove" `span.status_code` missing. Prompts: 1,279-1,429 characters.

**Web application problems (tenant B).** A problem on `APPLICATION-34EA…` (a web application)
had no link and an Assist answer of "no RUM data", while `user.events` held 13,996 requests, 547 user
actions and 479 errors for it in the window and `dt.frontend.user_action.duration` rose to 4.9 s. Assist
had followed the log-first prompt (logs carry no frontend id) and guessed `dt.rum.user_action.duration`;
new RUM metrics are `dt.frontend.*`, split by `dt.rum.application.entity` (also `dt.smartscape.frontend`,
`frontend.name`). Problems naming an `APPLICATION-…` now get a RUM-first prompt instead of the log lines.
The link goes to the frontend app on the problem: `FRONTEND-…` via `smartscapeNodes FRONTEND` `id_classic`
(hex differs from the APPLICATION id), with the problem's from/to and `problemId` = its event id.

**Assist's "data limitations" on P-2610775 (tenant B), checked.** Three claims in its answer were the
query, not the data:
- *"`user.events` cannot be binned by `event.start`"* - the field does not exist there (0 of 16,711
  records); the time field is `start_time`, present on every record. Timing is `duration`.
- *"No spans for SERVICE-D3AF…"* - true, and expected: it is `mdpt.co.kr`, a `WEB_REQUEST_SERVICE`
  with no process group, i.e. an external domain the app calls. Its calls are client spans on the
  caller, found by `server.address`: 333 from PaymentAuthenticationController to
  `mcoupon.mdpt.co.kr`, 314 failed - matching the service's 94.6% failure rate (15,200 / 16,064).
- *"Service name unknown"* - Smartscape has no node for it; the name is only in classic
  `dt.entity.service` (`entity.name`).
Each is now a line of the prompt (the `start_time` one only on the RUM branch). Prompt length on
tenant B: 1,550-1,700 characters for service problems, 1,836 for the RUM one.

**Let Assist look names up instead of listing them.** Field and metric names differ per tenant
(log levels: only `NONE` on tenant B in that window, `ERROR` on tenant A), and a wrong name returns
zero rows with no error - `timeseries avg(dt.rum.user_action.duration)` returns an empty result. So
the prompt gives three lookup methods, checked on tenant B, tenant A and diw85600:
- field names: `fetch … | limit 1 | fieldsKeep "*keyword*"` (wildcards work);
- values: `countIf(isNotNull(field))` over the window;
- metric keys and their dimensions: `fetch metric.series | filter startsWith(metric.key, "dt.frontend.")`.

**`fieldsSummary` cannot show a field is missing.** On `user.events` it reported `event.start` with
`count` 14,922 - every record - although the field does not exist there; it counts records, not
values. Use `countIf(isNotNull(...))`.

**Assist strips angle brackets.** The prompt line `countIf(isNotNull(<field>))` arrived in the Assist
panel as `countIf(isNotNull())` - `<field>` was taken as markup. Prompt text uses no `<word>` forms.
After the rewrite: 1,473 characters for the RUM problem, 1,537-1,687 for service problems.

**A RUM problem names one action; analyze that, by segment and by phase (1.0.136).** P-2612757 on
tenant B, "User action duration degradation": Davis's `event.description` named one user action and
"Desktop Browser", 1 min 15 s against a baseline of 11.8 s. The prompt carried the title only, so Assist
analyzed the application's average (4.0 s to 4.9 s), found the backend fast (0.17 s) and could not name a
cause. In user.events the action's own requests stayed at p50 190 ms; its slow instances were a few
desktop sessions in which every request, first-party API, third-party beacon and static script alike, ran
25-40 s or ended with status 0. By country, one country's desktop Chrome sessions (no city, a business ISP)
had p50 2.8 s and 38% of requests over 5 s, rising with the problem, while the home country stayed at
146 ms. The W3C timings put the slow requests' time in the wait for the first byte (median 6.6 s;
before sending 16 ms, DNS and connect 0, download 6 ms): the path between those browsers and the
backend, not the backend. The prompt now carries the description (query strings, addresses and angle
brackets removed, 700 characters) and RUM facts: start from the named action (case-insensitive on
`url.path`: Davis lowercases `giftcardlist`, the page sent `GiftCardList`), split by country, ISP, browser
and device, read the slowest action whole by `user_action.instance_id`, the phase formulas, status 0,
capped actions (`dt.support.is_capped_duration`, `complete_reason` timeout: cut at 50 s, not slow).
- **trace.id on RUM requests does not prove a link.** 99% of the XHRs carried `trace.id`, but neither 20
  slow requests nor 20 normal ones found a server span on tenant B: the context does not reach the
  backend there. Without the normal-request check, "no server span" read as "never reached the backend".
- **user.events is the largest source.** That application read 5 GB per 5 minutes, 105.6 GB for four
  hours; the prompt keeps Assist to the problem window.
- **Two kinds of RUM description, and Classic-only applications (1.0.137).** 74 RUM problems over 14 days
  on four tenants. A "Web application" description carries figures in RUM Classic terms: action names as
  the lower-cased request URL or "Load" (a page load: `user_action.type` "hard_navigation", named
  "Load /path" in user.events), segments in its own words (Desktop Browser, Europe, Android 17), durations
  not capped. P-2612735 said ~42 s for "Load in Europe"; user.events had 28 s with 31% of the actions cut
  at 50 s - same direction, never the same number, so the prompt says not to reproduce it. A "Frontend"
  description has no figures: a baseline on `dt.frontend.*` (the CLS of P-2612753 rested on 4-9 pages per
  10 minutes). A web view application on tenant D had neither user.events nor `dt.frontend.*`: RUM Classic
  only, so the prompt has Assist count user.events first. P-2612735 was also the day before P-2612757, at
  nearly the same time, from the same continent.
- **A service root cause keeps the service steps.** Applications among the affected entities switched the
  prompt to RUM steps even when Davis named a service as the root cause (P-2612596, 15 affected; one on
  diw85600). Those applications are now listed as impacted, and the steps are the service ones.

### Small failure-rate alerts: count, reason, sender (1.1.1)

Compared with Dynatrace's own Explain problem on a tenant D "Failure rate increase" (0.87%), the
prompt missed four things, now one line each:

- **The count.** It was 4 failed requests out of 4 on an endpoint with about 40 a day. Failed spans
  are grouped by `endpoint.name` as well as `server.address`, with each endpoint's requests.
- **The reason.** `dt.failure_detection.results[0][reason]` was `exception` on HTTP 200 spans.
  `span.events` held the wrapper and, through `exception.caused_by_id`, the application frame -
  whose message was null. The reason was only in the log line with the span's `trace_id` (logs on
  that tenant carry it).
- **The senders.** Two users, each sending the same request twice 3-4 s apart: a retry, not an outage.
- **The remediation.** A business validation failure is fixed in code or in failure detection and
  anomaly sensitivity, not in the infrastructure.

### Database service slowdowns (1.1.2)

From a tenant D "Response time degradation" on a SQL Server database service (p90 276 ms against a
3 ms baseline, five minutes, no failures):

- **A database service's id is not in `dt.entity.service`.** It is on the callers' client spans, in
  `supportability.external.dt.entity.service`. Filtering the usual field returns 0 rows, no error.
- **Compare callers.** By caller and 5 minutes, two callers went from p90 14 and 2 ms to 93 and
  82 ms in the same bucket: that points to the database, not to either caller.
- **Compare statements by procedure name.** `db.query.text` was `NAME` from one driver and
  `{CALL NAME (?, ...)}` from the other. A second procedure, which Davis did not name, slowed in the
  same bucket (1.2 s at most), so the cause was not one procedure's plan alone.
- **The server can be found by IP**: `server.resolved_ips` on the span, `ipAddress` on
  `dt.entity.host`. Here the host was `isMonitoringCandidate == true` - seen, without OneAgent - and
  had no metrics, so the cause inside the database stays unconfirmed and the answer must say so.

### RUM durations that are not slow responses (1.1.3)

From a tenant B "User action duration degradation" (user action Xhr in California, 53 s against 3.5 s):

- **`duration` can include the time a page was suspended.** 11 requests of 162 s, all from one iPhone
  session, started and ended together. The two read in full had `performance.response_end` at 0.4 s and
  `visibility.state` "background". Compare `response_end` with `duration` before calling a request slow.
- **Count the sessions behind slow requests.** Without that session and the SSE connections, no
  request in the segment passed 10 s during the problem.
- **SSE connections last about 900 s** with status 0 or not, at the same rate before and during.
- **"Xhr" is not a URL** but all XHR actions, and a state is `geo.region.name`.
- Whether that session made Davis's 53 s is unproven: Davis used RUM Classic's figures.

### A country that is slow at the same hours every day (1.1.4)

Four "User action duration degradation" problems in three days on tenant B named the same XHR, whose
backend answered in 30-70 ms without failures. In three of them the slow requests came mostly from one
country's desktop Chrome; the fourth stayed unexplained.

- **`dt.frontend.request.duration` by `geo.country.iso_code` shows it at no scan cost.** By hour, that
  country was slow daily from 20:00 to 02:00 UTC: first byte 2.2 s against 0.4 s by day, with the
  neighbouring countries unchanged. The metric also carries `dt.rum.application.entity`,
  `browser.name`, `device.type` and `dt.rum.user_type`.
- **Units differ**: the metric is in milliseconds, `user.events` durations are in nanoseconds.
- Most of that traffic had no `client.isp` or a hosting-like one. That suggests proxies or automated
  clients and proves neither.

### What a RUM analysis reads from user.events (1.1.5)

Reads of `user.events` are billed by bytes ("Digital Experience Monitoring - Query"). Five Assist
analyses on tenant B read 67-175 GB each, mostly in a few unsampled queries over the whole window
(22-39 GB each). `dt.system.events` with `event.kind == "QUERY_EXECUTION_EVENT"` shows it per query
(`scanned_bytes`, `sampling_ratio`, `client.application_context`).

- **Filters hardly help** - wrong for a text condition on the plain field, see 1.1.11 below: these had
  `lower()` around it. 3 minutes: 1.48 GB unfiltered, 1.26 GB with application and classifier, the
  same with a `url.path` condition. `geo.region.name` did: 35 minutes at 1.5-3.3 GB.
- **Sampling does.** 12 minutes: 12.4 GB unsampled, 1.8 GB at `samplingRatio: 10`, 0.2 GB at 100, with
  the same p50 and p90 per country. 31,120 sampled requests against about 3.2 million in the metric.
- **It samples records, not sessions**: 31,120 requests came from 12,231 sessions. Do not multiply
  distinct sessions, and do not read one session or action from a sample. User actions were 233
  records at 100, so one action's figures need 10, or no sampling at all.
- **A sample cannot show that something slow is absent (1.1.6).** The first analysis with this prompt
  (P-2612861, six minutes at night) read 3.2 GB of `user.events` in four queries, all sampled, plus 4.5 GB
  of spans. It had 7 of the action's records at ratio 10, and reported a maximum of 3.44 s and no request
  over 10 s. Unsampled (2.4 GB) there were 716 requests, one of 13.7 s, and 90 actions with a maximum of
  1.95 s: the verdict held, the "0 over 10 s" did not. The problem's own minutes are now read unsampled
  when the sample is small, and maxima only come from there.
- **`dt.frontend.request.*` finds the segment for 0 bytes**: around P-2612784 the slow country had
  p90 14.4 s against 0.45 s at home. The prompt starts there, and reads unsampled at most 15 minutes.

### A duration compared with a number is never true (1.1.7)

`countIf(duration > 10000000000)` returns 0 and `filter duration > 10000000000` returns no rows, whatever
the data; the only sign is a warning ("This part of the expression is a long, but ... it has to be a
duration"). Of a 13 s and a 1 s value it counted 0; `duration > 10s` and
`toLong(duration) > 10000000000` counted 1.

Assist wrote the number form in both runs on P-2612861 and reported "0 over 10 s" (1.1.5) and "0 over
2 s" beside a maximum of 13.7 s (1.1.6); three requests were over 2 s. So the sample was not the only
reason for the first 0. The prompt had said that these durations are nanoseconds, which invites the number;
it now asks for duration literals. The same answer said that slow requests concentrated in VPN-like ISPs:
3 of the 17 over 1 s. It now has to give such counts.

### One unsampled query, and the segment Davis names (1.1.9)

P-2612873 (14 minutes on a weekday morning) read 48.9 GB with the 1.1.8 prompt: 29.4 GB in two unsampled
reads of the same 14 minutes, 10.7 GB in unsampled spans over 88 minutes, the rest sampled. Dynatrace's own
"Explain problem" read 291.7 GB on it, with no sampling and 17 queries on `user.events`.

- **One unsampled query, for the records over 2 s only.** Counts, p50 and p90 come from the 10% sample.
  Shortening the range instead would have lost the slowest request (35.6 s): it came 31 seconds after the
  five minutes read as a check. Backend counts and percentiles use `samplingRatio: 10` too. Expected
  for the same problem: about 25 GB (calculated, not measured).
- **A slow segment that Davis did not name is a separate finding.** Davis named South Korea, Asia and
  desktop browsers; both answers explained the alert with another country, slow every day at those hours. The
  coincidence in time is no evidence of a cause.
- **The Verdict is a summary of at most four lines**: what is happening, impact, cause, what to do. The
  heading stays "Verdict", because the workflow drops what stands before it.

### Counts with the records, and backend counts from metrics (1.1.10)

The same problem read 39.1 GB with the 1.1.9 prompt. Sampled spans saved 9.4 GB, but Assist read the 14
minutes unsampled a second time (14.7 GB), only to count the 90 slow records per country.

- **One result holds the counts and the slowest records**: `summarize` by country with
  `collectArray(record(...), maxLength: 20)` after `sort duration desc` keeps the slowest first. A list
  alone invites a second query for the counts.
- **Name the fields.** "phases" in the field list was left out of the query; the four
  `performance.*` fields are written out now.
- **Stored spans are not requests.** Spans of the endpoint fell to 42% of the time before, at ratio 10 and
  unsampled alike, and the answer reported fewer requests. `dt.service.request.count` rose by 36%
  (36,962 to 50,144). The metric has the failures and percentiles by `endpoint.name` too, for 0 bytes,
  and keeps an endpoint without failures in the result.
- **Prevention must fit the alert.** A minimum absolute threshold was advised for a value of 32 s.
- Expected for the same problem: about 23 GB (calculated, not measured).

### lower() around a field reads everything (1.1.11)

The 1.1.10 run on P-2612873 read 33.4 GB, 29.4 of it in two unsampled reads of the same 14 minutes. The cause
was the filter that the prompt gave, not the missing sampling:

| Filter on `url.path`, unsampled | Range | GB | Records / over 2 s / over 10 s |
| --- | --- | --- | --- |
| `contains(lower(url.path), "...")` | 14 min | 14.68 | 673 / 90 / 3 |
| `matchesPhrase(url.path, "...")` | 14 min | 2.56 | 673 / 90 / 3 |
| `contains(url.path, "...", caseSensitive: false)` | 28 min | 2.98 | 1,299 / 169 / 6 |

- **Use `caseSensitive: false`, never `lower()`**, on `user.events`. An action with eight times the
  calls read 6.0 GB for 28 minutes. One minute already reads 2.2 GB, so one query over both periods costs
  little more than one over either.
- **So the named action is read whole.** At ratio 100 the busier action showed 2 and 0 requests over 10 s;
  there were 97 and 62. Sampling stays only for actions without a URL ("Load", "Xhr").
- **A `limit` after `summarize` drops groups silently**: `limit 40` lost 11 of 673 records.
- **Service metrics extrapolate failures.** "4 to 128 failures" was two stored failed spans with
  `supportability.atm_sampling_ratio` 64. Compare the rate with the same hours of other days.
- Expected for the same problem: about 3.4 GB (calculated, not measured with Assist).

### Actions without a URL, records near Davis's value, and recurrence (1.1.12)

The 1.1.11 prompt read 6.16 GB on P-2612873 (33.4 before) with every figure right, and 8.07 GB on
P-2612860 ("Xhr in California", 53.46 s), where the verdict was not.

- **Page loads and one state's XHR read as little as a URL**: `user_action.type == "hard_navigation"` 3.2 GB
  for 28 minutes, `geo.region.name` with `performance.initiator_type` 2.6 GB for 20. Only XHR of a
  country, continent or browser still needs sampling. Page loads are grouped by continent: by country the
  result was 185 KB.
- **Look before the start for Davis's value.** The 5 minutes of P-2612860 had no request over 10 s; the 15
  before had ten of about 54 s, all from one phone session whose responses had ended within 7 s: a
  suspended page. The prompt counts the records within 10% of Davis's value (`davisDuration` reads it from
  the description) and takes at least 15 minutes before the start.
- **The same event name is not a recurrence.** Of 14 "User action duration degradation" problems in 7 days
  only one named that action. For P-2612873 it was 3 days of 7, not every day.
- **The app writes the times into the query.** "period by start_time" in words cost two invalid queries.
- `normalTrace` in the same query replaces a separate read for normal requests' trace ids (2.3 GB).

### New RUM alone, RUM Classic without it, and a list that needs no sort (1.1.13)

The 1.1.12 prompt read 6.32 GB on P-2612860 (8.07 before) and found the one suspended phone session behind
Davis's 53 s, with no false recurrence.

- **`collectArray` keeps nulls and has no order of its own.** `collectArray(if(slow, record(...)), maxLength: 5)` needs
  `sort duration desc` before the `summarize`. Assist left the sort out, every list came back as five nulls, and
  it read another 3.25 GB for the records. Now `arraySlice(arraySort(arrayRemoveNulls(collectArray(...)),
  direction: "descending"), from: 0, to: 5)` with `duration` as the record's first field - records sort by their
  first field. Same lists as with the sort, same bytes (2.60 GB; page loads of 38 minutes 3.07 GB, with 14,000
  slow records in one group). `normalTrace` is `takeAny(if(not slow, trace.id))` for the same reason.
- **New RUM with data is judged by New RUM alone.** Davis's figures for a "Web application" are RUM Classic's: they
  say which action, segment and value to look for, and are not compared with `user.events`.
- **Without New RUM, RUM Classic - as far as Grail has it.** No RUM Classic metric or session is in Grail (tenants A,
  B, D, diw85600: `metric.series` lists only `dt.frontend.*`). What is there: Davis's events of the application
  (`dt.davis.events` by `dt.source_entity`; value, baseline, action, segment in `event.description`) and its services
  (`dt.entity.application`, `calls[dt.entity.service]`). The metrics themselves (`builtin:apps.web.*`) need the classic
  metrics API and `environment-api:metrics:read`, which neither Assist nor this app has.
- A "Frontend, name" description is New RUM's own alert: the RUM Classic line is left out.
- **Assist sometimes answers in chat mode**, without tools: "실시간 데이터 접근 불가". `GENAI_EVENT` records in
  `dt.system.events` say so (`skill` "chat" against "operator"). Assist's UI picks the mode, why is unknown; a second try minutes later
  ran as operator.

### Keeping the prompt short (1.1.8)

Rules added problem by problem had taken the RUM prompt to 14,054 characters. It is now about 8,000, and
the service one 6,000 (from 7,000), with the rules kept:

- **A line goes in only where it applies.** Database, failure-reason, sender and business-validation advice
  only for service problems; the notes on "Load", "Xhr" and "Frontend" only when Davis's description
  uses the word (all of them when there is no description).
- **One numbered list for RUM**: metrics, sampled action, unsampled problem minutes, backend, daily
  pattern. The reading-cost rules are part of the step they belong to, not a second list.
- A new rule replaces or joins an existing line. The reasons stay in code comments, which Assist
  does not see.

### Analyze problem as a workflow

The same prompt runs from a workflow, defined in `ui/app/analyzeWorkflow.ts` and created from the
page through the Workflows app (Blast radius > 자동 분석 설정; see below). On diw85600 (id
`cdab43ac-…`, trigger on since 2026-11-08; it replaces the SRE Agent workflow, whose trigger is off -
both on would analyze every problem twice). Facts checked on diw85600, 2026-11-08:

- **One prompt, two callers.** `ui/app/problemAnalysis.ts` holds the problem summarize, record
  parsing, log scope and `explainPrompt`, with no imports. The page calls it through
  `assistPrompt.ts` (adds the browser's language and zone); the app action
  `build-analysis-prompt` (`actions/`) bundles it for the workflow. Old and new builders gave
  identical text on P-2611156 for three language/zone pairs and the RUM branch.
- **The action reads one problem over 7 days, and service hosts over 7 days.**
  `fetch dt.entity.service, from: now() - 2h` returned none of the services the 7-day window found
  (`called_by`, `runs_on`), with no error. The page reads hosts over its own timeframe, so a page
  click and a workflow run can differ in the host list - nothing else.
- **`dt-app action create` fails on this project** ("has no UI and no function implementation"): it
  writes `app.config.json` and `package.json` first, then validates before creating the files. The
  files were written by hand from `node_modules/dt-app/lib/src/action/template`. Its
  `tsconfig.action.json` has `typeRoots` relative to the project root although it sits in
  `actions/` - fixed to `../node_modules/...` - and `actions/tsconfig.json` (a references-only
  solution file) is what lets `eslint`'s project service find the action files.
- **Event vs manual run.** An event trigger puts the Davis event in the execution's
  `params.event` (`display_id`, `event.id`, …); `dtctl exec workflow … --params problem_id=P-…`
  puts `problem_id` in `params`. The first task reads either.
- **`prompt-agentic-ai` input is strict and undocumented.** The editor saves `prompt`, `instruction`
  (singular - `instructions` is rejected as "Unrecognized key"), `supplementary`, `outputFormat`,
  `conversationId`, and the tools twice: `selectedServers: [{ name: dynatrace-mcp, type:
  dtp-mcp-gateway, tools: [execute-dql, get-problem-by-id, …] }]` and `selectedTools:
  { "execute-dql::3": true, … }` (name::index). The editor shows them as "Data Analysis Agent" and
  so on; the saved names are the MCP tool ids. An **unknown `selectedTools` key is accepted silently**,
  and with no tools the run still SUCCEEDS: the answer lists ten DQL queries "to run in a notebook"
  and a timeline marked "expected" - plausible, and none of it data (P-2611156, first run). Output:
  `text`, `conversationId`, `jsonOutput`.
- **Engine: the built-in SRE (incident) agent, not Prompt agentic AI.** Both answered the same prompt
  on P-2611156 with tools. Both found the cause (1,549 failed client spans to 34.118.238.110 - checked).
  The agentic answer named SERVICE-52AC… ":9079" (it is "Requests to public networks"; :9079 is
  SERVICE-4F91…) and cited P-2611158 as a recurrence - a **duplicate** (`dt.davis.is_duplicate`). The
  agent's answer was right on both and matched its own earlier run.
- **Recurrence needs days, not 48h.** "Failure rate increase" fired daily at 03:26-03:36 UTC from
  2026-11-01 to 11-04 (P-261110, P-261156, P-2611108, P-2611156), and both engines called P-2611156 a
  real outage from a 48h window. The prompt now asks for 7 days, duplicates excluded, with start
  times, and says the same alert at the same time of day on several days points to a scheduled job
  or test scenario.
- **Custom apps cannot write workflows.** Deploying with `automation:workflows:write` failed: "Only apps
  that are provided by Dynatrace can use the 'automation:workflows:write' scope." No custom app on
  diw85600 holds `automation:workflows:run` either (two hold `read`). So the page:
  - **creates** through the Workflows app's `create-workflow` intent (properties `title`, `tasks`,
    `trigger`, `isPrivate`, … - no `description`, so the template version sits in a comment in the
    first task's script); the user saves it, as themselves;
  - **runs** by ingesting a business event (`businessEventsClient.ingest`, scope `storage:events:write`)
    that the on-demand workflow's trigger (`type: event`, `eventType: bizevents`) picks up. The
    cloudevent `data` fields arrive top-level in `params.event` (`problem_id`). An event sent seconds
    after the workflow was saved did not fire it; one sent minutes later fired it within 10 s;
  - **reads** the answer from Grail: `annotate-and-link` writes a `CUSTOM_ANNOTATION` event with
    `annotation.id`, `annotation.problem_ids`, `event.name` (our progress marker) and the full text in
    `event.description` (5,762 characters, intact). `storage:events:read` is enough.
    **The description keeps 10,000 characters and drops the rest without notice**: P-261273's report
    (10,293 characters, 13,577 with every entity id linked) ended mid-word on tenant E. Since
    template v8 the agent is asked for under 7,000, ids are linked once, and a longer report is cut at a
    paragraph with a note that links the run (`ANNOTATION_LIMIT` in analyzeWorkflow.ts).
  A workflow has one trigger, so there are two - auto (Davis problems) and on demand - from one template.
- **A new workflow needs twelve permissions consented in its Authorization settings** (tenant B,
  2026-11-09; `WORKFLOW_PERMISSIONS` in analyzeWorkflow.ts). In order:
  - none: `call_agent` failed in 3 s - "Authorization token is missing required scope: ai:operator:execute";
  - only `ai:operator:execute`: the run SUCCEEDED, but the agent had no data tools - "이 환경에는 DQL 쿼리를
    실행할 수 있는 도구가 없습니다" - and wrote a [PARTIAL] report from the problem's metadata;
  - adding `mcp-gateway:servers:invoke/read`, `document:documents:read` and the `storage:*:read` scopes:
    a real analysis (its span and log counts checked out).
  The user already held all twelve - no IAM change. The editor's "recommended" set listed 137 permissions
  the user lacked (credential vault, API tokens, ...) and is not needed. Workflows saved through the
  intent start without consent; on diw85600 it had been given earlier.
- **Evidence links are built by code, not described.** Asked for "relative paths (/ui/entity/ENTITY-ID,
  .../problem/P-ID)", every link in the reports failed on diw85600 and tenant B: the Problems app opens a
  problem by its event id (the browser showed `/problem/8648991466400332811_1794187860000V2`), and
  `/ui/entity/` is a classic route that renders empty. The prompt now lists absolute links for the problem
  and its services and hosts (the page's verified routes), a template for other problems that needs
  `event.id`, and says to leave every other entity unlinked.
- **No URL with a query string in a prompt.** With service and host links in it, Assist rejected the
  whole prompt: "Potentially sensitive data detected: URL_PARAM_VALUE: [HOST-7F459D7DFBC39F1E, Health]"
  (P-2611453). Problem links are paths and passed. So the prompt links problems only and asks for
  entities as plain ids; `linkifyEntities` (page) and the workflow's `clean_report` (template v6) turn
  service and host ids into links afterwards, and rewrite old `/ui/entity/` links. Assist's own answer
  cannot be post-processed, so there entities stay plain ids.
- **One engine analyzes; Assist follows up.** The app cannot read Assist's answer (an intent is
  one-way), so it cannot post it as a comment. Once the SRE agent has an annotation, the page's
  Assist button sends its verdict (IPv4 masked, at most 600 characters) and asks Assist not to redo
  the analysis, with `execute: false` so the user adds the question. Template updates pass the
  workflow's `id` to `create-workflow` - declared, undocumented - hoping to replace in place; the
  sheet lists leftover copies with links in case it does not.
- **An agent that hits a ceiling still SUCCEEDS, with the ceiling as its answer.** Two texts seen:
  "maximum number of tool calls has been reached" (the SRE Agent workflow's check) and "The maximum
  number of steps has been reached for this interaction ..." (P-2611383, a RUM problem, 2026-11-08). The
  second passed the first check and was posted as the analysis; the execution showed green. Template
  v3 catches both, and the page reads either as a failure. The SRE agent also gets a hard budget
  (12 tool calls) through run-agent's `supplementary` input - kept out of the shared prompt, since
  Assist answered the same prompt within its limits (all of its figures checked out).
- **Assist vs SRE agent on the same prompt (P-2611156, 7-day prompt).** Both named the cause and got
  the 33/33 metric right. Assist found the daily recurrence (8 problems, all real, all on
  CustomerFrontendREST) but wrote "03:25 KST" for 03:25 UTC and labelled UTC log times KST. The SRE
  agent kept KST right but filtered recurrence by the root cause only, found 2 problems a week apart
  and called it weekly ("every Tuesday" - both were Wednesdays); it also put a 03:35 count at 03:36.
  The prompt now checks recurrence on any affected entity and spells out the UTC-to-zone conversion.
  Noise verdicts differed between runs of the same engine (Nessus noise in one, real outage in the next).
- **`run-agent` returns only the agent's last message.** First on-demand run (P-2611156, 2026-11-08):
  event to final annotation in about 3.5 minutes, but the annotation held 592 characters - "위 보고서가
  최종 분석 결과입니다" and a summary; the report itself was in an earlier message and was lost. The
  prompt now asks for the whole answer in one final message with nothing after it.
- **`dtctl apply -f` without an `id:` creates a new workflow every time.** Keep the id in the YAML.

## Davis analyzers (the forecast finding)

`@dynatrace-sdk/client-davis-analyzers` takes a DQL timeseries expression directly, so the forecast
reuses the metrics the map already reads - no spans, no logs. The app needs
`davis:analyzers:execute` on top of the metric scopes; adding it triggers a consent prompt on every
tenant. Verified live on all three node kinds (`OK` / `VALID`, 18 steps).

```
GET  /platform/davis/analyzers/v1/analyzers                        # catalogue, 10 on this tenant
POST /platform/davis/analyzers/v1/analyzers/{name}:execute
```

`dt.statistics.GenericForecastAnalyzer` is the one in use. It answers synchronously for a handful of
series and otherwise returns a `requestToken` to poll. Output per series is `dt.davis.forecast:`
`point` / `lower` / `upper` arrays covering **only the forecast window**, so "the current value" is
not in the response - the trend is taken from the first and last point of the same array instead.

**Watch the interval.** `sum(dt.service.request.count)` with `interval: 10m` forecasts requests per
ten minutes. Presenting that as `req/min` would repeat the unit mix-up the services column had; the
hook divides by the interval for per-minute metrics.

**Anomaly detection did not work here.**
`dt.statistics.anomaly_detection.SeasonalBaselineAnomalyDetectionAnalyzer` returned
`COMPLETED` / `SUCCESSFUL` with **zero outputs and no logs** on both 24 h and 7 d of host CPU. It is
`IMPLEMENTED`, so this is not a missing analyzer - the input needs something the forecast analyzer
does not. Another silent empty result; investigate before promising an anomaly finding.

## Deep links: three timeframe dialects

The timeframe selector, the platform apps and the frontend app all spell a timeframe differently,
and a value the target cannot parse is **not** an error - the app silently opens at its own default
of two hours. That is what made a dashboard set to "Today" open the Problems app as "Last 2 hours".

| Speaker | Today | Last 7 days |
| --- | --- | --- |
| Strato selector | `from: "@d"`, `to: "now()"` | `from: "now()-7d"` |
| Platform apps (`tf=`) | no equivalent | `tf=now-7d;now` (no parentheses) |
| Frontend app (`from=`/`to=`) | no equivalent | `from=now()-7d&to=now()` |
| Problems app (`from=`/`to=`) | absolute only | `from=<ISO>&to=<ISO>` |

**Which parameter an app reads is per app, and there is no way to find out from the API.** The app
bundle is not fetchable (`/ui/apps/<id>/...` and the hosting paths all 404) and the registry returns
only id, name, version and description - no intents, no route metadata. The reliable method is to
open the app, change its timeframe and read the URL.

That is how the problems app was settled: a link arrived carrying only `tf`, and after changing the
timeframe the URL read `?from=...&to=...&tf=<our untouched value>`. The app had written its own
range into `from`/`to` and left `tf` unread - so two rounds spent fixing the `tf` format changed
nothing. A wrong parameter name looks exactly like a wrong parameter value: the app opens at its
default and says nothing.

Also do not mix dialects across the two ends of one range. `tf=<ISO>;now` - the result of resolving
`@d` but leaving `now()` relative - was rejected as a whole. If either end has to be resolved, both
are.

`TileLinks.ts` translates the rolling presets into each dialect so they stay relative, and resolves
anything with `@` day-alignment - Today, Yesterday - or an absolute range to ISO. Note the frontend
app takes the two bounds separately in **both** its list and entity views; handing it `tf` does
nothing.

## Known gaps

- **Map readability at scale.** The map caps drawing at 10 nodes per column, but on a tenant with
  hundreds of services that is still an unreadable wall of edges. It needs a different visual
  approach — aggregation, filtering, or drill-down — rather than a taller canvas.
- Smartscape carries no per-relationship call volume, so `calls`, `runs in` and `runs on` edges are
  drawn without a number.

## Starfield: raw root spans, sampled

The Starfield page plots every root span (`request.is_root_span == true`) in a short window as a
point: end time against duration. It is the only query that reads raw spans; metrics cannot draw it.

- **Spans are sampled.** Adaptive traffic management samples busy services at the agent, and
  aggregation folds calls together. On tenant B, 19,741 root spans in ten minutes stood for about
  265,000 requests; half the records were sampled, up to 512 requests each. Extrapolate with
  `coalesce(1 / ((power(2, 56) - coalesce(sampling.threshold, 0)) * power(2, -56)), 1) * coalesce(aggregation.count, 1)`.
  A point chart therefore shows the shape of the distribution, not every request: busy services
  are thinned the most, so counts and percentiles belong to the service metrics.
- **Volume.** Ten minutes on tenant B was 19,730 records, about 4 s per query. The cap is 25,000,
  newest first (`sort end_time desc`), so a long window loses its oldest minutes and raises the
  truncation banner.
- **dtctl caps results at 1,000** unless given `--max-result-records`; it says so only in a warning
  line on stderr, before the JSON.
- Service names come from `dt.service.name` on the span; `service.name` was null on tenant B.
- Traces open with the Distributed Tracing intent `view-trace` (`trace.id` required; `span.id`
  and `timestamp` optional), listed by `dtctl get app dynatrace.distributedtracing`.

**Live mode is a billed scan per update.** Each update re-reads the last two minutes (late spans:
the newest root span on tenant B was ~20 s old). Measured on tenant B: 112 MB scanned per update
against 0.53 GiB for a full ten-minute read, billed as "Traces - Query". Every ten seconds that was
~38 GiB an hour per open page - about half the tenant's whole daily trace-query volume in an
eight-hour shift. Hence: 30 s is the shortest interval, updates stop while the tab is hidden, and a
return reads from the last update so the hidden minutes leave no gap (one read of up to the window).

**A busy window is read at a ratio, its slow tail in full.** `sort end_time desc | limit 25000`
keeps the newest records, so a window that overflows the cap is drawn with its oldest minutes
empty (one tenant filled the cap in under four minutes). `fetch spans, samplingRatio: N` reads 1
trace in N, whole traces, evenly over the window; multiply the weight by `dt.system.sampling_ratio`.
On tenant B, ten minutes: 1 in 10 gave 1,990 records over the whole window, 331,490 requests
extrapolated against 312,697 from the full read, 98 MB scanned against 585 MB.

- The ratio comes from a probe at 1 in 100 (`count()` and `percentile(duration, 99)`: 12 MB,
  0.04 s): the smallest ratio whose expected records fit 90% of the cap.
- At 1 in 10, nine outliers in ten vanish (58 of 578 requests over 6 s). So a sampled window also
  reads everything at or above the probe's p99 in full and drops sampled points above it. A
  `duration` filter does **not** shrink the scan: the tail query scanned 562 MB, the same as a full
  read. A sampled window therefore costs about what a full read did - the gain is coverage, not cost.
- The same tail query also takes `request.is_failed == true`: failures thinned to 1 in N looked
  like a healthy window, and the scan is the whole window anyway, so they cost nothing extra.

**Long timeframes: a metric overview, then fifteen minutes of spans.** The field never reads more
than fifteen minutes of spans. A longer timeframe gets an overview strip from
`dt.service.request.count` / `response_time` (seven days on tenant B: 0 bytes scanned, 0.26 s),
and the reader picks the stretch to draw. Two traps:

- Unfiltered, the service metrics count outgoing calls as services ("Requests to unmonitored
  hosts" was 14.5M of 17.4M requests in ten minutes; p50 came out at 0.6 ms). The overview is
  limited to the services in the field. Per service the metric and the sampling-weighted span count
  agree (one service: 93,461 against 93,381).
- Span retention is read from `dt.system.buckets` (`retention_days` of the spans table: 10 on
  tenant B), which scans nothing. Never probe for the oldest span: `min(end_time)` over 40 days is
  a scan of every stored day, and it stops at the scan limit with a wrong answer (6 days, not 10).

## Shared segment and tag filters

Segments and tags are chosen once (`SegmentsProvider`, `TagFilterProvider` in `App.tsx`) and hold on
every page. How each page applies them, verified on tenant B:

- **Topology:** unchanged - segments on every query except the entity list; tags filter the map.
- **Starfield:** segments on the span query. Tags inside the query, one
  `classicEntitySelector("type(SERVICE),tag(\"...\")")` per tag joined with `or` - tag() conditions
  inside one selector combine with AND. Root spans there carried a host but no `k8s.cluster.name`
  or `k8s.namespace.name` (0 of 20,238), so a Kubernetes segment empties the page.
- **Blast radius:** segments on the problem list only; the call graph, entity lookups and the
  description opt out with `filterSegments: []`. Tags match `entity_tags` after the per-problem
  summarize (`iAny(entity_tags[] == "...")`), the same strings as service tags but for every entity
  Davis attached, hosts included. Whether segments narrow `dt.davis.problems` could not be checked:
  dtctl has no option to apply a segment.
- **Service flow and Infra map (1.0.81):** their own queries stay outside the segment
  (`filterSegments: []`) - on the call graph a segment would cut calls out of the middle of a chain,
  and on the infra queries it would reach into the lookups that name things. Instead one small metric
  query per view runs inside it (`useSegmentMembers`) and lists the entities in the segment: services
  by `dt.service.request.count`, servers by host, process and Kubernetes node metrics, workloads by
  container and pod metrics, process groups by `dt.process.cpu.usage` (so Discovery-mode groups are
  never in a segment). A segment with no conditions on those metrics returns everything and narrows
  nothing. dtctl cannot apply a segment, so the narrowing was checked in the UI only.
- **Tags in the Service flow** pick services by their own tags; the flow keeps every path through them
  (tenant A, one tag: 152 services picked, 251 drawn). **Tags in the Infra map** are the
  infrastructure's own, not the services': only 22 of tenant A's 157 service tags are on any host and 44
  on any process group. A server matches by its host's or its Kubernetes node's tags; a process group by
  its own or its servers'; a workload, which carries no tags (nor do namespaces and clusters), by the nodes
  its pods run on. The selection is the one all pages share, so a service tag from another page usually
  matches nothing there: the layer says so and offers "Clear tags".
- Selector values escape `~` and `"` with a leading `~`.

## Service flow view

The Topology page's second view (`/topology?view=flow`; the old `/service-flow` tab redirects
there, keeping `?app=`/`?service=`) draws the whole tenant's call graph by default - every RUM application and every
service, the ones no RUM application reaches included - or the flow from one RUM application or
service, left to right by call depth. It drops the segment selector with the traffic map's panel - a segment would cut calls out
of the graph, so its queries use `filterSegments: []` - and its queries run only while the view is open. The topology map only shows the first tier - the services a frontend calls - because the map's
relationships come from Smartscape, and Smartscape holds few service-to-service calls.

Measured 2026-12-11 over two hours (`smartscapeEdges calls` SERVICE→SERVICE against classic
`calls[dt.entity.service]`):

| Tenant | Smartscape | Classic | Smartscape edges also in classic |
| --- | --- | --- | --- |
| tenant D | 48 | 408 | 48 / 48 |
| diw85600 | 14 | 18 | 14 / 14 |
| tenant E | 11 | 217 | 11 / 11 |

- Smartscape's edges were a **subset** of classic on all three, so a union adds nothing there and the
  page reads classic only. Revisit on an OTLP-heavy tenant: classic has no OTLP-only services, and
  Smartscape could be the only source of their calls.
- The classic-only edges are **real traffic**, not leftovers: every distinct callee had requests in
  `dt.service.request.count`. They are calls to database and external services (which Smartscape does
  not model as SERVICE - tenant D: 51 databases, 4 externals) and service pairs Smartscape has no edge for.
- Smartscape `SERVICE` ids equal the classic `SERVICE-…` ids (13/13 on diw85600), so the RUM entry
  edges (Smartscape FRONTEND→SERVICE) key straight into the classic call graph.
- **Smartscape's FRONTEND→SERVICE edges are sparse.** On one tenant (2026-12-17) there were none in 24 hours
  and 4 in 7 days, while the classic `calls[dt.entity.service]` of `dt.entity.application` held 33 for the
  same 2 hours, one or more for every application - each RUM application stood alone on the map. Since
  1.0.85 `rumServiceQuery` (shared by the traffic map and the service flow) appends the classic web,
  mobile and custom applications' calls and de-duplicates per application and service; `app` stays the
  `FRONTEND-…` id where Smartscape has the node. diw85600 had no Smartscape edge either and gets 2.
- **Classic RUM has no request metric in Grail.** `dt.frontend.*` is the new RUM's; a classic-only tenant
  (2026-12-17) had no value in it and only `dt.sfm.*` self-monitoring RUM metrics. Filtering the classic
  rows by `dt.frontend.request.count` (as 1.0.85 first did) dropped every classic application - that
  tenant's Service flow had no RUM application at all, and on another tenant 11 of 15 live applications
  went missing (their lifetimes all ended minutes before). `fetch dt.entity.application` with the window
  already keeps only applications whose lifetime reaches into it (1 of 3 on the classic tenant), so
  there is no traffic filter. A classic application's node says "RUM application (classic)" and shows
  no rate (`CLASSIC_RUM_UNIT`); the RUM tile counts it.
- Shape: one tenant D frontend ran 9 depths deep with 51 services at depth 3; tenant E has no RUM
  applications at all, which is why the page also starts from a service.
- Whole-tenant roots: the services RUM calls first, every service no other service calls, and for a
  cycle nothing outside calls into, its busiest member. Services with no calls either way get a
  column of their own at the end (tenant D: 5, tenant E: 8).
- **Depth is the longest call chain, not the shortest.** With the shortest (BFS), a database reached
  in two hops by one caller and four by another sat in column 2, and the second call pointed
  backwards: 228 of 414 calls on tenant D's whole-tenant view. With the longest only calls that close
  a cycle point back (17 of 414); the rest point right, some across columns. The cost is width:
  tenant D runs 17 columns deep (19 with RUM and the no-calls column), so "Fit to width" shrinks
  to 0.3 and the labels are only readable zoomed in. ("Actual size" went in 1.0.80: the zoom goes to 4x, past 100% from 0.3.)
- Columns draw every service by default; a Top N cap is optional, and it stops the walk: a service
  left out does not pull in what only it calls. Failing services (≥5% failed) take the slots first.
- A call that closes a cycle is drawn only for the selected node, and the highlight follows forward
  calls only - through a cycle everything is upstream of everything.
- Edges carry no volume; a per-edge rate would need a raw span scan.
- **Too many services for the node view: the overview.** Tenant A (2026-12-13, today's rates) has
  467 services in 7 columns: 246 entry points, 116 at depth 2, then 22/15/11/14, and 43 with no
  calls. Node by node that is a canvas 15,000px tall at full size and still thousands of pixels
  tall fitted to the width - no shrinking makes it one screen with readable names. The overview
  draws each service as a small block in its tier colour, wraps each depth into sub-columns so the
  whole flow fits about 560px, draws every call faintly, and lights up the path of a hovered or
  selected service. It is the default (1.0.128; it used to be only above 200 services), as on the traffic map.
- **Hide idle** (< 0.1 req/min, or no request data) took 68 of tenant A's 467; < 1/min would take
  170. Filters alone do not make a large tenant fit - the overview does - so the switch is off by
  default. A hidden service's callees stay: with another caller they keep their place, without one
  they become entry points. **Hide no-call services** drops the "No service calls" column.
- **Selected path only** drops everything outside the selected service's flow (upstream and
  downstream over forward calls, plus its own cycle calls) and lays the rest out again, empty
  columns removed and headings kept. On tenant A "Requests to public networks" (1,600 req/min, 33%
  failed) keeps 67 of 467 services. The path is taken from the whole flow, so picking another
  service in the cut-down graph shows that service's whole path. The canvas stays where it was (the default is
  chosen from the whole flow): jumping from the overview to node boxes on a click was disorienting.
- **What is red** is the user's pick, remembered per browser: failure rate (default 5%), p50
  (default 500 ms) or p95 (default 1,000 ms) response time, each with its own threshold, or an open
  problem. Both percentiles come from the same health query, in microseconds; a service with no requests is never failing or slow. "Open problem" reuses the map's
  `affectedEntitiesQuery` (ACTIVE, non-duplicate, `affected_entity_ids` + hosts), so it can be empty
  for services when the open problems name hosts or processes: on tenant A over 24 h the 3 entities
  with an open problem held no service, while 47 of 592 services had a p95 of 1 s or more.
- The number beside a service (details, hover title, node line, start list) is the one the red rule goes
  by: p50 or p95 for response time, "open problem" for problems. With the failure share always there, a slow
  service in red beside "5.9% failed" read as if the map still went by failures.
- The tools are **two fixed rows**: the legend (node colours, the red rule, the line key), then every
  control (red rule, switches, per-column cap, canvas). As one wrapping row they needed about
  1,900 px and broke at an arbitrary control; folding the switches into a menu hid what was on.
- **The graph is the first thing on the page.** "Start from" was a 300 px list panel beside an
  empty "Selected node" panel, both above the graph. The start is now a searchable select in the
  graph's heading (All services, RUM applications, services - grouped), and a selected node's
  details open in a column beside the graph, only while something is selected. Floating over the
  graph hid a deep flow's last column - often the selected node itself - so the panel takes its own
  340 px and Overview / Fit to width re-fit into the rest (below 1,100 px it drops under the graph).
- **Full screen** covers the app frame with CSS and also asks for the browser's own full screen,
  which the iframe may refuse (`useFullScreen.ts`). The document goes full screen, not the panel:
  selects open at the end of the body and would be hidden behind a full-screen panel. There the
  overview fills the measured height instead of 560 px: at 1,800 x 1,000 tenant A's 467 services all
  fit, with names in the blocks. The panel also covers the page heading, so in full screen it draws
  its own copy of the refresh control and of the query messages.
- **A refresh keeps the last graph.** A relative timeframe makes a new query string on every refresh,
  and `useDql` gives a new query no data until it answers, or at all when it fails. `useLastResult`
  holds the previous result through both; a failure then says that what is drawn may be old.
- **Names and zoom.** A deep flow has narrow blocks over an empty lower half (tenant D: 18 depths, 83 px
  a block, one short of the 84 that carry a name), so spare height now goes to two-line blocks, named from
  58 px on. What still does not fit is zoomed into, up to 4x (`useFlowViewport.ts`): wheel in full screen,
  Ctrl + wheel elsewhere so the page keeps scrolling, drag to move, the percentage to go back. Block text
  grows slower than the blocks, so zooming shows more of a name. While zoomed in the measured size is
  frozen: a scrollbar or the details panel must not lay the flow out again. A refresh keeps the zoom;
  another start, view or filter resets it.
- **Quiet lines.** From 150 drawn calls on, the node views draw resting calls thin, faint and still,
  calls into a red service in red, and stream only the hovered or selected node's path. Tenant A
  draws 834 calls; streaming all of them merged into solid bands beside the shared databases.

## Traffic map: what the Infra map found (2026-12-15)

The traffic map had the same traps the Infra map was built around:

- **Pod details** joined CPU, memory and desired containers without `union: true`: 129 of diw85600's 277
  pods, 3 of tenant A's 461, had no details at all.
- **Pod limits** added up every series, the init container's too: 7 pods of tenant A and 11 of diw85600
  showed a 60 MiB limit that none of their containers has.
- **Fargate** (tenant B) had an empty infrastructure column and 0 infrastructure targets. The column and
  the host details now take the Infra map's container tasks (`tasksQuery`), and service -> process ->
  host finds the task through the classic process instance: 568 of 568 rows, 77 tasks, 74 drawn.
- **From a node to the infra map.** A selected host, pod or workload, or process group links to the same
  thing in the infra map (`?view=infra&show=…&select=…`, `infraSearch`). A pod is found there by namespace and
  workload, which is all the traffic map knows of it. Names go over two lines, cut in the middle as in
  the infra map: hosts of one system share their start and their end.
- **Overview** (`TrafficOverview.tsx`, Map | Overview beside the map's controls): every node with a
  relationship as a block in the map's four columns, drawn by the service flow's overview. Tenant A: 927
  blocks (631 services, 204 workloads and process groups, 91 hosts) where the map draws 10 or 30 per
  column; 1,130 with the 203 unconnected ones. Hovering a host lights its process group, the 6 services
  in it and their callers. Top N and the sort shape the map only and are hidden there.
- **Three canvases since 1.0.82:** `Overview | Fit to width | Top N`, as the service flow's. "Fit to
  width" draws the same nodes with the service flow's graph (`TrafficFit`): named boxes with their figure,
  shrunk to the panel, calls quiet past 150 with the hovered path lit. Tenant A: 943 nodes, a canvas 38,878
  px tall, so the overview stays the default; an optional Top N per column (by open problems, then
  traffic) cuts it to 31. "Top N" is the original animated map - traffic bands, particles, the external
  callers box and the per-column sort, which only it has. Drawing every node there was not an option:
  92 px rows (58,000 px for 631 services) and up to 10 SMIL particles per call.
- **1.0.83:** the search box is gone; "Selected path only" (Overview and Fit to width) draws only the
  selected node's path, as in the service flow (tenant A, one host: 9 nodes). Top N has no switch: it
  already focuses on the selection. Full screen is an icon on the title line beside the zoom in all three
  views - on the controls line it was the first thing to wrap once the segment and tag filters came - and
  the traffic map's covers its details column too, so a selected node's links stay in reach.
- **1.0.84:** the details are the service flow's: a column inside the panel that opens on a selection and
  closes with its X, the map taking the whole width otherwise. The idle "Busiest service" column went with it.
- **1.0.85:** RUM applications connect again: their calls come from Smartscape and the classic
  applications together (see "Smartscape's FRONTEND→SERVICE edges are sparse" under Service flow).
- **1.0.86:** classic RUM applications count and draw too, without a rate (see "Classic RUM has no
  request metric in Grail" under Service flow).
- **1.0.87:** the details panel says why a node is red and analyzes it with Assist (see "Node analysis").
- **Links** to other apps always froze the timeframe: `ROLLING` in `TileLinks.ts` had lost its
  backslashes and matched nothing, so "Last 2 hours" opened as a fixed window.

## Infra map

Every monitored host and Kubernetes node as a block, in a box per cluster, host group, zone or tag
(`/topology?view=infra`, `InfraMapView.tsx`, `useInfraMapData.ts`). Checked 2026-12-14 on tenants A and E
and diw85600.

- **Grouped, not by call depth.** `HOST calls HOST` edges exist (1,315 on tenant A), but 50 of its hosts
  call each other in one cycle, so they have no depth, and two shared hosts are called by 184 each.
- **`timeseries` with several metrics is an inner join.** A host missing one of them is dropped, without
  an error. OneAgent in Discovery mode sends no disk metrics: 100 of tenant A's 212 hosts disappeared
  from the CPU + memory + disk query, and from the traffic map's host details, until `union: true`.
- **A server is drawn once.** `K8S_NODE runs_on HOST` joins the two where OneAgent runs on the node (34 of
  34 on tenant A, 6 of 6 on diw85600). Tenant E's 26 GKE nodes have no host, so they are drawn from
  Kubernetes metrics: container usage against the node's allocatable, no disk and no processes. Where both
  exist the two agree within a few points. The node name is shown, because the hosts of one EKS node
  group all carried the same name.
- **Fargate has no servers to show.** Tenant B runs on AWS ECS Fargate: 375 services, but no `HOST` node, no
  `dt.host.*` metric and no `PROCESS runs_on HOST` edge, so every layer came up empty. The classic model has
  a host per task (`paasVendorType`), and `dt.process.*` metrics exist. Those tasks are drawn as servers, in a
  box per ECS cluster. A process finds its host through `belongs_to[dt.entity.host]` of its classic instance
  where there is no edge; on tenant A both ways agree for 3,735 of 3,735 processes.
- **Memory of a task is against its own limit** (`paasMemoryLimit`, MiB). `dt.process.memory.usage` divides by the
  machine behind it and read 71% for a task at 84% of the limit that stops it.
- **Old tasks stay in the timeframe, and host ids are reused.** 193 tasks in 13 hours, 75 of them running. A new
  task that gets the address of an old one gets its host id too: 12 ids had two families in that time, so
  read from the host, a task came out under another family's name. Tasks are read from the processes still
  running, where no id had two.
- **Running means seen in the last hour.** Smartscape is up to 30 minutes behind on live processes: of 1,408
  processes of tenant A with a metric in the last 10 minutes, the limit drops none. It does drop the
  night's batch jobs, which a full day otherwise lists as if they were up.
- **Node usage is summed per bucket, then averaged.** `sum(…, scalar: true)` counts every container that
  ever ran in full: over 24 h one node with replaced pods came out at 5.6 times its CPU.
- **Grouping.** Tenant A has no host groups at all, but AWS tags on 216 of 221 hosts. A tag is offered when
  it covers a tenth of the servers and has few enough values to group them; names, ARNs and IPs are not.
- **One layer at a time: servers, Kubernetes workloads, processes** (`&show=kubernetes`, `&show=processes`;
  `InfraServers.tsx`, `InfraWorkloads.tsx`, `InfraProcesses.tsx`). Together they would be thousands of blocks (tenant A: 212 servers, 474 pods, 3,741
  processes). The layers hand over a selection instead: a selected server narrows the others to its own,
  a workload or a process group lists its servers.
- **Processes are process groups outside Kubernetes.** Not "not containerized": tenant A runs 36 processes in
  Docker or Podman on plain hosts, a RabbitMQ among them. `isNull(process.metadata[KUBERNETES_NAMESPACE])`
  keeps those. With the operating system and agents hidden - by name, and by running under one name on 40%
  of the servers - tenant A's 358 running groups are 322.
- **`dt.process.cpu.usage` is a share of the whole server**, not of one core as the knowledge base has it: the
  processes of a 4-core host at 57% added up to 46%. Hosts in Discovery mode (101 of tenant A's 212) list
  their processes but report no CPU or memory for them, so 192 of the 322 groups have no usage.
- **Technologies include client libraries.** A Java service with a Redis client carries `REDIS`, so a group is
  filed by its runtime or server first (`processTechnology.ts`).
- **Use against the limit is per container.** Dividing a workload's sums put 36 of tenant A's 152 workloads,
  29 of tenant E's 124 and 49 of diw85600's 105 above 100% of their memory limit. A container without a limit
  reports none, and what remained was the init container's (a series without a container name). Per
  container no workload is above 100% on any of the three.
- **Pod counts need `rollup: avg`.** `sum(dt.kubernetes.pods)` also adds up the samples inside a bucket:
  with `interval: 5m` a workload of 2 pods read 10, and the last, unfinished bucket read 2. With it the
  counts equal the pods in Smartscape for all but two workloads that had more running than desired.
- **Desired and running do not arrive together.** Compared at the last value, 15 workloads of tenant A were
  short of pods and none a minute later, so a pod counts as missing after three 5-minute buckets.
- What runs on a server is read when it is clicked: workloads through `K8S_POD runs_on K8S_NODE`, services
  from both entity models, processes outside containers through `PROCESS runs_on HOST`.

## Discovery-mode hosts have disk bytes, not the disk percent

OneAgent in Discovery mode sends `dt.host.disk.used` and `dt.host.disk.avail` but not
`dt.host.disk.used.percent`, so 130 of one tenant's 191 hosts read "no Disk data" while the host page
showed their disks (2026-12-18). `fullestDiskLookup` (nodeAnalysis.ts) takes used / (used + avail) per disk
and the highest per host; on the 61 hosts that send both it matched the percent within 0.014 points.
The infra map, the traffic map's host details and the node analysis fall back to it (1.0.92). The
Infra Optimization template's disk queries still read the percent only.

## Infrastructure-only hosts

A host whose OneAgent runs in `INFRASTRUCTURE` mode (`dt.entity.host` `monitoringMode`) reports its
resources and process groups, but no services: its process group instances have no `runs[dt.entity.service]`,
so the traffic map has no service -> process -> host path to draw and the host stands alone. Not a
query bug. Every host of one tenant (2026-12-17) was in that mode, its GKE nodes included - those
still link through their pods - so the details panel explains it only for a host with no edge (1.0.90).

## Node analysis

"Analyze with Assist" in the details panels of the traffic map, the service flow and the infra map
(`nodeAnalysis.ts`, `NodeAnalyze.tsx`), for services, hosts, process groups, Kubernetes workloads and RUM
applications. Checked 2026-12-17 on tenants with classic RUM only, with Kubernetes and with new RUM.

- **The app needs `storage:logs:read` (1.0.88).** The error-log count runs with the app's scopes, not
  the user's; without that scope it fails and Assist reported "no permission for logs". Tests through
  dtctl cannot catch a missing app scope - the token has its own.

- **Why a node is red, first.** Most red nodes have no Davis problem: they cross the view's rule. The
  panel says which rule in figures - "failure rate 11.1% ≥ 5% (1 of 9 requests failed, a small sample)" -
  before anything runs. Under 10 failures or 100 requests the share is called a small sample.
- **The app gathers the evidence, Assist drills down.** Assist stops at its tool-call limit with no answer
  at all, so "look at every log, trace and metric" loses answers. On the click the app runs about ten
  queries in two stages (the second needs the first's scope, hosts and worst bucket), all outside the
  page's segments: the node's metrics against the previous window of the same length, the worst bucket,
  endpoints, callees, failed spans grouped, error-log lines, host and container resources, Davis events,
  and the last 7 days of problems (recurrence). About 2 s a query; 2,500-4,600 characters of prompt.
- **Figures only in the prompt.** Assist rejects a whole prompt it suspects of personal data, and spans
  here carry request headers and client IPs, exception messages carry user data. The prompt gets counts,
  ids, Kubernetes names, endpoint names and code locations; an IP becomes "an IP address", a query string
  is cut. Assist reads the raw records itself - what it queries is not blocked.
- **Failed spans: a deliberate raw-span scan.** One service, `request.is_failed` or `span.status_code ==
  "error"`, grouped by span kind, HTTP status, exception and `server.address`, at most two hours - the
  timeframe, or two hours around the worst bucket. Client spans show the downstream address that failed:
  one service's 500s at 05:12-05:13 came with client 500s to its downstream in the same minute.
  Spans are sampled (395 failed spans against 1,178 failures in the metric), so volumes come from metrics.
- **Exception type:** `` span.events[][`exception.type`] `` returned arrays of nulls that
  `arrayFirst(arrayRemoveNulls(...))` did not reduce; `` span.events[0][`exception.type`] `` reads the first
  event. One tenant's spans have no `exception.type` at all - the file and line stand in
  (`HttpUtils.java:200`), and a type when there is one (`java.lang.NullPointerException`).
- **A response-time percentile can sit still.** `percentile(dt.service.request.response_time, 50, scalar:
  true)` gave 18.675 ms for 30 minutes, 2 hours and the 2 hours before: the metric is a histogram and
  the value is a bucket boundary. The prompt calls the figures histogram estimates.
- **No logs is evidence.** A service whose namespace has no log lines at all is said so, and Assist is told
  not to search further - a search for logs that do not exist used up the calls before.
- **No record for the previous window** means no requests in it: "the previous window had no requests".
- **What cannot be gathered:** services on a Kubernetes host (the service metric has no host there), a
  workload's problems (no classic id), and a classic RUM application's figures (none in Grail).
- An open problem among the evidence links to Blast radius, which now opens on `?problem=P-…`.
- **A service without an agent has no spans of its own (1.0.122).** An external web service or a database
  seen from outside is a `WEB_REQUEST_SERVICE` or database service with no `runs_on` and no `calls`; its
  failures are its callers' client spans, which carry it in `supportability.external.dt.entity.service`.
  Filtering on `dt.entity.service` alone gave "0 failed spans" for tenant D's 1 failure of 15, and Assist
  answered that the cause was unknown. With the caller's client span it was a `SocketException: Connection
  reset` 9 ms into reading the response on a pooled TLS connection, a POST the client did not retry, which
  became a 500 two services up - and 6 failures in 7 days, all resets of the same host. The field is set on
  client spans of Java, Node.js, PHP and nginx agents on tenants A, B and D and on diw85600; span failures
  match the metric where sampling allows (D: 109 of 116, 3 of 3, 2 of 2). It is a supportability field:
  if it ever stops being filled, external services drop back to "0 failed spans".
- **A small count is not a reason to stop.** The prompt used to say a handful of failures is not a meaningful
  anomaly, and Assist ended there. Significance and cause are now separate: few failures are "not an
  incident on its own", and each failed case is still explained.
- **Failed cases, read whole.** Each failed-span group keeps one span (`takeAny(record(...))`, no extra scan);
  the examples of the largest groups, one per trace, at most 3, are read with their trace and logs:
  exception type, the message only when `safeMessage` passes it (letters and spaces, 80 characters - "Connection
  reset", not "Ticket 1234 not found"), the application's own frames of the stack trace (libraries, shaded
  drivers and CGLIB proxies dropped), the trace as a call tree and the log lines within a minute (by
  `trace_id`, a string in logs; `trace.id` in spans needs `toUid()`). Picking the latest case per group
  instead chose a 1-span group over a 455-span one.
- **A batch trace is long.** One of tenant A's held 176 non-internal spans; read in time order, the failure was
  not among the first 100. The query ranks failed spans, then server spans, then the rest; the prompt gets
  the path from the root to the failure, the other failed spans and the server spans, 8 lines at most.
- **The evidence goes as hidden context (1.0.123).** The whole prompt ran to 11,000 characters on a busy
  external service and filled the chat as the user's message. Assist's `ask-question` intent takes
  `contexts: [{ type, value }]` besides `prompt` and `execute` (also `agent` and `resources`; Assist 1.353.0 on
  tenants A, B, D and diw85600). The chat shows a one-line question; the evidence, steps, rules and answer
  shape go as `{ type: "supplementary" }`, the type documented as hidden for dashboard and notebook tiles.
  Not documented for the intent, but confirmed on a deployed tenant: the chat showed the one line, and the
  answer used figures that were only in the context (7-day failures, the previous window). The panel's
  "send it in the message" link still sends the whole prompt, in case a tenant does not read it.
  Since 1.0.124 Blast radius (Analyze problem and the SRE-agent follow-up, `withContext` in assistPrompt.ts)
  and the Security page's "Assist로 분석" do the same; the security question masks the finding's title. Knowledge Base skills (`ai-agent-resource` documents,
  `/skills/<name>/SKILL.md`) were the other option; Assist picks them by description, with no way for an
  app to name one, so the steps stay in the context where they always apply.
- **A week of spans is too much per click.** The 7-day count of one external service's failures by exception
  read 144 GB (2.1 billion spans) on tenant A. Recurrence comes from the metric by day instead; the
  exceptions are only those of the span window.
- Cost on a click: the span window of one busy external service read 0.6 GB, a case's trace 0.1-0.3 GB, its
  logs at most 0.5 GB (tenant D, two minutes); 1.7 s a query, up to 6 queries more.
- **One address, two services (1.0.126).** A caller's client spans name an agentless service in
  `supportability.external.dt.entity.service` only when no server span answered the call. On my-env one caller
  sent 6,186 calls to one address and port in half an hour: 57 were the agentless "tomcat frontend-*" (its metric
  said 58), 6,129 were answered by the monitored Tomcat service on the same port. Assist counted by
  `server.address` and port, found 1,573 failures against a metric of 58, and blamed the metric or sampling. It was
  neither: no sampling (`sampling.threshold` empty) - and sampling only ever leaves spans out, so spans can never
  outnumber the metric. Server spans do not carry the address they were called on (`server.address` is empty), so
  the third stage joins the callers' calls to their child server spans (`sharedAddressQuery`), three minutes
  around the last failure, and the evidence says who answered and how to count. The window barely changes the read
  (0.14 GB on my-env, 1 GB on tenant B for three or five minutes); database calls skip it - no server span answers
  them, and tenant A's database read 2.75 GB for nothing.


## Security signals (2026-12-18)

The Security page and the Security Briefing workflow read logs for security signals
(`security-queries/*.dql`, judged in `ui/app/securitySignals.ts`). What tenant D taught:

- **Exact field values prune the scan; wildcards do not.** A day of logs was 358 GB to read. Filtering
  on `in(winlog.eventid, {...})` read 7 GB, `log.source == "<file>"` 15 GB for one large file - but
  `matchesValue(log.source, "*access*log*")` read 113 GB, the same as `summarize by: {log.source}`.
  So the auth queries list exact sources and event ids; the access-log query cannot (file names differ
  per server) and controls its cost with `samplingRatio` instead (36 GB a day at 1/10).
- **A log record can hold many lines.** Access logs arrived as records of 130-200 lines, and one
  nginx format wraps each request onto an indented second line. The query joins wrapped lines
  (`replacePattern(content, "LF SPACE+", " ")`), splits on `\n` and `expand`s, so counts are requests.
- **`LD` stops at a line break; use `DATA` across lines.** Windows event text is multi-line; every
  `LD '...'` pattern on it returned null without an error.
- **DPL does not backtrack.** `LD ' ' IPV4` seeks the *first* space and fails if no IP follows it;
  `LD? IPADDR` cut the first digit off an IP. Anchor on a literal that only occurs where the value is
  (`' - ' IPV4` for IIS c-ip, `LD:pre ',+'` then the last token for the forwarded IP).
- **Windows event text is localized** (Korean on tenant D); `winlog.eventid` is not. Parse patterns
  carry both labels (`('Source Network Address:' | '원본 네트워크 주소:')`).
- **Query strings are masked** (`<masked-value-log>`), so injection payloads in parameters may not
  show; paths and User-Agents do.
- **Noise that is not an attack:** git clients get a 401 before sending credentials (thousands an hour
  from internal IPs), ELB health checks, mobile apps refreshing expired tokens from carrier NAT
  addresses, Windows installing per-user services (`CDPUserSvc_<hex>`) at every logon, SSM resetting
  `ssm-user`'s password. The judgement lowers internal IPs, judges denials per hour, and compares
  Windows events with the window before ("usual") rather than dropping them.
- **`security.events`** was empty on tenant D (Application Security off); the query still runs and the
  page points to the security apps instead.

### A finding's evidence and the Investigations hand-over (2026-12-18)

- **Investigations takes queries by intent.** Its manifest (v1.350) offers `view-query` (`dt.query`,
  `dt.timeframe`) and `view-multi-query` (`dt.queries`: id, name, query, timeframe each; `dt.origin`:
  source_app_id, observable_id, observable_url - all three required). A query name ("node name") over
  35 characters is refused with a toast and then no query is added at all. The page sends the latter with
  `getIntentLink(payload, "dynatrace.security.investigator", "view-multi-query")`; the origin URL is
  `/security?finding=<key>`, which opens that finding. Read the intents with
  `dtctl get app dynatrace.security.investigator -o json` (`manifest.intents`).
- **Every evidence query filters on what found the finding**: the log file, the hosts, the IP or the
  account. Matching a bare account name matched the host name (`test` in `web-test-01`) on every line, so
  accounts are matched where sshd, sudo and the account tools write them (`for x `, `user=x`, ...).
- **Cost.** The lines on the page read the hour before the finding was last seen (about 1 GB of access
  logs on tenant D); the investigation reads at most a day of access logs. Only "every log naming the
  IP" reads all sources - 196 MB a day on the dev tenant, but far more on tenant D, so it is named so.
- **sshd writes an unknown user twice**: `Invalid user x from ip`, then `Connection closed by invalid
  user x ip` (or `Disconnected from invalid user`). `matchesPhrase(content, "Invalid user")` matched
  both, so every such attempt counted twice; the Linux query now drops the closing lines.
- **Strato's DataTable drops its active row whenever `data` is a new array** (it calls
  `onActiveRowChange(null)` with no event). The Security page rebuilt its rows on every render (a
  triage object and a filtered group list made anew each time), so a click opened the details for one
  render and closed them on the next - the panel never showed. Keep the table's `data` memoized on
  stable inputs, and ignore a `null` without an event (a refresh rebuilds the rows as well).
  Reproduced and checked in jsdom with the page and saved query results.

### Triage history in Grail (2026-12-18)

- **Two stores, on purpose.** The current state stays in app state (instant, no expiry, no Grail write
  permission needed); each change is also a business event, `event.type == "ops-navigator.security.triage"`
  (`businessEventsClient.ingest`, cloudevent; scope `storage:events:write`, read with
  `storage:bizevents:read`). Grail alone would lose a "normal (false positive)" mark when the
  bucket expires it (default_bizevents keeps 35 days), make the page wait for ingest, and need every
  user to hold `storage:events:write`.
- **Cloudevent `data` fields land top-level** (`finding.key`, `triage.status`, ...); `source` becomes
  `event.provider`, `id` becomes `event.id`. An array field arrives as JSON text, so hosts are joined.
  An event showed up in `fetch bizevents` about 40 seconds after ingest on the dev tenant.
- To keep the history longer than 35 days, an admin routes this event type to a bucket with longer
  retention (OpenPipeline); the page and the query do not change.

### Vulnerabilities hand-over (2026-12-18)

- A vulnerable-library finding does not go to Investigations. Its panel lists one row per
  `vulnerability.id` (DTV-...), filtered to the finding's host group (`isNull(dt.host_group.id)` for "-"),
  risk first. Each row opens the Vulnerabilities app's `view_vulnerability_via_vulnerability_id` intent.
- **The intent's `vulnerability.id` is the app's own id, not the finding's.** In `VULNERABILITY_FINDING`
  events `vulnerability.id` is the DTV id (DTV-2019-JAVA-0000050); the app keys on the numeric
  `vulnerability.id` of `VULNERABILITY_STATE_REPORT_EVENT` (7980536050210571488), whose
  `vulnerability.external_id` is the DTV id and `vulnerability.display_id` the S-number the app shows
  (S-651). A DTV id in the intent opened the app without the vulnerability (1.0.99). The panel looks the
  app id up from the state reports of the window's last hour (they arrive every few minutes; 1:1 on my-env).
- The app's plain URL opens its Prioritization list unfiltered - do not offer it as "this finding".
- `sort vulnerability.risk.level` is alphabetical (CRITICAL, HIGH, LOW, MEDIUM); sort on a rank instead.
- The app's other intents: `view_vulnerability_finding_via_id` (needs event.id, event.type
  VULNERABILITY_FINDING, timestamp) and `view-findings-for-entity` (entityScope) - not used.
- **A library's count is vulnerabilities, not work.** The panel's "조치 단위" groups the finding events by
  `component.version` and `dt.entity.process_group` (both on `VULNERABILITY_FINDING`, with
  `vulnerability.remediation.status`): one upgrade per version clears all its vulnerabilities, once in
  each process group. On my-env jackson-databind's 55 were one version (2.9.9.3) in three Tomcat groups.
  The group name is `object.name` without its " (instance)" suffix.
- **One vulnerability, several libraries.** A DTV id can be reported for several components in the same
  process (three jstl artifacts; tomcat-catalina and tomcat-embed-core). `appsec.dql` grouped by the id
  and took `takeMax(component.name)`, so the other libraries lost that vulnerability - and a library with
  only shared ones vanished: 24 findings where my-env had 27 (2026-12-18). The component is now a key.
- How the numbers relate (my-env, 2026-12-18): the Vulnerabilities app's 158 = 154 Java (one per DTV id
  and library - the finding events' 153 such pairs) + 4 Kubernetes node vulnerabilities, which have no
  `VULNERABILITY_FINDING` events and so are not on the Security page. Security Advisor's "Upgrade
  jackson-databind: 59" counts its vulnerabilities over every version (2.9.9.3: 55, 2.21.4: 10, 6 shared);
  the page splits by host group, so 55 and 10. The Application Security tile counts findings
  (library x host group), not vulnerabilities.
- **Kubernetes node vulnerabilities (1.0.103)** have no `VULNERABILITY_FINDING` events - only
  `VULNERABILITY_STATE_REPORT_EVENT` per node (`vulnerability.technology == "KUBERNETES"`,
  `affected_entity.type == "KUBERNETES_NODE"`), every few minutes. `appsec.dql` appends them from the
  window's last hour (current state, 15 MB on my-env): one finding per Kubernetes version ("Kubernetes
  v1.36.3" of "Kubernetes v1.36.3 worker") and host group, counted by S-number (`display_id`) - S-493
  and S-494 share DTV-2025-GO-0000051. The reports carry no host group: a node takes the one of the
  host with its short name (`dt.entity.host`, `entity.name` before the first dot); unmonitored nodes
  are "-". Some reports have no `affected_entity.name` (a cluster-level copy) and are skipped.
  The panel lists them with the app id straight from the reports and groups the fix by cluster.

### Default pages and "Assist로 분석" (1.0.104, 2026-12-18)

- **A 2xx is not a file that went out.** Tenant D's gateway answered every unknown path with 200 and
  1230 bytes - /.env, /config/env.js, /swagger/v1/swagger.json, /.aws/credentials alike. `web_access.dql`
  now keeps the body size after the status (nginx, Apache; parsed apart from the status, because Apache
  writes "-" for an empty body and one pattern would lose the status as well) and the number of distinct
  2xx paths. A record with two or more 2xx paths and one size marks that size as the log file's default
  page; a probe or injection whose 2xx answers are all default-page sizes goes one level down with the
  note "default_page" instead of "answered". On tenant D's hour: injection high -> medium, probes medium -> low.
- **Assist and security evidence.** The panel's "Assist로 분석" runs its evidence queries (summaries
  first, six raw lines last, never the every-log query), masks every IPv4/IPv6 address to a stable label
  (source-A for the finding's own, ip-N for others, with public/private in a legend), drops URL query
  strings and e-mail addresses, and sends at most about 6,000 characters. Times like
  "18/Dec/2026:08:42:28" look like IPv6 to a naive pattern; only matches with "::", a hex letter or all
  eight groups, and two colons at least, are addresses. `test:security` checks every synthetic finding's
  prompt for a leaked address or query value.
- **A spread brute force (1.0.105).** The SSH evidence searched the text for the finding's IPs only when it
  had five or fewer, so a finding from ten addresses (my-env's kjw-test) got neither "로그온 성공 여부" nor
  "시도한 계정" - in Investigations or in the Assist prompt, which then judged success without evidence.
  Past five it now reads the finding's hosts' auth logs, parses the source after " from ", and marks a
  logon that succeeded from one of the failing addresses (`fromFailingSource`, a field comparison).
- **"Connection reset by invalid user x"** is the third follow-up line of an "Invalid user x from" attempt
  (all 213 of them on my-env shared their sshd pid with one); it is left out with "Connection closed" and
  "Disconnected from": kjw-test's day went from 858 SSH failures to 645.
- **The Assist prompt for vulnerabilities (1.0.106).** Three things went wrong on my-env's jackson-databind:
  the version 2.9.9.3 has an IPv4 shape and was masked to "ip-1" (Assist called it a masking error) -
  fields named version or component are no longer masked; the 55-vulnerability list did not fit and was
  dropped whole - a section now keeps the lines that fit, and values every row shares (hosts, last seen)
  are said once; and the attack questions made Assist answer "not an attack" - vulnerable libraries and
  Kubernetes versions get questions on priority, exposure, the upgrade per remediation unit and how to
  confirm the fix.
- **Questions per signal (1.0.107).** One question set for twenty kinds gave general answers. The prompt now
  asks, in order: the kind's own questions (`KIND_QUESTIONS` - every kind in `SEC_KINDS` must have them,
  `test:security` checks), the ones the panel's facts call for (`factQuestions`: only redirects or refusals,
  default page, a 2xx of another size, an internal source, several sources or hosts, usual or rising), and
  a fixed closing (what to do, who, what to check next). It opens with "verdict and how sure".
- **Redirects are not served (1.0.107).** Tenant D's partners site answered a probe of 98 paths from one IP
  with 302 and 0 bytes each. A probe or injection with no 2xx at all (3xx, 4xx, 5xx) goes one level down;
  with a 3xx the note is "redirected", and the action no longer talks about 2xx answers (nor for a default
  page). The access log does not record where a 302 pointed - the Assist question asks, the evidence cannot say.

### What the app does not know (1.0.108, 2026-12-18)

- **Nothing is dropped silently.** A draft whose kind the core does not know used to be filtered out
  (`.filter((item) => SEC_KINDS[item.kind])`); it is now an "other security signal" (`other_signal`) with
  its original kind in the subject, so a new pattern shows up instead of reading as "nothing".
- **Not every titled security event is an attack.** `appsec.dql` called anything with a `finding.title`
  a Runtime Application Protection attack and linked Threats & Exploits. The vendor is in
  `event.provider` or `product.vendor` depending on the source (Security Posture Management uses
  `product.*`); Dynatrace's own (or unnamed) stay `appsec_attack`, any other vendor's become
  `external_finding`, shown under its product name. The evidence query for both now reads the finding's
  own title instead of every event of the window.
- **Security Posture Management** (`COMPLIANCE_FINDING`, 8.4 million a week on my-env) is not a signal
  here: the query appends one summary row - failed rules in the window's last two hours (checks run
  hourly; 121 rules in one cluster, 230 MB) - and the page says so with a link to that app.
- Tenant D has no `security.events` at all (no Application Security): none of this changes its page.
- Every kind needs its Assist questions (`test:security`); a slip gets generic questions, not another
  kind's. `security-tests/synthetic/unknown-kinds.json` holds the three cases.

### Patterns not seen before, attack strings in SSH (1.0.109, 2026-12-20)

- **Measured before built** (1 day against the 3 days before): Linux auth programs as templates gave
  my-env 39 templates, 1 new; tenant D 14, none new. Windows event ids gave tenant D 2 new, 6 at five
  times their rate - all but two hosts' worth on Windows Update day. Tenant D's Linux auth lines are
  audit (`USER_*`) and systemd-logind only: no sshd at all.
- **A random token is a new template every day.** my-env's one "new" template was a Nessus scan sending
  `${jndi:ldap://log4shell-ssh-<random>...nessus.org` to sshd - every day at 02:40 from another AWS
  address. Tokens with digits are taken out (`replacePattern(t, "ALPHA* DIGIT ALNUM*", "<x>")`; DPL does
  not backtrack, so `ALNUM* DIGIT ALNUM*` matches nothing, and an option list takes no quantifier).
- **`auth_injection`** (linux_auth.dql): Log4Shell and Shellshock strings in auth lines, whatever the
  logon did - high, medium when a scanner signs it (nessus, qualys, tenable, rapid7, openvas). Such a
  line has no " from ": the first address in it is the source.
- **`new_patterns.dql`** reads the window plus `{BASE_FROM}` - 3 days before it, or the window's length
  when longer; the briefing's week before. /var/log/messages is read whole: 73 GB for a day on tenant D
  (1.9 GB on my-env). So the page runs it on a click (windows up to 7 days), the briefing once a week -
  never on load. Lines another query judges are left out (`knownLines`).
- **Patch day.** On tenant D 30 hosts added and deleted firewall rules (4946/4948) in the minute they
  installed updates (19/43/44). The query keeps each host's count ("host=count", two summarizes), so a
  Windows pattern splits into the hosts that installed updates (low, "(업데이트와 함께)") and the rest
  (medium). The two hosts left were Microsoft Edge adding its mDNS rules, 4-6 times a week - the
  "호스트별 건수" evidence shows it at once.
- Linux patterns are low: "Power key pressed" is new as well. `security-tests/synthetic/new-patterns.json`
  holds the cases.

### What the Security page reads, and who decides (1.0.110, 2026-12-20)

- **Wildcards on log.source read nearly everything.** The same hour of tenant D's access logs was
  28.5 GB through `matchesValue(log.source, "*access*log*")` and 3.5 GB through `in(log.source, ...)`
  with the 67 file names - with 60 more requests, not fewer. `web_sources.dql` finds the names with
  the wildcards sampled (7 days at 1 in 1000: 2.5 GB, 77 files; a day at 1 in 100: 1.6 GB, 64 files);
  the page keeps them in app state (`security-web-sources`, looked for again weekly, a file kept 30
  days), the briefing's time_window task finds them for its week. `in(x, "a", "b")` equals
  `in(x, {"a", "b"})`, so `{WEB_SOURCES}` fills the braces itself and the workflow can put an
  expression there.
- **`scanLimitGBytes` stops, it does not fail.** At the limit Grail returns what it read with a
  warning; `metadata.grail.scannedBytes` equals the limit exactly (1,000,000,000 at 1 GB on my-env).
  So "capped" is scannedBytes >= limit. The DQL task of a workflow keeps the metadata in its result.
- **The administrator decides:** app settings `security` (scan limit per query, default 50 GB;
  /var/log/messages in the patterns, default off) through `settings/general.widget.tsx`; the
  briefing card asks for its own (default 200 GB, input `scanLimitGB`, `patternMessages`). The page
  shows what each query read and a notice for one that hit the limit; the report a "읽은 양" row.
- **Default window 6 hours, every line.** Tenant D: access logs 16.3 GB, Windows 10.9 (with the 24
  hours before), Linux 3.8 - about 31 GB against about 60 GB for 24 hours at 1 in 10. Windows events
  are compared per hour with the 24 hours before (or the window's length when longer): against the
  6 hours just before, the morning's rise would read as new every day.
- **The patterns search cost the span read, not the filter (1.0.114).** Tenant D, 6 hours: the
  auth sources by `log.source` 4.23 GB for 29,292 lines (about 30 MB of text); by
  `isNotNull(winlog.eventid)`, `winlog.provider` or `dt.process.name` the same; two common event
  ids 3.52 GB; three rare ones (108 lines) 2.86 GB; the Linux files (24 lines) 2.83 GB. Grail reads
  the hour's log blocks whatever the field, so no filter makes 6 hours plus 3 days (39.6 GB) cheap.
  The page now runs new_patterns.dql over the window only and takes the span before it from hours it
  stored: `pattern_hours.dql` (new_patterns.dql's lines up to its marker, counted per pattern and
  hour) over the hours not stored yet, kept in app state `security-pattern-hours` (complete hours,
  10 days, at most 5000 patterns, per settings; `securityPatternBaseline.ts`, checked in
  test:security). my-env: 7 of 7 records the same as the query over both, first search and an hour
  later; the later one read 0.17 GB against 1.52. Tenant D: about 4 GB a search after the first.
  The weekly briefing still reads its week and the week before - it cannot read the page's app state.
- **A Windows System event id is only unique per `winlog.provider` (1.0.115).** On my-env 16 came from
  HAL and Kernel-General, 20 from Kernel-Boot and Kernel-General, while the page called 20 "Windows Update failed to
  install". Patterns are now keyed by id and provider for the System log, and an id is named only
  for its own program. The Security log has one provider and stays keyed by id.
- **A Windows host with no line in the comparison span is one finding** (`new_host`): a lab server
  switched on made 59 of 60 patterns. `newHosts` in new_patterns.dql carries those hosts, the stored
  hours keep each host's first and last hour. Audit policy, account and firewall changes keep their
  row. "With update" now needs every line within about an hour after an update event on that host
  (10-minute steps in `hosts`: `host=count=step,step`), not merely the same window.
- **A bucket is what Grail can skip.** `fetch logs, bucket: {"x"}` and `filter dt.system.bucket == "x"`
  both prune: a bucket that does not exist reads 0 bytes (and returns nothing, without an error).
  Tenant D keeps the auth logs in `default_logs` with everything else. Setting `authBuckets` (and the
  briefing's input of that name) puts `{AUTH_BUCKETS}` = `, bucket: {...}` into windows_auth,
  linux_auth, new_patterns and pattern_hours; the settings widget's check lists which buckets held the
  auth sources in the last 24 hours, so a bucket left out shows. Only once the customer routes these
  logs to a bucket of their own in OpenPipeline does it cut the read.
- **Logs app Patterns** (`dt.statistics.clustering.LogPatternExtractor`, callable from apps) clusters
  at most 50,000 records - the newest 15 minutes of tenant D's Linux logs for a 6-hour query - and
  compares no timeframes, so it cannot find a pattern not seen before. Same input, same patterns;
  a line seen once stays literal (the Nessus token).

### Audit-format logons, containers and a denied address's totals (1.0.116, 2026-12-21)

Checked against tenant D's raw logs for one six-hour window. The page's own numbers were right; what it
did not look for was not:

- Linux hosts that send auth to journald have **no sshd text line in `/var/log/messages`**, only audit lines:
  `audit[912]: USER_LOGIN pid=... msg='op=login acct="(unknown)" exe=".../sshd-session" addr=10.0.0.9 terminal=ssh res=failed'`.
  `linux_auth.dql` reads both forms. One failed logon writes several audit lines (USER_AUTH or USER_ACCT, then
  USER_LOGIN), on some hosts next to the text line, so the count is the **largest** of the three, not their sum.
- An audit account line's `hostname=` is the account tool's own host name. When it is neither the syslog
  line's host nor `host.name`, the change happened **inside a container** (a CI runner, an image build): its own
  finding, low. `'name='` in a parse alternation also matches `hostname=` - that showed container ids as accounts.
- groupadd and groupdel write every change twice (`op=add-shadow-group`): the shadow line is left out. A group
  is named only by `id=`, shown as "gid 1021".
- PAM accounting failures of `ssm-user` under sudo (USER_ACCT, not USER_AUTH) are Systems Manager's noise, not counted.
- 5038 (file hash invalid) has its own kind. EDR hook libraries can cause it - the action says to confirm.
- `web_access.dql` keeps every request as kind "other" until a second summarize by address, so a denied
  finding carries all requests and the 2xx ones. Same bytes read. The severity does not change with it: a macro
  is answered as well as a user is.

### The row limit cut the attacks first (1.0.117, 2026-12-21)

`web_access.dql` ends in `limit 1000`. Sorted by count, tenant D's week (1,541 denied addresses, 190 attack
rows, nearly all of 1-10 requests) lost most of the attacks and kept the denials. Denials now sort last. The
briefing says which query filled its row limit, as the page did already; before, it said nothing.

### Comments on the handed-over queries (1.0.118, 2026-12-21)

Every investigation query starts with 3-4 `//` lines: its place and name, the finding, what to look for, and a
warning where it reads every log. The subject can be a user name an attacker typed, so each comment is forced
onto one line - a line break in it would run as DQL. The queries travel in the intent link, and Hangul takes nine
characters per letter there: keep the comments short (tenant D's longest link is about 9,600 characters).

### A refused sudo's command and the account's week (1.0.125, 2026-12-22)

- **The command is in another record.** On tenant D a refused sudo wrote `USER_AUTH ... acct="x" exe="/usr/bin/sudo" res=failed`
  and, two seconds later, `USER_CMD ... cmd=7373202D6C746E70 exe="/usr/bin/sudo" res=failed` - the command, hex-encoded
  (`ss -ltnp`), with a uid and no `acct=`. The account filter dropped it, and Assist said the command was unknown. A
  sudo_fail finding's lines now take the host's refused `USER_CMD` records as well (`sudo_command`); the signal's count
  is unchanged (`linux_auth.dql` still counts `USER_AUTH` only).
- **"other" was every su and ssh session.** The account's 7-day activity knew logons, sudo and account changes; on
  tenant D all 15 rows the prompt keeps were su and session records ("other"), and the one refused sudo sorted below
  them by line count. `LINUX_OUTCOME` now has sudo failed, su, su failed and ssh session, and the summaries put the
  refusals first (`FAILED_FIRST`) - the same account then showed 18 su refusals on another host.
- **Rows cut before res=.** Audit records put the command and `res=` last. The prompt (`compactLine` in
  securityAnalysis.ts) drops the syslog head (time and host are fields), pid, subj, PAM grantors and `=?` fields,
  decodes a printable hex `cmd=`, and shortens nanosecond times; rows may be 360 characters, the prompt 8,000 (it is
  supplementary context now, not the chat message). The Linux summaries' sample is 600 characters, not 300.

### Software lifecycle (S/W 수명주기, 1.0.130, 2026-12-22)

The Security page's lifecycle tile replaces a tenant's EOS dashboard: `lifecycle.dql` lists the runtime processes and
host OS running now, `securityLifecycle.ts` judges them against one table taken from endoflife.date.

- **The version is not where the process list keeps it.** `smartscapeNodes PROCESS`'s `process.software_technologies.os`
  had Amazon Corretto Java without a version on 34 hosts of tenant D. The Java code module's own list
  (`process.software_technologies.java`, also `.dotnet`, `.nodejs`) had it on 29 of them, with the vendor's product name
  ("Amazon Corretto" where the process list says "Amazon.com Inc."); the classic `dt.entity.process_group_instance`
  `softwareTechnologies` (`"type:JAVA,edition:…,version:21.0.12"`, a null version beside it) had all 34. Embedded Tomcat
  (Spring Boot) is only in the Java list. The query brings every list; the core takes the first version found.
- **Some runtimes have no version anywhere.** Python and .NET Core in containers (27 and 10 hosts on tenant D) - shown as
  "version unknown", not dropped. `process.metadata`'s `EXE_PATH` is masked (`java-*-amazon-corretto`, `python*`) and says
  nothing either. Python run from `/usr/bin/python*` outside a container is the OS's own (amazon-efs-mount-watchdog,
  dnf) and follows the OS.
- **The vendor decides Java's date.** The dashboard judged every Java by Temurin: Oracle Java 8 on 19 hosts read as
  supported until 2030, where Oracle's Premier Support ended in 2022 (Extended, paid, runs to 2030). The edition names
  the vendor; an unknown one is judged by Temurin and says so.
- **A table copied per tile drifts.** The dashboard's dates sat in fifteen queries: Node.js 26 was missing (18 hosts
  "unclassified"), Temurin 17 and 11 ended in 2027 there (2029 and 2032 by Adoptium), and nginx 1.30/1.31 had an end date
  nobody announced (128 rows "within six months"). Its detail tile's lookup of a daily-collected log had no `from:` and
  read the dashboard's 2 hours.
- **Four-part versions read as addresses.** `21.0.13.1` and `10.1.31.0` match an IPv4 pattern: the Assist masker would
  have turned them into `ip-1`, and Assist refuses prompts with addresses. The core shows them as `21.0.13+1` and
  `10.1.31`; the masker keeps `version:a.b.c.d` as `a.b.c+d`.
- **"Running now" is 30 minutes (1.0.140, 2026-12-27), not the page's timeframe.** It was two hours, which kept a
  replaced version listed that long. Measured on two tenants: `lifetime[end]` of running processes was under 15 minutes
  old (59 and 915); 30 minutes dropped 9 and 2, none with a CPU sample in the last 10 minutes. No host with a
  runtime was lost. The host OS rows and the evidence queries use the same 30 minutes, the evidence with `to: now()`
  as well: with the page's timeframe it listed replaced processes the table no longer had.
- **Not in the briefing yet.** `LIFECYCLE_QUERY` is generated beside `SECURITY_QUERIES`, not in it, and "lifecycle" is
  only a type in securitySignals.ts: the weekly template, which carries both whole, stays as it was (v8).

### Lifecycle table refresh (1.0.133, 2026-12-22)

- The S/W 수명주기 dates come from endoflife.date through the app function `lifecycle-table`
  (`api/lifecycle-table.function.ts`): a browser page may not call an outside address. The page
  keeps the answer in app state (`security-lifecycle-table`, shared by every user) and asks again
  when it is a week old; "기준표 다시 받기" under 자세히 asks now.
- The function's fetch obeys the tenant's outbound list
  (`builtin:dt-javascript-runtime.allowed-outbound-connections`). It is enforced on the dev tenant
  (endoflife.date added 2026-12-22). Where it is missing every product fails, the page judges by the bundled table
  (`LIFECYCLE_AS_OF`) and shows a chip saying so. Add `endoflife.date` to the list to use it.
- The converter (`tableFromEndoflife`) is the page's own code: on 2026-12-22 the saved answers of
  all 22 products converted to exactly the bundled table, and a live fetch converted all 22.
  An answer that is not that API's shape is refused per product; that product keeps the bundled rows.

### Owners: a fallback, and renamed hosts (1.0.135, 2026-12-22, briefing v9)

- **A host renamed in Dynatrace has two names.** Smartscape (`host.name`, the process's host, the
  logs' host) keeps the hostname; the classic entity's `entity.name` is the display name. On tenant D
  26 of 185 hosts differed, and 24 of 179 hosts running a runtime were missing from the host list by
  name: no owner from the index, and the lifecycle evidence query (which filters by display name)
  found nothing for them. `lifecycle.dql` now maps the process's hostname to the display name
  (lookup on `smartscapeNodes "HOST"`), and `hosts.dql` returns `hostname` so the owner index finds a
  host under either name.
- **Owner fallback.** Hosts without a host group show as "-". On tenant D all 21 of them carry the
  `[AWS]Service` tag, mostly with the groups' own names. `ownerOf(finding, groupBy, index, fallback)`
  takes, per host, the chosen basis and else the fallback (a tag key, or `@hostgroup` when grouping
  by a tag). The page keeps it in the user's prefs ("없으면:" next to 담당 기준, shown while a "-"
  exists); the briefing has the input `groupByFallback`. Tenant D: the last "-" lifecycle row
  went to its group.

### Signs that an attack got through (1.1.14, 2026-12-29)

Three kinds say an attack worked, not only that it was tried; `success` marks them ("성공 흔적"). They come from
the lines the two queries read anyway: on the same windows the rows of the kinds before and the GB read were
equal (tenant D: an hour of access logs 2.9 GB, six hours of auth logs 3.5 GB; my-env: a day of auth logs 0.55 GB).

- **`db_error`** - classic ASP on IIS writes the database's error into the access line. `80040e14` alone is no
  sign: tenant D's member API logs it for a wrong argument count (PLS-00306), a bug. Only the codes of a broken
  statement count, and they are high only with attack strings from the same address or ten from one outside address.
- **`webshell`** - a script answered 2xx from an upload or image folder. The site's own pages live there too
  (`/admin/board/data/download.asp` on tenant D), so names of upload, download, view and thumbnail pages are left
  out, and so is `/data/`. A site that answers every path with one page is recognised by size, as for probes.
- **`ssh_login`** - an SSH logon from a public address: medium, high after five failures from the same address.
  `linux_auth.dql` groups by address first, so failures on one host count for a logon on another. "git" is low.
- **IIS lines without a query string had no status.** `LD ' - ' IPV4` stops at the first `" - "`, which is the "-"
  of the empty query string, and DPL does not go back. Such requests' 401/403 and 2xx went uncounted. The line is
  now parsed by its field order first.
- None of the three occurred on tenant D in the windows read (access logs 6 hours, auth logs 72 hours); made-up lines
  in the real formats, put through the queries with `data record(...)`, gave the expected kinds.
- Above 6 hours access logs are sampled: a web shell called once can be missed.

### The source address behind proxies (1.1.15, 2026-12-29, briefing v11)

An hour of tenant D's access logs: 2.4 million lines, 92% with two addresses in X-Forwarded-For (user, CDN), 8% with
one, 0.07% with three or more. `web_access.dql` took the wrong address on about 92,000 of them (3.8%):

- **The list at the end of the line.** Some nginx formats start with the load balancer's own address and end with
  `"user, cdn"`. That field counts only when the first address is private and at least three quoted fields exist
  (request, referer and User-Agent come before it) - otherwise a User-Agent that is an address would set the source.
- **IIS and `",+"`.** The list was found by the first `",+"` of the line, which is the one in `(KHTML,+like+Gecko)`
  of nearly every browser, so those requests got the load balancer's address. The last field is read instead.
- **Private first.** An in-house proxy before the first public address ("10.x, 10.x, public, cdn") made an outside
  client internal, which lowers a denial's severity. The first address that is not private is taken now.
- **Three or more addresses.** Proxies append on the right, so the left values are the caller's word. 1,784 of the
  1,790 long lists came through fixed proxies: the list is shown with a note and never changes the severity. A caller
  that sends a different made-up address each time is still counted as many sources.
- Values with a port ("a.b.c.d:4449") are not addresses to `IPADDR`; the line's other address is used.
- The same hour before and after: the same GB (2.82) and time (9 s), no line lost its address. Findings of the
  corrected logs have other subjects, so their triage starts again.
- The evidence query of a /24 finding took the line's first address too; it now takes the one in the range.

### One address over time ("IP 행적 보기", 1.1.16, 2026-12-29)

`securityTrace.ts` runs one query on a click: six hours up to an hour after the finding was last seen.

- **`matchesPhrase` on the address, not `contains`.** An hour of tenant D, the same 162 records found:

  | Filter | Logs | GB |
  | --- | --- | --- |
  | `contains(content, ip)` | access log files by name | 2.24 |
  | `matchesPhrase(content, ip)` | access log files by name | 1.45 |
  | `matchesPhrase(content, ip)` | Linux auth logs, or Windows logon events | 1.45 each |
  | `matchesPhrase(content, ip)` | every log | 1.45 |

  The read does not depend on the source list, so the three logs go into one query: three would cost three
  times as much. Six hours read 3.0 GB in 2.5 seconds; the findings' own access log query reads 2.8 GB an hour.
- **The line's own time.** An access log record holds many lines and one timestamp, so steps would be out of
  order: `HTTPDATE` (nginx) or the leading date (IIS, UTC) is used when it is within an hour of the record's.
- **Checked against independent counts:** IIS 198 of 198 lines, six nginx files 1,214 of 1,214, SSH 380 of 380
  (152 failures), Windows 4625 3,589 of 3,589. Neither tenant had a 4624 or 4648 event with an address in the
  day read, so only their account names were checked, in English and Korean.
- Lines that name the address only further right in X-Forwarded-For are left out (16 on tenant D, with a
  made-up first address). A request logged by a proxy and by the server behind it counts twice.

### Address filters in the evidence queries (1.1.17, 2026-12-29)

The evidence and investigation queries now find an address with `matchesPhrase` too. Old and new gave the same
rows for all ten queries compared (tenant D and my-env). "이 IP가 나온 모든 로그" over a day of tenant D: 42.05 to
8.30 GB. The queries that name their log file or host read the same as before: there the exact field prunes already.

- A /24 is searched by its prefix ("a.b.c."): `contains` and `matchesPhrase` found the same records and read the
  same (3.99 GB an hour), so `contains` stays.
- Accounts are still searched with the words around them ("for admin "), not as phrases.

### One address, many accounts (1.1.18, 2026-12-29, briefing v12)

`windows_auth.dql` grouped failed logons by account, so one address trying 78 names made 78 rows, all high.

- An address that tried five accounts or more **in the window** is one `win_spray` finding with its count of accounts;
  the 24 hours before do not decide it. The rest stay by account. On my-env 104 findings became 9; the failures add
  up to the same 6,979, for the same 0.69 GB. Other events' rows did not change (tenant D).
- `collectArray` of the records per address and `expand` give each row its address's number of accounts without a
  second read of the logs.
- Windows does not tell "Administrator" from "administrator": both the query and the finding's key use the lower case,
  and the row shows the spelling seen most. The evidence query searches with `caseSensitive: false`.
- From an internal address it is medium with a note: a remote desktop or VDI server collects its users' typing errors.
- Triage of the folded rows, and of accounts written with capitals, starts again: their keys changed.

### Every address of a finding in one read (1.1.19, 2026-12-29)

"IP 행적 보기" reads all addresses of the finding (up to 50) at once and shows a row per address.

- On my-env 1 address or 50 read the same 0.14 GB. On tenant D the worst case, the busiest clients of a gateway over
  six hours: 50 addresses 36.0 GB with the address filter alone, 9.75 GB with the log files named first.
- **A query holds 1,000 expressions** (`TOO_MANY_EXPRESSIONS_IN_QUERY`): 40 addresses named in three places were too
  many. They are named once in `matchesPhrase` and once in an array that `iAny` and `iCollectArray` compare with.
- Each address is judged alone: failures of one do not mark another's logon as guessed.
- Per-address counts equal those of the raw logs: 40 of 40 SSH addresses, 50 of 50 Windows ones.
- `windows_auth.dql` and `linux_auth.dql` kept only 10 addresses per row; now 50, for the same read.
