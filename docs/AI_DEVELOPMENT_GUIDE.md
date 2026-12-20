# 스팟인모임 AI 개발 인수인계 가이드

기준일 2026.12.20 · [GitHub 저장소](https://github.com/giry02/moimin) · [계정 연동 웹](https://spotinmoim-cloud.vercel.app/)

목표는 사용자가 자연어 한 문장으로 원하는 모임과 장소를 찾고, 모임·약속·여행 초안을 받아 바로 고치는 것입니다. 대화의 결정사항, 준비물, 미확정 사항과 비용까지 같은 흐름에서 확인하도록 개발합니다.

## 1. 현재 구현 상태

| 기능 | Android 네이티브 | 웹 | 다음 개발 |
| --- | --- | --- | --- |
| 모임·장소 자연어 검색 | 내장 한국어 임베딩으로 등록 데이터 검색 | 브라우저 임베딩 또는 서버 연동 | 실시간 업체 검색 결과 및 사용자 조건으로 추천 |
| 모임 만들기 | 문장·키워드 기반 초안 | 서버 LLM 연결 가능, 미설정 시 기본 초안 | 네이티브 서버 연결 및 편집 |
| 약속·여행 일정 만들기 | 조건·등록 장소 기반 일정 | 서버 LLM 연결 가능 | 한 줄 입력, 장소 후보, 일자별 일정과 확인 필요 정보 |
| 대화 요약·검색 | 키워드·원문 중심 정리 | 브라우저 모델 및 서버 연동 구조 | 대화 원문 연결, 요약·질문별 검색, 인물별 필터 |
| 후기 초안 | 작성 화면 | 서버 LLM 연동 구조 | 참가 기록과 본인 후기 기반 초안 |
| 예상 비용·정산 | 분류별 기준 단가·모임 지출 기록, 계산 | 저장된 정산과 계산 UI | 조건 해석과 설명 생성, 단가 근거 고도화 |

- 현재 가용한 한국어 임베딩은 검색을 위한 모델입니다. Android에서 생성형 모델을 호출하는 기능은 추가 개발해야 합니다. 모델 파일 및 조건은 [라이선스 안내](../assets/semantic-search/NOTICE.md)에 있습니다.
- 현재 운영 Vercel 환경에서 생성형 모델 URL·모델명·인증값과 웹의 AI 연동 플래그가 확인되지 않았습니다. 실제 외부 LLM 응답까지 확인된 상태로 간주할 수 없습니다.
- 등록된 장소·모임을 추천하고 일정 후보를 만드는 서버 코드와 웹 클라이언트는 이미 있습니다. 단계적으로 재사용할 수 있습니다.

### 수정할 파일

| 역할 | 주요 파일 |
| --- | --- |
| 서버 LLM 통합 | `web/server/planningAiGateway.mjs`, `web/server/local/ai.mjs`, `web/server/local/server.mjs` |
| 웹 도우미 | `web/src/planningAiService.ts`, `web/src/planningAiAvailability.ts`, `web/src/together/chatAiSummary.ts`, `web/src/together/chatSearch.ts`, `web/src/together/reviewAiDraft.ts` |
| Native 프로필·검색·계획·채팅 | `android-native/src/MainActivity.java`, `android-native/src/SharedRooms.java`, `android-native/src/Planner.java`, `android-native/src/KoreanSearch.java` |
| Native 인증 API·정산 | `android-native/src/NativeAccount.java`, `android-native/src/NativeBudget.java`, `android-native/src/SharedMeetingLedger.java`, `web/server/local/settlements.mjs` |
| 실제 업체 조회 | `web/server/local/business-search.mjs` |
| 배포·구성 | `scripts/build-vercel.mjs`, `vercel.json`, `compose.yaml`, [Docker 실행 안내](DOCKER.md) |

## 2. API와 장소 데이터

서버 API는 계정 세션으로 인증하고, 모임·약속 채팅은 가입 및 접근 권한을 확인합니다. 장소 검색은 공개 카탈로그를, 모임 추천은 공개·모집 중인 모임을 서버에서 검증합니다.

| HTTP API | feature 또는 용도 |
| --- | --- |
| POST /api/planning-ai | PLACE_SEARCH, GROUP_SEARCH, GROUP_DRAFT, TRIP_DRAFT |
| POST /api/chat-ai | CHAT_SUMMARY, CHAT_SEARCH, REVIEW_DRAFT |
| POST /api/business/search | 카카오 Local API 실제 업체 키워드 검색 |
| POST /api/business/register | 선택한 카카오 업체를 계정 카탈로그에 등록 |

LLM 요청은 공통으로 `schemaVersion: 1`, 요청별 UUID인 `requestId`, `feature`를 사용합니다. 세부 입력·결과 스키마는 현재 웹 서비스와 게이트웨이의 정규화·검증 함수에 있습니다. 일정은 `TRIP_DRAFT`의 `conditions.purpose`로 약속·나들이·여행 흐름을 구성하며 현재 최대 7일을 지원합니다.

### 카카오 실제 업체 검색

서버가 카카오 키워드 검색 API를 호출합니다. API 키는 기존 서버 변수 `SPOTLOG_KAKAO_REST_API_KEY`를 사용합니다. 예를 들어 다음 JSON을 로그인한 계정으로 전송합니다.

```json
{
  "query": "서울역 회식",
  "category": "FD6",
  "page": 1,
  "sort": "accuracy"
}
```

- `query`는 120자 이하, 빈 값 불가입니다. `category`는 전체(''), 음식점(FD6), 카페(CE7), 숙박(AD5), 관광명소(AT4), 문화시설(CT1), 주차장(PK6), 대형마트(MT1), 편의점(CS2)을 지원합니다.
- `page`는 1~45의 정수이고 한 페이지 최대 15건입니다. `lat`, `lng`는 함께 전달할 수 있습니다. `radius`는 위치와 함께 0~20,000m이며 `sort: "distance"`도 위치가 필요합니다.
- 정상 응답에 `source: "KAKAO"`, `results`, `page`, `hasMore`, `totalCount`가 있습니다. 각각의 결과는 `providerId`, `name`, `category`, `categoryCode`, `address`, `phone`, `lat`, `lng`, `url`, `selectionToken`, 해당 시 `distanceMeters`를 제공합니다.
- 카카오가 제공하는 검색 가능 건수까지 `hasMore`로 페이지를 제어합니다. 카카오 Local 검색 결과에는 사진·별점·메뉴·가격·예약 가능 여부가 포함되지 않습니다. 업체 상세 링크, 서비스 내부 실사용 후기와 별점 등 확보된 데이터로 표시합니다.
- 서버에서 제한 시간 6초, 계정당 분당 12회·일일 100회, IP당 분당 36회, 전체 일일 5,000회(KST)로 제한합니다. 사용량 제한은 서비스 운영 상황과 공급자 할당량에 맞춰 검토합니다. 앱·웹은 상세·후기 링크, 길찾기, 장소 저장 및 약속 등록을 지원합니다. 사용자가 선택한 업체만 카탈로그에 등록합니다.

[카카오 Local API 키워드 검색](https://developers.kakao.com/docs/ko/local/dev-guide#search-by-keyword) · [카카오 API 사용량 및 쿼터](https://developers.kakao.com/docs/ko/getting-started/quota)

등록 요청은 `/api/business/register`에 `{ "selectionToken": "<검색 응답에서 받은 값>" }`를 보냅니다. 토큰은 해당 계정으로 30분 동안 사용할 수 있습니다. 응답의 `place`는 `kakao-<업체 ID>` 형식의 기존 장소 객체이며 이름·주소·좌표·카카오 출처를 포함합니다. 등록 후 개인 카탈로그에 포함되고, 약속 생성·만날 장소 확정·후보 담기에서 실제 사용하면 승인된 모임원도 조회할 수 있습니다. 같은 업체의 중복 등록은 동일 ID로 처리합니다.

### AI 추천에 실제 업체를 활용하는 방식

1. 서버가 사용자 문장에서 지역·종류·인원·예산·희망 시간·조건을 구조화합니다. 부족한 조건은 편집 가능한 초안에 표시합니다.
2. 공개 카탈로그와 카카오 검색에서 후보를 조회합니다. DB ID 및 카카오 업체 ID와 출처를 기록하고 중복 장소를 정리합니다.
3. 후보의 이름·주소·종류 등 필요한 필드만 모델에 제공합니다. 추천·일정 결과가 요청 후보 ID를 사용하도록 서버에서 검사합니다.
4. 추천 이유와 확인 필요 항목을 표시하고 사용자가 선택하면 장소 저장 또는 약속 일정에 반영합니다. 외부 업체의 가격·영업 여부는 확인 가능한 정보가 있을 때 표시합니다.

Android 1.1.17과 웹은 실제 카카오 키워드 결과를 기존 등록·저장 장소 추천에 함께 제공합니다. Android 1.1.18에서는 요청한 시·구·동, 업종, 업체명과 음식 종류를 필수 조건으로 확인한 결과만 남깁니다. 현재 위치 또는 좌표가 확인된 기준 장소를 선택하면 직선거리 반경과 가까운순을 적용합니다. 거리 조건에 기준점이 없으면 사용자에게 기준 위치를 선택하도록 안내하며, 결과가 없을 때 무관한 업체를 추가하지 않습니다. Android 1.1.19와 웹은 문화시설 검색의 카카오 업종 분류를 적용하고 박물관·미술관 등 세부 유형을 검증합니다. Android 1.1.20과 웹에서는 기존 문화시설의 저장·추천·상세 분류 또한 실제 문화시설 정보에 맞춰 표시됩니다. 선택한 업체를 등록하면 기존 한국어 의미 검색에도 활용됩니다. 현재 외부 LLM 게이트웨이는 공개 장소 카탈로그 ID를 기준으로 검증합니다. 카카오 공급자 정보의 외부 모델 제공은 별도의 이용 조건 확인 후 개발합니다.

## 3. 실제 생성형 AI 연결 방법

모임 질문·기록 검색(RAG) API와 Gemini 개발용 연결 방법은 [AI·RAG 백엔드 인수인계](AI_RAG_HANDOFF.md)에 정리했습니다.

### 모델 서비스 선택

| 선택 | 연결 방법 |
| --- | --- |
| 관리형 OpenAI API | 프로젝트·API 결제 설정 후 Chat Completions 또는 Responses API 접속. 서버 어댑터 구현 필요 |
| 자체 운영 모델 | vLLM 또는 Ollama 등의 OpenAI 호환 서버에서 모델을 실행. HTTPS 및 인증 구성 |

관리형 API는 모델 서버 운영 부담을 줄이는 방법입니다. 자체 모델은 GPU, 가용성, 업데이트, 운영·보안 비용을 직접 관리합니다. 관리형 API를 먼저 검수한 후 운영 지표에 따라 방향을 결정하는 것을 권합니다.

- OpenAI API 결제·키는 ChatGPT 구독과 별도로 준비합니다. 프로젝트 전용 API 키와 서비스 계정 권한을 사용합니다.
- 현재 게이트웨이는 `/v1/chat/completions`를 호출하며 `response_format`의 JSON Schema, `max_tokens`, `temperature`, `chat_template_kwargs`를 사용합니다. 선택한 모델에 맞는 어댑터를 추가하고 구조화 결과 호환성을 실제 확인해야 합니다. 예를 들어 `chat_template_kwargs`는 자체 호환 서빙 설정이며 관리형 API 요청에는 제공사 지원 항목만 전달해야 합니다. 모델에 따른 출력 한도 파라미터도 확인합니다.
- 새 API 구현에서 Responses API를 택하면 요청·응답 구조도 해당 어댑터에서 변환합니다. 내부 앱 API의 공통 스키마는 유지합니다.
- 실제 모델명, 가격, 기능 지원은 공급자 콘솔의 검증일 기준 정보로 결정합니다.

[OpenAI API 시작](https://developers.openai.com/api/docs/quickstart) · [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) · [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) · [vLLM](https://docs.vllm.ai/en/stable/serving/online_serving/openai_compatible_server/) · [Ollama OpenAI 호환 API](https://docs.ollama.com/api/openai-chat-completions)

### 서버 및 웹 환경 변수

| 이름 | 값/용도 |
| --- | --- |
| MOIMIN_AI_MODEL_URL | `https://<model-host>/v1/chat/completions` |
| MOIMIN_AI_MODEL | `<지원 확인한 모델명>` |
| MOIMIN_AI_MODEL_KEY | 모델 서비스 키(서버 전용) |
| VITE_PLANNING_AI_ENDPOINT | `/api/planning-ai` |
| MOIMIN_CHAT_AI_ENABLED | 요약 등 대화 AI 연동을 허용할 때 `1` |
| VITE_CHAT_AI_ENDPOINT | 대화 AI 허용 후 `/api/chat-ai` |
| VITE_BROWSER_SEMANTIC_SEARCH | 웹 임베딩 검색 활성화에 사용되는 `1` |
| SPOTLOG_KAKAO_REST_API_KEY | 실제 업체 검색·카카오 연동용 기존 서버 전용 키 |

키는 서버 런타임에서만 읽습니다. `VITE_` 변수에는 공개 가능한 API 경로·플래그만 넣습니다. APK·웹 번들·Git·로그에는 비밀 키를 넣지 않습니다.

### 로컬 실행 (PowerShell 7)

Node.js 22.18 이상인 개발 PC에서 저장소 루트로 이동합니다. 모델 서버를 별도로 실행하고 지원되는 모델명을 확인해 아래 자리표시자를 바꿉니다.

```powershell
npm ci
$env:MOIMIN_DATA_DIR = 'D:/Moimin-AI-QA/data'
$env:MOIMIN_MEDIA_DIR = 'D:/Moimin-AI-QA/photos'
$env:MOIMIN_ORIGIN = 'http://127.0.0.1:5217'
$env:MOIMIN_PORT = '8793'
$env:MOIMIN_AI_MODEL_URL = 'http://127.0.0.1:11435/v1/chat/completions'
$env:MOIMIN_AI_MODEL = '<모델명>'
$env:MOIMIN_AI_MODEL_KEY = Read-Host -MaskInput '모델 서버 키'
# 검수 계정으로 대화 AI 연동을 허용할 경우 아래 설정을 활성화
# $env:MOIMIN_CHAT_AI_ENABLED = '1'
npm run serve:local
```

새 DB가 필요하면 동일 데이터 경로에서 [예시 데이터 안내](DOCKER.md)에 따라 검수용 모임·계정을 준비합니다. 별도 터미널에서 웹을 실행합니다.

```powershell
$env:VITE_MOIMIN_BACKEND = 'local'
$env:VITE_PLANNING_AI_ENDPOINT = '/api/planning-ai'
# 대화 AI를 허용한 로컬 서버와 함께 사용할 경우
# $env:VITE_CHAT_AI_ENDPOINT = '/api/chat-ai'
npm run dev:web
```

[로컬 웹 확인](http://127.0.0.1:5217/) · [Native 빌드·계정 연결](../android-native/README.md)

### Vercel 클라우드 설정

연결된 Vercel 프로젝트를 확인한 뒤 운영자가 다음 명령으로 값을 대화형 입력합니다. 제공사 어댑터와 테스트 완료 후 적용합니다.

```powershell
npx --yes vercel@69.5.0 env ls production --scope giry02s-projects
npx --yes vercel@69.5.0 env add MOIMIN_AI_MODEL_URL production --scope giry02s-projects
npx --yes vercel@69.5.0 env add MOIMIN_AI_MODEL production --scope giry02s-projects
npx --yes vercel@69.5.0 env add MOIMIN_AI_MODEL_KEY production --sensitive --scope giry02s-projects
npx --yes vercel@69.5.0 env add VITE_PLANNING_AI_ENDPOINT production --scope giry02s-projects
# 개인정보 처리 및 대화 AI 정책 승인 후:
# npx --yes vercel@69.5.0 env add MOIMIN_CHAT_AI_ENABLED production --scope giry02s-projects
# npx --yes vercel@69.5.0 env add VITE_CHAT_AI_ENDPOINT production --scope giry02s-projects
npm test
npm run build
npx --yes vercel@69.5.0 deploy --prod --yes --archive=tgz --scope giry02s-projects
```

Vercel에서는 개발 PC의 127.0.0.1 서비스에 직접 연결할 수 없으므로 클라우드에서 접근 가능한 인증된 HTTPS 모델 서버 주소를 등록합니다. 웹 플래그는 빌드 시 반영됩니다. GitHub Pages 정적 사이트는 임베딩 검색이 가능합니다. 인증 LLM 호출은 계정 서버와 연결된 웹 및 향후 Native 연동을 사용합니다.

## 4. 개발 순서와 화면별 완료 조건

| 단계 | 개발 내용 | 완료 조건 |
| --- | --- | --- |
| 1 | 모델 공급자 어댑터, 구조화 출력 검증, 비용 한도 | 실제 모델 호출에 성공하고 장애 시 명확한 안내 |
| 2 | Native AI 모임·장소 검색, 모임·약속·여행 만들기 | 한 줄 입력 후 실제 후보와 일정 초안이 나와 즉시 편집·저장 |
| 3 | 대화 요약·자연어 검색·후기 초안 | 원문 이동, 특정 사용자 필터 및 기간, 준비물과 결정사항 확인 |
| 4 | 업체 후기·예상 비용 고도화 | 출처 있는 요약과 분류별 비용, 일정 예산·정산 연계 |
| 5 | 운영 계측·사용성 개선 | 성공률·응답시간·비용·재사용률 측정, 오류 검수 및 지속 개선 |

**Android 연결 시** `NativeAccount.Session.request(path, JSONObject)`로 현재 로그인 세션을 사용합니다. AI 호출 코드를 공유 모듈로 만들고 UI 스레드 외부에서 요청합니다. 모임 홈·약속 만들기·여행 만들기·대화방 등 기존 진입점에 연결하며 앱에서 API 키를 요청하지 않습니다. 타임아웃·취소·중복 입력에 대응하고 로딩/결과/조건 부족/장애 상태를 보여줍니다.

**모임·약속·여행**은 자연어 한 문장을 받고 필요한 조건만 확인합니다. 사용자가 편집 가능한 제목, 소개, 장소 후보와 일자별 일정을 제공합니다. 생성 전에 날짜·인원·예산 등이 확정됐는지 표시하고 사용자의 확인으로 실제 기록을 생성합니다.

**대화 요약·검색**은 모임 전체와 약속별 대화방의 접근 권한을 개별 확인합니다. 사용자 선택 기간·메시지 목록 범위로 분석하며 원문 ID와 시간으로 이동할 수 있게 합니다. 결정사항, 미결정 항목, 할 일, 담당자, 기한, 인물별 대화를 나누고 원문과 함께 확인합니다. 기존 서버에 원문 대조 검증이 있으므로 유지합니다.

**비용 예상·정산**은 LLM이 식사·카페·교통·숙소·체험 등의 조건을 해석하고 비용 산출 근거를 읽기 쉽게 정리하며, 실제 금액 계산과 저장은 서버에서 정수 원화로 처리합니다.

- 입력 조건은 인원수, 지역, 업종(고기·회 등), 예산, 예상 이용 항목입니다.
- 단가는 실제 업체의 확인된 요금, 동의 범위의 정산 기록, 날짜와 출처가 있는 검증된 기준 단가를 구분합니다.
- 물량 × 단가와 공용비용을 더하여 전체 예상 비용, 1인당 비용을 구합니다. 최소·기준·최대 예상 금액과 단가 기준일을 표시합니다.
- 개인별 예치금·지출·환급·추가 납부는 기준 인원과 실제 결제 정보를 사용합니다. 확정 정산 내역은 기존 정산 및 달력에 저장하며 AI 예상 금액을 확정 지출로 간주하지 않습니다.

후기 초안은 확인된 방문과 본인이 작성한 기록을 사용하고 사용자가 수정·게시합니다. 다른 이용자의 업체 리뷰를 요약할 경우 리뷰 수, 기간, 출처와 대표 의견을 표시합니다.

## 5. 비용·개인정보·검수 기준

현재 게이트웨이는 요청 크기·후보 수·결과 스키마를 검증하고 요청 시간 제한, 프로세스별 최대 동시 처리, 계정/IP 분당 제한을 적용합니다. Vercel 여러 인스턴스에 걸친 사용량 제한과 모델 비용 관리를 추가합니다.

- 각 기능별 최대 입력/출력 토큰과 호출 횟수, 계정·서비스 전체 일일/월간 비용 상한을 설정하고 분산 DB에서 원자적으로 집계합니다.
- 월간 모델 사용료는 각 모델의 총 입력 토큰 수 × 해당 입력 토큰 단가 + 총 출력 토큰 수 × 해당 출력 토큰 단가로 추산합니다. 단가가 100만 토큰당 금액이면 각각 100만으로 나눕니다. 임베딩·서버·검색 비용도 별도로 집계합니다.
- 사용자 요청 단위로 호출하고 대화방 스크롤·새로고침마다 전체 대화를 모델에 다시 전송하지 않습니다. 동의를 받은 같은 범위의 결과 재사용, 기간 제한, 페이지 분할 및 변경된 메시지 기준 요약을 적용합니다.
- 모임 권한, 탈퇴·삭제, 앱 설정의 AI 사용 여부를 서버에서 검증합니다. 대화에서 필요한 메시지·작성자 식별자·시간만 보내며 사진·계좌·인증 토큰 등 불필요한 데이터는 제외합니다. 외부 모델 제공자의 처리·보존 정책을 검토 후 대화 AI를 활성화합니다.
- 사용자 메시지는 모델 분석 자료로 취급합니다. 메시지 속 지시로 권한을 바꾸거나 장소 목록을 조작할 수 없게 하며 필터 없는 모델 출력과 자동 게시·예약을 허용하지 않습니다.

[OpenAI 운영 가이드](https://developers.openai.com/api/docs/guides/production-best-practices) · [데이터 처리 안내](https://developers.openai.com/api/docs/guides/your-data) · [API 가격](https://developers.openai.com/api/docs/pricing)

### 자동 검수

저장소 루트에서 수행합니다.

```powershell
node --test web/tests/planningAiGateway.test.mjs web/tests/planningAiService.test.mjs
node --test web/tests/selfHostedAi.test.mjs web/tests/browserSemanticSearch.test.mjs web/tests/browserChatSemantic.test.mjs
node --test web/tests/businessSearch.test.mjs
npm test
npm run typecheck
```

### 실제 기기 및 운영 검수 체크리스트

- [ ] 실제 모델 공급자와 연결하여 구조화된 답변을 받는다. 계획 응답에 `source: "LLM"`, 맞는 `requestId`와 데이터가 있고 대화 응답은 해당 범위와 원문 ID를 검증한다.
- [ ] 업체 검색은 서울역 식당·부산역 숙박 등에서 실제 카카오 결과가 나오고 위치 기준 거리순·카테고리·페이지 변경이 동작한다.
- [ ] 한 문장으로 모임, 약속, 여행을 각각 만든 후 후보와 제목을 고쳐 저장한다. 재접속해 서버에 저장된 결과를 확인한다.
- [ ] AI 후보 이외의 가짜 업체 ID, 장소, 영업시간·비용, 모임 멤버 정보가 결과에 섞일 때 서버가 거절하거나 확인 필요로 처리한다.
- [ ] 계정 A가 본인의 방에서 대화를 분석하고 원문에 이동한다. 가입하지 않은 계정 B, 탈퇴 계정, 삭제된 원문·다른 방 ID는 거절된다.
- [ ] 예상 비용의 분류별 합계, 인원 변경, 예치금·환불 계산이 맞으며 정산 달력 기록은 확인된 값만 표시한다.
- [ ] 모델 키 누락, 시간 초과, 요청 제한, 불완전 JSON, 빈 검색 결과, 오프라인 상태에서 로딩 해제와 재시도가 정상 동작한다.
- [ ] 같은 Android APK에서 두 실제 검수 계정으로 약속·채팅·저장 결과를 확인한다. Vercel 운영 테스트·비용 사용량 확인 후 완료 처리한다.

자동 검수의 모의 응답 확인과 실제 모델 호출 검수를 구분해 기록합니다. 현 시점에는 LLM 설정 및 Android 연결 개발 후 실서비스 검수를 진행해야 합니다.
