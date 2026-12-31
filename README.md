# Ops Navigator

> 이전 이름은 Overview Dashboard(앱 id `my.overview.dashboard`)입니다. 0.0.149부터 앱 id가 `my.ops.navigator`로 바뀌어 새 앱으로 설치됩니다.

시스템이 어떻게 연결되어 있고 문제가 어디로 퍼지는지 보여 주고, 원인 분석을 AI에게 맡길 수 있는 Dynatrace AppEngine
앱입니다. 다섯 페이지로 구성됩니다.

| 페이지 | 경로 | 하는 일 |
| --- | --- | --- |
| **Blast radius** | `/blast-radius` (첫 화면) | Davis 문제 하나를 근본 원인 중심의 고리로 그려 영향 범위를 보여 줌 |
| **Topology** | `/topology` | 연결 관계를 세 가지 보기로 그림. 트래픽 맵(RUM → 서비스 → 워크로드·프로세스 → 인프라), 서비스 호출 흐름(Service flow), 서버·워크로드·프로세스 현황(Infra map) |
| **Starfield** | `/starfield` | 요청 하나하나를 별로 찍은 응답시간 산점도. 영역을 드래그해 트레이스를 엶 |
| **Security** | `/security` | 로그와 Application Security에서 찾은 보안 신호를 담당 그룹별로 모아 처리 상태를 남김. 지원이 끝나는 S/W도 보여 줌 |
| **Automation** | `/automation` | 운영에 바로 쓸 workflow 네 가지를 이 환경에 만듦. 인프라 최적화 리포트, 모닝 브리핑, 주간 보안 브리핑, 문제 → GitHub 이슈 |

AI 분석은 네 곳에서 씁니다. 답을 만드는 것은 모두 Dynatrace 안의 AI이고, 앱이 외부 AI로 데이터를 보내지 않습니다.

| 버튼 | 위치 | 하는 일 |
| --- | --- | --- |
| **Analyze problem** | Blast radius | Davis 문제의 원인을 Dynatrace Assist가 조회하며 분석 |
| **SRE agent로 분석** | Blast radius | 같은 질문을 내장 SRE agent가 분석하고 결과를 문제 주석으로 남김 |
| **Analyze with Assist** | Topology의 상세 패널 | 빨간 노드가 왜 빨간지, 앱이 모은 근거로 분석 |
| **Assist로 분석** | Security | 보안 신호가 공격인지 오탐인지, 성공했는지 분석 |

쿼리를 고치기 전에 [docs/dynatrace-query-notes.md](docs/dynatrace-query-notes.md)를 먼저 읽어 주세요.
에러 없이 틀린 숫자를 내는 플랫폼 동작과, 각 설계 결정의 근거(실측 수치 포함)가 정리되어 있습니다.
코딩 에이전트용 작업 규칙은 [AGENTS.md](AGENTS.md)에 있습니다.

## 소개 자료

[presentation/OpsNavigator소개.html](presentation/OpsNavigator%EC%86%8C%EA%B0%9C.html)에는 Ops Navigator가 왜 필요하고 무엇을 하는지 보여 주는 슬라이드형 소개 페이지가 있습니다.
이미지, 영상, 차트 라이브러리가 파일 하나에 모두 들어 있어서 인터넷 없이도 브라우저로 열 수 있습니다(글꼴만 기본 글꼴로 바뀝니다).

## 공통 기능

- **세그먼트:** Automation을 뺀 모든 페이지 상단에서 고릅니다. 엔티티 목록이나 Blast radius의 의존 관계 그래프처럼 좁히면
  안 되는 쿼리에는 적용하지 않습니다.
- **태그 필터:** Blast radius, Topology, Starfield에 있습니다. 여러 개를 고르면 **OR**로 묶입니다. 서비스 태그가 기준이며,
  Blast radius는 문제에 연결된 엔티티의 태그, Infra map은 호스트·노드·프로세스 그룹의 태그를 씁니다.
- 한 페이지에서 고른 세그먼트와 태그는 다른 페이지로 옮겨 가도 유지되고, 새로 고침하면 초기화됩니다.
- **자동 새로 고침:** Blast radius, Topology, Security에서 1분·5분·15분·1시간 간격을 고르면 다음 갱신까지 남은 시간이 표시됩니다.
- **다크 테마:** Dynatrace의 테마 설정을 따릅니다. 앱 버전은 모든 페이지의 오른쪽 위에 표시됩니다.
- **쿼리 오류와 잘린 결과를 숨기지 않습니다.** 쿼리 하나가 실패해도 나머지 화면은 나오고, 조회 상한에 닿은 결과는 배너로 알립니다.

### 관리자 설정

Settings 앱의 **Ops Navigator** 항목에서 이 환경의 모든 사용자에게 적용할 값을 정합니다. 앱 설정 쓰기 권한이 있는 사용자만 바꿀 수 있습니다.

| 설정 | 기본값 | 설명 |
| --- | --- | --- |
| Show the Starfield page | 켜짐 | 요청 이름과 소요 시간을 보여 주면 안 되는 환경에서는 끔 |
| Scan limit per query (GB) | 50 | Security 페이지의 쿼리 하나가 읽을 수 있는 양. 닿으면 그때까지 읽은 결과와 안내를 보여 줌 |
| Include /var/log/messages | 꺼짐 | "처음 보는 패턴 찾기"에 이 파일도 포함. 큰 환경에서는 읽는 양이 크게 늘어남 |
| Buckets holding the auth logs | 비어 있음(전체) | 인증 로그를 전용 버킷으로 모았다면 그 버킷만 읽어 비용을 줄임. 인증 로그가 있는 버킷을 모두 적어야 함 |

## Blast radius

![Blast radius 화면: 위는 시간대별 Problem 추이, 왼쪽은 문제 목록, 가운데는 근본 원인 중심의 고리 그래프, 오른쪽은 영향 사용자 수와 SRE agent 분석, 한글 Davis 분석](docs/images/blast-radius.png)

Davis 문제를 하나 고르면 근본 원인을 가운데 두고, 그것에 의존하는 서비스·프론트엔드·워크로드를 고리로
그립니다. 화면은 세 영역으로 나뉩니다. 위 스크린샷은 데모 환경(easyTravel)에서 찍은 것입니다.

**Problem 추이 (위)**

- 선택한 시간 범위에 시작된 문제 수를 시간대별 막대로 보여 줍니다. 진행 중은 빨간색, 종료는 회색으로 쌓습니다.
- 막대 단위는 시간 범위에 맞춰 1분에서 1일 사이에서 정해집니다(막대 100개 이하). 별도 쿼리 없이 목록이 받은
  문제로 세기 때문에, 목록의 상태·범주·검색 필터가 차트에도 그대로 적용됩니다.
- 차트를 확대(드래그·스크롤)하거나 이동하면 목록이 차트에 보이는 시간대로 좁혀집니다. 막대 툴팁의 "이 시간대 Problem만 보기"로도
  좁힐 수 있습니다. "해제"를 누르거나 시간 범위를 바꾸면 풀립니다.

**문제 목록 (왼쪽)**

- 선택한 시간 범위의 Davis 문제를 보여 줍니다. 정렬은 최신순(기본), 오래된 순, 영향 순(진행 중인 문제 먼저, 그다음 영향받은
  사용자와 엔티티가 많은 순) 중에서 고릅니다. 문제 ID, 제목, 엔티티 이름으로 검색할 수 있습니다.
- 진행 중(Open)과 종료(Closed), 범주(Availability, Error, Custom Alert 등)로 좁힐 수 있습니다.
- 태그 필터는 문제에 연결된 엔티티의 태그(`entity_tags`)로 목록을 좁힙니다. 자동 새로 고침 간격도 고를 수 있습니다.

**영향 그래프 (가운데)**

