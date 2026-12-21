# 스팟인모임 AI·RAG 백엔드 인수인계

2026년 12월 20일 · 소스 설치, 로컬 실행, 영속 벡터 색인 운영

## 1. 백엔드 구성

한 문장으로 받은 조건을 실제 모임·약속·장소·비용 기록에 연결한다. 한국어 임베딩으로 관련 근거를 검색하고, 생성형 모델은 조회한 근거 안에서 설명과 답변을 작성한다.

| 구성 | 기술 및 위치 |
| --- | --- |
| 서비스 API | Node.js 22.18 이상, `web/server/local/server.mjs` |
| 원본 DB | 로컬 SQLite (`moimin.sqlite`), 클라우드 libsql/Turso |
| 영속 벡터 색인 | SQLite `rag_vector_documents`, 로컬 64차원 한국어 임베딩 |
| 의미 검색 | `assets/semantic-search/`에 포함된 임베딩과 토크나이저, 코사인 유사도 |
| 생성형 AI | Qwen3-4B-Instruct-2507 Q4_K_M + llama.cpp, OpenAI 호환 구조화 응답 |
| 인증·권한 | 이메일 계정/세션, 모임 승인 회원, 정확한 약속방 권한 |
| 장소·정산 | 실제 저장 장소, 후기, 태그, 메뉴 가격, 방문 기록, 정산 추정 서비스 |
| 파일 | 사진 및 영수증을 DB 권한과 연동한 별도 객체 저장소에 보관 |

```mermaid
flowchart LR
 A["웹 / Android"] --> B["Node API: 계정 및 공간 권한 확인"]
 B --> C["원본 DB 조회 · 필수 조건 필터"]
 C --> D["영속 벡터 색인: 원본 해시·모델 버전 확인"]
 D --> E{"색인이 유효한가?"}
 E -->|예| F["벡터 재사용"]
 E -->|아니오| G["로컬 임베딩 생성·색인 저장"]
 G --> F
 F --> H["키워드·의미 유사도·비용·평점"]
 H --> I{"생성 모델 연결 여부"}
 I -->|연결| J["Qwen: 검색 결과 근거로 답변"]
 I -->|미연결| K["검색 결과와 검증된 수치"]
 J --> L["근거 ID·금액·현재 권한 재검증"]
 L --> A
 K --> A
```

| 기능 | 처리 |
| --- | --- |
| AI 모임 찾기 | 공개 모집 후보와 관심사·지역 조건 확인 |
| AI 장소 추천 | 지역·업종·거리 조건, 모임 평가·비용 근거를 결합해 추천순 표시 |
| 모임·약속 만들기 | 모임 초안 작성, 장소·일정 후보 연결 |
| 대화 AI | 해당 모임/약속의 메시지·공지·게시글·일정 검색과 근거 기반 답변 |
| 비용 추천 | 기존 정산 원장과 인원·단가 기반 예상 비용 산출, 모델이 수치를 변경하지 않도록 검증 |

임베딩은 애플리케이션 서버에서 실행한다. 모델 서버는 DB에 직접 접속할 권한을 가지지 않으며 Node API가 선별한 근거만 받는다. 대화 본문·검색어·개인 사진은 영속 벡터 색인에 별도로 복제하지 않는다.

## 2. 새 PC에서 설치하고 실행

### 준비

- Git, **Node.js 22.18 이상** 및 npm, PowerShell 7, Windows x64
- 모델 파일과 의존성, 개발 DB용으로 충분한 저장 공간(10GB 권장). 개발 PC의 C 드라이브 여유 공간 문제를 피하기 위해 아래 예시는 D 드라이브를 사용한다.
- GPU 사용 시 Vulkan 지원 드라이버. GPU가 없으면 CPU 모드 사용 가능.
- 실제 로컬 생성 모델 검수는 RTX 4060 Laptop 8GB, RAM 32GB에서 수행했다. 유료 API 키 없이 구동한다.

```powershell
New-Item -ItemType Directory -Path D:/Moimin-AI/tmp -Force | Out-Null
$env:TEMP = 'D:/Moimin-AI/tmp'
$env:TMP = $env:TEMP
git clone https://github.com/giry02/moimin.git D:/Moimin-AI/source
Set-Location D:/Moimin-AI/source
npm ci --cache D:/Moimin-AI/npm-cache
```

기존에 받은 소스가 있으면 해당 저장소 루트에서 `npm ci`만 수행한다. 모델 파일과 DB, 사진, 환경 변수의 비밀 키는 Git에 포함하지 않는다. 검수 PC는 모델·도구·DB·객체 저장소·임시 파일·npm 캐시를 D 드라이브에 두었다. 다른 개발 PC에서는 아래 D 경로를 실제 작업 볼륨으로 변경할 수 있다. D 드라이브가 없는 경우 `-ModelRoot`, `-DataDirectory`, `-MediaDirectory`, `-PublicCatalogFile`을 실제 경로로 모두 지정하고 npm 캐시와 검수 폴더도 같은 볼륨에 둔다.

### 터미널 1 — Qwen 로컬 모델 설치와 실행

```powershell
.\scripts\setup-local-ai.ps1
.\scripts\start-local-ai.ps1
```

