# 스팟인모임 AI·RAG 백엔드 인수인계

2026년 12월 20일 · 모임·약속 전용 서비스

## 1. 서비스에서 AI가 맡는 역할

| 이용 화면 | 데이터 및 처리 |
| --- | --- |
| AI 모임 찾기 | 공개 모집 중인 조건 일치 모임을 서버에서 검증하고, 해당 후보 안에서 모델이 추천합니다. |
| 장소 추천·약속 초안 | 지역·업종·거리와 좌표를 먼저 검증합니다. 현재의 한국어 의미 검색과 카카오 실제 검색·저장·등록을 사용합니다. 외부 모델의 일정·장소 선택은 검증한 공개 카탈로그 ID에서만 허용합니다. |
| 대화 요약·검색·후기 초안 | 기존 서버 AI 게이트웨이에서 입력 원문과 회원 권한, 결과의 근거 ID를 검사합니다. |
| 모임 질문·기록 검색(RAG) | 로그인한 회원의 현재 모임 또는 약속에서 질문과 관련된 대화·공지·게시글·후기·일정 사실을 찾습니다. 연결한 모델이 있으면 그 근거를 바탕으로 답하고, 설정 전에는 검색 원문과 근거를 표시합니다. |
| 예상 정산 | 기존 원장·인원수·단가를 기준으로 금액을 계산합니다. 모델 답변으로 원장이나 수치를 자동 변경하지 않습니다. |

## 2. 구성과 데이터 흐름

```mermaid
flowchart LR
    U[Android 및 웹] -->|질문과 현재 방 ID| A[Node REST API]
    A --> B[계정 세션 및 승인 회원 확인]
    B --> C[SQLite 또는 Turso]
    C --> D[현재 방 최근 기록 검색]
    D --> E[관련 근거 상위 12개]
    E --> F{승인된 생성 모델 연결 여부}
    F -->|연결| G[구조화 답변 및 근거 번호 검증]
    F -->|미연결| H[원문 근거 검색 결과]
    G --> I[권한과 원문 최신 상태 재확인]
    I --> U
    H --> U
```

- 검색은 서버 DB의 현재 레코드를 조회합니다. 임의로 복제된 대화 스냅샷이나 외부 벡터 서비스에 회원 대화를 색인하지 않습니다.
- 한국어 키워드·주제 단서·등록 일정 사실을 활용해 최근 30일의 메시지와 게시글을 관련도순으로 선별합니다. 상위 근거는 최대 12개입니다. 일반 모임 질문에서는 같은 모임의 등록 약속 정보도 포함할 수 있고, 약속 질문에서는 해당 약속의 기록만 검색합니다.
- 검색량 제한은 메시지 250개, 게시글 80개, 모임 약속 30개입니다. 추후 자료가 많아지면 권한 범위별 검색색인 및 임베딩 기반 재정렬을 추가할 수 있습니다.
- 모델은 근거만 사용하며, 모임의 다른 방 대화나 삭제된 기록을 조회하지 않습니다. 답변에 연결한 근거 번호를 검사하고 모델 호출 후 권한과 원문 상태를 다시 검증합니다. 근거가 없으면 확인할 수 없다는 상태를 반환합니다.
- 장소·일정 원본과 회원 데이터를 외부 모델에 무조건 넘기는 구조를 피합니다. 카카오 등 외부 공급자 데이터의 모델 제공 범위는 공급자 이용 조건을 확인한 뒤 확장합니다.

## 3. 주요 API 계약

`POST /api/room-knowledge` — 로그인 필요. Bearer 세션을 사용하거나 웹의 기존 계정 세션을 사용합니다.

```json
{
  "groupId": "그룹 UUID",
  "activityId": "약속 UUID 또는 빈 문자열",
  "question": "이번 약속에 무엇을 챙겨야 해?",
  "mode": "answer"
}
```

`mode`는 `retrieve`(근거 검색) 또는 `answer`(설정된 모델로 답변)입니다. 질문은 최대 500자입니다. 응답은 다음 모양입니다.

```json
{
  "mode": "retrieval",
  "modelAvailable": false,
  "answer": "질문과 관련된 기록 1개를 찾았어요. 아래 원문을 확인해 주세요.",
  "reason": "MODEL_NOT_CONFIGURED",
  "evidence": [
    {
      "id": "원문 레코드 UUID",
      "kind": "notice",
      "label": "준비물 공지",
      "excerpt": "물병과 운동화를 챙겨 주세요.",
      "groupId": "그룹 UUID",
      "activityId": "약속 UUID",
      "roomId": "activity:약속 UUID",
      "createdAt": "2026-12-20T01:00:00.000Z"
    }
  ]
}
```

근거 종류는 `message`, `notice`, `post`, `appointment`입니다. 모델 답변 성공 시 `mode: generated`가 반환되며 근거에는 인용한 원문이 포함됩니다. 모델 미설정·호출 실패·잘못된 답변은 `retrieval` 모드로 원문을 보여줍니다. 클라이언트는 모드를 구분해 표시합니다. 권한이 없으면 접근을 거부하며 해당 방 데이터를 가져오지 않습니다.