- 가운데가 근본 원인이고, 바깥 고리로 갈수록 그것에 의존하는 엔티티입니다.
- 빨간 노드와 선은 **Davis가 영향을 확인한** 엔티티입니다. 근본 원인에 의존하지만 Davis가 표시하지 않은
  엔티티는 흐리게, RUM 애플리케이션은 보라색, 실행 관계(runs on)는 점선으로 그립니다.
- 근본 원인이 호출하는 쪽에서 실패하고 있는 의존 서비스도 함께 그립니다. 영향받은 서비스 여러 개가 같은 의존 서비스를
  호출하면 점선 고리로 표시합니다. Davis가 지목한 서비스보다 원인에 더 가까울 수 있기 때문입니다.
- 근본 원인 없이 함께 일어난 이벤트(concurrent event)는 인과 관계가 없으므로 의존 관계를 펼치지 않습니다.
- 노드를 누르면 Dynatrace의 해당 엔티티 화면이 열립니다.

**문제 요약 (오른쪽)**

- Davis가 추정한 영향 사용자 수, 근본 원인, 지속 시간을 보여 줍니다.
- "Confirmed affected"는 Davis가 영향을 확인한 엔티티 수, "Exposed, not flagged"는 근본 원인에 의존하지만
  Davis가 표시하지 않은 엔티티 수입니다.
- **Davis 분석**은 문제의 구조화된 필드(근본 원인, 유형별 영향 엔티티, 사용자 수, 범위)로 만든 한글
  요약입니다. Davis 원문은 영어이고 tenant 안에는 번역 기능이 없습니다. 고객 문제 내용을 외부 번역기로
  보내지 않기 위해 이렇게 만들었고, 영어 원문은 "Davis 원문 보기"로 펼쳐 볼 수 있습니다.

**Analyze problem → Assist**

- **Analyze problem**을 누르면 이 문제의 정보로 만든 질문을 Dynatrace Assist에 보내 바로 실행합니다. 답변은 **판정**(무슨 일인지,
  영향, 원인, 조치)으로 시작하고, 실행한 확인, 시간순 경과, 근거, 재발 여부, 예방책이 이어집니다.
- 채팅에는 한 줄 질문만 보입니다. 분석 순서와 근거는 보이지 않는 보조 컨텍스트로 함께 전달됩니다. 답변 언어(한국어, English,
  Auto)는 버튼 옆에서 고르며, 브라우저에 기억됩니다.
- 분석 순서는 문제의 종류에 맞춰 달라집니다.
  - **서비스 문제:** 에러 로그부터 메트릭, 트레이스 순으로 봅니다. 실패는 엔드포인트별 건수와 함께 세고, 가장 안쪽 예외와 로그에서
    이유를 찾고, 누가 보낸 요청인지 확인합니다. 데이터베이스가 느려진 문제는 호출한 서비스의 스팬으로 분석합니다.
  - **웹 애플리케이션(RUM) 문제:** Davis가 지목한 액션과 지역·기기를 먼저 보고, 문제 전 시간과 비교합니다. 느린 응답과 백그라운드로
    멈춘 페이지, 한두 세션만의 지연을 구분하고, 백엔드 메트릭과 국가별 반복 시간대를 확인합니다.
- **New RUM 데이터가 있으면 New RUM만으로 판정합니다.** 없으면 Classic RUM을 쓰되, Grail에는 Classic RUM의 메트릭과 세션이 없어서
  Davis 이벤트에 적힌 수치와 백엔드 서비스로 분석합니다.
- **조회 비용:** `user.events`는 읽은 양만큼 과금되므로 메트릭을 먼저 보고, 지목된 액션만 필터로 걸러 읽습니다. 트래픽이 많은
  웹사이트의 RUM 문제 하나를 분석할 때 약 6 GB를 읽었습니다(1.1.12에서 잰 한 건).
- 질문에는 엔티티 ID를 쓰고 이름은 넣지 않습니다. 다만 Davis가 쓴 문제 제목과 설명, 로그 범위를 좁히는 데 필요한 Kubernetes
  네임스페이스와 워크로드 이름은 들어갑니다. 질문을 만드는 규칙은 [ui/app/problemAnalysis.ts](ui/app/problemAnalysis.ts)에
  있으며, 아래 SRE agent 분석도 같은 질문을 씁니다.
- Assist가 "쿼리를 실행할 수 없다"고 답하면 조회 도구가 없는 채팅 모드로 열린 것입니다. 새 대화로 다시 분석하세요.

**SRE agent로 분석 / 자동 분석 설정**

- **SRE agent로 분석**은 같은 질문을 Dynatrace 내장 SRE(incident) agent가 분석하게 합니다. 페이지가 요청
  비즈니스 이벤트를 보내면 **Analyze Problem (on demand)** workflow가 실행되고, 2~3분 뒤 결과가 오른쪽
  **SRE agent 분석**에 표시됩니다. 결과는 문제 주석으로 남아 Problems 앱에서도 보이며, 페이지는 이 주석을
  Grail에서 읽습니다. 실행할 때마다 AI 사용량이 듭니다.
- 상단 **자동 분석 설정**에서 workflow 두 개를 만듭니다. **on demand**는 위 버튼용(켜진 상태로 생성), **auto**는
  열린 지 10분 지난 ERROR/SLOWDOWN 문제를 자동으로 분석합니다(꺼진 상태로 생성). **만들기**를 누르면
  Workflows 앱이 정의가 채워진 상태로 열리고, 저장하면 만든 사람의 권한으로 실행됩니다. 켜기·끄기와
  삭제는 Workflows 앱에서 합니다. 사용자 정의 앱은 workflow를 직접 쓰거나 실행할 권한을 가질 수 없어서
  이렇게 나뉩니다.
- 내장 SRE Agent workflow와 auto workflow를 함께 켜면 문제마다 분석이 두 번 돕니다.
- **처음 만든 workflow는 권한 동의가 필요합니다.** Workflows 앱에서 두 workflow를 각각 열고 **Authorization
  settings**에서 **맞춤 선택**으로 아래 권한을 허용하세요. IAM 정책 추가는 필요 없습니다(일반 사용자 권한에 포함).
  `ai:operator:execute`, `mcp-gateway:servers:invoke`, `mcp-gateway:servers:read`, `document:documents:read`,
  `storage:buckets:read`, `storage:logs:read`, `storage:metrics:read`, `storage:spans:read`, `storage:events:read`,
  `storage:entities:read`, `storage:smartscape:read`, `storage:user.events:read`
  - `ai:operator:execute`가 없으면 SRE agent 단계가 "missing required scope"로 실패합니다.
  - 이것만 있고 나머지가 없으면 agent가 조회 도구 없이 "[PARTIAL]" 보고서를 씁니다. 페이지는 두 경우 모두 이 안내를 표시합니다.
  - "추천" 권한 묶음은 credential vault, API 토큰 등 관련 없는 권한 100개 이상을 요구하니 쓰지 마세요.
- 분석은 SRE agent 한 곳에서 합니다. 이 문제에 SRE agent 분석이 있으면 **Analyze problem** 버튼이 **Assist에서
  이어 묻기**로 바뀝니다. Assist를 판정 문장과 함께 열고, 질문은 사용자가 입력합니다(같은 문제를 다시 분석하지 않음).
- 새 템플릿 버전이 나오면 **업데이트**를 누르세요. 같은 workflow를 새 정의로 덮어쓰도록 Workflows 앱이 열립니다.
  사본이 생기면 패널의 **이전 버전 / 사본** 목록에서 열어 지우세요. 앱은 workflow를 지울 권한이 없습니다.

## Topology

![Application topology 화면: 요약 타일과 트래픽 맵의 Overview. RUM 애플리케이션, 서비스, 워크로드·프로세스, 인프라의 모든 노드를 네 열의 블록으로 그리고, 문제가 열린 호스트는 빨간색으로 표시](docs/images/overview.png)

위에는 요약 타일이 있고, 아래는 세 가지 보기 중 하나입니다. 타일은 RUM 애플리케이션, 서비스, 워크로드·프로세스, 인프라, 문제의
수와 그중 문제가 열린 수를 보여 줍니다. 타일을 누르면 해당 Dynatrace 앱이 열리고, 실행한 DQL도 볼 수 있습니다.