설치 스크립트가 고정 버전 llama.cpp b13526 Vulkan Windows x64 실행 파일, Qwen3-4B-Instruct-2507의 Q4_K_M GGUF 파일을 내려받고 파일 크기와 SHA-256을 확인한다. 기존 파일이 정상이라면 재다운로드하지 않는다. 다운로드 중단 시 같은 명령으로 이어서 받을 수 있다. 기본 다운로드 경로는 `D:/Moimin-AI`이며 모델 파일 크기는 약 2.5GB다.

| 항목 | 값 |
| --- | --- |
| 모델 ID | `moimin-local-qwen3` |
| 주소 | `http://127.0.0.1:11435/v1/chat/completions` |
| 상태 확인 | `GET http://127.0.0.1:11435/health` |
| 모델 목록 | `GET http://127.0.0.1:11435/v1/models` |
| 기본 컨텍스트 / 동시 생성 슬롯 | 8192 / 1 |
| GGUF 모델 SHA-256 | `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597` |
| Vulkan 런타임 ZIP SHA-256 | `c33bd0cfc352f926aed876feee6648c48e95ca96c06e4bf4a2d8024ff1ceeb61` |

CPU 실행 또는 설치 경로 변경은 다음과 같다.

```powershell
.\scripts\setup-local-ai.ps1 -ModelRoot D:/Moimin-AI
.\scripts\start-local-ai.ps1 -ModelRoot D:/Moimin-AI -Cpu
```

생성 모델 프로세스는 루프백 주소에만 바인딩하고 요청 로그, 공개 Web UI, 프롬프트 캐싱을 끈다. 검증용으로 CPU 실행을 선택하면 답변 시간이 늘어날 수 있다. GPU 메모리가 남지 않을 때도 `-Cpu`로 전환할 수 있다.

