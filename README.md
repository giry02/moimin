# 스팟인모임 모임 사이트

모임 발견·가입, 약속, 대화, 업체 추천과 후기 기능을 실행하는 별도 웹 프로젝트입니다. 모임에 필요한 공용 UI와 장소 자료를 함께 포함합니다.

[백엔드 인수인계용 기술 목록](TECH_STACK.md)

## Windows에서 시작하기

Node.js 22.18 이상과 npm이 필요합니다. PowerShell에서 이 폴더를 연 뒤 실행합니다.

```powershell
npm run setup
npm run dev
```

- 웹 화면은 [http://127.0.0.1:5217/](http://127.0.0.1:5217/)에서 열립니다.
- 설정은 의존성을 설치하고 내장 공개 장소에서 AI용 자료를 생성합니다. npm 설치 이후에는 `npm run catalog`로 자료를 다시 만들 수 있습니다.
- Windows 실행 스크립트가 이 프로젝트의 AI 서버를 8791에서 실행합니다. 모델은 별도의 OpenAI 호환 LLM 서비스가 응답해야 합니다. 이 PC의 기존 로컬 모델은 `127.0.0.1:11435`에서 사용하며 모델 파일과 키는 사용자 폴더에 보관합니다. 기본 로컬 모델에 연결할 때는 기존 사용자 폴더의 키 파일을 재사용합니다.
- 다른 PC에서 모델을 연결하려면 `SPOTLOG_PLANNING_AI_MODEL_URL`, `SPOTLOG_PLANNING_AI_MODEL`을 실행 환경에 설정합니다. 인증이 필요한 경우 서버 환경의 `SPOTLOG_PLANNING_AI_MODEL_KEY` 또는 `SPOTLOG_PLANNING_AI_MODEL_KEY_FILE`을 설정합니다.
- 프론트엔드만 시작할 때는 `npm ci` 후 `npm run dev:web`을 사용합니다. `web/.env.example`을 참고해 필요한 항목을 `web/.env.local`에 설정합니다.

## 화면 확인

| 기능 | 진입 경로 |
| --- | --- |
| AI 모임 찾기 | [모임 찾기](http://127.0.0.1:5217/#together-find) → AI로 모임 찾기 → “서면에서 처음 가기 좋은 독서 모임” |
| 모임 장소 추천 | [우리 가족 여행](http://127.0.0.1:5217/#group-family-busan) → 업체 찾기 → AI로 만날 장소 찾기 → “부산 기장에서 바다가 보이는 카페” |
| 사진과 업체 별점 후기 | 모임 홈 → 모임 후기 쓰기 → 사진 추가 → 함께 간 장소 경험도 남기기 → 업체 선택과 별점 → 후기 등록. [모임 게시판](http://127.0.0.1:5217/#groupboard-family-busan)과 업체 상세의 우리 평가에서 확인합니다. |

모임 내부에서 확인하려면 개발 화면의 로그인 → 이메일로 로그인 → 검수 계정 채우기를 사용합니다. 검수 기록은 이 주소의 브라우저 저장소에 남습니다. 원래 사이트의 사용자 세션과 작성 기록은 이 프로젝트로 복사하지 않았습니다.

## 빌드와 배포 준비

```powershell
npm test
npm run build
npm run preview
```

빌드 결과는 `web/group-site/dist/`에 생성되고, 미리보기는 포트 5218을 사용합니다. 하위 경로에 정적 웹을 올릴 경우 `SPOTLOG_GROUP_BASE=/repository-name/`처럼 URL 경로를 지정해 빌드합니다.

`main`을 업데이트하면 GitHub Actions가 [모임 사이트](https://giry02.github.io/moimin/)를 빌드하고 GitHub Pages에 배포합니다.

| 배포 화면 | 바로가기 |
| --- | --- |
| 종류별 약속 | [예시가 채워진 홈](https://giry02.github.io/moimin/?demo=report#home) |
| AI 모임 찾기 | [문장으로 모임 검색](https://giry02.github.io/moimin/?view=ai#together-find) |
| AI 장소 추천 | [문장으로 장소 추천](https://giry02.github.io/moimin/#ai-places) |
| 사진·별점 후기 | [모임 게시판 예시](https://giry02.github.io/moimin/?demo=report#groupboard-family-busan) |

배포본의 AI 모임 검색과 장소 추천은 브라우저에서 실행되는 한국어 임베딩 모델을 사용합니다. 검색어는 모델 서버로 보내지 않으며 첫 검색 때 약 9MB의 모델 파일을 내려받습니다. 추천 대상은 사이트에 등록된 공개 모임과 장소입니다. 모델 출처와 조건은 [라이선스 안내](assets/semantic-search/NOTICE.md)에 기록했습니다.

`?demo=report` 주소는 예시 약속과 후기를 보여주는 체험 모드입니다. 여기에 작성한 내용은 방문자의 브라우저에 저장됩니다. 대화 요약의 핵심 원문과 자연어 대화 검색에는 같은 한국어 모델을 사용합니다. 연결형 AI 서비스를 쓰려면 `/api/planning-ai`, `/api/chat-ai` 또는 해당 서비스의 HTTPS 주소를 구성합니다.

## 카카오모빌리티 DAY 경로

여행 지도는 `VITE_KAKAO_MAP_JAVASCRIPT_KEY`와 카카오 지도 JavaScript SDK에 등록한 웹 도메인을 사용합니다. 자동차 도로 경로는 `VITE_KAKAO_ROUTE_ENDPOINT`에 설정한 `moimin-day-route` Edge Function에서 계산합니다. 두 값은 로컬 `web/.env.local` 또는 GitHub Actions 변수에 설정합니다.

`SPOTLOG_KAKAO_REST_API_KEY`는 Edge Function 서버 비밀값에만 등록합니다. 배포할 때 `supabase functions deploy moimin-day-route --project-ref <project-ref> --no-verify-jwt`를 사용하면 보고서 예시에서도 이 함수의 경로를 조회할 수 있습니다. 함수가 실제 도로 경로를 제공하지 못하면 화면에 추정 동선과 다시 조회 버튼이 표시됩니다.

## 공개 모임과 실제 계정

Supabase 프로젝트에서 [`202612140001_moimin_groups.sql`](supabase/migrations/202612140001_moimin_groups.sql)을 적용한 다음 저장소의 GitHub Actions 변수 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`(공개용 publishable 키), `VITE_MOIMIN_CLOUD_GROUPS=1`을 설정하고 Pages를 배포합니다. 앱에는 비공개 키가 필요하지 않습니다.

일반 주소에서 확인된 계정으로 로그인한 뒤 모임을 만들고 **공개 모집·홍보**에서 게시합니다. 가입한 계정은 내 모임과 모임 전체 대화에 접근할 수 있습니다. `202612140002_moimin_rooms_board.sql`을 적용하고 `VITE_MOIMIN_CLOUD_WORKSPACE=1`을 설정하면 공개 모집을 올린 모임의 새 약속, 약속 채팅, 게시글·사진·댓글·답글이 계정 간에 공유됩니다. 기존 기기 전용 기록과 개인 보관함은 브라우저에 남습니다.

탭을 닫은 뒤에도 알림을 받으려면 `202612140003_moimin_push.sql`과 `moimin-web-push` Edge Function을 배포합니다. Edge Function에는 `MOIMIN_WEB_PUSH_VAPID_JWK`, `MOIMIN_WEB_PUSH_DISPATCH_SECRET`을 등록하고 Vault의 `moimin_push_dispatch_secret`에 같은 서명 비밀을 넣습니다. Vault의 `moimin_push_project_url`에는 이 프로젝트의 HTTPS API 주소를 넣습니다. 공개 키만 GitHub Actions의 `VITE_MOIMIN_PUSH_PUBLIC_KEY`에 저장합니다. 사용자는 **대화함 → 알림 → 브라우저 알림 켜기**에서 허용할 수 있습니다. 알림에는 대화 본문과 작성자 이름을 보내지 않습니다.

### 이메일 가입과 소셜 로그인 구성

1. 기존 모임 스키마 이후 [`202612140004_moimin_account_enrollment.sql`](supabase/migrations/202612140004_moimin_account_enrollment.sql)을 적용합니다. 적용 전에 확인된 초기 계정은 그대로 로그인합니다. 이후 새 계정은 서버에 가입 동의를 저장한 뒤 모임을 이용합니다.
2. Supabase Authentication의 Site URL을 `https://giry02.github.io/moimin/`으로 설정하고 `https://giry02.github.io/moimin/?auth_callback=1`을 허용 목록에 추가합니다. 소셜 제공자 콘솔의 콜백은 `https://<project-ref>.supabase.co/auth/v1/callback`입니다.
3. 이메일로 가입을 열려면 Confirm email을 사용하고 운영용 SMTP를 연결합니다. Confirm Signup 템플릿에서 `{{ .Token }}`으로 가입 인증번호를 보냅니다. Supabase 내장 SMTP는 프로젝트 팀 주소로만 발송합니다. [SMTP 설정](https://supabase.com/docs/guides/auth/auth-smtp) · [이메일 템플릿](https://supabase.com/docs/guides/auth/auth-email-templates)
4. 카카오·Google·Apple은 Supabase에 각 제공자의 웹 OAuth 설정을 등록합니다. 네이버는 Custom OAuth Providers에서 `custom:naver`로 등록하고, 유형 OIDC, Issuer `https://nid.naver.com`, scope `openid`, 이메일 선택 제공으로 설정합니다. [Supabase 소셜 인증](https://supabase.com/docs/guides/auth/social-sign-in) · [사용자 지정 OIDC](https://supabase.com/docs/guides/auth/custom-oauth-providers) · [네이버 OIDC 설정](https://nid.naver.com/.well-known/openid-configuration)
5. `public.moimin_account_configuration`의 `policy`에 운영자 정보, 최소 가입 연령과 실제 정책 문서 다섯 개를 포함한 `PUBLISHED` 번들을 저장합니다. 형식은 `web/src/accountPolicies.ts`의 `PolicyBundle`을 따릅니다. `methods`는 연결과 검증을 마친 `EMAIL`, `KAKAO`, `NAVER`, `GOOGLE`, `APPLE`만 추가합니다. GitHub Actions 변수 `VITE_MOIMIN_AUTH_ENROLLMENT=1`을 설정하고 배포합니다.

### Android 카카오 로그인

카카오 Developers의 기존 앱에서 카카오 로그인을 켜고 REST API 키의 Redirect URI에 `https://qefqqfonuljtxocjewkf.supabase.co/auth/v1/callback`을 등록합니다. Supabase Authentication의 Kakao Provider에 해당 앱의 REST API 키와 카카오 로그인 Client Secret을 입력합니다. Android 복귀 주소 `kr.moimin.android.preview://auth/callback`은 Supabase Authentication의 Redirect URLs에 추가합니다. 웹은 앞 절의 HTTPS 콜백 주소를 사용합니다. 현재 카카오 앱은 닉네임만 선택 동의로 요청합니다. Supabase의 Kakao 설정에서 `Allow users without an email`을 켭니다.

가입 정책을 게시하고 카카오 방식을 활성화하면, 앱은 시스템 브라우저에서 카카오 인증을 진행합니다. 돌아온 인증 코드는 앱의 WebView에서 기존 PKCE 검증을 거칩니다. 처음 가입하는 계정은 가입 동의 화면으로 이동합니다. 로그인 비밀값은 제공자 콘솔과 Supabase에 보관합니다.