| 보기 | 주소 | 답하는 질문 |
| --- | --- | --- |
| **트래픽 맵** | `/topology` | 사용자 요청이 어느 서비스를 거쳐 어느 서버까지 가는가 |
| **Service flow** | `/topology?view=flow` | 서비스끼리 어떤 순서로 호출하고, 어디가 실패하거나 느린가 |
| **Infra map** | `/topology?view=infra` | 서버·워크로드·프로세스 중 어디가 한계에 가까운가 |

세 보기 모두 확대·이동과 전체 화면을 지원합니다. 노드를 고르면 옆에 상세 패널이 열리고, 다른 보기의 같은 대상으로 넘어갈 수 있습니다.

### 트래픽 맵

RUM 애플리케이션 → 서비스 → Kubernetes 워크로드 / 프로세스 그룹 → 인프라의 네 열로 그립니다.

- **캔버스 세 가지:** **Overview**(기본)는 모든 노드를 작은 블록으로 한 화면에 담습니다. **Fit to width**는 이름과 수치가 있는 상자로
  그립니다. **Top N**은 열마다 상위 노드만 골라 트래픽을 입자가 흐르는 띠로 그립니다.
- 노드와 요청량은 메트릭에서, 관계는 Smartscape와 기존 엔티티 모델에서, 문제는 `dt.davis.problems`에서 가져옵니다.
- Pod는 소속 워크로드 단위로 묶습니다. Kubernetes 밖의 서비스는 실행 중인 프로세스 그룹과 그 호스트로 잇습니다. AWS Fargate는
  컨테이너 태스크를 서버로 그립니다.
- RUM 애플리케이션과 연결되지 않은 진입 서비스는 Top N에서 점선으로 그린 **External callers** 노드에서 트래픽을 받습니다. 화면 표시용
  가상 노드이며 모니터링 대상 엔티티가 아닙니다.
- Classic RUM 애플리케이션도 그립니다. Grail에 요청 메트릭이 없어서 요청량은 표시하지 않습니다.
- **연결되지 않은 노드**도 기본으로 보여 줍니다. 인프라 전용 모드의 호스트처럼 연결이 없는 이유를 아는 경우에는 상세 패널에 적습니다.
- 열린 문제가 있는 노드와 워크로드는 빨갛게 그리고, 맵에 그릴 수 없는 대상의 문제는 따로 목록으로 알려 줍니다.
- **Selected path only**는 고른 노드가 지나는 경로만 남깁니다.
- 타일은 tenant의 **전체 인벤토리**를, 맵의 선은 확인된 **관계**만 보여 줍니다. 두 숫자가 다른 것은 정상입니다.

### Service flow

![Service flow 화면: easyTravel의 RUM 애플리케이션에서 진입 서비스를 거쳐 호출 깊이 4까지 이어지는 서비스 호출 관계. 호출 관계가 없는 서비스는 흐리게 표시](docs/images/service-flow.png)

모든 RUM 애플리케이션과 서비스의 호출 관계를 호출 깊이 순으로 왼쪽에서 오른쪽으로 그립니다.

- **시작점:** 전체, RUM 애플리케이션 하나, 서비스 하나 중에서 고릅니다.
- **빨간색 기준:** 실패율(기본 5%), 응답 시간 p50(기본 500 ms)이나 p95(기본 1,000 ms), 열린 문제 중에서 고르고 임계값을 바꿉니다.
  선택은 브라우저에 기억됩니다.
- **Overview**와 **Fit to width** 캔버스가 있습니다. **Hide idle**(분당 0.1건 미만), **Hide no-call services**, **Selected path only**로
  줄여 볼 수 있습니다.
- 데이터베이스와 외부 서비스 호출도 나옵니다. 선에는 호출량을 표시하지 않습니다.

### Infra map

![Infra map의 Servers 층: 호스트와 Kubernetes 노드를 클러스터와 가용 영역별 상자에 담고 평균 CPU 사용률을 막대로 표시](docs/images/infra-map.png)

모든 서버·워크로드·프로세스를 블록으로 그리고 묶음별 상자에 담습니다. 세 층 사이에서는 선택이 이어집니다. 서버를 고르고 층을 바꾸면 그
서버의 워크로드나 프로세스만 보입니다.

| 층 | 대상 | 묶는 기준 | 빨간색 기준(기본값) |
| --- | --- | --- | --- |
| **Servers** | 호스트, Kubernetes 노드, Fargate 태스크 | 클러스터, 호스트 그룹, 가용 영역, OS, 태그 | CPU 80%, 메모리 90%, 디스크 90%, 열린 문제 |
| **Kubernetes** | 워크로드(사용량을 자기 제한과 비교) | 네임스페이스, 클러스터, 종류 | 메모리 90%, CPU 90%, 부족한 Pod, 열린 문제 |
| **Processes** | Kubernetes 밖의 프로세스 그룹 | 기술(Java, nginx 등), 서버의 묶음이나 태그 | 서버 전체의 CPU 50%, 메모리 50%, 열린 문제 |

한 번에 한 가지 기준을 고르고 임계값을 바꿀 수 있습니다. **Red only**는 빨간 블록만 남기고, 시스템 네임스페이스나 OS·에이전트 프로세스는
스위치로 숨깁니다.

### 상세 패널과 Analyze with Assist

- 상세 패널에는 종류에 맞는 수치(응답 시간, 실패율, CPU·메모리와 요청·제한, 디스크, 네트워크, 사용자와 오류)와 Dynatrace 링크가 나옵니다.
- 트래픽 맵의 서비스와 호스트에는 **Davis 예측**이 있습니다. 지난 24시간으로 앞으로 3시간의 요청량이나 CPU를 예측합니다.
- 노드가 빨간색이면 패널이 어떤 기준을 얼마나 넘었는지 먼저 말해 줍니다. 요청이 적으면 "작은 표본"이라고 표시합니다.
- **Analyze with Assist**는 서비스, 호스트, 프로세스 그룹, 워크로드, RUM 애플리케이션에서 쓸 수 있습니다. 누르면 앱이 이전 구간과의
  비교, 엔드포인트, 호출 대상, 실패한 스팬, 에러 로그 수, 자원, 최근 7일의 문제를 모아 Assist에 넘깁니다.
- 실패가 한 건뿐이어도 예외, 스택 트레이스의 애플리케이션 코드 위치, 트레이스 경로, 로그까지 확인합니다. 에이전트가 없는 외부 서비스와
  데이터베이스는 호출한 쪽의 스팬으로 봅니다.
- 이 분석은 버튼을 누를 때만 raw span과 로그를 읽습니다. 요청이 많은 외부 서비스 하나에서 스팬 조회에 약 0.6 GB를 읽었습니다.

## Starfield

![Starfield 화면: 최근 10분의 요청 5,454건을 별로 찍은 응답시간 산점도(로그 축). 위쪽은 8초 초과 띠, 오른쪽은 분포 막대와 p50·p95·p99·평균선](docs/images/starfield.png)

선택한 시간 창의 요청을 별 하나씩으로 찍습니다. 가로축은 요청이 끝난 시각, 세로축은 걸린 시간입니다.
영역을 드래그하면 그 안의 요청 목록이 나오고, 각 트레이스를 Distributed Tracing 앱의 새 탭으로 엽니다.

- **별:** 크고 밝을수록 더 많은 요청을 대표합니다(샘플링 가중치). 실패는 붉은 십자로 그립니다. 별이 몰린
  구간은 하얗게 번지지 않도록 밝기를 줄입니다.
- **Y 최대와 초과 띠:** Y 최대(500 ms~32초)보다 느린 요청은 차트 위의 얇은 띠에 건수로 모입니다. 띠를
  드래그하면 그 요청들이 목록에 나옵니다. 세로축은 선형(기본)과 로그 중에서 고릅니다.
