import type { InfraQueryName } from "./infraOptimizationQueries";

/**
 * The Infrastructure Optimization report's text, written from the query results by the notebook and
 * email scripts (v20). Until v19 an AI wrote each domain's report around the data tables, and each run
 * brought a new kind of mistake: throttling blamed on the requests, a finding the data lacked ("0개"),
 * a workload placed in the wrong cluster, a value copied from the row below (frontend 1,862 for 1,680).
 * Each finding's meaning and change are fixed here, checked once against Kubernetes' rules, and the
 * sentences take their numbers from the records; the AI only picks the key actions out of a ranked
 * list (rankActions) that carries the numbers already.
 */

type Text = { Korean: string; English: string };
const text = (korean: string, english: string): Text => ({ Korean: korean, English: english });

/**
 * What each finding means and what to change, keyed "<kind> <finding>" - shown under the finding's
 * table. The Kubernetes ones follow the scheduler and kubelet: throttling comes only from a CPU limit,
 * CPU never causes eviction, a CPU limit reserves nothing, memory above the requests is not reserved
 * (high limits overcommit the node), and requests equal to limits are Guaranteed QoS.
 */
export const MEANINGS: Record<string, Text> = {
  "cpu INCREASE_LIMITS": text(
    "CPU 사용량이 제한의 90%를 넘고 스로틀링이 발생합니다. 스로틀링은 CPU 제한 때문에 생기므로 제한을 권장값으로 올리세요.",
    "CPU use is over 90% of the limit and the workload is throttled. Throttling comes from the CPU limit, so raise the limit to the recommended value.",
  ),
  "cpu NO_REQUESTS_SET": text(
    "CPU 요청이 없습니다. 노드가 바쁠 때 필요한 CPU를 보장받지 못해 느려질 수 있으니 권장 요청을 설정하세요. CPU 때문에 축출되지는 않습니다.",
    "No CPU requests are set. On a busy node the workload is not guaranteed the CPU it needs and can slow down, so set the recommended requests. CPU never causes eviction.",
  ),
  "cpu INCREASE_REQUESTS": text(
    "CPU 요청이 사용량보다 적습니다. 노드가 바쁠 때 필요한 CPU를 보장받지 못해 느려질 수 있으니 요청을 권장값으로 올리세요. CPU 때문에 축출되지는 않습니다.",
    "The CPU requests are below use. On a busy node the workload is not guaranteed the CPU it needs and can slow down, so raise the requests to the recommended value. CPU never causes eviction.",
  ),
  "cpu REDUCE_REQUESTS": text(
    "예약한 CPU의 대부분을 쓰지 않습니다. 예약은 다른 Pod가 쓸 수 없으니 요청을 권장값으로 줄이세요.",
    "Most of the reserved CPU goes unused, and no other pod can have it, so lower the requests to the recommended value.",
  ),
  "cpu REDUCE_LIMITS": text(
    "CPU 제한이 사용량보다 훨씬 높습니다. CPU 제한은 아무것도 예약하지 않으므로 높은 제한은 남는 CPU를 더 쓰게 할 뿐입니다. 줄이는 것은 선택 사항이며, 줄이면 성능이 더 예측 가능해집니다.",
    "The CPU limit is far above use. A CPU limit reserves nothing, so a high one only lets the workload use idle CPU. Lowering it is optional and makes performance more predictable.",
  ),
  "cpu NOMINAL": text("요청과 제한이 사용량에 맞습니다.", "Requests and limits fit the use."),
  "memory OOM_KILLS": text(
    "컨테이너가 메모리 제한에 도달해 종료(OOMKill)되었습니다. 제한을 권장값으로 올리세요.",
    "The container reached its memory limit and was killed (OOM). Raise the limit to the recommended value.",
  ),
  "memory INCREASE_LIMITS": text(
    "작업 세트가 제한의 90%를 넘어 OOMKill에 가깝습니다. 제한을 권장값으로 올리세요. 작업 세트가 제한과 거의 같다면 페이지 캐시가 제한까지 찬 것일 수 있으니 실제 필요량을 먼저 확인하세요.",
    "The working set is over 90% of the limit, close to an OOM kill. Raise the limit to the recommended value. A working set almost equal to the limit can be page cache filling up to it, so check the actual need first.",
  ),
  "memory NO_LIMIT_SET": text(
    "메모리 제한이 없어 컨테이너가 노드 메모리를 제한 없이 쓸 수 있습니다. 권장 제한을 설정하세요.",
    "No memory limit is set, so the container can take node memory without bound. Set the recommended limit.",
  ),
  "memory NO_REQUESTS_SET": text(
    "메모리 요청이 없어 노드 메모리가 부족할 때 가장 먼저 축출됩니다. 권장 요청을 설정하세요.",
    "No memory requests are set, so the workload is the first evicted under memory pressure. Set the recommended requests.",
  ),
  "memory INCREASE_REQUESTS": text(
    "메모리 요청이 작업 세트보다 적어 노드 메모리가 부족할 때 먼저 축출될 수 있습니다. 요청을 권장값으로 올리세요.",
    "The memory requests are below the working set, so the workload is among the first evicted under memory pressure. Raise the requests to the recommended value.",
  ),
  "memory REDUCE_REQUESTS": text(
    "예약한 메모리의 대부분을 쓰지 않습니다. 예약은 다른 Pod가 쓸 수 없으니 요청을 권장값으로 줄이세요.",
    "Most of the reserved memory goes unused, and no other pod can have it, so lower the requests to the recommended value.",
  ),
  "memory REDUCE_LIMITS": text(
    "메모리 제한이 작업 세트보다 훨씬 높습니다. 요청을 넘는 메모리는 예약되지 않으므로 높은 제한은 노드 메모리의 오버커밋을 허용하고, 메모리가 부족해지면 노드가 Pod를 축출합니다. 제한을 권장값으로 줄이세요.",
    "The memory limit is far above the working set. Memory above the requests is not reserved, so high limits let the node's memory be overcommitted, and under memory pressure the node evicts pods. Lower the limit to the recommended value.",
  ),
  "memory NOMINAL": text("요청과 제한이 작업 세트에 맞습니다.", "Requests and limits fit the working set."),
  "workload EXCLUDED_NO_CONTROLLER": text(
    "컨트롤러가 없는 Pod입니다. 다른 방식으로 크기를 정하므로 권고하지 않습니다.",
    "Pods without a controller: they are sized elsewhere, so they get no advice.",
  ),
  "workload EXCLUDED_SYSTEM": text(
    "플랫폼이 관리하는 워크로드(kube-system, gke-* 네임스페이스)입니다. 설정을 바꿔도 플랫폼이 되돌리므로 권고하지 않습니다.",
    "Platform workloads (kube-system and gke-* namespaces): the provider runs them and puts back any change, so they get no advice.",
  ),
  "workload EXCLUDED_STATIC_POD": text(
    "정적 Pod(컨트롤 플레인, kube-proxy 등)입니다. 노드에서 직접 관리되므로 권고하지 않습니다.",
    "Static pods (the control plane, kube-proxy): the node manages them, so they get no advice.",
  ),
  "cluster SCALE_DOWN": text(
    "요청을 담는 데 필요한 노드보다 노드가 많습니다. 줄일 수 있는 노드만큼 축소할 수 있습니다.",
    "There are more nodes than the requests need; the removable nodes can go.",
  ),
  "cluster SCALE_UP": text("요청을 담기에 노드가 부족합니다. 노드를 추가하세요.", "The nodes cannot hold the requests; add nodes."),
  "cluster NOMINAL": text("노드 수가 요청에 맞습니다.", "The node count fits the requests."),
  "cluster AUTOPILOT": text(
    "GKE Autopilot 클러스터입니다. 노드는 GKE가 관리하므로 노드 수는 판단하지 않습니다. 비용은 Pod 요청 기준이라 요청을 권장값으로 맞추는 것이 곧 비용 절감입니다.",
    "A GKE Autopilot cluster: GKE runs the nodes, so no node count is judged. Pod requests are what is billed, so bringing them to the recommendations is the saving.",
  ),
  "host UNUSED": text("CPU와 메모리를 거의 쓰지 않습니다. 종료 후보입니다.", "Hardly any CPU or memory is used: candidates to shut down."),
  "host OVERPROVISIONED": text("자원이 남습니다. 더 작은 인스턴스로 옮기세요 (종료 대상은 아닙니다).", "Resources are left over: move to smaller instances (not to shut down)."),
  "host UNDERPROVISIONED": text("평소에도 CPU가 부족합니다 (지속 부하 80% 초과). 더 큰 인스턴스로 옮기세요.", "CPU runs short even at the usual load (sustained over 80%): move to larger instances."),
  "host BURSTY": text(
    "평소 부하는 낮지만 하루 몇 시간씩 CPU가 80%를 넘습니다. 배치·예약 작업으로 보이며, 늘리기보다 그 시간의 작업 일정과 처리 시간을 먼저 확인하세요.",
    "The usual load is low, but CPU goes over 80% a few hours a day - batch or scheduled work. Check those jobs' timing and run time before growing the host.",
  ),
  "host NOMINAL": text("현재 크기를 유지합니다.", "Keep the current size."),
  "host KUBERNETES_NODE": text(
    "Kubernetes 노드는 클러스터 단위로 크기를 정하므로 Kubernetes 리포트의 클러스터 항목을 참고하세요. 호스트 CPU는 호스트의 모든 프로세스를 30일 동안 본 값입니다.",
    "Kubernetes nodes are sized with their cluster: see the cluster section of the Kubernetes report. Host CPU covers everything on the host over 30 days.",
  ),
  "host NOT_REPORTING": text(
    "최근 24시간 동안 데이터가 없습니다. 교체되었거나 종료된 것으로 보여 권고하지 않습니다.",
    "No data in the last 24 hours: replaced or stopped, so they get no advice.",
  ),
};

/** Which kind of meaning each finding table takes (see MEANINGS). */
export const MEANING_KINDS: Partial<Record<InfraQueryName, string>> = {
  k8s_cluster_cpu: "cluster",
  k8s_workload_cpu: "cpu",
  k8s_workload_memory: "memory",
  host_utilization: "host",
};

/**
 * How each domain is judged, in plain words, at the end of its report. Keep it in step with the
 * queries' thresholds (infra-queries/*.dql) and the README's criteria table.
 */
