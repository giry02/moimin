# 스팟인모임 기술 목록과 백엔드 인수인계

2026년 12월 21일 · 모임 전용 프로젝트 · Android 1.1.22

스팟인모임은 네이티브 Android 앱, React 웹, Node.js API, SQLite DB로 구성됩니다. 자체 서버용 웹과 서버 연결형 Android 앱은 계정과 모임 데이터를 공유합니다.

- [전체 소스 저장소](https://github.com/giry02/moimin) (main)
- [Android 1.1.22 클라우드 릴리스](https://github.com/giry02/moimin/releases/tag/android-v1.1.22) · [클라우드 계정 APK](https://github.com/giry02/moimin/releases/download/android-v1.1.22/spotinmoim-cloud-account-1.1.22.apk)
- [Android 1.1.11 릴리스](https://github.com/giry02/moimin/releases/tag/android-v1.1.11) · [로컬 계정 검수 APK 다운로드](https://github.com/giry02/moimin/releases/download/android-v1.1.11/spotinmoim-local-account-1.1.11.apk)
- [Vercel 클라우드 검수판](https://spotinmoim-cloud.vercel.app/)은 네이티브 HTTPS 계정 앱과 동일한 계정 및 원격 DB를 사용합니다. [공개 GitHub Pages 웹](https://giry02.github.io/moimin/)은 기존 호환 모드입니다.

Android 1.1.11에는 공유 정산의 월별 목록·달력과 항목별 예상 예산, DAY 동선의 이동 방향 화살표, 카카오맵 Android SDK 배경 지도가 포함됩니다. Android 1.1.13은 로그인, 서버 조회, 명시적 요청 및 지도 조회 중 원형 진행 표시를 제공하며 완료·오류 시 해제합니다. 자동 갱신 중 기존 화면은 유지합니다. Android 1.1.14는 소셜 로그인 연결 상태 및 조회 실패를 안내하고 다시 확인할 수 있게 합니다. Android 1.1.15는 기존 이메일 계정에 비밀번호 재확인과 카카오 OAuth 인증을 거쳐 카카오 계정을 연결할 수 있게 합니다. Android 1.1.16은 카카오 실제 업체 검색과 메시지 공감을 지원합니다. Android 1.1.17은 카카오 업체의 약속 등록·AI 장소 추천 연동과 GPS 최초 조회를 개선했습니다. Android 1.1.18은 지역·세부 행정구역·업종·업체/음식명·실제 좌표 기반 반경을 장소 추천에 적용하고 조건에 맞는 업체의 직선거리순 정렬을 제공합니다. Android 1.1.19는 카카오 문화시설과 세부 숙박 유형을 조건에 맞춰 검색합니다. Android 1.1.20은 기존 저장 장소의 문화시설 분류를 정확하게 표시합니다. Android 1.1.21은 모임·약속의 질문과 기록 검색, 설정된 모델의 근거 기반 답변을 연결합니다. Android 1.1.22에는 네이티브 게시판·앨범 대댓글과 채팅 멤버 태그를 반영했습니다. 웹과 공용 서버는 돌림판·사다리·챌린지 공유를 지원합니다.

## 검토한 일곱 가지 결정

| 항목 | 현재 선택과 남은 결정 |
| --- | --- |
| 개발 방식 | 기존 화면과 검증 로직을 유지하고 계정·저장·통신 계층을 교체했습니다. |
| 백엔드 | 로컬 환경은 Node.js·SQLite·비공개 파일 저장소, Vercel 검수 환경은 Node.js 함수·Turso SQLite 호환 DB·비공개 Blob을 사용합니다. |
| 앱 | Android 기본 빌드는 Java와 Android View로 구성했습니다. 웹은 별도 클라이언트로 유지합니다. |
| 서비스명 | 스팟인모임을 유지합니다. |
| 1차 범위 제안 | 계정, 공개 모임 찾기·가입·승인, 약속·참석, 모임과 약속 대화, 공지·게시판·사진, 신고와 탈퇴를 우선합니다. AI, 정산, 게임, 상세 앨범 등은 기존 기능과 데이터의 동기화 범위를 확인한 뒤 공개 범위를 정합니다. |
| 저장소 이전 | [giry02/moimin](https://github.com/giry02/moimin)의 main 작업본을 유지했습니다. 조직 소유권 변경은 담당자, 비밀값 재발급, 배포 권한을 확정한 뒤 진행합니다. |
| 사진 권리 | 사용 허가를 확인할 담당자는 미정입니다. 서비스 운영 책임자가 소유자·출처·상업 이용 허용·표기 의무·증빙을 사진별로 확인하고 미확인 자료를 공개 목록에서 제외하는 방안을 권합니다. |

## 기술 구성

| 영역 | 구현과 진입점 |
| --- | --- |
| Android 앱 | Java, Android View, JDK 21, minSdk 26, targetSdk 36, Build Tools 36.0.0. APK는 현재 소스와 정적 데이터로 빌드하는 네이티브 앱입니다. [빌드](android-native/README.md) |
| 웹 프런트엔드 | React 19.2.3, TypeScript 6.0.3, Vite 8.2.2, Lucide 아이콘. [모임 화면](web/src/group-site/GroupSite.tsx)과 [서버 연결](web/src/together/moiminCloudGroups.ts) |
| 백엔드 | Node.js 22.18 이상, 내장 HTTP, REST 및 RPC API. [API](web/server/local/server.mjs), [인증](web/server/local/auth.mjs), [모임 및 권한](web/server/local/groups.mjs) |
| 데이터베이스 | 로컬 SQLite (`node:sqlite`), 클라우드 Turso (`libsql`), 계정·세션, 모임·약속, 대화·게시판, 알림, 정산·투표·할 일 등 관리. [이관 방법](web/server/cloud/MIGRATION.md) |
| 사진·영수증 저장 | 사진의 식별자·형식·소유자를 DB에 기록하고 파일은 `MOIMIN_MEDIA_DIR`에 저장합니다. 비공개 파일 전달은 회원 권한을 검사합니다. Docker 데이터·사진 볼륨을 분리했습니다. Vercel에서는 비공개 Blob에 원본 파일을 저장하고 같은 회원 권한 검사로 전달합니다. |
| 로그인·보안 | 이메일 인증·세션, 카카오·네이버·구글·애플 OAuth 연동 구조, Android Keystore, 서버 측 권한 검사. 인증 메일 및 소셜 로그인은 운영 제공사 설정이 필요합니다. |
| 실시간·알림 | Server-Sent Events(SSE), 커서 페이지네이션, 태그·답장·공지 알림. Vercel에서는 DB 변경 이력과 만료되는 요청 제한을 인스턴스 간 공유합니다. 웹 VAPID 푸시 및 Android FCM 연동 구조가 있습니다. |
| 지도·위치 | Android 위치 권한 및 위치 조회, 카카오 지도·모빌리티 경로, MapLibre GL 6.5.0 웹 지도, Android 네이티브 지도 렌더링 및 OSM 미리보기. 공급자 키와 이용 권한은 운영 서버에서 설정합니다. |
| AI·RAG | 한국어 64차원 임베딩(`kor-static-embedding-64`), SQLite 영속 벡터 색인(`rag_vector_documents`), 권한 필터와 코사인 유사도, 후기·메뉴·정산 근거 기반 추천, Qwen3-4B-Instruct-2507 로컬 llama.cpp 추론 서버. [모델 출처](assets/semantic-search/NOTICE.md) · [AI·RAG 설치·실행 매뉴얼](docs/AI_RAG_HANDOFF.md) · [추천 설계](docs/AI_RECOMMENDATION_KNOWLEDGE.md) |
| 정산·영수증 | SQLite 공유 정산, N분의 1 분담·예치금·최종 송금 내역, 영수증 파일 등록. 웹 Tesseract.js 7.0.0 한국어·영어 OCR. [공유 정산 API](web/server/local/settlements.mjs) |
| 컨테이너 | Docker Compose, Node.js 24 Bookworm Slim 이미지, 데이터·사진 볼륨, HTTP 상태 검사. [실행](docs/DOCKER.md) |
| 소스·배포 | GitHub main, Actions Pages 워크플로 및 APK 릴리스. [Pages 설정](.github/workflows/deploy-pages.yml)은 공개 웹 호환 모드를 사용합니다. 자체 SQLite API는 서버 운영 환경에서 구동합니다. |

## 로컬 실행과 검증

저장소 루트에서 실행합니다. AI 모델과 영속 벡터 색인을 포함한 백엔드는 [전용 설치·실행 매뉴얼](docs/AI_RAG_HANDOFF.md)을 따릅니다. 기존 웹 개발 환경은 Windows에서 `npm run setup` 다음 `npm run dev`로 웹 5217과 API 8793을 시작합니다. AI와 카카오를 제외하고 검수하려면 `npm run dev -- -WithoutAi -WithoutDirections`를 사용합니다. [웹 열기](http://127.0.0.1:5217/)

다른 환경에서는 `npm ci` 후 두 터미널에서 각각 `npm run serve:local`과 `npm run dev:web`을 실행합니다. 빌드 결과를 확인할 때도 API를 실행하고 `npm run build`와 `npm run preview`를 사용합니다. 원격 서버가 필요한 설정을 생략해도 외부 계정으로 자동 접속하지 않습니다.

현재 개발 PC의 Docker 검수 서버는 [http://127.0.0.1:18090/](http://127.0.0.1:18090/)에서 열립니다. 해당 서버를 Android 에뮬레이터에서 사용할 때는 `adb reverse tcp:8793 tcp:18090`으로 연결합니다.

검수 계정은 서버 운영자가 폐기 가능한 `.test` 주소로 만듭니다. 비밀번호를 소스나 문서에 기록하지 마세요. 별도 PowerShell 창에서 다음을 실행하고 두 번째 계정은 다른 주소와 이름으로 만듭니다.

```powershell
$env:MOIMIN_QA_EMAIL = 'member1@example.test'
$env:MOIMIN_QA_NAME = '검수회원1'
$env:MOIMIN_QA_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host '검수 비밀번호' -AsSecureString)).Password
try { npm run provision:local } finally { Remove-Item Env:MOIMIN_QA_PASSWORD }
```

Android 기본 APK는 서버 주소가 없으면 기기 체험용으로 작동합니다. 에뮬레이터용 별도 APK는 `adb reverse tcp:8793 tcp:8793`으로 이 PC의 API에 연결합니다. 운영 APK는 승인된 HTTPS 주소를 `MOIMIN_ANDROID_API_ORIGIN`으로 지정하고 다시 빌드합니다. 기본 빌드는 배포 웹사이트를 다운로드하지 않으며 WebView를 포함하지 않습니다.

## 정산 달력과 예상 예산

계정으로 로그인한 뒤 **내 모임 → 모임 정산** 또는 **약속 → 비용 정산**에서 이용합니다. 기존 기기 체험용 예산 도구를 서버 공유 정산에 연결했습니다.

| 기능 | 동작과 구현 위치 |
| --- | --- |
| 월별 정산 기록 | 지출·예치금·최종 정산 송금 내역을 월별 달력과 목록으로 열람합니다. 날짜를 선택하면 해당 날짜의 기록을 확인합니다. 모임 정산에서는 연결된 약속별 내역도 확인할 수 있습니다. |
| 예상 예산 | 참석 인원과 활동을 문장으로 입력하면 한국어 모델이 후보 분류를 찾고, 사용자가 비용 항목과 단가·수량을 조정합니다. 돼지고기·소고기·회·일반 식사·카페·주류·교통·주차·숙박·체험·대관 등을 계산합니다. |
| 금액 기준 | 같은 모임의 최근 1년 분류별 기록에서 인원수 가중 평균, 관측 범위, 기록 건수를 계산합니다. 기록이 없는 항목에는 계획용 기준 범위를 사용합니다. 직접 입력 단가도 반영합니다. |
| 합계와 준비금 | 항목별 금액과 예비비, 예상 총액과 1인당 필요 금액을 표시합니다. 권한 있는 사용자가 확인 후 예상 총액을 공유 예산에 반영합니다. |
| 데이터·권한 | `settlements` 테이블의 모임·약속별 원장, 변경 리비전, 가입·편집 권한을 사용합니다. `moimin_settlement_ledger`, `moimin_settlement_history`, `moimin_settlement_estimate` API로 연결합니다. |

정산 금액은 사용자가 등록한 지출과 검토 가능한 기준값을 사용합니다. 실시간 외부 음식점 메뉴 가격을 조회하는 기능에는 별도의 가격 데이터 제공 및 연동이 필요합니다. 예시 계정의 예시 지출은 시연 데이터입니다.

**2026년 12월 18일 검수** · 웹 320px·390px와 Android 320dp·390dp에서 확인했습니다. 실제 SQLite의 가족 모임 예시 기록으로 돼지고기·회·카페를 계산한 결과 4인 380,600원, 8인 761,200원, 1인당 95,150원이 나왔습니다(예비비 10%). Android 모임장이 예상 예산을 적용한 뒤 일반 회원이 같은 값을 조회하는지 확인하고 기존 예산을 복원했습니다. 웹도 독립된 두 검수 계정으로 정산 달력과 예상 예산 저장을 검수했습니다. 전체 자동 테스트 237개가 통과했습니다.

- 웹: [공유 정산](web/src/SharedSettlement.tsx), [정산 화면](web/src/SettlementPanel.tsx), [비용 추정 계산](web/src/settlementEstimate.ts)
- Android: [공유 정산 화면](android-native/src/SharedMeetingLedger.java), [예상 비용](android-native/src/NativeBudget.java)
- 서버: [정산 조회와 변경](web/server/local/settlements.mjs)

## 동작과 운영 주의점

- **계정과 가입** · `/api/account`에서 이메일과 비밀번호를 확인합니다. 비밀번호는 사용자별 소금값을 더해 scrypt로 해시합니다. 서버에는 7일 세션의 해시만 저장합니다. 웹은 HttpOnly·SameSite=Strict 쿠키와 쓰기 요청의 출처를 확인합니다. HTTPS에서는 Secure를 설정합니다. 네이티브 앱은 Android Keystore로 토큰을 암호화해 보관하고, 앱 시작 시 서버에서 사용 가능 여부를 확인합니다.
- **인증 메일** · 승인·게시한 약관 JSON 경로 `MOIMIN_POLICIES_FILE`, HTTPS 메일 발송 주소 `MOIMIN_MAIL_URL`, 서버 전용 `MOIMIN_MAIL_TOKEN`을 설정해야 신규 이메일 가입이 열립니다. 메일 서비스는 Bearer 인증으로 email, code, purpose, expiresInSeconds를 받습니다. 인증번호는 요청과 묶어 10분간 유효하고 입력은 5회까지 허용합니다. 비밀번호를 재설정하면 기존 세션이 철회됩니다. 검수에는 발송 대역을 사용했습니다. 소셜 로그인과 Android 백그라운드 푸시 설정은 [Docker 운영 연결](docs/DOCKER.md#소셜-로그인과-android-푸시)에 기록했습니다.
- **탈퇴** · 계정 확인과 비밀번호 또는 소셜 제공사의 재인증을 거칩니다. 다른 승인 회원이 있는 모임장은 권한을 먼저 위임해야 합니다. 혼자 운영하는 모임은 종속 기록까지 삭제합니다. 탈퇴 성공 시 모든 세션과 계정, 가입·참석 정보, 반응과 사진 접근 권한을 함께 삭제합니다. 파일 삭제 실패는 대기열에 기록해 재시도합니다. 현재 브라우저에서 해당 계정의 저장 자료도 정리합니다.
- **남는 기록** · 다른 회원과 공유한 약속은 유지하고 작성자와 참석 정보를 정리합니다. 대화·게시글·댓글은 작성자와 본문을 지우고 삭제 표시를 남깁니다. 실제 태그는 익명 처리합니다. 다른 사람이 평문으로 직접 쓴 이름, 기존 백업과 오프라인 기기의 복제본까지 자동 삭제하지는 않습니다. 모임이 유지되면 신고 이력은 신고자 ID를 비워 보존합니다. 보존 기간과 백업 파기 정책은 운영 전 확정해야 합니다.
- **신고** · `POST /api/reports`는 가입 권한과 실제 대상, 사유를 검사하고 중복을 막습니다. 서버 디스크에 접근할 수 있는 운영자만 `npm run reports:local`로 미처리 50건을 조회할 수 있습니다. `npm run reports:local -- resolve <신고ID>` 또는 `dismiss <신고ID>`로 처리 상태를 기록합니다. 상태 변경만으로 원문을 삭제하거나 사용자를 제재하지 않습니다.
- **대화·피드** · `/api/events`는 화면이 열려 있을 때 변경 사실을 전송합니다. 새 대화·게시글은 커서로 이어받습니다. 재연결이나 권한 변경 시 현재 범위를 다시 확인합니다. 한 페이지는 최대 30건이며 웹은 대화 240건, 글 120건까지만 쌓습니다. 대화함은 방마다 최신 메시지를 표시합니다. 자체 서버 연결형 Android의 미읽음 수는 계정별로 마지막 읽은 위치를 저장해 계산합니다.
- **알림** · 로그인한 웹에서 공지·태그·답장의 목록과 읽음 상태를 조회합니다. 웹 푸시는 VAPID 설정과 브라우저 권한을 사용하며 기기별 구독을 관리합니다.
- **공유 기능** · 정산·투표·할 일과 일회성 모임은 SQLite에 저장합니다. 변경을 서버 이벤트로 공유하며, 투표 선호와 비공개 영수증은 요청자 권한에 맞춰 조회합니다. 영수증은 사진 데이터 볼륨에 저장합니다. 일회성 모임은 기한이 지나거나 방장이 종료하면 기존 기록을 보관합니다.
- **서버 AI** · 장소 추천과 모임·일정 초안은 등록된 공개 자료를 사용합니다. 대화 또는 후기 기록에서 AI를 요청하면 서버가 계정·모임 권한과 원문을 검증합니다. 모델 연동은 [Docker 실행과 AI 설정](docs/DOCKER.md#서버-ai-연결) 및 [AI 개발 인수인계 가이드](docs/AI_DEVELOPMENT_GUIDE.md)를 참고하세요.
- **검색** · 웹 기본 기간은 최근 90일입니다. 검색할 때는 불러온 데이터만 검사합니다. 이전 기록은 사용자가 요청할 때 `/api/rpc/moimin_history`에서 불러오며 회원별 분당 30회로 제한합니다. 전체 보관 기록을 검색하는 기능은 제공하지 않습니다.
- **사진** · 웹과 APK는 `/api/media/<id>`에서 사진을 받습니다. API는 게시된 모임의 대표 사진에 공개 접근을 허용하고, 약속·후기·앨범 사진은 승인된 모임원일 때 전송합니다. 기존 SQLite 저장소의 사진 파일을 옮기는 순서는 [Docker 실행과 사진 이전](docs/DOCKER.md)을 참고하세요. 이전 시스템의 내보내기 자료와 사진 대조표는 [이전 시스템 사진 이관 안내](web/server/local/MEDIA_MIGRATION.md)에 기록했습니다.
- **길찾기** · `/api/routes/day`와 `/api/routes/directions`는 로그인 세션을 확인한 뒤 공급자에 연결합니다. 두 경로를 합쳐 계정당 분당 8회, 한국 시간으로 하루 60회, 연결 IP당 분당 24회로 제한합니다. 일일 횟수는 SQLite에 기록합니다. `SPOTLOG_KAKAO_REST_API_KEY`는 서버에만 설정합니다. 이전 Edge 함수 소스에도 인증과 가입 확인을 추가했습니다. 배포된 기존 함수의 접근 제한은 따로 반영·점검해야 합니다.

## 운영 전환 점검

1. 같은 HTTPS 도메인에서 웹과 `/api`를 제공하고 `MOIMIN_ORIGIN`을 정확한 원점으로 지정합니다. API 포트는 외부에 노출하지 않습니다. 프록시에서 이벤트 스트림 버퍼링을 끄고 연결 제한 시간과 IP별 제한을 설정합니다. 현재 API의 IP 판정은 직접 연결한 호스트 기준이라 프록시 뒤에서는 여러 사용자가 한도를 공유합니다.
2. 데이터는 `MOIMIN_DATA_DIR`, 사진은 `MOIMIN_MEDIA_DIR`의 비공개 디스크에 지정합니다. 단일 서버에서 실행하고 두 저장소를 같은 시점으로 백업·복구합니다. 운영용 Cloudflare R2 버킷과 다중 서버 이벤트 중계는 별도 연결 항목입니다.
3. 기존 계정과 게시물의 원본 내보내기, 회원 식별자 매핑, 비밀번호 재설정 또는 재인증, 사진 개수·권한 검증 후 이관합니다. 전환 전까지 기존 계정과 자체 서버 계정은 서로 독립적입니다.
4. `npm test`, `npm run build`, `node --test android-native/export.test.mjs`를 실행합니다. 모바일 2계정 검수는 [자동화 스크립트](scripts/verify-local-feed.mjs)의 Playwright 모듈과 브라우저 위치를 지정한 뒤 실행합니다. 기존 운영 계정을 검수에 사용하지 않습니다.