[Qwen 원본 모델](https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507) · [고정 GGUF 변환](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9) · [llama.cpp b13526](https://github.com/ggml-org/llama.cpp/releases/tag/b13526)

### 터미널 2 — 실제 모델과 백엔드 검증

각 터미널에서 저장소 루트로 이동한다. 다음 명령은 실제 모델 서버에 요청한다.

```powershell
$env:TEMP = 'D:/Moimin-AI/tmp'
$env:TMP = $env:TEMP
node scripts/verify-local-model.mjs
node scripts/verify-local-rag.mjs
```

`verify-local-rag.mjs`는 `D:/Moimin-AI/verification` 아래에 독립된 합성 테스트용 DB를 생성한다. 회원·비회원, 후기·메뉴, 대화 및 약속을 생성해 실제 모델의 답변, 권한 차단, 정산 근거를 검사한다. 성공 결과는 새로 생성된 검증 폴더의 `result.json`에 저장된다. 실제 사용자의 모임 데이터나 기존 운영 DB를 가져오지 않는다. 기본 모델 포트나 검수 폴더를 변경했다면 `MOIMIN_LOCAL_AI_PORT`(모델 단독 검수), `MOIMIN_AI_MODEL_URL`(RAG 전체 검수), `MOIMIN_AI_VERIFY_DIR`(검수 DB 저장 경로)을 함께 설정한다.

### 터미널 3 — 서버 실행

기본 데이터 폴더를 사용하거나 다른 데이터 폴더를 명시할 수 있다.

```powershell
.\scripts\start-local-rag-backend.ps1
```

이 스크립트는 기본적으로 새 개발 DB를 만들고 공개 카탈로그를 소스에서 생성하며, 이미 같은 데이터 폴더에 DB가 있으면 해당 DB의 스키마를 초기화한다. 기본 공개 카탈로그는 다시 실행할 때 최신 자료로 갱신한다. 별도 경로의 카탈로그를 이전에 자동 생성했다면 `-RefreshCatalog`를 사용해 다시 생성할 수 있다. 직접 관리하는 카탈로그에는 이 옵션을 사용하지 않는다.

| 경로 | 기본값 |
| --- | --- |
| API | `http://127.0.0.1:8793` |
| Web Origin | `http://127.0.0.1:5217` |
| DB | `D:/Moimin-AI/app-data/moimin.sqlite` |
| 사진 | `D:/Moimin-AI/app-data/objects` |
| 공개 카탈로그 | `D:/Moimin-AI/public-planning-catalog.json` |

별도 개발 환경으로 분리하거나 포트를 바꿀 때 사용한다.

```powershell
.\scripts\start-local-rag-backend.ps1 `
  -DataDirectory D:/Moimin-AI/dev-data `
  -MediaDirectory D:/Moimin-AI/dev-data/objects `
  -PublicCatalogFile D:/Moimin-AI/dev-catalog.json `
  -ApiPort 8899 -WebPort 5237 -ModelPort 11435
```

생성 모델 설치 없이 DB와 벡터 검색만 먼저 개발할 수 있다. 이 경우 `-RetrievalOnly`로 서버를 시작한다.

```powershell
.\scripts\start-local-rag-backend.ps1 -RetrievalOnly
```

`GET /api/healthz`가 204를 반환하면 API와 DB에 접속할 수 있다. 실제 검색 및 권한 검증은 위 검증 명령으로 확인한다.

### 검수용 모임과 로그인 데이터 넣기

새 개발 DB에 예시 계정을 만들려면 먼저 운영/개발 대상 경로를 확인하고 서버를 중지한다. 아래 예시는 **별도의 검수 DB** 를 사용한다.

```powershell
$env:MOIMIN_DATA_DIR = 'D:/Moimin-AI/sample-data'
$env:MOIMIN_MEDIA_DIR = 'D:/Moimin-AI/sample-data/objects'
$env:MOIMIN_RAG_SEMANTIC_ENABLED = '1'
$env:MOIMIN_SAMPLE_PASSWORD = Read-Host -MaskInput '검수용 암호'
try {
  node web/server/local/seed-sample.mjs
} finally {
  Remove-Item Env:MOIMIN_SAMPLE_PASSWORD -ErrorAction SilentlyContinue
}
.\scripts\start-local-rag-backend.ps1 -DataDirectory D:/Moimin-AI/sample-data
```

초기 적재 시 정한 암호로 `sample-owner@moimin.example.test` 또는 `sample-member@moimin.example.test`에 로그인한다. 추가 QA 계정은 `MOIMIN_QA_EMAIL`(`.test` 주소), `MOIMIN_QA_NAME`, `MOIMIN_QA_PASSWORD`를 설정한 후 `npm run provision:local`로 생성할 수 있다. 초기 예시 암호를 소스나 문서에 넣지 않는다.

### 터미널 4 — 웹 개발 화면

저장소 루트에서 실행한다.

```powershell
$env:VITE_MOIMIN_BACKEND = 'local'
$env:VITE_ACCOUNT_REVIEW_MODE = '0'
$env:VITE_PLANNING_AI_ENDPOINT = '/api/planning-ai'
$env:VITE_CHAT_AI_ENDPOINT = '/api/chat-ai'
$env:SPOTLOG_DEV_API_TARGET = 'http://127.0.0.1:8793'
npm run dev:web -- --host 127.0.0.1 --port 5217
```

[로컬 웹 열기](http://127.0.0.1:5217/). 앞에서 변경한 API, 웹 포트가 있으면 Vite 주소와 프록시 주소도 함께 맞춘다. 검수용 계정으로 로그인한 뒤 장소 추천, 모임 약속, 대화 상단의 방 기록에 질문하기를 사용한다.

## 3. 영속 벡터 색인과 유지 관리

`MOIMIN_RAG_SEMANTIC_ENABLED=1`이면 한국어 임베딩 기반 검색과 영속 벡터 색인을 활성화한다. 색인은 서비스 DB 안에 생성되므로 별도 벡터 DB나 외부 임베딩 API 설치가 필요하지 않다.

| 스키마 항목 | 역할 |
| --- | --- |
| `rag_vector_documents` | 원문 종류와 ID, 모임/약속 범위, 원문 내용 해시, 모델·벡터 형식 버전, 벡터 해시, 벡터 BLOB 및 색인·확인 시각 |
| `rag_vector_scope_idx` | 모임·약속·문서 종류별 조회 |
| `rag_vector_seen_idx` | 마지막 확인 시간 기준 정리 |

원문 종류, 모임 ID, 약속 ID, 원문 ID가 복합 기본키다. 문서당 최대 4개의 64차원 Float32 벡터를 BLOB에 저장하고 원문 창은 현재 원본에서 재구성한다. 별도 원문, 검색어, 원문 비교용 스탬프를 색인 테이블에 남기지 않는다. 원본 DB에서 승인 회원 여부와 정확한 모임/약속 범위 및 문서 ID를 먼저 검증하고, 색인에 해당 원문 해시·모델 버전·벡터 형식·벡터 해시가 일치하는 경우만 재사용한다. 변경된 원문은 새 벡터를 계산하고, 삭제된 원문은 조회하지 않는다.

현재 대화 검색은 최근 30일 내 메시지 250개, 게시글 80개 및 모임 약속 최대 30개의 범위를 우선 확인하고, 의미 비교는 요청당 최대 512개의 승인된 문서를 사용한다. 유효 원문 중 키워드·의미 유사도가 높은 상위 근거 최대 12개를 반환하고, 모델 답변도 해당 원문을 인용한다. 벡터는 후보 범위에서 코사인 유사도를 정확히 계산하는 방식이며, 장소 추천은 지역·업종·거리·비용 등 기존 필수 조건과 실제 평가·단가를 그대로 적용한다. 승인 범위 밖 결과는 순위에 포함할 수 없다. 장소 카탈로그는 공통 장소 ID, 후기·메뉴는 모임·약속 범위의 별도 문서 ID로 색인한다. 후기는 목적과 경험 태그 등 승인된 메타데이터, 메뉴는 이름과 가격 표시를 인덱싱한다. 평가의 자유 메모·사진과 다른 공간의 원문을 추천 모델에 무조건 제공하지 않는다.

### 마이그레이션과 재색인

기존 SQLite 데이터로 이식할 때는 현재 서버를 중지하고, DB 백업을 확보한 뒤 새 소스로 서비스 스키마를 한 번 초기화한다. 서버가 시작되면 영속 벡터 테이블과 관련 색인이 생성된다. 새로운 메시지·게시글 및 약속 변경, 등록 업체, 평가·메뉴 쓰기 후 해당 원문을 색인하고 기존 원문은 승인된 검색에서 만나거나 아래 유지 관리 명령으로 적재한다.

원본 레코드 수정·삭제 시 DB 트리거가 기존 파생 벡터를 무효화한다. 일치하는 문서 ID, 원본 상태·내용 해시 및 모델 버전이 확인되는 경우만 원래 벡터를 다시 사용한다. 수정 직후 색인 처리가 실패하더라도 다음 유효 검색에서 새로 계산할 수 있으며, 삭제된 레코드는 유지된 색인으로 검색할 수 없다.

먼저 백엔드를 중지한 상태에서 현재 색인 통계를 조회한다.

```powershell
node scripts/rebuild-rag-index.mjs --data D:/Moimin-AI/sample-data --stats
```

기존 원문의 일괄 백필은 다음 명령으로 수행한다. 기본 묶음 크기 128, 허용 범위 1~512이며 유효 벡터를 그대로 재사용한다. 저장된 원본과 회원 권한은 변경하지 않는다.

```powershell
node scripts/rebuild-rag-index.mjs --data D:/Moimin-AI/sample-data --batch 128
```

임베딩 모델 또는 색인 형식 변경 시 백업 후 파생 벡터만 초기화하고 다시 계산하는 명령도 제공한다. 재색인 시간 동안 원문을 변경하지 않도록 API를 중지한 상태에서 실행한다.

```powershell
node scripts/rebuild-rag-index.mjs --data D:/Moimin-AI/sample-data --reset
```

`--reset`은 벡터 테이블의 파생 데이터만 제거한다. 원본 메시지·후기·사진·정산 내역을 삭제하지 않는다. CLI는 대상 디렉터리에 존재하는 `moimin.sqlite`를 사용하고, 새 DB나 원본 테이블을 임의로 생성하지 않는다. 출력에는 문서 수(`documents`), 벡터 BLOB 바이트(`bytes`), 계산(`embedded`), 재사용(`reused`), 기록(`persisted`), 무효 자료(`discarded`), 모델 버전과 형식 및 보존 기한이 포함된다. `embedded` 등의 작업 통계는 이번 프로세스의 누적 수치이며 문서 수와 BLOB 크기는 실제 DB 상태다. 원문·벡터·계정 ID는 출력하지 않는다. 처리 완료 후 같은 DB 경로로 API를 다시 시작한다. 문서별 90일 미사용 벡터와 이전 임베딩/형식 버전을 제한된 묶음으로 정리한다. 필요한 문서는 다음 승인된 조회 시 다시 색인한다.

색인 데이터도 비공개 사용자 자료에서 파생된 데이터이므로 운영 DB와 동일한 접근 통제와 백업 보존 기준을 적용한다. 운영 중 별도 서버에서 ORIGIN 없이 임의의 DB를 공유하는 방식을 사용하지 않는다. 대규모 서비스에서는 검색 후보 범위와 색인 크기, 지연시간을 모니터링하고 별도의 ANN 방식이나 비동기 적재 방식이 필요한지 측정한다.

## 4. API 계약

모든 아래 API는 같은 계정 서버의 로그인 세션(Cookie 또는 Bearer)을 사용한다. 브라우저의 정식 Origin 및 요청 보호 규칙을 적용한다. 서버가 원문과 권한을 직접 조회하기 때문에 클라이언트가 임의 원문을 전달할 필요가 없다.

| 메서드 / 경로 | 설명 |
| --- | --- |
| `POST /api/room-knowledge` | 모임 및 약속 대화 근거 검색과 생성 답변 |
| `POST /api/rag/places/recommend` | 조건을 검증한 장소 후보와 후기·비용 근거 및 생성 설명 |
| `GET/POST /api/rag/assessment` | 권한 범위 내 후기·평가·메뉴 읽기, 등록, 수정, 철회 |
| `GET/POST /api/rag/preferences` | 개인 추천 동의 및 저장·검색 집계·확인 방문 관리 |
| `POST /api/planning-ai`, `POST /api/chat-ai` | 기존 모임/여행 초안·대화 AI 서비스 |

### 방 기록에 질문

`POST /api/room-knowledge`

```json
{
  "groupId": "그룹 ID",
  "activityId": "약속 ID 또는 빈 문자열",
  "question": "이번 약속에 무엇을 챙겨야 해?",
  "mode": "answer"
}
```

질문은 최대 500자이다. `mode`는 `retrieve`(근거 검색) 또는 `answer`(근거 기반 모델 답변)를 사용한다. 응답 예시는 다음과 같다.

```json
{
  "mode": "generated",
  "modelAvailable": true,
  "answer": "물병을 챙기면 됩니다.",
  "evidence": [
    {
      "id": "원문 ID",
      "kind": "message",
      "label": "대화",
      "excerpt": "준비물은 물병과 운동화입니다.",
      "groupId": "그룹 ID",
      "activityId": "약속 ID",
      "roomId": "activity:약속 ID",
      "createdAt": "2026-12-20T01:00:00.000Z"
    }
  ]
}
```

근거 종류는 `message`, `notice`, `post`, `appointment`, `place`, `budget`이다. 의미 검색으로 찾은 원문에는 `match: "semantic"`이 포함될 수 있다. 생성 모델에 연결되지 않았거나 사용량 제한·연결 실패·근거가 바뀐 상황에는 `mode: "retrieval"`과 조회된 근거가 제공된다. 모델이나 벡터 테이블이 원본 기록을 대신하지 않는다. 다른 모임과 약속의 원문은 반환되지 않으며 권한 오류는 403 등 기존 API 상태를 사용한다.

### 장소 추천

`POST /api/rag/places/recommend`

```json
{
  "groupId": "그룹 ID",
  "activityId": "약속 ID",
  "question": "서울 마포구 8명 삼겹살 회식, 1인당 예산 4만원",
  "mode": "answer",
  "limit": 5
}
```

모드는 방 기록 API와 동일하다. 기존 추천 목록, 조건, 금액, 내부 추천 점수, 평점 등의 사실은 서버에서 계산한다. 생성 모드에는 `ai` 속성이 추가된다.

```json
{
  "ai": {
    "mode": "generated",
    "modelAvailable": true,
    "answer": "모임의 후기와 확인한 메뉴 근거가 있습니다. 좌석과 추가 비용은 확인해 주세요.",
    "references": [
      { "ref": 1, "kind": "place", "placeId": "확인된 장소 ID", "label": "등록 장소명" }
    ]
  }
}
```

모델 출력에 승인되지 않은 근거 번호 또는 서버에서 확인하지 못한 금액이 포함되면 원래의 검색 결과를 사용한다. 실제 업체 가격과 예상 비용의 근거를 함께 나타내도록 구성했다.

## 5. 서버 설정 및 배포

| 변수 | 값 또는 용도 |
| --- | --- |
| `MOIMIN_DATA_DIR` | SQLite 저장 디렉터리 |
| `MOIMIN_MEDIA_DIR` | 사진 저장 디렉터리 |
| `MOIMIN_PUBLIC_CATALOG_FILE` | 공개 장소 카탈로그 파일 |
| `MOIMIN_PORT` | API 포트, 개발 기본 8793 |
| `MOIMIN_ORIGIN` | 웹 출처 |
| `MOIMIN_RAG_SEMANTIC_ENABLED` | `1`이면 임베딩 및 영속 벡터 색인 사용 |
| `MOIMIN_AI_PROVIDER` | `openai-compatible` |
| `MOIMIN_AI_CLOUDFLARE_ACCOUNT_ID` | Workers AI를 선택한 경우 사용할 Cloudflare 계정 ID |
| `MOIMIN_AI_MODEL_URL` | 로컬 `http://127.0.0.1:11435/v1/chat/completions` 또는 승인된 HTTPS |
| `MOIMIN_AI_MODEL` | 로컬 `moimin-local-qwen3` 또는 연결 서버 모델 ID |
| `MOIMIN_AI_MODEL_KEY` | 인증 필요 시 서버에서만 사용하는 키 |
| `MOIMIN_ROOM_AI_ENABLED` | `1`이면 모임 기록 및 장소 추천 생성 답변 |
| `MOIMIN_CHAT_AI_ENABLED` | `1`이면 별도 대화 AI 기능 |

`start-local-rag-backend.ps1`은 로컬 구현에 필요한 환경변수를 자동 설정한다. `-RetrievalOnly`에서는 생성 답변을 끄고 영속 벡터 색인을 계속 사용한다. 운영 서버는 HTTPS 연결, 계정·회원 권한, 원본 DB 및 파일 접근 권한, 백업 및 모델 운영 비용을 관리해야 한다.

### 기존 클라우드 시연 데이터를 로컬 Qwen으로 검수

운영 Vercel의 AI 설정은 변경하지 않고 클라우드의 시연 전용 계정 7개와 `[시연]` 표시가 있는 지정 모임 2개를 읽기 전용으로 조회한다. 각 실행 시 별도 SQLite 파일에 계정 ID·암호 해시, 가입 상태, 약속, 대화, 댓글, 정산, 투표·할 일과 해당 사진을 복사한다. 허용 목록 외 모임·회원은 가져오지 않으며 원본 클라우드 세션, 소셜 연동, 원격 알림 정보는 제외한다. 로컬 API는 `127.0.0.1`에만 바인딩하고 생성형 요청은 PC의 Qwen 모델에서 처리한다. QA 중의 로그인·등록·읽음 상태 변경은 새 로컬 DB에만 기록한다. 클라우드 인증값과 로컬 검수 데이터는 작업 PC의 비밀 환경 파일 및 QA 디렉터리에 보관한다.

```powershell
# Qwen 모델 서버가 11435에서 실행된 상태에서 별도 터미널로 QA API 실행
$env:MOIMIN_LOCAL_QA_DIRECTORY='D:/moimin/ai-qa'
node --env-file='D:/moimin/cloud.env' scripts/start-local-cloud-ai-qa.mjs

# local-account QA APK에서는 기본 포트 18904를 사용한다.
adb -s emulator-5572 reverse tcp:18904 tcp:18904
adb -s emulator-5572 install -r 'D:/moimin/spotinmoim-local-qwen-1.1.25.apk'
```

시연 계정으로 로그인한 뒤 모임 또는 약속 대화방에서 상단 AI 아이콘을 누르고 **AI 대화 요약** 또는 **AI 답변 받기**를 선택한다. 요약은 불러온 최신 원문 최대 80개, 12,000자에 제한하며 근거와 함께 표시한다. 질문 답변은 방의 권한 범위에서 RAG 검색된 실제 기록을 사용한다. 에뮬레이터에서 PC가 종료되거나 QA API가 멈추면 생성형 기능을 사용할 수 없다. 일반 HTTPS 계정 APK의 클라우드 모델 설정과 로컬 QA 모드는 별개다.
### Docker 및 클라우드

클라우드 앱에서 `/api/ai/status`는 현재 서버의 생성 모델 설정 여부와 기록 검색 지원 여부를 알려 준다. 생성 모델이 연결되지 않은 환경에서도 등록 장소와 기존 기록으로 초안 작성, 장소·비용 추천, 관련 대화 원문 찾기를 이용할 수 있다. 실제 생성 답변을 활성화하려면 운영자가 승인한 HTTPS OpenAI 호환 모델 URL·모델명·인증 키를 `MOIMIN_AI_MODEL_URL`, `MOIMIN_AI_MODEL`, `MOIMIN_AI_MODEL_KEY`에 서버 비밀값으로 설정한 뒤 배포하고 합성 자료로 응답을 검증한다. 상태 API는 설정을 확인하므로 모델의 실제 응답 성공과 구분한다. 비공개 모임 기록을 외부 모델에 제공하는 경우 승인된 데이터 처리 조건을 확인한 뒤 `MOIMIN_ROOM_AI_ENABLED=1`, `MOIMIN_CHAT_AI_ENABLED=1`을 켠다.

Vercel AI Gateway의 무료 크레딧은 팀 결제수단과 사용 가능한 무료 모델 조건에 따라 제공된다. API 키 없이 연결할 경우 배포 내 요청별 OIDC 토큰을 사용하는 모델 인증 어댑터가 필요하다. [Vercel AI Gateway 인증](https://vercel.com/docs/ai-gateway/authentication-and-byok) · [가격 및 무료 모델](https://vercel.com/docs/ai-gateway/pricing) · [비공개 데이터 보존 조건](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr)

Cloudflare Workers AI를 사용하려면 `MOIMIN_AI_PROVIDER=cloudflare-workers-ai`와 `MOIMIN_AI_CLOUDFLARE_ACCOUNT_ID`를 설정하고, 해당 Cloudflare 계정의 Workers AI REST 호출용 API 토큰을 서버 비밀값 `MOIMIN_AI_MODEL_KEY`로 등록한다. 구조화 응답과 Zero Data Retention을 지원하는 모델 `@cf/meta/llama-3.3-70b-instruct-fp8-fast`의 공식 동기 REST 주소를 사용하며, 모델 변경 시 호환성과 데이터 처리 조건을 다시 검증해야 한다. Free 플랜의 일일 할당량과 초과 시 동작을 확인한다. 이 어댑터는 로컬 테스트에서 HTTP 응답 형식과 권한·이용 한도 처리를 검증했으며 실제 공급자 호출과 운영 활성화는 계정 설정 후 별도로 확인한다. [Workers AI JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/) · [데이터 처리](https://developers.cloudflare.com/workers-ai/platform/data-usage/) · [요금](https://developers.cloudflare.com/workers-ai/platform/pricing/)

[Docker 실행 매뉴얼](DOCKER.md)을 함께 본다. Dockerfile의 런타임에는 임베딩 파일과 토크나이저를 포함한다. Docker Compose는 `MOIMIN_RAG_SEMANTIC_ENABLED=1`을 기본으로 설정하고 `moimin-data` 볼륨에 DB를 보관한다. 원본과 색인이 같은 DB에 있기 때문에 컨테이너를 재생성해도 볼륨을 유지하면 색인을 재사용한다.

```sh
docker compose up -d --build --wait
docker compose logs --tail 100 moimin
```

이미 초기화된 Compose DB를 같은 볼륨에서 유지하며 색인을 재구축한다. 백엔드 컨테이너를 중지한 뒤 유지 관리 명령을 실행하고 다시 띄운다.

```sh
docker compose stop moimin
docker compose run --rm --no-deps moimin node scripts/rebuild-rag-index.mjs --data /var/lib/moimin --stats
docker compose run --rm --no-deps moimin node scripts/rebuild-rag-index.mjs --data /var/lib/moimin --batch 128
docker compose up -d --wait
```
Compose 기본 주소는 `http://127.0.0.1:8080/`이다. Docker 이미지는 Qwen GGUF 또는 GPU 런타임 자체를 포함하지 않는다. 생성 모델 서버를 별도로 운영하며, 컨테이너에서 접근 가능한 승인된 HTTPS OpenAI 호환 엔드포인트를 `MOIMIN_AI_MODEL_URL`로 설정한다. 개발용 루프백 HTTP는 백엔드와 모델 서버가 같은 호스트 네트워크에서 접근할 때만 사용할 수 있다. 컨테이너 내부의 `127.0.0.1`은 호스트 Windows 모델 서버 주소와 다르다. `host.docker.internal` HTTP 주소를 바로 연결하는 구성은 현재 검증한 URL 정책과 일치하지 않는다.

Vercel 클라우드 패키지는 서버용 한국어 임베딩 파일을 포함하고 기존 libsql DB를 사용한다. GitHub Pages는 정적 웹 전용이므로 Node API와 모델 서버를 실행하는 컴퓨팅 환경이 별도로 필요하다. 로컬 Windows 검수와 소스 인수인계에 해당하는 변경이며, 운영 클라우드에 자동으로 검수 DB나 모델 파일을 올리지 않는다.

Docker 자체 실행은 이번 Windows 개발 PC에 Docker CLI가 없어 검수하지 못했다. Linux·컨테이너 운영자는 서버와 모델 실행 환경을 배포한 뒤 계정/권한, 데이터 보존 및 답변 검증을 실제 환경에서 확인한다.

### Gemini 등 외부 모델 개발 설정

Google AI Studio 또는 승인된 외부 모델을 사용하려면 실제 실행 가능한 모델과 서버용 비밀값이 필요하다. Gemini 개발 연동은 합성 자료용 루프백 개발 환경에서만 켤 수 있도록 되어 있다. 비공개 모임 데이터는 외부 공급자의 정책 및 사용자 권한을 확인한 후 승인된 모델 경로와 연동한다.

```powershell
$env:MOIMIN_AI_PROVIDER = 'gemini'
$env:MOIMIN_AI_GEMINI_DEVELOPMENT_ENABLED = '1'
$env:MOIMIN_AI_MODEL_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
$env:MOIMIN_AI_MODEL = Read-Host 'AI Studio에서 확인한 모델 ID'
$env:MOIMIN_AI_MODEL_KEY = Read-Host -MaskInput 'Gemini API 키'
try {
  node scripts/verify-gemini.mjs
} finally {
  Remove-Item Env:MOIMIN_AI_MODEL_KEY -ErrorAction SilentlyContinue
}
```

[Google AI Studio 키 발급](https://aistudio.google.com/apikey) · [Gemini 공식 호환 API](https://ai.google.dev/gemini-api/docs/openai) · [Gemini 추가 약관](https://ai.google.dev/gemini-api/terms)

## 6. 소스 위치 및 검증 명령

| 소스 파일 | 역할 |
| --- | --- |
| `web/server/local/server.mjs` | API 라우팅, 인증 및 공유 일일 사용량 제한 |
| `web/server/local/semantic-knowledge.mjs` | 한국어 임베딩 생성과 코사인 유사도 |
| `web/server/local/persistent-semantic-index.mjs` | 영속 벡터 저장, 최신성 확인, 범위별 색인 재사용 |
| `web/server/local/rag-index-sources.mjs` | 원문 종류별 관리 대상 문서 열거 및 색인 적재 |
| `web/server/local/room-knowledge.mjs` | 모임과 약속 원문 검색, 근거 제시, 권한 재검증 |
| `web/server/local/venue-evidence.mjs` | 후기·메뉴·방문 및 개인/모임/공개 평가 범위 |
| `web/server/local/venue-knowledge.mjs` | 장소 조건, 추천 점수 및 예상 비용 계산 |
| `web/server/local/venue-answer.mjs` | 생성된 장소 추천 설명과 금액 검증 |
| `web/server/local/ai.mjs`, `web/server/planningAiGateway.mjs` | 생성 모델 연결과 구조화 응답 검증 |
| `scripts/setup-local-ai.ps1` | 모델·런타임 설치와 체크섬 검사 |
| `scripts/start-local-ai.ps1`, `scripts/start-local-rag-backend.ps1` | 모델 및 API 실행 |
| `scripts/verify-local-model.mjs`, `scripts/verify-local-rag.mjs` | 실제 모델 및 RAG 검수 |
| `scripts/rebuild-rag-index.mjs` | 기존 데이터 및 영속 색인 유지 관리 |
| `web/src/together/RoomKnowledgePanel.tsx`, `android-native/src/SharedRooms.java` | 웹과 네이티브 모임 기록 질문 UI |

모델 없이 로직 회귀 검사를 수행할 수 있다.

```powershell
$env:TEMP = 'D:/Moimin-AI/tmp'
$env:TMP = $env:TEMP
npm run typecheck
node --test --test-concurrency=2 web/tests/*.test.mjs
npm run build
```

생성 모델 검증과 색인 검증은 다른 단계다. 실제 생성 검증은 모델 실행 후 `node scripts/verify-local-rag.mjs`로 수행한다. 영속 색인은 서버 재시작 후 같은 벡터가 재사용되는지, 원문의 생성·수정·삭제가 반영되는지, 권한이 다른 그룹과 약속의 근거가 검색되지 않는지 검증한다.

### 영속 색인 설치·실행·재시작 검수

독립적인 신규 개발 DB의 로컬 실행과 유지 관리 CLI를 확인했다. 설치 스크립트에서 기존 모델과 런타임 파일의 SHA-256이 일치했다. `-RetrievalOnly`로 API를 실행해 `/api/healthz`의 204 응답과 공개 카탈로그 142개 장소의 생성, 영속 색인 테이블과 관련 SQLite 인덱스 및 트리거 생성을 확인했다.

| 유지 관리 명령 | DB의 문서 수 | 새 임베딩 | 기존 벡터 재사용 |
| --- | ---: | ---: | ---: |
| `--stats` (첫 실행) | 0 | 0 | 0 |
| `--batch 64` | 142 | 142 | 0 |
| 새 Node 프로세스로 다시 `--batch 64` | 142 | 0 | 142 |
| `--reset` | 142 | 142 | 0 |
| 새 Node 프로세스로 `--stats` | 142 | 0 | 0 |

초기 적재·재사용·초기화 이후에도 142개의 벡터와 총 36,352 BLOB 바이트를 확인했다. 위 검수는 합성 개발 DB에서 수행했으며, 기존 사용자의 운영 DB에는 변경을 가하지 않았다. 다른 종류의 문서 및 모델 경로는 자동 테스트와 `verify-local-rag.mjs`를 통해 검증한다.

장소 및 비용 추천 알고리즘, 개인/모임/공개 평가 권한은 [통합 추천 AI 설계](AI_RECOMMENDATION_KNOWLEDGE.md)를 참고한다.

### 최종 통합 검수 (2026-12-20)

- 전체 자동 회귀 테스트 314건 통과, TypeScript 검사 및 웹 프로덕션 빌드 성공.
- 실제 로컬 Qwen 모델과 연동해 8인 회식 장소 및 비용 추천, 대화에서 준비물·장소·비용 검색, AI 모임 초안 생성을 확인했다.
- 서버 재시작 후 저장돼 있던 문서를 검색할 때 새 임베딩 0건, 기존 벡터 2건 재사용을 확인했다. 삭제된 대화의 색인도 제거됐다.
- 별도 계정의 비공개 근거 접근 차단, 원문 변경 시 색인 무효화, 색인 손상 복구는 자동 테스트로 확인했다.
- GitHub의 `main` 브랜치를 Windows에서 새로 복제해 `npm ci`, 모델 설치 파일 검증, 실제 Qwen·RAG 통합 검수, 색인 재구축 및 웹 빌드를 다시 성공했다. 재구축한 문서 8건은 다음 프로세스에서 모두 재사용됐다. `.gitattributes`로 모델 토크나이저의 원본 줄 바꿈과 바이트를 보존한다.

검증 데이터와 모델 실행 파일은 각 개발 환경에서 생성하거나 설치 스크립트로 확보한다. 원본 운영 데이터 및 실제 인증 키는 저장소에 포함하지 않는다.

### 실제 웹·Android 사용자 흐름 검수

2026-12-20 로컬 Node API·SQLite·Qwen을 함께 실행하고 별도 검수 DB에서 기능을 실제 등록했다. 모바일 웹은 320·390·460px에서 하단 메뉴 및 마이 바로가기 39개 진입을 확인했다. 정상 가입·오류 코드 확인·비밀번호 재설정·탈퇴는 검수 메일 전송기를 사용해 원본 계정 DB의 변경과 세션 만료까지 검사했다.

- 두 계정으로 모임 생성·가입·승인·운영진 임명과 해제, 전체/약속 공지, 채팅 답장·태그·반응·스티커, 투표 및 할 일, 게시판과 앨범 댓글, 후기 이미지와 별점 입력을 검증했다. 웹에서 모임 프로필 닉네임 및 이전에 사용한 내 프로필의 재사용도 확인했다.
- AI로 모임·약속 초안을 만들고 장소를 선택·등록했다. 실제 Qwen 대화 요약·기록 질문, 후기·메뉴 가격을 반영한 추천 결과와 근거를 검증했다.
- 카카오 REST 업체 검색과 자동차·도보·대중교통 경로를 실제 조회했다. 공개 지도 JavaScript 키에는 실행 중인 웹 출처를 등록해야 한다. `http://127.0.0.1:5217`의 로컬 개발 지도, 대중교통 경로 5개 선택, 실제 약속의 길찾기, DAY 1 자동차 동선 및 이동 재생·정지, DAY 2의 한 장소 지도 표시를 확인했다. 지도 SDK 오류 시 반환된 경로의 위치도를 표시한다.
- 장소 보관함은 개인 추천 기록 동의와 독립된 계정별 SQLite 테이블을 사용한다. 서로 다른 브라우저 및 두 Android 에뮬레이터에서 저장·재로그인·저장 해제의 동기화와 다른 계정 격리를 확인했다. 기존 로컬 저장 자료는 계정별 1회만 이전한다.
- 정산에서 예상 비용, 예산, 지출, 예치금, 최종 정산 및 달력 조회와 두 계정의 원장 변경 동기화를 확인했다. 네이티브 앱도 로컬 계정 APK를 빌드해 에뮬레이터에 설치했다.

실제 서비스의 이메일 발송 계정, 외부 OAuth 제공자, 앱 종료 후 OS 푸시 수신은 각 운영 설정이 필요하며, 위 로컬 검수에서는 실제 외부 회원의 인증 또는 푸시 수신을 확인하지 않았다.