export const CRITERIA: Record<string, { Korean: string[]; English: string[] }> = {
  kubernetes: {
    Korean: [
      "지난 7일을 봅니다. 'p95'는 가장 높은 5% 시간을 뺀 나머지 중 가장 높은 값으로, 하루 중 1시간 남짓만 그보다 높았다는 뜻입니다. 값은 Pod 하나 기준입니다.",
      "CPU 사용량은 10분 평균으로 봅니다. 요청(requests)은 평소 부하를 예약하는 값이라 몇 초짜리 피크로 늘리지 않습니다. 메모리는 넘치면 Pod가 종료(OOMKill)되므로 가장 바쁜 Pod의 10분 최대값으로 봅니다.",
      "요청: 사용량이 요청보다 크면 늘리고, 요청이 사용량의 2배(메모리는 1.5배)를 넘으면 줄입니다. 권장값은 사용량의 120%입니다 (최소 CPU 50 mcores, 메모리 64 MiB).",
      "제한(limits): CPU는 스로틀링이 있으면서 사용량이 제한의 90% 이상이면, 메모리는 OOMKill이 있거나 사용량이 제한의 90% 이상이면 늘립니다. 사용량보다 훨씬 크면(CPU 3배, 메모리 2.5배 초과) 줄일 수 있습니다.",
      "클러스터: 요청 합계를 노드당 할당 가능량의 85%로 나눠 필요한 노드 수를 구합니다. 지금 노드가 그보다 많으면 축소 가능, 적으면 확장 필요입니다.",
      "플랫폼이 관리하는 워크로드(kube-system, gke-* 네임스페이스)는 바꿔도 플랫폼이 되돌리므로 권고하지 않고 개수만 셉니다.",
      "GKE Autopilot 클러스터(노드 유형 ek-*)는 노드를 GKE가 관리하므로 노드 수를 판단하지 않고, 과금 기준인 Pod 요청만 봅니다. 자리 확보용 balloon Pod(gke-system-balloon-*)는 요청만 있고 사용이 없어 모든 계산에서 뺍니다.",
    ],
    English: [
      "The last 7 days. 'p95' is the highest value once the busiest 5% of the time is set aside - it was higher only about an hour a day. Values are per pod.",
      "CPU use is read as 10-minute averages: requests reserve the usual load and are not raised for a peak of a few seconds. Memory is read as the busiest pod's 10-minute peaks, because going over the limit kills the pod (OOM kill).",
      "Requests: raised when the use is above them, lowered when they are over twice the use (1.5x for memory). The recommendation is 120% of the use (at least 50 mcores CPU, 64 MiB memory).",
      "Limits: CPU is raised when it throttles at 90% of the limit or more, memory when it was OOM-killed or uses 90% of the limit or more. Limits far above the use (over 3x CPU, 2.5x memory) can come down.",
      "Clusters: the requests divided by 85% of a node's allocatable give the nodes needed. More nodes than that can be removed; fewer means scale up.",
      "Platform workloads (kube-system and gke-* namespaces) are counted but get no advice: the provider puts back any change.",
      "GKE Autopilot clusters (ek-* nodes) get no node count - GKE runs the nodes - only the pod requests, which are what is billed. Balloon placeholder pods (gke-system-balloon-*) hold requests with no use and are left out of every figure.",
    ],
  },
  host: {
    Korean: [
      "지난 30일을 두 가지로 봅니다. 'CPU 피크'는 1시간마다 가장 높았던 값, 'CPU 지속'은 30분 평균입니다. 둘 다 p90, 즉 가장 높은 10% 시간을 뺀 나머지 중 가장 높은 값입니다 (하루 2시간 반 정도만 그보다 높았다는 뜻).",
      "줄이는 판단은 피크로 합니다. 피크까지 낮아야 줄여도 안전하기 때문입니다. 미사용 추정: CPU 피크 10% 미만이고 메모리 30% 미만. 과다 프로비저닝: CPU 피크 30% 미만이고 메모리 50% 미만.",
      "늘리는 판단은 지속 부하로 합니다. 잠깐 튀는 값만으로는 늘리지 않습니다. 과소 프로비저닝: CPU 지속 80% 초과이고 메모리 85% 미만.",
      "짧은 피크: CPU 피크는 80%를 넘지만 지속 부하는 80% 이하입니다. 배치·예약 작업이 몰리는 시간이 있다는 뜻입니다.",
      "Kubernetes 노드는 클러스터 단위로 판단하고, 최근 24시간 데이터가 없는 호스트는 교체·종료된 것으로 보고 권고하지 않습니다.",
    ],
    English: [
      "The last 30 days, read two ways. 'CPU peak' is each hour's highest value, 'CPU sustained' the 30-minute average. Both are the p90 - the highest value once the busiest 10% of the time is set aside (higher only about two and a half hours a day).",
      "Shrinking is judged on the peaks: only a host whose peaks are low is safe to shrink. Possibly unused: CPU peak under 10% and memory under 30%. Over-provisioned: CPU peak under 30% and memory under 50%.",
      "Growing is judged on the sustained load - a short spike alone does not grow a host. Under-provisioned: CPU sustained over 80% and memory under 85%.",
      "Short peaks: CPU peaks over 80% while the sustained load stays at or under 80% - hours when batch or scheduled work runs.",
      "Kubernetes nodes are judged with their cluster; hosts with no data in the last 24 hours were replaced or stopped and get no advice.",
    ],
  },
  disk: {
    Korean: [
      "지난 30일 동안의 디스크를 봅니다. 컨테이너 파일시스템과 최근 24시간 데이터가 없는 호스트의 디스크는 뺍니다.",
      "과다 사용: 크기와 관계없이 한 번이라도 사용률이 95%를 넘었습니다. 작은 디스크가 차도 장애로 이어지므로 한 번만 넘어도 표시합니다.",
      "과소 사용: 50 GiB 이상이고 30일 내내 사용률이 50% 미만입니다. 권장 크기는 30일 중 가장 많이 썼을 때의 130%이며, 10 GiB 단위로 올리고 최소 20 GiB입니다.",
    ],
    English: [
      "Disks over the last 30 days, leaving out container filesystems and hosts with no data in the last 24 hours.",
      "Over-utilized: above 95% use at least once, whatever the size. A small disk that fills up causes an outage too, so once is enough.",
      "Under-utilized: 50 GiB or more and under 50% use for all 30 days. The recommended size is 130% of the most ever used, rounded up to 10 GiB and at least 20 GiB.",
    ],
  },
  network: {
    Korean: [
      "포화: 지난 7일 트래픽의 p95(가장 높은 5% 시간을 뺀 값)가 인터페이스 속도의 85% 이상입니다.",
      "Up/Down: 관리 상태는 up인데 지금 동작 상태가 down인 인터페이스입니다.",
    ],
    English: [
      "Saturated: the 7-day p95 traffic (the busiest 5% of the time set aside) is at or above 85% of the interface speed.",
      "Up/down: administratively up but operationally down right now.",
    ],
  },
};

/** How to read each table, shown above it. */
export const TABLE_NOTES: Record<InfraQueryName, Text> = {
  k8s_cluster_cpu: text(
    "필요 노드 수는 요청 합계를 노드당 할당 가능량의 85%로 나눠 올림한 값이며, 사용량으로 정하지 않습니다. 최소 노드 수는 CPU와 메모리 중 더 많은 쪽입니다.",
    "Nodes needed are the requests divided by 85% of the allocatable per node, rounded up - usage does not set them. The minimum is the larger of the CPU and memory counts.",
  ),
  k8s_cluster_memory: text("메모리 기준 필요 노드 수는 클러스터 CPU 표의 값과 같은 방식으로 계산합니다.", "Nodes needed for memory are computed the same way as in the cluster CPU table."),
  k8s_workload_cpu: text(
    "값은 Pod 하나(레플리카 하나, 컨테이너 합계) 기준이며 권장값도 Pod당 값입니다. '유지'는 현재 설정을 유지한다는 뜻입니다. '제한 일부 미설정'이 '예'이면 일부 컨테이너에만 제한이 있어 제한은 판단하지 않습니다. 스로틀링 지표는 상대값이며 단위가 없습니다.",
    "Values are per pod (one replica, its containers summed), and so are the recommendations. 'keep' keeps the current setting. Where limits are partly unset, only some containers have a limit, so the limit is not judged. The throttling indicator is relative and has no unit.",
  ),
  k8s_workload_memory: text(
    "값은 Pod 하나(레플리카 하나, 컨테이너 합계) 기준이며 권장값도 Pod당 값입니다. '유지'는 현재 설정을 유지한다는 뜻입니다. '제한 일부 미설정'이 '예'이면 일부 컨테이너에만 제한이 있어 제한은 판단하지 않습니다. 요청과 제한이 같은 설정(Guaranteed QoS)은 문제가 아닙니다.",
    "Values are per pod (one replica, its containers summed), and so are the recommendations. 'keep' keeps the current setting. Where limits are partly unset, only some containers have a limit, so the limit is not judged. Requests equal to limits (Guaranteed QoS) are sound.",
  ),
  k8s_rightsizing: text(
    "분석한 워크로드의 요청을 모두 권장값으로 바꿨을 때의 요청 합계와 노드 수입니다 (레플리카 수 반영). 제외한 Pod의 요청은 그대로 둡니다.",
    "The requests and node counts once every analyzed workload takes its recommended requests (every replica counted). The pods left out keep theirs.",
  ),
  host_utilization: text(
    "CPU 피크는 1시간마다의 최대값, CPU 지속은 30분 평균이며 둘 다 30일 동안의 p90입니다. 각 그룹은 그룹 전체의 범위와 일부 예시를 보여 줍니다.",
    "CPU peak is each hour's highest value, CPU sustained the 30-minute average, both the p90 over 30 days. Each group shows its whole range and some examples.",
  ),
  disk_overutilized: text(
    "30일 동안 사용률이 95%를 넘은 디스크입니다. 가득 차면 장애로 이어질 수 있으니 확장하거나 정리하세요.",
    "Disks above 95% use in the last 30 days. A full disk can cause an outage, so grow or clean them up.",
  ),
  disk_underutilized: text(
    "30일 동안 사용률이 50%를 넘지 않은 50 GiB 이상 디스크를 마운트와 크기별로 묶었습니다. 권장 크기는 30일 최대 사용량에 30%를 더한 값이며, 회수 가능 용량은 그룹의 디스크를 모두 권장 크기로 줄였을 때의 값입니다. 데이터베이스 볼륨은 줄이기 전에 데이터 증가 예상을 확인하세요.",
    "Disks of 50 GiB or more that stayed under 50% use in 30 days, grouped by mount and size. The recommended size is the 30-day peak plus 30%; the reclaimable space is what the group frees with every disk at that size. Check the expected data growth of database volumes before shrinking them.",
  ),
  network_saturated_interfaces: text(
    "7일 p95 트래픽이 인터페이스 속도의 85% 이상입니다. 회선 증설이나 트래픽 분산을 검토하세요.",
    "Interfaces whose 7-day p95 traffic is at or above 85% of their speed: consider an upgrade or rerouting traffic.",
  ),
  network_updown_interfaces: text(
    "관리 상태는 up인데 동작 상태가 down인 인터페이스입니다. 쓰지 않는 포트일 수도 있지만 케이블이나 NIC 문제일 수 있으니 확인하세요.",
    "Interfaces administratively up but operationally down. It can be an unused port, but also a cable or NIC problem - check them.",
  ),
};

