# 스팟인모임 기술 목록

2026년 12월 16일 확인. 모임 전용 서비스의 웹, Android APK, 운영 Supabase를 백엔드 담당자에게 전달하기 위한 문서입니다.

## 저장소와 배포

| 항목 | 경로 |
| --- | --- |
| 소스 저장소 | [giry02/moimin](https://github.com/giry02/moimin) |
| 기본 브랜치 | [`main`](https://github.com/giry02/moimin/tree/main) |
| 로컬 작업본 | `E:/Spotlog-Groups-Standalone` |
| 웹 배포 | [스팟인모임](https://giry02.github.io/moimin/) · GitHub Actions에서 빌드 후 GitHub Pages에 게시 |
| 운영 백엔드 | [Supabase moimin](https://supabase.com/dashboard/project/qefqqfonuljtxocjewkf) |
| Android 설치본 | [Android 1.0.5 검수 릴리스](https://github.com/giry02/moimin/releases/tag/android-v1.0.5) · [APK 다운로드](https://github.com/giry02/moimin/releases/download/android-v1.0.5/spotinmoim-1.0.5.apk) |

```bash
git clone https://github.com/giry02/moimin.git
cd moimin
```

## 기술 스택

| 영역 | 기술과 역할 | 소스 위치 |
| --- | --- | --- |
| 웹 | React 19.2.3, TypeScript 6.0.3, Vite 8.2.2. 모임·약속·채팅·장소·후기 화면 | [웹 진입점](web/src/group-site/main.tsx), [모임 기능](web/src/together/), [Vite 설정](web/vite.groups.config.ts) |
| Android | Java와 Android 시스템 WebView. APK에 웹 빌드 결과를 포함하고 위치·파일 선택·인증 복귀 등은 Android와 연결. JDK 21, Android SDK Platform 34, Build Tools 36.0.0 사용 | [빌드 방법](android-native/README.md), [Android 소스](android-native/parity/src/) |
| 인증·공용 데이터 | Supabase Auth, PostgreSQL, SQL RPC, 행 단위 보안 정책(RLS). 웹은 `@supabase/supabase-js` 2.120.0 사용 | [인증 모듈](web/src/supabaseAccountService.ts), [마이그레이션](supabase/migrations/) |
| 서버 함수 | Supabase Edge Functions. DAY 자동차 동선, 목적지별 교통수단 경로, 웹 푸시 발송 | [Edge Functions](supabase/functions/) |
| 지도·위치 | 카카오 지도 JavaScript SDK, 카카오모빌리티, MapLibre GL 6.5.0. 실제 경로 제공 여부는 교통수단별 API 권한과 지원 범위에 따릅니다. | [카카오 DAY 경로 설정](README.md#카카오모빌리티-day-경로), [길찾기 서버](web/server/placeDirectionsGateway.mjs) |
| AI | 브라우저 내 한국어 임베딩으로 등록된 모임·장소 의미 검색, 대화 검색·핵심 원문 추출. Node.js 게이트웨이를 통해 OpenAI 호환 모델에 연결하는 초안·요약 경로 별도 제공 | [임베딩 모델 안내](assets/semantic-search/NOTICE.md), [AI 게이트웨이](web/server/planningAiGateway.mjs) |
| 사진·영수증·알림 | 모임 게시판 사진·댓글, Tesseract.js 7.0.0 한국어·영어 영수증 OCR, Service Worker와 VAPID 기반 웹 푸시 | [게시판 마이그레이션](supabase/migrations/202612140002_moimin_rooms_board.sql), [알림](web/src/group-site/moiminWebPush.ts) |
| 테스트·배포 | Node.js 22.18 이상, npm, Node 테스트 러너, TypeScript 검사. GitHub Actions는 Node.js 24 사용 | [테스트](web/tests/), [Pages 워크플로](.github/workflows/deploy-pages.yml) |

## 백엔드 연결 지점

| 영역 | 인터페이스 | 데이터·권한 |
| --- | --- | --- |
| 공개 모임 | `moimin_group_feed`, `moimin_group_command` | 모임 모집, 가입·승인, 멤버, 모임 전체 대화 |
| 약속·게시판 | `moimin_workspace_feed`, `moimin_workspace_command`, `moimin_board_photos` | 약속·참석 여부와 약속 채팅, 게시글·사진·댓글·답글. 명령마다 멤버·운영 권한 확인 |
| 회원 인증 | `moimin_account_signup_configuration`, `moimin_account_is_enrolled`, `moimin_account_complete_signup` | 가입 방식·약관의 게시 버전 확인, 회원 동의 저장 |
| 지도 | `moimin-day-route`, `moimin-place-directions`, `/api/place-directions` | DAY별 자동차 경로와 현재 위치 기준 목적지 경로. 지도 비밀 키는 서버에 설정 |
| 알림 | `moimin_push_register`, `moimin_push_remove`, `moimin_push_sync_muted`, `moimin-web-push` | 브라우저 구독, 대화방별 알림 설정, 푸시 큐 발송 |
| AI 모델 연결 | `/api/planning-ai`, `/api/chat-ai` | Node.js가 모델 서버의 요청·응답을 중계. 모델 URL·이름은 `SPOTLOG_PLANNING_AI_MODEL_URL`, `SPOTLOG_PLANNING_AI_MODEL`로 설정 |

DB 신규 구축 시 `supabase/migrations/`에서 번호 순으로 적용합니다. 순서는 `001` 공개 모임·멤버·채팅 → `002` 약속·게시판 → `003` 푸시 → `004` 회원 가입 정책입니다. 운영 적용 전 기존 데이터와 권한을 확인합니다. 공용 데이터는 화면에 따라 4.5초 또는 9초 간격으로 조회합니다. 개인 보관함과 기기 전용 기록은 브라우저에 남습니다.

## 환경 설정과 실행

- **웹에 포함할 공개 설정** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`(공개용 키), `VITE_KAKAO_MAP_JAVASCRIPT_KEY`(웹 도메인 제한), 지도·AI 엔드포인트. [환경 변수 예시](web/.env.example)
- **운영 기능 설정** `VITE_MOIMIN_CLOUD_GROUPS`, `VITE_MOIMIN_CLOUD_WORKSPACE`, `VITE_MOIMIN_AUTH_ENROLLMENT`, `VITE_MOIMIN_PUSH_PUBLIC_KEY`. [GitHub Actions 설정](.github/workflows/deploy-pages.yml)
- **서버에 보관할 항목** 카카오 로그인 Client Secret은 Supabase Auth에 설정합니다. 카카오모빌리티 REST 키, 푸시 서명용 비밀값, AI 모델 인증 키는 서버 비밀값으로 관리합니다. Android 빌드 담당자는 기존 설치본과 같은 업데이트 서명을 사용합니다. [연동 설정](README.md), [APK 서명과 빌드](android-native/README.md)

```powershell
npm ci
npm test
npm run build
npm run dev:web
```

로컬 웹은 `http://127.0.0.1:5217/`, 웹 빌드 결과는 `web/group-site/dist/`입니다. Windows에서 로컬 AI 게이트웨이도 실행할 때는 `npm run setup`과 `npm run dev`를 사용합니다. APK는 저장소 루트에서 `./android-native/build.ps1`로 빌드합니다.

## 현재 연동 상태와 인수인계 항목

| 항목 | 확인한 상태와 다음 작업 |
| --- | --- |
| 카카오 로그인 | 운영 Supabase의 Kakao Provider와 카카오 Developers 콜백을 설정했습니다. Android 에뮬레이터의 검수 APK에서 실제 카카오 로그인 화면, 테스트 데이터로 앱 복귀·인증 코드 처리·가입 동의를 확인했습니다. 운영 가입 약관 게시 후 `KAKAO` 가입 활성화와 실제 계정 로그인이 남았습니다. |
| 이메일·다른 소셜 로그인 | 화면과 연결 코드가 있습니다. 이메일은 운영 SMTP와 OTP 템플릿, 네이버·Google·Apple은 각 제공자의 설정과 운영 로그인 검증이 필요합니다. |
| 지도·푸시 | 운영에서 사용할 출발지·목적지 조합으로 자동차·도보·대중교통을 각각 검증합니다. 브라우저 웹 푸시와 브라우저 또는 앱이 종료된 상태의 Android 알림은 기기별로 따로 검증합니다. |
| 소스 전달 | 백엔드 담당자는 저장소 `main`에서 이 문서와 서버 코드를 확인할 수 있습니다. APK 1.0.5의 빌드에 해당하는 소스는 `android-v1.0.5` 태그로 확인합니다. |

카카오 공급자 콜백은 `https://qefqqfonuljtxocjewkf.supabase.co/auth/v1/callback`, 웹 복귀 주소는 `https://giry02.github.io/moimin/?auth_callback=1`, Android 복귀 주소는 `kr.moimin.android.preview://auth/callback`입니다. 운영 가입 정책의 형식은 [`PolicyBundle`](web/src/accountPolicies.ts)을 참조합니다.
