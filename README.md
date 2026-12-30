# 스팟인모임 모임 사이트

모임 발견·가입, 약속, 대화, 게시판과 후기를 제공하는 웹·Android 프로젝트입니다. 기본 웹 개발 환경은 이 컴퓨터에서 실행하는 Node.js API와 SQLite를 사용합니다. 기존 운영 데이터는 별도로 유지됩니다.

[휴대폰용 클라우드 계정 APK 1.1.41](https://github.com/giry02/moimin/releases/download/android-v1.1.41/spotinmoim-cloud-account-1.1.41.apk) · [PC 연결형 로컬 Qwen AI 검수 APK 1.1.25](https://github.com/giry02/moimin/releases/download/android-v1.1.25/spotinmoim-local-qwen-1.1.25.apk) · [네이티브 체험판 1.1.6](https://github.com/giry02/moimin/releases/download/android-v1.1.6/spotinmoim-1.1.6.apk) · [Docker 실행](docs/DOCKER.md) · [백엔드 기술 목록](TECH_STACK.md) · [AI 개발 가이드](docs/AI_DEVELOPMENT_GUIDE.md) · [AI·RAG 백엔드 인수인계](docs/AI_RAG_HANDOFF.md) · [기능 구현 및 운영 연동 현황](docs/SERVICE_STATUS.md)

계정용 APK는 등록된 이메일과 비밀번호로 로그인합니다. [Vercel 클라우드 검수판](https://spotinmoim-cloud.vercel.app/)은 원격 Turso SQLite 데이터베이스와 비공개 Vercel Blob 사진 저장소를 사용합니다. HTTPS 계정 전용 APK는 같은 서버에 연결됩니다. 로컬 개발·검수는 기존 Docker 서버로도 실행할 수 있습니다. [Android 설정](android-native/README.md) · [데이터 이관 안내](web/server/cloud/MIGRATION.md)

## AI·RAG 백엔드 인수인계

로컬 모델 설치, 계정 API 실행, SQLite 영속 벡터 색인 적재·재색인, 실제 모델 검증까지 백엔드 담당자가 재현할 수 있습니다.

- [AI·RAG 전체 설치 및 실행 매뉴얼](docs/AI_RAG_HANDOFF.md)
- [장소·모임 추천 및 RAG 설계](docs/AI_RECOMMENDATION_KNOWLEDGE.md)
- [Docker 실행 및 데이터 보관](docs/DOCKER.md)

RAG 전용 실행은 `scripts/setup-local-ai.ps1`, `scripts/start-local-ai.ps1`, `scripts/start-local-rag-backend.ps1`을 사용합니다. 생성 모델 없이 벡터 색인과 검색부터 개발하려면 `scripts/start-local-rag-backend.ps1 -RetrievalOnly`로 실행합니다. 아래 Windows 개발 명령도 같은 계정 API와 RAG를 사용합니다.

## Windows에서 시작하기

Node.js 22.18 이상, npm, PowerShell 7이 필요합니다. PowerShell에서 이 폴더를 연 뒤 실행합니다.

```powershell
npm run setup
npm run dev
```

- 웹 화면은 [http://127.0.0.1:5217/](http://127.0.0.1:5217/)에서 열립니다.
- 설정은 의존성을 설치하고 내장 공개 장소에서 AI용 자료를 생성합니다. npm 설치 이후에는 `npm run catalog`로 자료를 다시 만들 수 있습니다.
- Windows 실행 스크립트는 계정 API와 영속 벡터 색인을 8793에서 실행하며, 별도 터미널에서 `scripts/start-local-ai.ps1`로 시작한 로컬 Qwen 모델(`127.0.0.1:11435`)을 연결합니다. 생성 모델을 실행하기 전에도 공개 장소 및 원본 기록 검색을 사용할 수 있습니다.
- 다른 PC에서 모델을 연결하려면 `SPOTLOG_PLANNING_AI_MODEL_URL`, `SPOTLOG_PLANNING_AI_MODEL`을 실행 환경에 설정합니다. 인증이 필요한 경우 서버 환경의 `SPOTLOG_PLANNING_AI_MODEL_KEY` 또는 `SPOTLOG_PLANNING_AI_MODEL_KEY_FILE`을 설정합니다.
- 프론트엔드만 시작할 때는 `npm ci` 후 `npm run dev:web`을 사용합니다. `web/.env.example`을 참고해 필요한 항목을 `web/.env.local`에 설정합니다.

## 예시 화면 확인

| 기능 | 진입 경로 |
| --- | --- |
| 실제 업체 검색 | [카카오 업체 검색](https://spotinmoim-cloud.vercel.app/#business-search) → 로그인 → 업체명 또는 지역·업종 입력 → 상세·길찾기 |
| AI 모임 찾기 | [모임 찾기](http://127.0.0.1:5217/#together-find) → AI로 모임 찾기 → “서면에서 처음 가기 좋은 독서 모임” |
| 모임 장소 추천 | [우리 가족 여행](http://127.0.0.1:5217/#group-family-busan) → 업체 찾기 → AI로 만날 장소 찾기 → “부산 기장에서 바다가 보이는 카페” |
| 사진과 업체 별점 후기 | 모임 홈 → 모임 후기 쓰기 → 사진 추가 → 함께 간 장소 경험도 남기기 → 업체 선택과 별점 → 후기 등록. [모임 게시판](http://127.0.0.1:5217/#groupboard-family-busan)과 업체 상세의 우리 평가에서 확인합니다. |

기존 예시를 SQLite에 넣으려면 서버와 같은 `MOIMIN_DATA_DIR` 환경에서 `node web/server/local/seed-sample.mjs`를 실행합니다. 모임·약속·대화·게시글·앨범·공개 장소를 [일반 웹 주소](http://127.0.0.1:5217/)와 계정용 APK에서 확인할 수 있습니다. 별도로 기기 저장만 쓰는 [브라우저 체험 모드](http://127.0.0.1:5217/?demo=report#home)도 열 수 있습니다. [예시 계정과 Docker 설정](docs/DOCKER.md)

## 빌드와 배포 준비

```powershell
npm test
npm run build
npm run preview
```

미리보기용 API는 별도 터미널에서 npm run serve:local 로 시작합니다. 빌드 결과는 `web/group-site/dist/`에 생성되고, 미리보기는 포트 5218을 사용합니다. 하위 경로에 정적 웹을 올릴 경우 `SPOTLOG_GROUP_BASE=/repository-name/`처럼 URL 경로를 지정해 빌드합니다.

`main`을 업데이트하면 GitHub Actions가 [모임 사이트](https://giry02.github.io/moimin/)를 빌드하고 GitHub Pages에 배포합니다. 이 경로는 기존 정적 웹 호환 모드입니다. 로컬 SQLite 서버와 사진 파일은 GitHub에 게시되지 않습니다.

| 배포 화면 | 바로가기 |
| --- | --- |
| 종류별 약속 | [예시가 채워진 홈](https://giry02.github.io/moimin/?demo=report#home) |
| 실제 업체 검색 | [카카오 업체 검색](https://spotinmoim-cloud.vercel.app/#business-search) → 로그인 → 업체명 또는 지역·업종 입력 → 상세·길찾기 |
| AI 모임 찾기 | [문장으로 모임 검색](https://giry02.github.io/moimin/?view=ai#together-find) |
| AI 장소 추천 | [문장으로 장소 추천](https://giry02.github.io/moimin/#ai-places) |
| 사진·별점 후기 | [모임 게시판 예시](https://giry02.github.io/moimin/?demo=report#groupboard-family-busan) |

배포본의 AI 모임 검색과 장소 추천은 브라우저에서 실행되는 한국어 임베딩 모델을 사용합니다. 검색어는 모델 서버로 보내지 않으며 첫 검색 때 약 9MB의 모델 파일을 내려받습니다. 추천 대상은 사이트에 등록된 공개 모임과 장소입니다. 모델 출처와 조건은 [라이선스 안내](assets/semantic-search/NOTICE.md)에 기록했습니다.

`?demo=report` 주소는 예시 약속과 후기를 보여주는 체험 모드입니다. 여기에 작성한 내용은 방문자의 브라우저에 저장됩니다. 대화 요약의 핵심 원문과 자연어 대화 검색에는 같은 한국어 모델을 사용합니다. 연결형 AI 서비스를 쓰려면 `/api/planning-ai`, `/api/chat-ai` 또는 해당 서비스의 HTTPS 주소를 구성합니다.

## 서버와 Android

[인증·사진·실시간 피드·신고·탈퇴·길찾기 설정](TECH_STACK.md) · [Android 네이티브 빌드](android-native/README.md) · [에뮬레이터에서 두 계정 검수](android-native/PREVIEW.md) · [기존 사진 추출 안내](web/server/local/MEDIA_MIGRATION.md)

### 서비스 관리자

운영 관리자 화면은 같은 API 서버의 `/admin.html`에서 엽니다. `npm run build`로 웹을 빌드하고 `npm run provision:local`의 출력에서 관리자 전용 계정의 내부 ID를 확인합니다. 서버의 `MOIMIN_OPERATOR_IDS`에 책임 관리자 ID를 쉼표로 구분해 설정한 뒤 웹과 API 서버를 실행합니다. 유지보수 시에는 기존 운영자의 내부 ID로 접근할 수 있습니다. 로컬 기본 실행 주소는 `http://127.0.0.1:8080`이고, 실행 명령은 `node web/server/local/serve.mjs`입니다.

책임 관리자는 운영자 권한을 부여·회수합니다. 책임 관리자와 신고 담당자는 검토 대기 신고의 담당자를 지정하고, 사유를 남겨 게시글·대화·댓글·첨부를 숨기거나 계정을 기간제로 제한합니다. 고객지원은 회원과 모임의 요약 정보만 조회합니다. 조회·담당 배정·조치·복원·권한 변경은 감사 기록에서 확인합니다.

활성 계정 제한은 기존 모임·약속 기록을 읽을 수 있는 상태에서 새 작성과 변경을 막습니다. 모임 공개 숨김은 발견·신규 가입·초대 수락에 적용되며 기존 멤버의 기록은 유지합니다. 운영자가 조치를 해제하면 변경 전 접근 범위 안에서 복원됩니다. 관리자 접근은 브라우저 로그인 세션과 서버에 저장한 역할로 확인합니다.

`문의·이의제기`는 접수 유형과 답변 상태별로 확인합니다. 고객지원은 일반 문의, 신고 담당자는 이의제기, 책임 관리자는 두 유형을 처리할 수 있습니다. 회원은 웹 마이의 고객지원과 Android 마이의 `고객지원·신고 결과`에서 본인의 접수·답변·신고 결과·이용 조치를 확인합니다. 이의제기에 답변하면 문의 상태가 바뀌며 실제 제한의 해제는 운영 조치 메뉴에서 처리합니다.

- **보안 설정**에서 인증 앱을 등록합니다. 서버에 `MOIMIN_OPERATOR_MFA_KEY`로 임의의 32바이트 base64url 키를 저장하고, 운영자 전원에게 필수로 적용할 때 `MOIMIN_OPERATOR_MFA_REQUIRED=1`을 함께 설정합니다. 키를 교체하면 기존 저장값에 접근할 수 없으므로 재등록 절차와 서버 백업을 함께 관리합니다.
- **운영 점검**에는 동일 대상 신고 묶음, 가입·메일·푸시 처리 수, AI·지도·업체 API 사용 상태가 표시됩니다. 회원이 문의에 명시적으로 공유한 정산만 합계·상태를 조회할 수 있습니다.
- **장소·후기**에서 장소 이름·주소·종류와 노출 상태를 바꾸고 공개 후기 노출을 복원할 수 있습니다. 주소 정정은 기존 좌표를 확인 필요로 표시하며 이미 저장한 약속의 동선을 다시 쓰지 않습니다.
- **사업 운영**에서 모임 홍보·업체·투어·광고를 검토하고 노출 기간과 성과를 관리합니다. 웹 `#partners`에서 승인된 카드를 볼 수 있습니다. 투어 예약과 취소는 인원·정원에 반영되며 결제는 처리하지 않습니다.