- **Y 최소:** 느린 구간을 넓혀 볼 때 씁니다(0~4초). 더 빠른 요청은 그리지 않고, 몇 건을 숨겼는지(실패 포함)
  제목 아래에 표시합니다. 다시 조회하지 않으며, 평균과 백분위는 계속 창 전체 기준입니다.
- **분포 막대:** 오른쪽 막대는 높이별 요청 분포입니다. p50·p95·p99(금색 점선)와 평균(하늘색 실선)을 함께
  그립니다. 모두 트레이스 기반 **추정치**입니다. 정확한 값은 서비스 메트릭이 기준입니다.
- **가장 느린 1% 보기:** 드래그하지 않고도 가장 느린 1%의 요청을 목록에 올립니다.
- **선택한 요청 표:** 열 너비를 조정할 수 있습니다. 샘플링 열은 기본으로 숨겨져 있고, 열 설정에서 켜면
  "저장 1/n"(에이전트가 저장하지 않음)과 "읽기 1/n"(저장되어 있지만 이 화면이 읽지 않음)을 구분해 보여 줍니다.
- **시간 범위:** 최근 5/10/15분 프리셋이나 임의의 범위를 고릅니다. 트레이스 보존 기간보다 오래된 날짜는
  고를 수 없습니다. 15분이 넘는 범위를 고르면 그 기간 전체의 **개요 띠**(서비스 메트릭의 요청 수, p95,
  평균)가 나오고, 클릭·드래그·← → 키로 그릴 15분 구간을 고릅니다.
- **요청이 많은 창:** 조회 상한(25,000건)을 넘는 창은 트레이스를 1/10, 1/100처럼 **창 전체에서 고르게**
  읽습니다. 차트 위 파란 안내에 비율이 표시됩니다.
- **느린 요청과 실패한 요청은 줄이지 않습니다.** 요청이 많은 창에서 나머지 트레이스는 1/10, 1/100처럼 고르게
  읽지만, 가장 느린 1%와 실패한 요청은 이 비율을 적용하지 않고 저장된 것을 모두 읽습니다. 장애 분석에 가장
  중요한 요청이기 때문입니다. 단, 에이전트가 저장 단계에서 걸러 낸 트레이스는 기록이 없어 표시할 수 없고,
  두 요청을 합쳐 25,000건을 넘으면 최신 기록만 남습니다.
- **Live:** 30초 / 1분 / 5분 간격으로 최근 2분을 다시 읽어 이어 붙입니다. 영역을 선택하거나 브라우저 탭이
  숨겨지면 멈추고, 돌아오면 빈 구간 없이 따라잡습니다. 끝 시각이 "지금"인 범위에서만 켤 수 있습니다.
- **언어:** 화면 문구는 Dynatrace 사용자 언어 설정을 따릅니다. 한국어면 한글, 그 밖에는 영어입니다.
  문구는 [ui/app/starfieldText.ts](ui/app/starfieldText.ts)에 모여 있습니다.