기존 모델 API는 `/api/planning-ai`와 `/api/chat-ai`를 유지합니다. RAG API는 원문을 클라이언트에서 첨부하지 않고 서버에서 직접 검색합니다.

## 4. Gemini 개발 연동

Google AI Studio에서 개발용 프로젝트의 API 키와 실제 사용 가능한 모델명을 발급합니다. [API 키 발급](https://aistudio.google.com/apikey) · [공식 Gemini 호환 API](https://ai.google.dev/gemini-api/docs/openai)

현재 구현에는 Gemini 호환 어댑터가 있습니다. 가족 이용을 포함하는 현 서비스는 공급자의 연령·개인정보 데이터 처리 조건 때문에 Gemini를 운영 비공개 데이터에 연결하지 않고, 루프백 개발용 합성 데이터에서만 활성화하도록 구성했습니다. [Gemini 추가 약관](https://ai.google.dev/gemini-api/terms)

로컬 개발에서만 아래 변수를 설정합니다. API 키는 채팅, Git, APK, 프런트엔드 설정에 포함하지 않습니다.

```powershell
$env:MOIMIN_AI_PROVIDER = 'gemini'
$env:MOIMIN_AI_GEMINI_DEVELOPMENT_ENABLED = '1'
$env:MOIMIN_AI_MODEL_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
$env:MOIMIN_AI_MODEL = Read-Host 'AI Studio에서 확인한 모델 ID'
$env:MOIMIN_AI_MODEL_KEY = [Net.NetworkCredential]::new('', (Read-Host 'Gemini API 키' -AsSecureString)).Password
try {
    node scripts/verify-gemini.mjs
    if ($LASTEXITCODE -eq 0) { npm run serve:local }
} finally { Remove-Item Env:MOIMIN_AI_MODEL_KEY -ErrorAction SilentlyContinue }
```

Gemini 어댑터는 공급자의 공식 호환 엔드포인트를 사용합니다. 별도 자체 모델은 다음 변수를 설정합니다.

| 변수 | 용도 |
| --- | --- |
| `MOIMIN_AI_PROVIDER` | `openai-compatible` (기본값) 또는 `gemini` (개발 전용) |
| `MOIMIN_AI_MODEL_URL` | 자체 또는 승인된 모델의 HTTPS `/v1/chat/completions` 주소. 로컬 개발용 루프백 HTTP도 허용 |
| `MOIMIN_AI_MODEL` | 연결할 모델 식별자 |
| `MOIMIN_AI_MODEL_KEY` | 서버 비밀값 |
| `MOIMIN_CHAT_AI_ENABLED` | 선택한 모델의 기존 대화 요약·검색 연결을 사용할 때 `1` |
| `MOIMIN_ROOM_AI_ENABLED` | 승인된 비공개 데이터 처리 모델에서 RAG 생성 답변을 사용할 때 `1` |

생성 환경 변수가 없으면 이미 구현된 RAG 원문 검색은 계속 작동합니다. 운영 모델 공급자의 이용약관과 데이터 처리 조건, 사용자 동의 및 연령 범위를 결정한 뒤 실제 생성 모델을 연결합니다.

## 5. 구현 위치 및 검수

| 소스 | 역할 |
| --- | --- |
| `web/server/local/room-knowledge.mjs` | 권한 범위 기반 검색, 관련도, 근거, 모델 결과 검증 |
| `web/server/local/ai.mjs` | 계정 서버와 모델 연결 설정 |
| `web/server/planningAiGateway.mjs` | 공유 구조화 모델 클라이언트 및 기존 AI 기능 |
| `web/server/local/server.mjs` | API 라우팅, 요청/사용량 제한 |
| `web/src/together/RoomKnowledgePanel.tsx` | 웹 모임 질문 화면 |
| `android-native/src/SharedRooms.java` | 네이티브 모임·약속 대화 화면의 모임 질문 진입 |

```powershell
npm ci
npm run typecheck
npm test
```

두 계정을 각각 로그인해 접근 가능한 방의 자료만 나오는지 확인합니다. 일반 모임 방 및 별도 약속 방의 기록을 구분하고, 삭제된 메시지와 가입하지 않은 방의 내용이 조회되지 않는지 점검합니다. 모델이 없는 상태, 잘못된 모델 응답, 연결 오류에도 근거 검색이 작동하는지 확인합니다.

## 6. 인수인계 시 운영자가 준비할 것

- 운영용 생성 모델 서비스와 결제·API 키, 비공개 데이터 처리 정책을 확정합니다. 키는 서버 환경 변수에서 관리합니다.
- 월별 모델 호출량·토큰·비용 상한을 모니터링합니다. 현재 RAG 검색은 계정당 분당 6회, IP당 분당 24회 제한을 사용합니다. 모델 생성은 추가로 계정당 하루 30회, 서비스 전체 하루 500회(KST)로 제한합니다.
- 질문의 관련도와 답변 근거를 서비스 로그에 민감한 본문을 남기지 않는 형태로 모니터링합니다.
- 상용 모델의 실제 응답을 검수한 후 생산 환경에 활성화합니다. 현 개발 PC에 있던 Gemini 키는 403(유출 신고된 키)으로 차단되어 실제 공급자 호출에 새 키가 필요합니다.