/**
 * The script part that writes each domain's report and ranks the key actions, inside collectReports()
 * (it uses NL, num, cell, firstNested, examplesOf, findingLabel and findingRank from there). No
 * backticks or template placeholders: it is itself inside a template literal.
 */
export const REPORT_WRITER = `
// ---- The report text: fixed sentences, numbers from the records (v20) --------------------------
const MEANINGS = ${JSON.stringify(MEANINGS)};
const CRITERIA = ${JSON.stringify(CRITERIA)};
const fmt = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? "-" : groupDigits(Number(value)));
const workloadName = (row) => String(row["k8s.workload.name"]) + " (" + String(row["k8s.cluster.name"]) + ")";
const findingsOf = (records) => firstNested(records, "findings");
const findingOf = (records, finding) => findingsOf(records).find((group) => group.finding === finding);
const countOf = (records, finding) => num(findingOf(records, finding)?.count_workloads_with_finding) ?? 0;
const meaningOf = (kind, finding, language) => MEANINGS[kind + " " + finding][language];
const examplesFor = (group) => (group && Array.isArray(group.examples) ? group.examples : []);
const isKorean = (language) => language !== "English";
const unitWord = (language, kind) => (isKorean(language) ? (kind === "machine" ? "대" : "개") : "");
const counted = (value, language, kind) => fmt(value) + unitWord(language, kind);
// A few names and "등"/"and more" when the count is larger.
const someNames = (names, total, language) => {
  const shown = names.slice(0, 3);
  if (shown.length === 0) return "";
  const more = num(total) !== null && num(total) > shown.length;
  return shown.join(", ") + (more ? (isKorean(language) ? " 등" : " and more") : "");
};
const failedLine = (title, language) => "- " + title + ": " + (isKorean(language) ? "데이터를 가져오지 못했습니다. 이 환경에서 수집하지 않는 데이터일 수 있습니다." : "no data - the query failed, typically because this environment does not collect that data.");

// Workload findings in priority order: risks (OOM, limits), then missing settings, then increases,
// then reductions.
const K8S_ORDER = [
  ["memory", "OOM_KILLS"], ["memory", "INCREASE_LIMITS"], ["cpu", "INCREASE_LIMITS"],
  ["memory", "NO_LIMIT_SET"], ["memory", "NO_REQUESTS_SET"], ["cpu", "NO_REQUESTS_SET"],
  ["memory", "INCREASE_REQUESTS"], ["cpu", "INCREASE_REQUESTS"],
  ["memory", "REDUCE_REQUESTS"], ["cpu", "REDUCE_REQUESTS"], ["memory", "REDUCE_LIMITS"], ["cpu", "REDUCE_LIMITS"],
];
const resourceWord = (kind, language) => (kind === "memory" ? (isKorean(language) ? "메모리" : "Memory") : "CPU");
const queryOfKind = (kind) => (kind === "memory" ? "k8s_workload_memory" : "k8s_workload_cpu");
const DATABASE_MARKS = ["mongo", "mysql", "maria", "postgres", "pgdata", "oracle", "elastic", "opensearch", "kafka", "cassandra", "redis", "valkey", "clickhouse", "db"];

// GKE Autopilot: no node counts; the requests now and after rightsizing, which are what is billed.
const autopilotLine = (cluster, resized, language) => {
  const ko = isKorean(language);
  const name = String(cluster["k8s.cluster.name"]);
  let line = "**" + name + "**: " + (ko
    ? "GKE Autopilot 클러스터라 노드(현재 " + counted(cluster.avg_node_count, language, "machine") + ")는 GKE가 관리합니다. 비용은 Pod 요청 기준이며, 지금 CPU 요청은 할당 가능량의 " + fmt(cluster.requests_percent_of_allocatable) + "%, 사용량은 " + fmt(cluster.usage_percent_of_allocatable) + "%입니다."
    : "a GKE Autopilot cluster, so GKE runs its nodes (" + fmt(cluster.avg_node_count) + " now). Pod requests are what is billed; CPU requests are " + fmt(cluster.requests_percent_of_allocatable) + "% of allocatable and use " + fmt(cluster.usage_percent_of_allocatable) + "%.");
  if (resized) line += ko
    ? " Pod 요청을 권장값으로 바꾸면 CPU 요청 " + fmt(resized.cpu_requests_now_mcores) + " → " + fmt(resized.cpu_requests_after_mcores) + " mcores, 메모리 요청 " + fmt(resized.mem_requests_now_gib) + " → " + fmt(resized.mem_requests_after_gib) + " GiB입니다 (추정)."
    : " With the recommended pod requests, CPU requests go " + fmt(resized.cpu_requests_now_mcores) + " → " + fmt(resized.cpu_requests_after_mcores) + " mcores and memory " + fmt(resized.mem_requests_now_gib) + " → " + fmt(resized.mem_requests_after_gib) + " GiB (an estimate).";
  return line;
};
const balloonNote = (clusters, language) => {
  const rows = clusters.filter((cluster) => (num(cluster.balloon_cpu_requests_mcores) ?? 0) > 0 || (num(cluster.balloon_mem_requests_gib) ?? 0) > 0);
  if (rows.length === 0) return null;
  const each = rows.map((cluster) => String(cluster["k8s.cluster.name"]) + " CPU " + fmt(cluster.balloon_cpu_requests_mcores) + " mcores, " + (isKorean(language) ? "메모리 " : "memory ") + fmt(cluster.balloon_mem_requests_gib) + " GiB").join("; ");
  return isKorean(language)
    ? "- 자리 확보용 balloon Pod(gke-system-balloon-*)의 요청은 사용이 없어 모든 계산에서 뺐습니다: " + each + "."
    : "- Balloon placeholder pods (gke-system-balloon-*) hold requests with no use and are left out of every figure: " + each + ".";
};

const writeKubernetes = (byName, language, titles) => {
  const ko = isKorean(language);
  const overview = [];
  const notes = [];
  const clusterCpu = byName.k8s_cluster_cpu;
  const after = Array.isArray(byName.k8s_rightsizing) ? byName.k8s_rightsizing : [];
  if (!Array.isArray(clusterCpu)) overview.push(failedLine(titles.k8s_cluster_cpu, language));
  else {
    const groups = clusterCpu.slice().sort((a, b) => findingRank(a.finding) - findingRank(b.finding));
    const total = groups.reduce((sum, group) => sum + (num(group.count_clusters_with_finding) ?? 0), 0);
    const parts = groups.map((group) => findingLabel(group.finding, language) + " " + counted(group.count_clusters_with_finding, language));
    overview.push("- " + (ko ? "클러스터 " + counted(total, language) + ": " : total + (total === 1 ? " cluster: " : " clusters: ")) + parts.join(", ") + ".");
    for (const cluster of examplesOf(clusterCpu)) {
      const name = String(cluster["k8s.cluster.name"]);
      if (cluster.finding === "AUTOPILOT") {
        overview.push("- " + autopilotLine(cluster, after.find((row) => row["k8s.cluster.name"] === name), language));
        continue;
      }
      let line = "**" + name + "**: " + (ko
        ? "현재 노드 " + counted(cluster.avg_node_count, language, "machine") + ". CPU 기준 " + counted(cluster.nodes_needed_for_cpu, language, "machine") + ", 메모리 기준 " + counted(cluster.nodes_needed_for_memory, language, "machine") + "가 필요해 최소 " + counted(cluster.minimum_nodes, language, "machine") + "입니다."
        : fmt(cluster.avg_node_count) + " nodes now. CPU needs " + fmt(cluster.nodes_needed_for_cpu) + " nodes and memory " + fmt(cluster.nodes_needed_for_memory) + ", so at least " + fmt(cluster.minimum_nodes) + " are needed.");
      if (cluster.finding === "SCALE_DOWN") line += ko ? " " + counted(cluster.removable_nodes, language, "machine") + "를 줄일 수 있습니다." : " " + fmt(cluster.removable_nodes) + " can go.";
      if (cluster.finding === "SCALE_UP") line += ko ? " 노드를 추가해야 합니다." : " More nodes are needed.";
      const resized = after.find((row) => row["k8s.cluster.name"] === name);
      if (resized) {
        const removable = num(resized.removable_nodes_after) ?? 0;
        const short = num(resized.minimum_nodes_after) !== null && num(resized.avg_node_count) !== null && num(resized.minimum_nodes_after) > num(resized.avg_node_count);
        line += ko
          ? " Pod 요청을 권장값으로 바꾸면 CPU 기준 " + counted(resized.nodes_needed_after_for_cpu, language, "machine") + ", 메모리 기준 " + counted(resized.nodes_needed_after_for_memory, language, "machine") + "로 최소 " + counted(resized.minimum_nodes_after, language, "machine") + "가 되어 " + (removable > 0 ? counted(removable, language, "machine") + "를 줄일 수 있습니다." : short ? "여전히 노드를 추가해야 합니다." : "줄일 수 있는 노드는 없습니다.")
          : " With the recommended pod requests, CPU needs " + fmt(resized.nodes_needed_after_for_cpu) + " nodes and memory " + fmt(resized.nodes_needed_after_for_memory) + ", so at least " + fmt(resized.minimum_nodes_after) + (removable > 0 ? ", and " + fmt(removable) + " can go." : short ? ", still more than there are." : ", and no node can go.");
        const cpuShare = num(resized.analyzed_cpu_requests_percent);
        const memShare = num(resized.analyzed_mem_requests_percent);
        if ((cpuShare !== null && cpuShare < 50) || (memShare !== null && memShare < 50)) {
          const names = Array.isArray(resized.excluded_names) ? resized.excluded_names.map(String) : [];
          line += ko
            ? " 다만 분석한 워크로드는 이 클러스터 CPU 요청의 " + fmt(cpuShare) + "%, 메모리 요청의 " + fmt(memShare) + "%만 차지합니다. 나머지는 제외한 Pod" + (names.length > 0 ? "(예: " + someNames(names, names.length + 1, language) + ")" : "") + "의 몫이므로, 그 Pod의 크기를 정하는 쪽이 효과가 더 큽니다."
            : " The analyzed workloads hold only " + fmt(cpuShare) + "% of this cluster's CPU requests and " + fmt(memShare) + "% of its memory requests; the rest belongs to the pods left out" + (names.length > 0 ? " (such as " + someNames(names, names.length + 1, language) + ")" : "") + ", so sizing those is the larger lever.";
        }
      }
      overview.push("- " + line);
    }
  }

  // Workload counts, CPU first; memory only when its counts differ.
  for (const kind of ["cpu", "memory"]) {
    const records = byName[queryOfKind(kind)];
    if (!Array.isArray(records)) {
      overview.push(failedLine(titles[queryOfKind(kind)], language));
      continue;
    }
    const first = records[0] ?? {};
    const cpuFirst = Array.isArray(byName.k8s_workload_cpu) ? byName.k8s_workload_cpu[0] ?? {} : null;
    if (kind === "memory" && cpuFirst && ["total_workloads", "analyzed_workloads", "excluded_workloads"].every((field) => num(cpuFirst[field]) === num(first[field]))) continue;
    const noController = countOf(records, "EXCLUDED_NO_CONTROLLER");
    const staticPods = countOf(records, "EXCLUDED_STATIC_POD");
    const platform = countOf(records, "EXCLUDED_SYSTEM");
    overview.push("- " + (ko
      ? "워크로드(" + resourceWord(kind, language) + " 기준): 전체 " + counted(first.total_workloads, language) + " 중 " + counted(first.analyzed_workloads, language) + "를 분석하고 " + counted(first.excluded_workloads, language) + "를 제외했습니다 (플랫폼 관리 " + counted(platform, language) + ", 컨트롤러 없는 Pod " + counted(noController, language) + ", 정적 Pod " + counted(staticPods, language) + ")."
      : "Workloads (" + resourceWord(kind, language) + "): of " + fmt(first.total_workloads) + ", " + fmt(first.analyzed_workloads) + " were analyzed and " + fmt(first.excluded_workloads) + " left out (" + fmt(platform) + " platform workloads, " + fmt(noController) + " without a controller, " + fmt(staticPods) + " static pods)."));
  }

  // Priorities: every finding the data has, in K8S_ORDER, with a few names.
  const priorities = [];
  for (const [kind, finding] of K8S_ORDER) {
    const group = findingOf(byName[queryOfKind(kind)], finding);
    if (!group || !(num(group.count_workloads_with_finding) > 0)) continue;
    const names = examplesFor(group).map(workloadName);
    priorities.push(resourceWord(kind, language) + " · " + findingLabel(finding, language) + " " + counted(group.count_workloads_with_finding, language) + (names.length > 0 ? ": " + someNames(names, group.count_workloads_with_finding, language) : ""));
  }
  const nodeChange = after.some((row) => (num(row.removable_nodes_after) ?? 0) > 0) || examplesOf(clusterCpu).some((cluster) => cluster.finding === "SCALE_UP");
  if (nodeChange) priorities.push(ko ? "노드 수: Pod 크기를 조정한 뒤 위 클러스터별 최소 노드 수에 맞춰 조정하세요." : "Nodes: once the pods are resized, adjust each cluster to its minimum above.");

  // Notes that apply to items in the data: partly unset limits, and working sets at the limit.
  // Per resource: one list for both read as a contradiction - mongodb's CPU limit was partial while
  // its memory limit got advice (diw85600).
  const partial = { cpu: [], memory: [] };
  const atLimit = [];
  for (const kind of ["cpu", "memory"]) {
    for (const group of findingsOf(byName[queryOfKind(kind)])) {
      for (const row of examplesFor(group)) {
        if (row.limits_partial === true && !partial[kind].includes(workloadName(row))) partial[kind].push(workloadName(row));
        const used = num(row.p95_working_set_mib);
        const limit = num(row.p95_limits_mib);
        // Not with OOM kills: page cache is reclaimed before an OOM kill, so those are real need (tenant C, loki-ingester).
        if (kind === "memory" && row.limits_partial !== true && !(num(row.sum_oom_kills) > 0) && used !== null && limit !== null && limit > 0 && used >= limit * 0.99 && !atLimit.includes(workloadName(row))) atLimit.push(workloadName(row));
      }
    }
  }
  for (const kind of ["cpu", "memory"]) {
    const names = partial[kind];
    if (names.length > 0) notes.push(ko ? "- 일부 컨테이너에만 " + resourceWord(kind, language) + " 제한이 있어 " + resourceWord(kind, language) + " 제한은 판단하지 않은 워크로드: " + someNames(names, names.length, language) : "- " + someNames(names, names.length, language) + ": only some containers set a " + resourceWord(kind, language) + " limit, so that limit is not judged.");
  }
  const balloons = balloonNote(examplesOf(byName.k8s_cluster_cpu), language);
  if (balloons) notes.push(balloons);
  // Autopilot raises a request that breaks its rules, so the saving it is shown can come out smaller.
  if (examplesOf(byName.k8s_cluster_cpu).some((cluster) => cluster.finding === "AUTOPILOT")) notes.push(ko
    ? "- Autopilot은 Pod 요청의 최소값과 CPU:메모리 비율(1 vCPU당 메모리 1~6.5 GiB)을 강제합니다. 권장값이 이를 벗어나면 GKE가 요청을 올려 적용하므로, 요청 절감 추정은 그만큼 작아질 수 있습니다."
    : "- Autopilot enforces minimum pod requests and a CPU-to-memory ratio (1 to 6.5 GiB per vCPU); a recommendation outside them is raised by GKE, so the estimated request saving can come out smaller.");
  if (atLimit.length > 0) notes.push(ko ? "- 작업 세트가 메모리 제한과 거의 같은 워크로드: " + someNames(atLimit, atLimit.length, language) + ". 페이지 캐시가 제한까지 찬 것일 수 있으니, 제한을 올리기 전에 실제 필요량을 확인하세요." : "- " + someNames(atLimit, atLimit.length, language) + ": the working set is almost at the memory limit. That can be page cache filling up to it, so check the actual need before raising the limit.");
  return { overview, priorities, notes };
};

const HOST_ACTIONS = { UNDERPROVISIONED: 1, UNUSED: 2, OVERPROVISIONED: 3, BURSTY: 4 };
// Short names in the text; the tables keep the long ones with their pointers.
const HOST_SHORT = { KUBERNETES_NODE: ["Kubernetes 노드", "Kubernetes nodes"], NOT_REPORTING: ["24시간 데이터 없음", "no data for 24 h"] };
const hostGroupLabel = (group, language) => (HOST_SHORT[group.utilization] ? HOST_SHORT[group.utilization][isKorean(language) ? 0 : 1] : findingLabel(group.utilization, language)) + (group.k8s_cluster ? " (" + String(group.k8s_cluster) + ")" : "");
// "82%" rather than "82–82%" for a group whose hosts all sit at one value. An en dash, not "~": two
// tildes on one line are strikethrough in the notebook's Markdown (tenant F: "18~29 · CPU sustained p90 14~24").
const span = (min, max) => (fmt(min) === fmt(max) ? fmt(min) : fmt(min) + "–" + fmt(max));
const hostRange = (group, language) => {
  const ko = isKorean(language);
  // Groups saved before v26 have no sustained CPU.
  const sustained = group.cpu_sustained_min_percent === undefined || group.cpu_sustained_min_percent === null ? "" : (ko ? ", CPU 지속 p90 " : ", CPU sustained p90 ") + span(group.cpu_sustained_min_percent, group.cpu_sustained_max_percent) + "%";
  return (ko ? "CPU 피크 p90 " : "CPU peak p90 ") + span(group.cpu_p90_min_percent, group.cpu_p90_max_percent) + "%" + sustained + ", " + (ko ? "메모리" : "memory") + " p90 " + span(group.mem_p90_min_percent, group.mem_p90_max_percent) + "%";
};
// Each name once: hosts sharing a name read "sc-ms-worker, sc-ms-worker, sc-ms-worker" (tenant D).
const hostNames = (group) => examplesFor(group).map((row) => String(row["dt.entity.host.name"])).filter((name, index, all) => all.indexOf(name) === index);

const writeHost = (byName, language, titles) => {
  const ko = isKorean(language);
  const records = byName.host_utilization;
  if (!Array.isArray(records)) return { overview: [failedLine(titles.host_utilization, language)], priorities: [], notes: [] };
  // No host metrics at all: hosts known only from a cloud integration have no OneAgent CPU or memory.
  if (records.length === 0) return { overview: ["- " + (ko ? "최근 30일 호스트 CPU·메모리 메트릭이 없어 분석할 호스트가 없습니다. OneAgent가 설치되지 않은 호스트(클라우드 연동으로만 보이는 인스턴스 등)는 이 영역에서 분석하지 않습니다." : "No host CPU or memory metrics in the last 30 days, so there is no host to analyze. Hosts without OneAgent (instances seen only through a cloud integration) are not analyzed here.")], priorities: [], notes: [] };
  const first = records[0] ?? {};
  const groups = firstNested(records, "utilization_groups").slice().sort((a, b) => findingRank(a.utilization) - findingRank(b.utilization));
  const overview = ["- " + (ko ? "전체 호스트 " + counted(first.total_hosts, language, "machine") + ": " : fmt(first.total_hosts) + " hosts: ") + groups.map((group) => hostGroupLabel(group, language) + " " + counted(group.count, language, "machine")).join(", ") + "."];
  const priorities = groups
    .filter((group) => group.utilization in HOST_ACTIONS)
    .sort((a, b) => HOST_ACTIONS[a.utilization] - HOST_ACTIONS[b.utilization])
    .map((group) => hostGroupLabel(group, language) + " " + counted(group.count, language, "machine") + " (" + hostRange(group, language) + "): " + meaningOf("host", group.utilization, language) + " " + (ko ? "예: " : "For example ") + someNames(hostNames(group), group.count, language));
  const notes = [];
  if (groups.some((group) => group.utilization === "KUBERNETES_NODE")) notes.push("- " + meaningOf("host", "KUBERNETES_NODE", language));
  const gone = groups.find((group) => group.utilization === "NOT_REPORTING");
  if (gone) notes.push("- " + (ko ? "최근 24시간 데이터가 없는 호스트 " + counted(gone.count, language, "machine") + "는 교체되었거나 종료된 것으로 보여 권고하지 않습니다." : fmt(gone.count) + " hosts sent no data in the last 24 hours - replaced or stopped - and get no advice."));
  return { overview, priorities, notes };
};

const writeDisk = (byName, language, titles) => {
  const ko = isKorean(language);
  const overview = [];
  const priorities = [];
  const notes = [];
  const over = byName.disk_overutilized;
  // No disk looked at (results saved before v27 have no disks_analyzed and go on as before).
  if (Array.isArray(over) && num(over[0]?.disks_analyzed) === 0) {
    overview.push("- " + (ko ? "최근 30일 디스크 메트릭이 없어 분석할 디스크가 없습니다. OneAgent가 설치되지 않은 호스트(클라우드 연동으로만 보이는 인스턴스 등)의 디스크는 이 영역에서 분석하지 않습니다." : "No disk metrics in the last 30 days, so there is no disk to analyze. Disks of hosts without OneAgent (instances seen only through a cloud integration) are not analyzed here."));
    return { overview, priorities, notes };
  }
  if (!Array.isArray(over)) overview.push(failedLine(titles.disk_overutilized, language));
  else {
    const count = num(over[0]?.count) ?? 0;
    const rows = firstNested(over, "examples");
    if (count === 0) overview.push("- " + (ko ? "30일 동안 사용률이 95%를 넘은 디스크는 없습니다." : "No disk went above 95% use in 30 days."));
    else {
      overview.push("- " + (ko ? "30일 동안 사용률이 95%를 넘은 디스크 " + counted(count, language) + "가 있습니다." : fmt(count) + " disks went above 95% use in 30 days."));
      for (const row of rows.slice(0, 3)) priorities.push(String(row["dt.entity.host.name"]) + " " + String(row["dt.entity.disk.name"]) + (ko ? ": 최대 사용률 " + fmt(row.max_disk_percent) + "%, 크기 " + fmt(row.disk_size_gib) + " GiB, 최소 여유 " + fmt(row.never_used_gib) + " GiB - 확장하거나 정리하세요." : ": peak " + fmt(row.max_disk_percent) + "%, size " + fmt(row.disk_size_gib) + " GiB, least free " + fmt(row.never_used_gib) + " GiB - grow or clean up."));
    }
  }
  const under = byName.disk_underutilized;
  if (!Array.isArray(under)) overview.push(failedLine(titles.disk_underutilized, language));
  else {
    const first = under[0] ?? {};
    const groups = firstNested(under, "groups");
    // How many disks were looked at, so "none" does not read as "no data" (tenant F: 24 disks, 4 of 50 GiB or more).
    const looked = num(first.disks_analyzed) === null ? "" : ko ? " (분석한 디스크 " + counted(first.disks_analyzed, language) + " 중 50 GiB 이상 " + counted(first.large_disks, language) + ")" : " (" + fmt(first.disks_analyzed) + " disks analyzed, " + fmt(first.large_disks) + " of 50 GiB or more)";
    if (groups.length === 0) overview.push("- " + (ko ? "줄일 만한 디스크(50 GiB 이상, 사용률 50% 미만)는 없습니다" : "No disk to shrink (50 GiB or more, under 50% use)") + looked + ".");
    else {
      overview.push("- " + (ko ? "사용률 50% 미만 디스크 " + counted(first.disk_count, language) + "(" + counted(first.group_count, language) + " 그룹)를 권장 크기로 줄이면 합계 " + fmt(first.total_reclaimable_gib) + " GiB를 회수할 수 있습니다." : fmt(first.disk_count) + " disks under 50% use (" + fmt(first.group_count) + " groups) free " + fmt(first.total_reclaimable_gib) + " GiB in total at their recommended sizes."));
      for (const group of groups.slice(0, 3)) priorities.push(ko ? String(group.mount) + " " + fmt(group.disk_size_gib) + " GiB 디스크 " + counted(group.disks, language) + ": 30일 최대 사용량 " + fmt(group.max_used_gib) + " GiB - " + fmt(group.recommended_size_gib) + " GiB로 줄이면 " + fmt(group.reclaimable_gib) + " GiB 회수" : String(group.mount) + ", " + fmt(group.disks) + " disks of " + fmt(group.disk_size_gib) + " GiB: 30-day peak " + fmt(group.max_used_gib) + " GiB - shrunk to " + fmt(group.recommended_size_gib) + " GiB, " + fmt(group.reclaimable_gib) + " GiB freed");
      const databases = groups.map((group) => String(group.mount)).filter((mount, index, all) => all.indexOf(mount) === index && DATABASE_MARKS.some((mark) => mount.toLowerCase().includes(mark)));
      if (databases.length > 0) notes.push("- " + (ko ? "데이터베이스 볼륨으로 보이는 마운트: " + someNames(databases, databases.length, language) + ". 줄이기 전에 데이터 증가 예상을 확인하세요." : someNames(databases, databases.length, language) + " look like database volumes: check the expected data growth before shrinking them."));
    }
  }
  return { overview, priorities, notes };
};

const UPDOWN = "network_updown_interfaces";
const writeNetwork = (byName, language, titles) => {
  const ko = isKorean(language);
  const overview = [];
  const saturated = byName.network_saturated_interfaces;
  if (!Array.isArray(saturated)) overview.push(failedLine(titles.network_saturated_interfaces, language));
  else overview.push("- " + (ko ? "포화 인터페이스(7일 p95 85% 이상): " + counted(saturated.length, language) : "Saturated interfaces (7-day p95 at or above 85%): " + saturated.length) + (saturated.length > 0 ? " - " + someNames(saturated.map((row) => String(row.device) + " " + String(row.interface)), saturated.length, language) : ""));
  const updown = byName[UPDOWN];
  if (!Array.isArray(updown)) overview.push(failedLine(titles.network_updown_interfaces, language));
  else overview.push("- " + (ko ? "Up/Down 인터페이스: " + counted(updown.length, language) : "Up/down interfaces: " + updown.length) + (updown.length > 0 ? " - " + someNames(updown.map((row) => String(row.parentDeviceName)), updown.length, language) : ""));
  return { overview, priorities: [], notes: [] };
};

const WRITERS = { kubernetes: writeKubernetes, host: writeHost, disk: writeDisk, network: writeNetwork };

/** One domain's report: its title, its notable line, an overview, charts, the priorities and notes - all from the records. */
const writeReport = (entry, byName, language, top) => {
  const ko = isKorean(language);
  const titles = Object.fromEntries(entry.queries.map((item) => [item.name, item.title[language]]));
  const { overview, priorities, notes } = WRITERS[entry.domain](byName, language, titles);
  const parts = ["## " + DOMAIN_ICONS[entry.domain] + " " + entry.title[language]];
  if (top) parts.push(top.notable(entry.domain));
  parts.push("**" + (ko ? "개요" : "Overview") + "**" + NL + NL + overview.join(NL));
  const charts = chartsFor(entry.domain, byName, language);
  if (charts) parts.push(charts);
  if (priorities.length > 0) parts.push("**" + (ko ? "우선순위" : "Priorities") + "**" + NL + NL + priorities.map((line, index) => String(index + 1) + ". " + line).join(NL));
  if (notes.length > 0) parts.push("**" + (ko ? "참고" : "Notes") + "**" + NL + NL + notes.join(NL));
  parts.push("**" + (ko ? "판단 기준" : "How it is judged") + "**" + NL + NL + CRITERIA[entry.domain][language].map((line) => "- " + line).join(NL));
  return parts.join(NL + NL);
};

// ---- Key-action candidates: ranked here, the AI only picks and words them -----------------------
const change = (label, from, to, unit, language) => (to === null || to === undefined ? "" : label + " " + (from === null || from === undefined ? (isKorean(language) ? "미설정" : "unset") : fmt(from)) + " → " + fmt(to) + " " + unit);
const joined = (parts) => parts.filter((part) => part).join(", ");
const perPod = (row, language) => (isKorean(language) ? " (Pod당, Pod " + counted(row.pods, language) + ")" : " (per pod, " + fmt(row.pods) + " pods)");
const memoryChange = (row, language) => joined([change(isKorean(language) ? "제한" : "limit", row.p95_limits_mib, row.recommended_limit_mib, "MiB", language), change(isKorean(language) ? "요청" : "requests", row.p95_requests_mib, row.recommended_request_mib, "MiB", language)]);
const cpuChange = (row, language) => joined([change(isKorean(language) ? "제한" : "limit", row.p95_cpu_limits_mcores, row.recommended_limit_mcores, "mcores", language), change(isKorean(language) ? "요청" : "requests", row.p95_cpu_requests_mcores, row.recommended_request_mcores, "mcores", language)]);
const byDescending = (value) => (a, b) => (value(b) ?? 0) - (value(a) ?? 0);
// Enough for every domain to show up: at 16, a tenant with many workload findings left no host or
// disk saving in the list (tenant C).
const MAX_CANDIDATES = 24;
// One setting's change - a request finding shows the requests, a limit finding the limit: an
// increase-requests example led with its limit going down (tenant C, a log-writer workload).
const settingChange = (kind, setting, row, language) => {
  const word = setting === "limit" ? (isKorean(language) ? "제한" : "limit") : isKorean(language) ? "요청" : "requests";
  if (kind === "memory") return setting === "limit" ? change(word, row.p95_limits_mib, row.recommended_limit_mib, "MiB", language) : change(word, row.p95_requests_mib, row.recommended_request_mib, "MiB", language);
  return setting === "limit" ? change(word, row.p95_cpu_limits_mcores, row.recommended_limit_mcores, "mcores", language) : change(word, row.p95_cpu_requests_mcores, row.recommended_request_mcores, "mcores", language);
};

// What each kind of action is expected to bring - fixed words, the numbers stay in the action itself.
const EFFECTS = {
  oom: ["OOMKill 재발 방지", "No more OOM kills"],
  diskFull: ["디스크 가득 참 예방", "No full disk"],
  memLimit: ["메모리 한계 도달 예방", "Memory headroom back"],
  cpuLimit: ["CPU 스로틀링 해소", "No more CPU throttling"],
  hostShort: ["자원 부족 해소", "Enough resources"],
  scaleUp: ["Pod 배치 실패 예방", "Pods can be scheduled"],
  saturated: ["네트워크 지연·손실 예방", "No congestion loss"],
  NO_LIMIT_SET: ["노드 메모리 고갈 예방", "Node memory protected"],
  NO_REQUESTS_SET: ["필요한 자원 보장", "Resources guaranteed"],
  INCREASE_REQUESTS: ["축출·지연 예방", "No eviction or slowdown"],
  reduceRequests: ["예약 자원 반환", "Reserved capacity freed"],
  hostSaving: ["인스턴스 비용 절감", "Lower instance cost"],
  updown: ["불필요한 경보 정리", "Fewer false alarms"],
};
const effectOf = (key, language) => EFFECTS[key][isKorean(language) ? 0 : 1];

/**
 * The key-action items across every domain, risks first, then missing settings, then savings. Each
 * carries its tier (risk, setup, saving), domain, target, state, action and expected effect for the
 * action table, and its line - the candidate the AI picks from, worded exactly as before (v23).
 */
const rankItems = (byName, language, scope) => {
  const ko = isKorean(language);
  const tag = (domain) => "[" + DOMAINS.find((entry) => entry.domain === domain).short[language] + "] ";
  const on = (domain) => scope[domain] === true;
  const risks = [];
  const savings = [];
  const item = (tier, domain, target, state, action, effect, line) => ({ tier, domain, target, state, action, effect, line });
  const workloadGroup = (kind, finding) => (on("kubernetes") ? findingOf(byName[queryOfKind(kind)], finding) : undefined);
  // A finding's count names no cluster and no example: next to one example, the AI wrote "the 28 pods
  // of aia-cluster-test-pvc" for 28 workloads across the clusters (diw85600 test run).
  const groupTarget = (group) => (ko ? "워크로드 " + counted(group.count_workloads_with_finding, language) + " (모든 클러스터 합계)" : fmt(group.count_workloads_with_finding) + " workloads across all clusters");
  const groupLine = (kind, finding, group) => tag("kubernetes") + resourceWord(kind, language) + " · " + findingLabel(finding, language) + (ko ? " 워크로드 " + counted(group.count_workloads_with_finding, language) + " (모든 클러스터 합계): " : ": " + fmt(group.count_workloads_with_finding) + " workloads across all clusters: ") + meaningOf(kind, finding, language);

  // Risks: OOM kills, full disks, limits being hit, short hosts and clusters, saturated links.
  for (const row of examplesFor(workloadGroup("memory", "OOM_KILLS")).slice().sort(byDescending((row) => num(row.sum_oom_kills))).slice(0, 3)) {
    const state = ko ? "메모리 OOMKill " + fmt(row.sum_oom_kills) + "회" : fmt(row.sum_oom_kills) + " memory OOM kills";
    const action = memoryChange(row, language) + perPod(row, language);
    risks.push(item("risk", "kubernetes", workloadName(row), state, action, effectOf("oom", language), tag("kubernetes") + workloadName(row) + (ko ? " - 메모리 OOMKill " + fmt(row.sum_oom_kills) + "회: " : " - " + fmt(row.sum_oom_kills) + " memory OOM kills: ") + action));
  }
  if (on("disk")) {
    for (const row of firstNested(byName.disk_overutilized, "examples").slice(0, 3)) {
      const target = String(row["dt.entity.host.name"]) + " " + String(row["dt.entity.disk.name"]);
      const state = ko ? "30일 최대 사용률 " + fmt(row.max_disk_percent) + "%, 크기 " + fmt(row.disk_size_gib) + " GiB, 최소 여유 " + fmt(row.never_used_gib) + " GiB" : "30-day peak " + fmt(row.max_disk_percent) + "%, size " + fmt(row.disk_size_gib) + " GiB, least free " + fmt(row.never_used_gib) + " GiB";
      const action = ko ? "확장하거나 정리" : "grow or clean up";
      risks.push(item("risk", "disk", target, state, action, effectOf("diskFull", language), tag("disk") + target + " - " + state + ": " + action));
    }
  }
  for (const row of examplesFor(workloadGroup("memory", "INCREASE_LIMITS")).slice().sort(byDescending((row) => num(row.p95_working_set_mib) / (num(row.p95_limits_mib) || 1))).slice(0, 2)) {
    // At the limit, the caveat goes with the advice: the key actions dropped it (tenant C, fluent-bit).
    const full = num(row.p95_limits_mib) > 0 && num(row.p95_working_set_mib) >= num(row.p95_limits_mib) * 0.99;
    const caveat = full ? (ko ? " - 작업 세트가 제한과 거의 같아 페이지 캐시일 수 있으니 올리기 전에 실제 필요량 확인" : " - the working set is almost at the limit and can be page cache, so check the actual need before raising it") : "";
    const state = ko ? "메모리 작업 세트 " + fmt(row.p95_working_set_mib) + " / 제한 " + fmt(row.p95_limits_mib) + " MiB" : "memory working set " + fmt(row.p95_working_set_mib) + " of a " + fmt(row.p95_limits_mib) + " MiB limit";
    const action = memoryChange(row, language) + perPod(row, language) + caveat;
    risks.push(item("risk", "kubernetes", workloadName(row), state, action, effectOf("memLimit", language), tag("kubernetes") + workloadName(row) + " - " + state + ": " + action));
  }
  for (const row of examplesFor(workloadGroup("cpu", "INCREASE_LIMITS")).slice().sort(byDescending((row) => num(row.throttling_p95))).slice(0, 2)) {
    const state = ko ? "CPU 사용량 " + fmt(row.p95_cpu_usage_mcores) + " / 제한 " + fmt(row.p95_cpu_limits_mcores) + " mcores, 스로틀링 지표 " + fmt(row.throttling_p95) : "CPU use " + fmt(row.p95_cpu_usage_mcores) + " of a " + fmt(row.p95_cpu_limits_mcores) + " mcores limit, throttling indicator " + fmt(row.throttling_p95);
    const action = cpuChange(row, language) + perPod(row, language);
    risks.push(item("risk", "kubernetes", workloadName(row), state, action, effectOf("cpuLimit", language), tag("kubernetes") + workloadName(row) + " - " + state + ": " + action));
  }
  if (on("host")) {
    for (const group of firstNested(byName.host_utilization, "utilization_groups").filter((group) => group.utilization === "UNDERPROVISIONED")) {
      const target = hostGroupLabel(group, language) + " " + counted(group.count, language, "machine");
      const action = meaningOf("host", "UNDERPROVISIONED", language) + " " + (ko ? "예: " : "For example ") + someNames(hostNames(group), group.count, language);
      risks.push(item("risk", "host", target, hostRange(group, language), action, effectOf("hostShort", language), tag("host") + target + " (" + hostRange(group, language) + "): " + action));
    }
  }
  if (on("kubernetes")) {
    for (const cluster of examplesOf(byName.k8s_cluster_cpu).filter((cluster) => cluster.finding === "SCALE_UP")) {
      const target = String(cluster["k8s.cluster.name"]);
      const state = ko ? "노드 " + counted(cluster.avg_node_count, language, "machine") + ", 최소 " + counted(cluster.minimum_nodes, language, "machine") + " 필요" : fmt(cluster.avg_node_count) + " nodes, at least " + fmt(cluster.minimum_nodes) + " needed";
      const action = ko ? "노드를 추가하세요" : "add nodes";
      risks.push(item("risk", "kubernetes", target, state, action, effectOf("scaleUp", language), tag("kubernetes") + target + " - " + state + ": " + action));
    }
  }
  const saturatedRows = on("network") && Array.isArray(byName.network_saturated_interfaces) ? byName.network_saturated_interfaces : [];
  if (saturatedRows.length > 0) {
    const rows = saturatedRows;
    const names = someNames(rows.map((row) => String(row.device) + " " + String(row.interface)), rows.length, language);
    const target = ko ? "포화 인터페이스 " + counted(rows.length, language) : rows.length + " saturated interfaces";
    const action = ko ? "회선 증설이나 트래픽 분산을 검토하세요. 예: " + names : "consider an upgrade or rerouting. For example " + names;
    risks.push(item("risk", "network", target, ko ? "7일 p95 85% 이상" : "7-day p95 at 85% or more", action, effectOf("saturated", language), tag("network") + target + ": " + action));
  }
  for (const [kind, finding] of [["memory", "NO_LIMIT_SET"], ["memory", "NO_REQUESTS_SET"], ["cpu", "NO_REQUESTS_SET"], ["memory", "INCREASE_REQUESTS"], ["cpu", "INCREASE_REQUESTS"]]) {
    const group = workloadGroup(kind, finding);
    if (!group || !(num(group.count_workloads_with_finding) > 0)) continue;
    risks.push(item("setup", "kubernetes", groupTarget(group), resourceWord(kind, language) + " · " + findingLabel(finding, language), meaningOf(kind, finding, language), effectOf(finding, language), groupLine(kind, finding, group)));
  }

  // Savings: nodes, disk space, reserved capacity, idle hosts.
  if (on("kubernetes")) {
    const after = Array.isArray(byName.k8s_rightsizing) ? byName.k8s_rightsizing : [];
    for (const cluster of examplesOf(byName.k8s_cluster_cpu)) {
      const name = String(cluster["k8s.cluster.name"]);
      const resized = after.find((row) => row["k8s.cluster.name"] === name);
      if (cluster.finding === "AUTOPILOT") {
        const cut = resized ? -(num(resized.cpu_requests_change_mcores) ?? 0) : 0;
        if (cut <= 0) continue;
        const action = ko
          ? "Pod 요청을 권장값으로 바꾸면 CPU 요청 " + fmt(resized.cpu_requests_now_mcores) + " → " + fmt(resized.cpu_requests_after_mcores) + " mcores, 메모리 요청 " + fmt(resized.mem_requests_now_gib) + " → " + fmt(resized.mem_requests_after_gib) + " GiB (Autopilot은 요청 기준 과금)"
          : "with the recommended pod requests, CPU requests " + fmt(resized.cpu_requests_now_mcores) + " → " + fmt(resized.cpu_requests_after_mcores) + " mcores and memory " + fmt(resized.mem_requests_now_gib) + " → " + fmt(resized.mem_requests_after_gib) + " GiB (Autopilot bills the requests)";
        const state = "GKE Autopilot";
        savings.push(item("saving", "kubernetes", name, state, action, ko ? "Autopilot 요금 절감" : "Lower Autopilot bill", tag("kubernetes") + name + " - " + state + ": " + action));
        continue;
      }
      const now = num(cluster.removable_nodes) ?? 0;
      const later = resized ? num(resized.removable_nodes_after) ?? 0 : 0;
      if (now <= 0 && later <= 0) continue;
      const action = ko
        ? "지금 최소 " + counted(cluster.minimum_nodes, language, "machine") + "로 " + counted(now, language, "machine") + " 축소 가능" + (resized ? ", Pod 요청을 권장값으로 바꾸면 최소 " + counted(resized.minimum_nodes_after, language, "machine") + "로 " + counted(later, language, "machine") + " 축소 가능" : "")
        : "at least " + fmt(cluster.minimum_nodes) + " needed now, so " + fmt(now) + " can go" + (resized ? "; with the recommended pod requests at least " + fmt(resized.minimum_nodes_after) + ", so " + fmt(later) + " can go" : "");
      const state = ko ? "노드 " + counted(cluster.avg_node_count, language, "machine") : fmt(cluster.avg_node_count) + " nodes";
      const most = Math.max(now, later);
      savings.push(item("saving", "kubernetes", name, state, action, ko ? "노드 최대 " + counted(most, language, "machine") + " 절감" : "up to " + fmt(most) + " nodes fewer", tag("kubernetes") + name + " - " + state + ": " + action));
    }
  }
  if (on("disk")) {
    for (const group of firstNested(byName.disk_underutilized, "groups").slice(0, 3)) {
      const target = ko ? String(group.mount) + " " + fmt(group.disk_size_gib) + " GiB 디스크 " + counted(group.disks, language) : String(group.mount) + ", " + fmt(group.disks) + " disks of " + fmt(group.disk_size_gib) + " GiB";
      const state = ko ? "30일 최대 사용량 " + fmt(group.max_used_gib) + " GiB" : "30-day peak " + fmt(group.max_used_gib) + " GiB";
      const action = ko ? fmt(group.recommended_size_gib) + " GiB로 줄이면 " + fmt(group.reclaimable_gib) + " GiB 회수" : "shrunk to " + fmt(group.recommended_size_gib) + " GiB, " + fmt(group.reclaimable_gib) + " GiB freed";
      savings.push(item("saving", "disk", target, state, action, ko ? fmt(group.reclaimable_gib) + " GiB 회수" : fmt(group.reclaimable_gib) + " GiB freed", tag("disk") + target + " - " + state + ": " + action));
    }
  }
  for (const kind of ["memory", "cpu"]) {
    const group = workloadGroup(kind, "REDUCE_REQUESTS");
    if (!group || !(num(group.count_workloads_with_finding) > 0)) continue;
    const requested = (row) => num(kind === "memory" ? row.p95_requests_mib : row.p95_cpu_requests_mcores);
    const recommended = (row) => num(kind === "memory" ? row.recommended_request_mib : row.recommended_request_mcores);
    const top = examplesFor(group).slice().sort(byDescending((row) => ((requested(row) ?? 0) - (recommended(row) ?? 0)) * (num(row.pods) ?? 1)))[0];
    // The largest reduction on its own line, as an item of its own.
    if (top) {
      const state = resourceWord(kind, language) + " " + findingLabel("REDUCE_REQUESTS", language);
      const action = settingChange(kind, "requests", top, language) + perPod(top, language);
      savings.push(item("saving", "kubernetes", workloadName(top), state, action, effectOf("reduceRequests", language), tag("kubernetes") + workloadName(top) + " - " + state + ": " + action));
    }
    savings.push(item("saving", "kubernetes", groupTarget(group), resourceWord(kind, language) + " · " + findingLabel("REDUCE_REQUESTS", language), meaningOf(kind, "REDUCE_REQUESTS", language), effectOf("reduceRequests", language), groupLine(kind, "REDUCE_REQUESTS", group)));
  }
  if (on("host")) {
    for (const finding of ["UNUSED", "OVERPROVISIONED"]) {
      for (const group of firstNested(byName.host_utilization, "utilization_groups").filter((group) => group.utilization === finding)) {
        const target = hostGroupLabel(group, language) + " " + counted(group.count, language, "machine");
        const action = meaningOf("host", finding, language) + " " + (ko ? "예: " : "For example ") + someNames(hostNames(group), group.count, language);
        savings.push(item("saving", "host", target, hostRange(group, language), action, effectOf("hostSaving", language), tag("host") + target + " (" + hostRange(group, language) + "): " + action));
      }
    }
  }
  const updownRows = on("network") && Array.isArray(byName[UPDOWN]) ? byName[UPDOWN] : [];
  if (updownRows.length > 0) {
    const rows = updownRows;
    const names = someNames(rows.map((row) => String(row.parentDeviceName)), rows.length, language);
    const target = ko ? "Up/Down 인터페이스 " + counted(rows.length, language) : rows.length + " up/down interfaces";
    const action = ko ? "의도한 down인지 확인하세요. 예: " + names : "check whether they are meant to be down. For example " + names;
    savings.push(item("saving", "network", target, "Up/Down", action, effectOf("updown", language), tag("network") + target + ": " + action));
  }
  return risks.concat(savings).slice(0, MAX_CANDIDATES);
};

/** The key-action candidates: the items' lines. */
const rankActions = (byName, language, scope) => rankItems(byName, language, scope).map((entry) => entry.line);

// ---- The layout on top: the call, the summary metrics, the action table (v23) --------------------
const DOMAIN_ICONS = { kubernetes: "☸️", host: "🖥️", disk: "💾", network: "🌐" };
const TIER_ICONS = { risk: "🔴", setup: "🟠", saving: "🔵" };
const LAYOUT = {
  Korean: {
    callTitle: "## 🧭 종합 판정",
    calls: { risk: "🔴 안정성 위험 있음", setup: "🟠 설정 보완 필요", saving: "🟢 절감 기회", none: "✅ 조치할 항목 없음" },
    callLine: (r, s, v) => "안정성 위험 " + r + "건, 설정 보완 " + s + "건, 비용 절감 기회 " + v + "건입니다.",
    metricsTitle: "## 🔢 요약 지표",
    metricHeaders: ["영역", "항목", "값", "상태"],
    actionsTitle: "## 🛠️ 조치 권고",
    actionHeaders: ["우선순위", "영역", "대상", "현재", "권고 조치", "기대 효과"],
    priorities: { risk: "🔴 안정성 · 즉시", setup: "🟠 설정 보완 · 이번 주", saving: "🔵 비용 절감 · 계획" },
    noActions: "조치할 항목이 없습니다.",
    aiTitle: "### 🤖 AI가 정리한 핵심 조치",
    notable: "💡 **주목:**",
    nothing: "이 영역에는 조치할 항목이 없습니다.",
    noData: "데이터 없음",
    metrics: {
      oom: "OOMKill 워크로드", limits: "제한 증가 필요 워크로드", unset: "요청·제한 미설정 (건수 합)", increase: "요청 증가 필요 워크로드", reduce: "요청 감소 가능 워크로드", scaleUp: "노드 부족 클러스터", nodes: "축소 가능 노드 (Pod 요청 조정 후)",
      under: "과소 프로비저닝 호스트", unused: "미사용 호스트", over: "과다 프로비저닝 호스트",
      diskFull: "사용률 95% 초과 디스크", diskFree: "회수 가능 디스크 (GiB)",
      saturated: "포화 인터페이스", updown: "Up/Down 인터페이스",
    },
    charts: { cluster: (name) => "#### 클러스터 자원 · " + name + " (할당 가능량 대비 %)", hosts: "#### 호스트 분류", disks: "#### 줄일 수 있는 디스크 (크기 대비 30일 최대 사용량)" },
    bars: { cpuRequests: "CPU 요청", cpuUsage: "CPU 사용량", memRequests: "메모리 요청", memUsage: "메모리 사용량" },
  },
  English: {
    callTitle: "## 🧭 Overall call",
    calls: { risk: "🔴 Stability risks", setup: "🟠 Settings to complete", saving: "🟢 Savings only", none: "✅ Nothing to act on" },
    callLine: (r, s, v) => r + " stability risks, " + s + " settings to complete, " + v + " savings.",
    metricsTitle: "## 🔢 Summary",
    metricHeaders: ["Domain", "Item", "Value", "Status"],
    actionsTitle: "## 🛠️ Recommended actions",
    actionHeaders: ["Priority", "Domain", "Target", "Now", "Action", "Expected effect"],
    priorities: { risk: "🔴 stability · now", setup: "🟠 settings · this week", saving: "🔵 savings · plan" },
    noActions: "Nothing to act on.",
    aiTitle: "### 🤖 Key actions worded by AI",
    notable: "💡 **Notable:**",
    nothing: "Nothing to act on in this domain.",
    noData: "no data",
    metrics: {
      oom: "Workloads with OOM kills", limits: "Workloads needing higher limits", unset: "Requests or limits unset (sum)", increase: "Workloads needing higher requests", reduce: "Workloads whose requests can shrink", scaleUp: "Clusters short of nodes", nodes: "Nodes that can go (after pod rightsizing)",
      under: "Underprovisioned hosts", unused: "Unused hosts", over: "Overprovisioned hosts",
      diskFull: "Disks above 95%", diskFree: "Disk that can be freed (GiB)",
      saturated: "Saturated interfaces", updown: "Up/down interfaces",
    },
    charts: { cluster: (name) => "#### Cluster resources · " + name + " (% of allocatable)", hosts: "#### Hosts by finding", disks: "#### Disks that can shrink (30-day peak of their size)" },
    bars: { cpuRequests: "CPU requests", cpuUsage: "CPU usage", memRequests: "Memory requests", memUsage: "Memory usage" },
  },
};
const layoutOf = (language) => LAYOUT[isKorean(language) ? "Korean" : "English"];
const FENCE = String.fromCharCode(96).repeat(3);
const mdCell = (value) => String(value === null || value === undefined || value === "" ? "-" : value).split("|").join("/").split(NL).join(" ");
const mdTable = (headers, rows) => "| " + headers.join(" | ") + " |" + NL + "|" + headers.map(() => " --- |").join("") + NL + rows.map((row) => "| " + row.map(mdCell).join(" | ") + " |").join(NL);
// A bar per row: 20 cells for a percent, the label last (Korean letters take two columns).
const percentBars = (rows) => FENCE + NL + rows.map(([label, value, note]) => {
  const percent = Math.max(0, Math.min(100, num(value) ?? 0));
  const filled = Math.round(percent / 5);
  return "▓".repeat(filled) + "░".repeat(20 - filled) + "  " + String(fmt(value)).padStart(4) + "%  " + label + (note ? " (" + note + ")" : "");
}).join(NL) + NL + FENCE;
const shareBars = (rows, total) => {
  const sum = total || rows.reduce((acc, row) => acc + (num(row[1]) ?? 0), 0);
  if (!(sum > 0)) return "";
  return percentBars(rows.map(([label, value]) => [label + " " + fmt(value), Math.round((num(value) ?? 0) * 1000 / sum) / 10]));
};

/** The charts under a domain's overview - from the same records as its tables. */
const chartsFor = (domain, byName, language) => {
  const l = layoutOf(language);
  const parts = [];
  if (domain === "kubernetes") {
    const memory = examplesOf(byName.k8s_cluster_memory);
    const memoryOf = (name) => (Array.isArray(byName.k8s_cluster_memory) ? byName.k8s_cluster_memory : []).concat(memory).find((row) => row["k8s.cluster.name"] === name) ?? {};
    for (const cluster of examplesOf(byName.k8s_cluster_cpu).slice(0, 4)) {
      const name = String(cluster["k8s.cluster.name"]);
      const mem = memoryOf(name);
      parts.push(l.charts.cluster(name) + NL + NL + percentBars([
        [l.bars.cpuRequests, cluster.requests_percent_of_allocatable], [l.bars.cpuUsage, cluster.usage_percent_of_allocatable],
        [l.bars.memRequests, mem.requests_percent_of_allocatable], [l.bars.memUsage, mem.usage_percent_of_allocatable],
      ]));
    }
  }
  if (domain === "host" && Array.isArray(byName.host_utilization)) {
    const groups = firstNested(byName.host_utilization, "utilization_groups").slice().sort((a, b) => findingRank(a.utilization) - findingRank(b.utilization));
    const bars = shareBars(groups.map((group) => [hostGroupLabel(group, language), num(group.count) ?? 0]), num(byName.host_utilization[0]?.total_hosts));
    if (bars) parts.push(l.charts.hosts + NL + NL + bars);
  }
  if (domain === "disk") {
    const groups = firstNested(byName.disk_underutilized, "groups").slice(0, 5);
    if (groups.length > 0) parts.push(l.charts.disks + NL + NL + percentBars(groups.map((group) => [String(group.mount) + " " + fmt(group.disk_size_gib) + " GiB × " + fmt(group.disks), Math.round((num(group.max_used_gib) ?? 0) * 1000 / (num(group.disk_size_gib) || 1)) / 10])));
  }
  return parts.join(NL + NL);
};

/** The call, the summary metrics and the action table, for on top of the reports. */
const layoutTop = (byName, language, scope) => {
  const l = layoutOf(language);
  const items = rankItems(byName, language, scope);
  const tiers = { risk: items.filter((entry) => entry.tier === "risk").length, setup: items.filter((entry) => entry.tier === "setup").length, saving: items.filter((entry) => entry.tier === "saving").length };
  const call = tiers.risk > 0 ? "risk" : tiers.setup > 0 ? "setup" : tiers.saving > 0 ? "saving" : "none";
  const callText = l.callTitle + ": " + l.calls[call] + NL + NL + l.callLine(tiers.risk, tiers.setup, tiers.saving);
  const rows = [];
  const metric = (domain, label, value, bad) => rows.push([DOMAIN_ICONS[domain] + " " + DOMAINS.find((entry) => entry.domain === domain).short[language], label, value === null ? l.noData : fmt(value), value === null ? "⚪" : value > 0 ? bad : "🟢"]);
  const sumOf = (records, findings) => (Array.isArray(records) ? findings.reduce((acc, finding) => acc + countOf(records, finding), 0) : null);
  if (scope.kubernetes === true) {
    const memory = byName.k8s_workload_memory, cpu = byName.k8s_workload_cpu;
    const both = (memoryFindings, cpuFindings) => (Array.isArray(memory) || Array.isArray(cpu) ? (sumOf(memory, memoryFindings) ?? 0) + (sumOf(cpu, cpuFindings) ?? 0) : null);
    metric("kubernetes", l.metrics.oom, sumOf(memory, ["OOM_KILLS"]), "🔴");
    metric("kubernetes", l.metrics.limits, both(["INCREASE_LIMITS"], ["INCREASE_LIMITS"]), "🔴");
    metric("kubernetes", l.metrics.scaleUp, Array.isArray(byName.k8s_cluster_cpu) ? examplesOf(byName.k8s_cluster_cpu).filter((cluster) => cluster.finding === "SCALE_UP").length : null, "🔴");
    metric("kubernetes", l.metrics.unset, both(["NO_LIMIT_SET", "NO_REQUESTS_SET"], ["NO_REQUESTS_SET"]), "🟠");
    metric("kubernetes", l.metrics.increase, both(["INCREASE_REQUESTS"], ["INCREASE_REQUESTS"]), "🟠");
    metric("kubernetes", l.metrics.reduce, both(["REDUCE_REQUESTS"], ["REDUCE_REQUESTS"]), "🔵");
    const after = Array.isArray(byName.k8s_rightsizing) ? byName.k8s_rightsizing : null;
    metric("kubernetes", l.metrics.nodes, after ? after.reduce((acc, row) => acc + (num(row.removable_nodes_after) ?? 0), 0) : null, "🔵");
  }
  if (scope.host === true) {
    const groups = Array.isArray(byName.host_utilization) ? firstNested(byName.host_utilization, "utilization_groups") : null;
    const hosts = (finding) => (groups ? groups.filter((group) => group.utilization === finding).reduce((acc, group) => acc + (num(group.count) ?? 0), 0) : null);
    metric("host", l.metrics.under, hosts("UNDERPROVISIONED"), "🔴");
    metric("host", l.metrics.unused, hosts("UNUSED"), "🔵");
    metric("host", l.metrics.over, hosts("OVERPROVISIONED"), "🔵");
  }
  if (scope.disk === true) {
    metric("disk", l.metrics.diskFull, Array.isArray(byName.disk_overutilized) ? num(byName.disk_overutilized[0]?.count) ?? 0 : null, "🔴");
    metric("disk", l.metrics.diskFree, Array.isArray(byName.disk_underutilized) ? num(byName.disk_underutilized[0]?.total_reclaimable_gib) ?? 0 : null, "🔵");
  }
  if (scope.network === true) {
    metric("network", l.metrics.saturated, Array.isArray(byName.network_saturated_interfaces) ? byName.network_saturated_interfaces.length : null, "🔴");
    metric("network", l.metrics.updown, Array.isArray(byName[UPDOWN]) ? byName[UPDOWN].length : null, "🟠");
  }
  const metrics = l.metricsTitle + NL + NL + mdTable(l.metricHeaders, rows);
  const actions = l.actionsTitle + NL + NL + (items.length === 0 ? l.noActions : mdTable(l.actionHeaders, items.map((entry) => [l.priorities[entry.tier], DOMAIN_ICONS[entry.domain] + " " + DOMAINS.find((domain) => domain.domain === entry.domain).short[language], entry.target, entry.state, entry.action, entry.effect])));
  // The notable line of each domain: its first item in rank.
  const notable = (domain) => {
    const first = items.find((entry) => entry.domain === domain);
    return "> " + l.notable + " " + (first ? TIER_ICONS[first.tier] + " " + first.line.slice(first.line.indexOf("]") + 2) : l.nothing);
  };
  return { call, callText, metrics, actions, notable, aiTitle: l.aiTitle, description: l.calls[call] + " · " + l.callLine(tiers.risk, tiers.setup, tiers.saving) };
};

/**
 * The key actions without an AI answer: the first candidate of each domain, then the next in rank,
 * kept in rank order - the top five alone were all workloads on a tenant with many findings.
 */
const spreadPick = (candidates, count) => {
  const domainOf = (line) => line.slice(0, line.indexOf("]") + 1);
  const picked = [];
  for (const [index, line] of candidates.entries()) {
    if (picked.length < count && !picked.some((other) => domainOf(candidates[other]) === domainOf(line))) picked.push(index);
  }
  for (const [index] of candidates.entries()) {
    if (picked.length < count && !picked.includes(index)) picked.push(index);
  }
  return picked.sort((a, b) => a - b).map((index) => candidates[index]);
};

/** The resources the reports say can be freed, for under the key actions - from the data, not the AI. */
const resourcesLine = (byName, language, scope) => {
  const ko = isKorean(language);
  const parts = [];
  if (scope.kubernetes === true) {
    const after = Array.isArray(byName.k8s_rightsizing) ? byName.k8s_rightsizing : [];
    const nodes = after.filter((row) => (num(row.removable_nodes_after) ?? 0) > 0).map((row) => String(row["k8s.cluster.name"]) + " " + counted(row.removable_nodes_after, language, "machine"));
    if (nodes.length > 0) parts.push((ko ? "노드 " : "nodes ") + nodes.join(", ") + (ko ? " (Pod 요청 조정 후)" : " (after pod rightsizing)"));
    const billed = after.filter((row) => row.autopilot === true && (num(row.cpu_requests_change_mcores) ?? 0) < 0).map((row) => String(row["k8s.cluster.name"]) + " " + fmt(-num(row.cpu_requests_change_mcores)) + " mcores");
    if (billed.length > 0) parts.push((ko ? "Autopilot CPU 요청 " : "Autopilot CPU requests ") + billed.join(", "));
  }
  if (scope.disk === true) {
    const total = num(Array.isArray(byName.disk_underutilized) ? byName.disk_underutilized[0]?.total_reclaimable_gib : null);
    if (total !== null && total > 0) parts.push((ko ? "디스크 " : "disk ") + fmt(total) + " GiB");
  }
  return parts.length > 0 ? "**" + (ko ? "확보 가능 자원" : "Resources that can be freed") + ":** " + parts.join(" · ") : "";
};
`;