관리자는 이 페이지를 [설정](#관리자-설정)에서 숨길 수 있습니다.

### Starfield 조회 비용

이 앱에서 raw span을 계속 읽는 페이지는 Starfield뿐입니다(노드 분석은 버튼을 누를 때만 읽습니다). 트레이스 조회는 스캔한 양만큼 "Traces - Query"로
과금되므로 다음을 알아 두세요. 수치는 한 tenant에서 실측한 값입니다.

- 10분 창을 한 번 읽으면 약 0.5 GiB를 스캔합니다.
- Live는 갱신마다 약 0.1 GiB를 스캔합니다. 간격은 30초, 1분, 5분 중에서 고르고, 탭이 숨겨지면 갱신을 멈춥니다. Live를
  끄는 것은 사용자 몫입니다.
- 개요 띠, 보존 기간, 사전 측정 조회는 메트릭이나 시스템 테이블을 읽거나 1/100만 읽어서 거의 비용이 없습니다.

#### Live 최대 비용 (list price)

브라우저 탭 하나를 화면에 띄운 채 24시간 Live를 켜 둘 때의 상한입니다. 단가는
[Rate Card](https://www.dynatrace.com/pricing/rate-card/)의 Traces Query **GiB 스캔당 $0.0035**입니다.

| 하루 span 스캔량 | 30초: 일 | 30초: 월 | 1분: 일 | 1분: 월 | 5분: 일 | 5분: 월 |
| --- | --- | --- | --- | --- | --- | --- |
| 100 GiB | $1.71 | $51.24 | $0.85 | $25.62 | $0.17 | $5.12 |
| 500 GiB | $8.54 | $256 | $4.27 | $128 | $0.85 | $25.62 |
| 1,000 GiB | $17.08 | $512 | $8.54 | $256 | $1.71 | $51.24 |
| 5,000 GiB | $85.40 | $2,562 | $42.70 | $1,281 | $8.54 | $256 |
| 10,000 GiB | $171 | $5,124 | $85.40 | $2,562 | $17.08 | $512 |

```text
일 비용 = 하루 span 스캔량(GiB) ÷ 1440 × 2 × 1.22 × 하루 갱신 횟수 × $0.0035
하루 갱신 횟수: 30초 = 2,880회, 1분 = 1,440회, 5분 = 288회 / 월 = 30일
```

- **하루 span 스캔량**은 저장된 span 전체가 아니라 Starfield 조회가 읽는 양을 하루로 환산한 값입니다. 피크 시간대에
  Starfield를 열어 10분 창을 **전부 읽은** 조회의 스캔량(GiB)에 144를 곱합니다. 한 tenant의 실측은 약 107 GiB였고,
  이때 30초 Live는 하루 약 $1.84, 월 약 $55입니다.

  ```dql
  fetch dt.system.query_executions, from: now()-1d
  | filter table == "spans" and client.application_context == "my.ops.navigator" and sampling_ratio == 1
  | fields query_start, scanned_gib = toDouble(scanned_bytes) / 1073741824, query_string
  | sort scanned_gib desc
  | limit 5
  ```

- **1.22**는 갱신 때 2분 전체 읽기에 1/10 읽기가 더해지는 몫으로, 한 tenant의 실측값입니다. 전부 읽는 창은 1.0입니다.
- 표는 피크 속도가 24시간 이어진다고 가정한 상한입니다. 탭 수만큼 늘어나고, 탭이 숨겨지면 비용이 나가지 않습니다.
  처음 한 번 읽는 비용은 작아서 뺐습니다.
- list price 기준이라 실제 금액은 계약 단가에 따라 다릅니다. `@dynatrace.com` 계정의 조회에는 billing 이벤트가 없었고,
  고객 계정의 과금은 아직 확인하지 못했습니다. 위 금액은 고객 계정이면 과금된다고 보고 계산했습니다.

## Security

![Security 화면: 신호 분류별 타일, 담당 그룹별 현황, 심각도순 신호 표, 오른쪽의 Dynatrace 보안 앱 링크](docs/images/security.png)

웹 접근 로그, Windows 보안 로그, Linux 인증 로그와 Dynatrace Application Security에서 확인이 필요한 신호를 찾아, 담당 그룹별로
모아 보여 줍니다. 기본 기간은 6시간입니다.

### 찾는 신호

| 분류 | 신호 |
| --- | --- |
| 웹 공격 시도 | 공격 도구(sqlmap, nikto, nuclei 등), 인젝션·경로 조작, 민감 파일 탐색, DB 쿼리를 깨뜨린 요청, 웹셸 의심 |
| 접근 거부 | 한 IP가 반복해서 받은 401/403 |
| 로그온 | Windows·SSH 로그온 실패, 한 IP의 여러 계정 무작위 대입, 외부 IP의 SSH 로그온 성공, 계정 잠금, root 직접 로그온, sudo 거부, 인증 로그에 들어온 공격 문자열 |
| 계정·권한 | 계정 생성·활성화, 암호 재설정, 권한 그룹에 구성원 추가, Linux 계정·그룹 변경 |
| 시스템 변경 | 감사 로그 삭제, 서비스 설치, 예약 작업 생성, 코드 무결성 실패, 처음 보는 로그 패턴, 새로 로그를 보내기 시작한 Windows 서버 |
| Application Security | 애플리케이션 공격, 취약한 라이브러리, Kubernetes 노드 취약점, 다른 보안 제품의 탐지. 이 기능을 쓰는 환경에서만 나옴 |

- 심각도는 높음·중간·낮음입니다. 내부 IP의 접근 거부, 모두 거부된 탐색, 평소에도 있던 Windows 이벤트처럼 위험이 낮은 것은 한 단계 낮춥니다.
- **성공 흔적:** 시도에 그치지 않고 통한 것으로 보이는 신호에 표시하고, 같은 심각도 안에서 맨 위에 둡니다.
  - 공격 문자열을 보낸 출발지가 DB 문법 오류를 냈거나, 외부의 한 출발지가 10번 이상 쿼리를 깨뜨림
  - 업로드·이미지 폴더의 스크립트가 2xx로 응답함(사이트의 기본 페이지는 제외)
  - 같은 IP가 5번 이상 실패한 뒤 SSH 로그온에 성공함
- **출발지 IP:** 로드밸런서 뒤의 서버는 X-Forwarded-For(XFF)에서 실제 접속자를 찾습니다. 사설 IP 뒤에 공인 IP가 있으면 공인 IP를 씁니다.
  XFF에 IP가 3개 이상이면 상세 화면에 전체를 보여 줍니다. 앞의 값은 보낸 쪽이 위조할 수 있으니, 차단 전에 오른쪽 값을 확인하세요.
- DB 문법 오류는 오류를 접근 로그에 남기는 서버(IIS의 ASP)에서만 보입니다. 요청 본문은 로그에 없습니다.
- 2xx로 응답했어도 없는 경로에 늘 주는 기본 페이지면 "파일이 내려간 것"으로 보지 않습니다.
- 라이브러리 취약점은 Davis의 평가(공개된 공격 코드, 취약한 함수 사용, 외부 노출)를 함께 봅니다.
- 앱이 모르는 종류의 신호도 버리지 않고 "기타 보안 신호"로 보여 줍니다.

### 신호를 처리하는 순서

1. **담당 기준**을 고릅니다. 호스트 그룹이나 호스트 태그로 묶고, 값이 없는 호스트에 쓸 두 번째 기준도 정할 수 있습니다. **내 담당 그룹**을
   고르면 그 그룹만 보입니다.
2. 신호를 누르면 이유, 조치, 근거 로그가 나옵니다. 여기서 이어서 조사합니다.
   - **Investigations에서 조사:** 준비된 쿼리를 설명 주석과 함께 Investigations로 넘깁니다. 쿼리 하나씩 노트북에서 열 수도 있습니다.
   - 취약점은 **Vulnerabilities 앱**의 해당 항목으로 열리고, 버전과 애플리케이션 단위의 업그레이드 목록이 함께 나옵니다.
   - **IP 행적 보기:** 신호의 모든 IP(최대 50개)를 한 번에 읽어, IP별 요약과 각 IP가 신호 앞뒤 6시간 동안 여러 서버에서 한 요청과 로그온을 시간순 표로 보여 줍니다. 별도 시트로 열리고, 누를 때만 로그를 읽습니다.
   - **Assist로 분석:** 근거를 모으고 IP, URL 쿼리 문자열, 이메일을 가린 뒤 공격·스캔·오탐 여부, 성공 여부, 조치를 묻습니다.
3. **처리 상태**(확인, 조치 중, 조치 완료, 정상)와 메모를 남깁니다. 이 환경의 모든 사용자에게 보이고, 바꿀 때마다 Grail에 이력이
   한 건 남습니다(bizevents, 기본 보존 35일). 처리한 신호가 다시 잡히면 "다시 발생"으로 표시합니다.

**처음 보는 패턴 찾기**는 버튼을 누를 때만 실행합니다. 인증 로그의 메시지 형태와 Windows 이벤트를 앞 기간과 비교해, 없던 것과 5배
이상 늘어난 것을 찾습니다. 비교 기준을 저장해 두므로 다음부터는 새로 쌓인 시간만 읽습니다.

### S/W 수명주기

지금(최근 30분) 실행 중인 런타임과 호스트 OS 가운데 지원이 끝났거나 1년 안에 끝나는 것을 보여 줍니다. 로그를 읽지 않습니다.

- 끝났으면 높음, 6개월 안이면 중간, 1년 안이면 낮음입니다.
- 대상은 Java(배포사별), .NET, Node.js, Python, PHP, Tomcat, nginx, Apache HTTP Server와 Linux·Windows Server입니다. 버전을 알 수
  없는 런타임은 "버전 미상"으로 표시합니다.
- 기준일은 [endoflife.date](https://endoflife.date)에서 일주일마다 받습니다. 외부 연결을 제한하는 환경이면 Settings → General →
  External requests에 `endoflife.date`를 추가하세요. 받지 못하면 앱에 내장된 표로 판정하고 그렇게 표시합니다.

### Security 조회 비용

로그 조회는 읽은 양만큼 과금됩니다. 로그가 많은 한 환경에서는 6시간 기준으로 약 31 GB를 읽었습니다.

- 상단에 쿼리별로 읽은 양이 나옵니다. 쿼리당 상한은 [관리자 설정](#관리자-설정)에서 정합니다.
- 웹 접근 로그는 파일 이름을 먼저 찾아 그 파일만 읽습니다. 6시간이 넘는 기간은 표본으로 읽으므로 건수가 추정치이고, 몇 번뿐인 시도는
  빠질 수 있습니다.
- 인증 로그를 OpenPipeline에서 전용 버킷으로 모으고 관리자 설정에 적으면 읽는 양이 줄어듭니다.

## Automation

![Automation 화면: Infrastructure Optimization 카드와 Problem → GitHub Issue 카드. 이 환경에 만들어진 workflow의 상태(Draft, Private), 템플릿 버전, 저장된 설정, 마지막 실행 결과와 최근 리포트 링크](docs/images/automation.png)

운영에 바로 쓸 수 있는 Dynatrace workflow를 이 환경에 만드는 페이지입니다. 카드는 네 개입니다.

| 카드 | 실행 | 결과 |
| --- | --- | --- |
| [Infrastructure Optimization](#infrastructure-optimization) | 스케줄을 직접 지정 | 비용을 줄이고 위험을 낮추는 인프라 리포트 |
| [모닝 브리핑](#모닝-브리핑) | 매일 정한 시각 | 어제 하루의 시스템 상황 |
| [Security Briefing](#security-briefing) | 매주 정한 요일·시각 | 지난 7일의 보안 신호와 리뷰 안건 |
| [Problem → GitHub Issue](#problem--github-issue) | 오류 문제가 열릴 때 | 분석과 에러 로그를 담은 GitHub 이슈 |

카드에는 이 환경에 이미 만들어진 workflow의 상태(Draft/Deploy, Private), 템플릿 버전, 저장된 설정, 마지막 실행 결과, 최근 결과 링크가
나옵니다. 템플릿이 새 버전이면 **새 버전으로 다시 만들기**(예: v30로 다시 만들기)가 나타납니다. 모든 workflow는 **Draft**로 저장되므로 **Run**으로 시험한 뒤
**Deploy**해야 자동으로 실행됩니다.

### Infrastructure Optimization

**Infrastructure Optimization**은 Kubernetes, 호스트, 디스크, 네트워크 사용률을 조회해 비용을 줄이고 위험을
낮추는 최적화 리포트를 만들고, Dynatrace 생성형 AI가 핵심 조치를 요약합니다. Dynatrace의 Infrastructure
Optimization Agent 템플릿을 바탕으로 쿼리와 리포트를 고친 것입니다.

#### 만드는 법

1. **분석 범위**를 고릅니다. 페이지가 영역마다 최근 하루 데이터가 있는지 미리 확인합니다. 데이터가 없는 영역은
   경고가 표시되고, 고르면 리포트에 "수집하지 못함"으로 나옵니다. 네트워크는 네트워크 장비 extension이 있어야 합니다.
2. **결과 전달**을 하나 이상 고릅니다.
   - **이메일:** 모든 리포트를 묶은 메일 한 통을 보냅니다. 제목 앞에 tenant ID가 붙습니다.
   - **노트북:** 모든 리포트와 원본 데이터 쿼리를 담은 노트북 하나를 만듭니다.
   - 둘 다 고르면 노트북을 먼저 만들고, 메일 맨 위에 그 링크를 넣습니다.
3. 이메일이면 받는 사람(To, CC, BCC)을 넣고, **리포트 언어**(한국어/영어)를 고릅니다.
4. **워크플로 만들기**를 누르면 Workflows 앱이 새 탭에서 정의가 채워진 상태로 열립니다. 거기서 저장합니다.

#### 만든 뒤 할 일

- 저장하면 만든 사람의 권한으로 실행되는 **Private** workflow가 됩니다. 공유하려면 Workflows 앱에서 Public으로 바꾸세요.
- 저장한 workflow는 **Draft**입니다. Draft에서는 스케줄 트리거가 동작하지 않습니다. **Run**으로 한 번 시험해 본 뒤
  트리거를 일간·주간 스케줄로 바꾸고 **Deploy**하세요.
- 첫 실행 때 이 앱이 만든 **이전 버전** workflow를 휴지통(Trash)으로 옮깁니다. 30일 안에는 복원할 수 있습니다.
  Dynatrace 원본 템플릿과, 같은 버전으로 더 만든 workflow는 그대로 둡니다.
- 범위, 전달 방식, 언어, 수신자는 workflow의 **Input**(`scope`, `delivery`, `language`, `emails`)에 들어 있습니다.
  다시 만들지 않고 Input만 바꿔도 됩니다.
- Authorization settings를 **맞춤 선택**으로 제한했다면 다음 권한을 허용하세요.
  `storage:buckets:read`, `storage:metrics:read`, `storage:entities:read`, `storage:smartscape:read`,
  `davis-copilot:conversations:execute`, `email:emails:send`, `document:documents:write`,
  `automation:workflows:read`, `automation:workflows:write`

#### 동작 방식

![Workflow 구성: 쿼리 10개가 동시에 실행되고, rank_actions, summary_prompt, publish_notebook, compose_email, email_report 순으로 이어짐](docs/images/automation-workflow.png)

```text
쿼리 10개 (동시에 실행)
  → rank_actions      쿼리 결과로 조치 후보를 우선순위대로 만듦 (위험 먼저, 다음은 절감)
  → summary_prompt    AI가 후보 중 3~5개를 골라 핵심 요약으로 씀
  → publish_notebook  리포트와 표를 쿼리 결과로 만들어 노트북으로 저장
  → compose_email     같은 내용으로 메일 본문 작성 → email_report로 보냄
```

- **리포트 본문과 표는 쿼리 결과로 만듭니다.** 개요, 클러스터별 노드 수, 우선순위, 참고 문구와 데이터 표, 각 판정
  유형의 의미 설명은 고정 문장에 쿼리 값을 넣은 것입니다. 실행할 때마다 같은 기준과 같은 표현으로 나옵니다.
- **AI는 핵심 요약만 씁니다.** `rank_actions`가 숫자까지 넣어 만든 후보 목록에서만 고르고, 원본 데이터는 받지
  않습니다. AI 단계가 실패해도 리포트는 나오며, 이때는 후보를 영역마다 하나씩 그대로 보여 줍니다.
- 쿼리 하나가 실패해도 나머지 리포트는 나오고, 실패한 부분은 "데이터를 가져오지 못했습니다"로 표시됩니다.
- 실행 한 번에 AI 호출은 1회입니다. 쿼리는 메트릭과 엔티티만 읽고 raw span이나 로그는 읽지 않습니다.
  diw85600 기준으로 실행 시간은 약 25초입니다.

#### 분석 기준

| 영역 | 데이터 | 기준 |
| --- | --- | --- |
| Kubernetes 클러스터 | 7일, 시간별 합계의 p95 | 필요 노드 수 = 요청 합계 ÷ (노드당 할당 가능량 × 0.85), 올림. CPU와 메모리 중 큰 쪽이 최소 노드 수입니다. 사용량으로는 정하지 않습니다. 최소보다 노드가 많으면 축소 가능, 적으면 확장 필요. GKE Autopilot(노드 유형 ek-*)은 노드를 GKE가 관리하므로 노드 수를 판단하지 않고, 과금 기준인 Pod 요청의 현재·권장 합계만 보여 줍니다. 자리 확보용 balloon Pod(gke-system-balloon-*)는 요청만 있고 사용이 없어 모든 계산에서 빼고 양만 참고에 적습니다 |
| Kubernetes 워크로드 | 7일 p95, Pod 하나 기준(컨테이너 합계). CPU 사용량은 10분 평균, 메모리는 가장 바쁜 Pod의 10분 최대값 | 아래 표 참고. 컨트롤러가 없는 Pod, 정적 Pod, 플랫폼이 관리하는 워크로드(kube-system, gke-* 네임스페이스)는 개수만 세고 권고하지 않습니다 |
| Pod 최적화 후 | 위 권장 요청 × 레플리카 수 | 분석한 워크로드의 요청을 모두 권장값으로 바꿨을 때의 요청 합계와 노드 수 |
| 호스트 | 30일 p90. CPU 피크(1시간 최대값), CPU 지속(30분 평균), 메모리(1시간 최대값) | 줄이는 판단은 피크로, 늘리는 판단은 지속 부하로 합니다. 미사용 추정: CPU 피크 < 10%, 메모리 < 30%. 과다 프로비저닝: CPU 피크 < 30%, 메모리 < 50%. 과소 프로비저닝: CPU 지속 > 80%, 메모리 < 85%. 짧은 피크: CPU 피크 > 80%인데 지속 ≤ 80% (배치·예약 작업). Kubernetes 노드는 클러스터 단위로 판단합니다. 최근 24시간 데이터가 없는 호스트는 교체·종료된 것으로 보고 권고하지 않습니다 |
| 디스크 | 30일, 50 GiB 이상, 최근 24시간 데이터가 있는 호스트 | 과다 사용: 최대 사용률 > 95%. 과소 사용: 최대 사용률 < 50%. 권장 크기 = 30일 최대 사용량 × 1.3(10 GiB 단위 올림, 최소 20 GiB). 마운트와 크기가 같은 디스크는 한 그룹으로 묶음. 컨테이너 파일시스템(overlay, kubelet·containerd 볼륨)은 제외 |
| 네트워크 | 포화: 7일 p95. Up/Down: 현재 상태 | 포화: 트래픽이 인터페이스 속도의 85% 이상. Up/Down: 관리 상태 up, 동작 상태 down |

워크로드의 판정 유형과 권장값입니다. 요청과 제한은 서로 따로 권고합니다. 워크로드마다 가장 급한 유형 하나를
표시하지만, 권장 요청과 권장 제한은 둘 다 보여 줍니다.

| 유형 | CPU | 메모리 |
| --- | --- | --- |
| OOMKill 발생 | - | OOMKill이 있음 → 제한 = max(제한, 작업 세트, 요청) × 1.5 |
| 제한 증가 필요 | 스로틀링이 있고 사용량 > 제한의 90% → 제한 = max(사용량, 요청) × 1.5 | 작업 세트 > 제한의 90% → 제한 = max(작업 세트, 요청) × 1.5 |
| 제한 미설정 | - | 제한 없음 → 제한 = max(작업 세트, 요청) × 1.5 |
| 요청 미설정 / 요청 증가 필요 | 요청 없음 또는 사용량 > 요청 → 요청 = 사용량 × 1.2 (최소 50 mcores) | 요청 없음 또는 작업 세트 > 요청 → 요청 = 작업 세트 × 1.2 (최소 64 MiB) |
| 요청 감소 가능 | 요청 > 사용량 × 2 → 요청 = 사용량 × 1.2 | 요청 > 작업 세트 × 1.5 → 요청 = 작업 세트 × 1.2 |
| 제한 감소 가능 | 스로틀링 없고 제한 > 사용량 × 3 → 제한 = max(사용량 × 2, 요청, 100 mcores). 선택 사항 | 제한 > 작업 세트 × 2.5 → 제한 = max(작업 세트 × 2, 요청). 메모리 오버커밋을 줄임 |

- 제한 공식의 "요청"은 권장 요청이 있으면 그 값, 없으면 현재 요청입니다. 권장값은 CPU는 10 mcores, 메모리는 16 MiB 단위로 올림합니다.
- 스로틀링은 CPU 제한에서만 생기고, CPU 때문에 축출되지는 않습니다. 요청과 제한이 같은 설정(Guaranteed QoS)은
  문제로 보지 않습니다.
- 일부 컨테이너에만 제한이 있는 Pod는 제한을 판단하지 않습니다. 이름 없는 컨테이너 시계열(init 컨테이너)은 계산에서 뺍니다.
- 각 판정 유형의 의미 문장은 [ui/app/infraReportText.ts](ui/app/infraReportText.ts)의 `MEANINGS`에 있습니다.

#### 리포트 읽는 법

- **값은 Pod 하나 기준입니다.** 워크로드 표의 사용량, 요청, 제한, 권장값은 모두 레플리카 하나(컨테이너 합계)의
  값이고, Pod 수는 따로 표시합니다. 권장값 칸의 **유지**는 현재 설정을 그대로 두라는 뜻입니다.
- **⚠ 데이터 점검:** 쿼리 결과끼리 맞지 않는 값이 있을 때 표 위에 나옵니다. 예를 들어 권장 방향이 유형과 반대이거나,
  개수 합계가 맞지 않거나, 두 쿼리의 노드 수가 다를 때입니다. 쿼리 오류일 수 있으니 조치 전에 원본 데이터를 확인하세요.
- **⚠ 숫자 검사:** 핵심 요약에 쓰인 숫자가 데이터에 없으면 그 숫자에 표시하고 목록으로 보여 줍니다. AI가
  계산하거나 옮겨 적다 틀린 값일 수 있으니 표의 값으로 확인하세요.
- 금액은 쓰지 않습니다. 절감은 줄일 수 있는 노드 수, 회수 가능한 GiB, 권장 요청·제한으로만 표시합니다.
- **판단 기준:** 영역마다 리포트 끝에 그 영역을 어떻게 판단했는지 쉬운 말로 적습니다. p90·p95의 뜻, 피크와
  평균 중 무엇으로 판단했는지, 임계값이 들어 있습니다.

#### 템플릿을 고칠 때

- 쿼리는 [infra-queries/](infra-queries/)에 파일 하나씩 있습니다. 고친 뒤 `npm run gen:infra-queries`로
  [ui/app/infraOptimizationQueries.ts](ui/app/infraOptimizationQueries.ts)를 다시 만드세요. 이 파일은 직접 고치지 않습니다.
- push 전에는 `npm run test:infra -- --live <dtctl context>`를 쓸 수 있는 tenant마다 실행하세요. 각 tenant의 쿼리
  결과를 저장해(`infra-tests/fixtures/`, git 제외) 데이터 점검, 두 언어의 리포트 렌더링, 합성 데이터 세트,
  과거 숫자 오류 사례를 확인합니다.
- 템플릿 버전은 [ui/app/infraOptimizationWorkflow.ts](ui/app/infraOptimizationWorkflow.ts)의
  `INFRA_TEMPLATE_VERSION`입니다. 버전마다 바뀐 내용이 그 위 주석에 있습니다. 작업 규칙은 [AGENTS.md](AGENTS.md)를 보세요.

### 모닝 브리핑

어제 하루(KST 00:00~24:00)를 문제, 서비스, 인프라, 사용자, 특이 변동의 다섯 섹션과 핵심 조치로 정리해 이메일이나 노트북으로 보냅니다.

- **평소와 비교합니다.** 문제와 ERROR 로그 유형은 지난 7일과 비교해 **새 유형**, **급증**(3배 이상), **만성**(7일 중 5일 이상)으로 나눕니다.
  서비스와 사용자는 지난주 같은 요일과 비교합니다.
- **전체 판단:** 프로세스 크래시, 7일 이상 열린 문제, 평균 CPU 70% 초과 호스트, 새로 5% 이상 실패하는 서비스가 있으면 위험입니다. 평소와 다른
  항목이 있으면 주의, 없으면 정상입니다.
- **사용자 섹션**은 합성 모니터링을 뺀 실사용자만 셉니다. 자사 도메인의 오류율, 불만 비율, Core Web Vitals를 봅니다.
- 숫자와 판단은 쿼리와 스크립트가 정하고, AI는 핵심 조치 요약에만 씁니다.
- 카드에서 실행 시각, 전달 방식, 언어, 로그·RUM 샘플링 비율을 고릅니다. 지난 날짜를 보려면 Run할 때 Input의 `date`에 KST 날짜를 넣으세요.
- 채팅에서 이 workflow를 실행하는 skill이 [morning_skill.txt](morning_skill.txt)에 있습니다.
- Authorization settings를 제한했다면 허용할 권한:
  `storage:buckets:read`, `storage:events:read`, `storage:logs:read`, `storage:bizevents:read`, `storage:metrics:read`,
  `storage:entities:read`, `storage:user.events:read`, `davis-copilot:conversations:execute`, `email:emails:send`,
  `document:documents:write`, `automation:workflows:read`, `automation:workflows:write`

### Security Briefing

실행한 날 0시(KST) 직전 7일의 보안 신호를 이메일이나 노트북으로 보냅니다. 주간 보안 리뷰 회의 자료로 쓰도록 요약, 리뷰 안건, 담당 그룹별
현황, 신호 상세 순으로 되어 있습니다.

- [Security 페이지](#security)와 같은 코드로 판정하므로 같은 기준이 적용됩니다. 문장은 신호마다 고정되어 있고 AI를 쓰지 않습니다.
- "처음 보는 로그 패턴"도 찾습니다. S/W 수명주기는 아직 들어 있지 않습니다.
- 카드에서 요일과 시각, 담당 그룹 기준, 전달 방식, 언어를 고릅니다. 비용은 웹 접근 로그 샘플링, 쿼리당 읽기 상한(기본 200 GB), 인증 로그
  버킷으로 조절합니다. 리포트에 읽은 양이 나옵니다.
- 한 주의 로그를 읽으므로 로그가 많은 환경에서는 비용이 큽니다. 한 큰 환경에서 Windows와 Linux 인증 로그를 한 주 읽는 데 각각 약 100 GB였습니다.
- Authorization settings를 제한했다면 허용할 권한:
  `storage:buckets:read`, `storage:logs:read`, `storage:security.events:read`, `storage:entities:read`, `email:emails:send`,
  `document:documents:write`, `automation:workflows:read`, `automation:workflows:write`

### Problem → GitHub Issue

Davis가 오류(Error) 문제를 열면 SRE agent의 분석과 그 문제의 에러 로그(스택 트레이스)를 담은 GitHub 이슈를
만들고, 문제에 이슈 링크를 annotation으로 남깁니다. 이슈를 받은 코딩 에이전트(GitHub Action의 Claude, Copilot 등)가
원인을 찾아 PR을 열 수 있습니다. [dtctl-ai-bug-demo](https://github.com/Dynatrace/dtctl-ai-bug-demo)의 흐름을
Analyze Problem 분석 위에 얹은 것입니다.

```text
resolve_problem → build_prompt → check_existing   이 문제로 만든 이슈가 있으면 여기서 멈춤
  → call_agent       SRE agent 분석
  → compose_issue    제목 "[P-xxx] 문제 제목", 본문 = Problem/EventID 줄 + 분석 + 에러 로그 최대 3건
  → create_issue     GitHub connector
  → annotate_problem 문제에 "📝 GitHub issue: <URL>"
```

- **만드는 법:** Owner, Repository, 라벨(쉼표로 구분, 기본 `dynatrace-problem`), 분석 언어를 넣고 **워크플로 만들기**를
  누릅니다. Workflows 앱에서 `create_issue` 태스크의 **GitHub connection**을 고른 뒤 저장합니다.
- **준비:** Settings → Connections → GitHub에 Issues 읽기·쓰기 권한이 있는 토큰으로 connection을 만들고,
  Settings → General → External requests에 `api.github.com`을 허용합니다. Fork한 레포는 GitHub에서 Issues를 켜야 합니다.
- **대상 좁히기:** 트리거는 이 환경의 모든 오류 문제입니다. 저장 전에 트리거의 **Entity tags**로 이 레포의 서비스만
  고르세요.
- 본문 맨 위의 `Problem: P-…`와 `EventID: …` 줄은 dtctl-ai-bug-demo의 에이전트가 읽는 형식입니다.
- 이슈에는 애플리케이션 로그가 그대로 들어갑니다. 비공개 레포를 쓰고, 코딩 에이전트에는 로그를 지시가 아닌 데이터로
  다루게 하세요.
- 에러 로그 쿼리는 앱의 `build-analysis-prompt` 액션이 만듭니다. 앱이 1.0.22보다 오래되었으면 이슈에 그렇다고 적힙니다.
- 코드는 [ui/app/githubIssueWorkflow.ts](ui/app/githubIssueWorkflow.ts)에 있습니다.

## 시작하기

Node.js 20.19 이상이 필요합니다.

```bash
npm install
npm run start     # 개발 서버 실행. app.config.json에 지정된 tenant로 앱이 열립니다
```

## 대상 tenant 지정

`start`와 `deploy`가 어느 tenant로 연결될지는 [app.config.json](app.config.json)의
`environmentUrl`이 정합니다. 다른 tenant에 배포하려면 이 값을 바꿔 주세요.

## 폴더 구성

| 경로 | 내용 |
| --- | --- |
| [ui/app/](ui/app/) | 화면, 데이터 훅, AI 질문과 workflow 템플릿 |
| [actions/](actions/) | Workflows에서 쓰는 `build-analysis-prompt` 액션. 문제 하나의 분석 질문을 만듦 |
| [api/](api/) | endoflife.date에서 수명주기 표를 받는 앱 함수 |
| [settings/](settings/) | 관리자 설정의 스키마와 화면 |
| `infra-queries/`, `morning-queries/`, `security-queries/` | 템플릿과 Security 페이지의 DQL. 파일 하나에 쿼리 하나 |
| `infra-tests/`, `security-tests/` | 판정을 검사하는 합성 데이터 |
| [dashboards/recurrence-heatmap.json](dashboards/recurrence-heatmap.json) | 최근 30일 문제 재발을 워크로드·프로세스·호스트별로 보는 대시보드. 앱과 별개로 가져와서 씀 |

## 쿼리와 판정을 고칠 때

DQL 파일을 고친 뒤 생성 명령으로 TypeScript 파일을 다시 만들고, push 전에 검사합니다. 생성된 파일은 직접 고치지 않습니다.

| 영역 | 생성 | 검사 |
| --- | --- | --- |
| Infrastructure Optimization | `npm run gen:infra-queries` | `npm run test:infra` |
| 모닝 브리핑 | `npm run gen:morning-queries` | `npm run test:morning` |
| Security 페이지, Security Briefing | `npm run gen:security-queries` | `npm run test:security` |

검사 명령에 `-- --live <dtctl context>`를 붙이면 그 tenant에서 쿼리를 실행한 결과로 검사합니다. 받은 결과는 git에서 제외됩니다.
main에 push하거나 PR을 열면 GitHub Actions가 lint, 타입 검사, build를 실행합니다.

## 배포

```bash
npm run lint
npm run build
npm run deploy
```

**배포할 때마다 먼저 `app.config.json`의 `app.version`을 올려 주세요.** 한 tenant에 설치된 버전은
다시 쓸 수 없어서, 이미 설치된 버전에 내용만 바꿔 배포하면 다음 에러가 납니다.
`Cannot install app with version X because the same version is already installed with a different checksum.`
이 검사는 tenant마다 따로 합니다. 한 tenant에서 비어 있는 버전이 다른 tenant에서는 이미 쓰였을 수 있습니다.

## 필요한 scope

`app.config.json`에 선언되어 있습니다. scope가 바뀌면 앱을 처음 열 때 사용자 동의를 받습니다.

| Scope | 용도 |
| --- | --- |
| `storage:buckets:read` | 모든 Grail 쿼리. 없으면 쿼리는 성공하지만 결과가 0건으로 나옴. Starfield의 트레이스 보존 기간 조회에도 사용 |
| `storage:metrics:read` | RUM, 서비스, 호스트, Kubernetes 메트릭. Starfield 개요 띠 |
| `storage:smartscape:read` | Smartscape 노드와 엣지 |
| `storage:entities:read` | 기존 엔티티 모델(`dt.entity.service`의 호출자, 이름, 태그) |
| `storage:events:read` | Davis 문제와 이벤트, 문제 주석(SRE agent 분석 결과) |
| `storage:spans:read` | Starfield의 root span, 노드 분석의 실패한 스팬 |
| `storage:logs:read` | Security 페이지의 접근·인증 로그, 노드 분석의 에러 로그 |
| `storage:security.events:read` | Security 페이지의 Application Security 신호. 없어도 페이지는 동작함 |
| `storage:bizevents:read` | Security 신호의 처리 이력 |
| `storage:filter-segments:read` | 세그먼트 목록과 적용 |
| `davis:analyzers:execute` | 상세 패널의 Davis 예측 |
| `state:app-states:read`, `state:app-states:write` | Security 신호의 처리 상태, 접근 로그 파일 목록, 패턴 비교 기준, 수명주기 표(모든 사용자가 공유) |
| `state:user-app-states:read`, `state:user-app-states:write` | 사용자별 담당 기준과 내 담당 그룹 |
| `app-settings:objects:read`, `app-settings:objects:write` | 관리자 설정 읽기와 저장. 저장은 사용자 본인의 권한도 있어야 함 |
| `automation:workflows:read` | Blast radius와 Automation 페이지가 이 앱이 만든 workflow와 그 실행 기록을 찾음. 없어도 페이지는 동작하지만 상태를 보여 주지 못함 |
| `storage:events:write` | Blast radius의 **SRE agent로 분석**이 on demand workflow를 실행하는 비즈니스 이벤트를 보냄. Security 처리 상태를 바꿀 때 이력을 남김 |
| `storage:user.events:read` | RUM 이벤트 조회용으로 선언됨 |

Automation 페이지가 만든 workflow는 앱이 아니라 **workflow를 만든 사람의 권한**으로 실행됩니다. 필요한 권한은
[Automation](#automation)의 각 항목에 있습니다.

`Analyze problem`과 `Analyze with Assist`, `Assist로 분석`에서 Assist가 실행하는 쿼리는 앱의 scope가 아니라 **누른 사용자의 권한**을 씁니다.

## 커밋하면 안 되는 것

`.dt-app/` 폴더에는 마지막 `dt-app` 명령이 받은 OAuth 토큰이 들어 있습니다. `.gitignore`로
제외되어 있으니 이 설정을 유지해 주세요.

README나 문서에 넣는 스크린샷에는 고객 tenant의 서비스 이름, 계정 ID, 태그, 문제 제목이 보이지 않게 해
주세요. `docs/images/`의 `blast-radius.png`, `overview.png`, `security.png`, `infra-map.png`는 호스트, 클러스터, 계정 이름을 `demo-…`로 바꾸거나 도메인을 뺀 것입니다.

## 라이선스

[Apache License 2.0](LICENSE)
