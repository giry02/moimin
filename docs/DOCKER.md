# 스팟인모임 Docker 실행

Docker Compose에서 웹과 계정·모임·약속·대화 API를 한 주소로 실행합니다. `moimin-data` 볼륨에는 SQLite와 사진 메타데이터를 보관합니다. 실제 사진은 `moimin-photos` 볼륨에 저장합니다. 앱과 웹은 기존 `/api/media/{사진 ID}` 주소로 요청하고, API가 공개 여부와 모임 권한을 확인해 사진을 전달합니다.

## 실행

저장소 루트에서 실행합니다.

```sh
docker compose up -d --build --wait
docker compose logs --tail 100 moimin
```

[스팟인모임 열기](http://127.0.0.1:8080/) · [서버 상태](http://127.0.0.1:8080/healthz)

`/healthz`가 HTTP 204를 반환하면 웹 서버가 SQLite에 연결된 상태입니다. 새 볼륨은 등록된 공개 장소만 먼저 불러옵니다. 사용자·모임·대화 예시는 아래 별도 명령으로 넣습니다. 포트를 바꾸려면 `MOIMIN_HTTP_PORT`를 설정하고 표시된 포트의 `127.0.0.1` 주소를 사용합니다. `localhost` 등 다른 주소로 접속하려면 `MOIMIN_ORIGIN`에 그 주소를 지정합니다.

## 샘플 데이터 넣기

이 명령은 `moimin-sample` 프로젝트의 별도 볼륨에 예시를 넣습니다. 처음 적재할 때 정한 암호로 `sample-owner@moimin.example.test`와 `sample-member@moimin.example.test` 계정에 로그인할 수 있습니다.

```powershell
docker compose -p moimin-sample build moimin
$env:MOIMIN_SAMPLE_PASSWORD = Read-Host -MaskInput '검수용 암호'
docker compose -p moimin-sample run --rm -e MOIMIN_SAMPLE_PASSWORD moimin node web/server/local/seed-sample.mjs --catalog /srv/moimin/sample-catalog
Remove-Item Env:MOIMIN_SAMPLE_PASSWORD
docker compose -p moimin-sample up -d --wait
```

명령 결과에서 적재 건수를 확인할 수 있습니다. 가족 모임 예시에는 비용 예산, 지출, 예치금과 지난 약속의 확정 정산 기록도 포함됩니다. 비용 항목에 `[예시]`가 표시됩니다. 이전에 가져온 예시 데이터에 정산 내역이 없으면 한 번만 추가하며, 같은 볼륨에서 사용자가 저장한 정산 기록은 덮어쓰지 않습니다.

기본 Docker 주소는 두 프로젝트가 같은 포트를 사용합니다. 함께 실행하려면 샘플 프로젝트 명령을 사용하는 터미널에 `MOIMIN_HTTP_PORT`를 다른 포트로 설정합니다.

## 기존 사진을 새 볼륨으로 복사

이전 Compose 버전을 운영한 프로젝트에는 SQLite와 사진이 `moimin-data`에 있습니다. 같은 Compose 프로젝트 이름으로 서버를 멈추고 사진을 새 볼륨에 검증 복사한 뒤 시작합니다.

```sh
docker compose stop moimin
docker compose build moimin
docker compose run --rm --no-deps moimin node web/server/local/migrate-media.mjs
docker compose up -d --wait
```

명령 결과에 확인한 파일 수와 전체 SHA-256이 표시됩니다. 같은 파일은 재실행 시 건너뜁니다. 원본은 마이그레이션 전 백업으로 유지되므로 접근 권한과 보존 기간을 관리하세요. 파일을 찾을 수 없거나 두 복사본이 다르면 오류를 출력합니다. 샘플만 새로 넣는 경우에는 샘플 적재가 새 볼륨에 바로 저장됩니다.

Docker 없이 Windows에서 실행할 때도 데이터 경로와 사진 저장 경로를 따로 지정할 수 있습니다.

```powershell
$env:MOIMIN_DATA_DIR = 'D:/Moimin-Local/data'
$env:MOIMIN_MEDIA_DIR = 'D:/Moimin-Local/photos'
node web/server/local/migrate-media.mjs
```

마이그레이션 시 기존 서버를 먼저 멈춥니다. 완료 후에는 서버 환경에서 같은 `MOIMIN_MEDIA_DIR` 값을 사용합니다. 이 설정은 파일시스템 저장소에서 동작합니다. 원격 객체 저장소를 사용하려면 별도의 서비스 설정과 연동이 필요합니다.

## Android 연결

계정 전용 APK를 설치한 기기나 에뮬레이터를 ADB에 연결합니다. 기본 Docker 포트에서는 `adb reverse tcp:8793 tcp:8080`을 사용합니다. Windows 개발 서버의 API 포트가 8793이면 `adb reverse tcp:8793 tcp:8793`을 사용합니다. 같은 컴퓨터에 기기가 여럿 연결된 경우 `-s <기기 ID>`를 붙입니다.

웹과 서버 연결용 APK에서 모임 및 약속 단위 정산, 투표, 준비물·할 일, 일회성 모임을 공유합니다. 내역·선택·담당·완료 상태는 SQLite에 보관하고 영수증 파일은 기존 비공개 사진 저장소에 보관합니다. 일회성 모임은 초대 링크로 입장하며, 종료하면 대화 작성을 막고 기록을 보관합니다. 만든 사람은 휴지통으로 이동하거나 보관함으로 복원할 수 있습니다.

## 소셜 로그인과 Android 푸시

- 카카오·네이버·구글은 `MOIMIN_OAUTH_<PROVIDER>_CLIENT_ID`와 `MOIMIN_OAUTH_<PROVIDER>_CLIENT_SECRET`을 설정합니다. 애플은 Services ID를 `MOIMIN_OAUTH_APPLE_CLIENT_ID`에 넣고 `MOIMIN_OAUTH_APPLE_TEAM_ID`, `MOIMIN_OAUTH_APPLE_KEY_ID`, `MOIMIN_OAUTH_APPLE_PRIVATE_KEY_FILE`을 지정합니다. Vercel 환경에서는 파일 경로 대신 `.p8` 파일의 PEM 내용 전체를 `MOIMIN_OAUTH_APPLE_PRIVATE_KEY_PEM` 민감 환경 변수에 저장할 수 있습니다. 두 키 설정 중 하나를 사용합니다.
- 제공사 콘솔의 콜백은 `https://<서비스 도메인>/api/account/oauth/<provider>/callback` 형식입니다. 마지막 경로는 `kakao`, `naver`, `google`, `apple` 중 하나입니다. 카카오와 구글은 ID 토큰을 발급할 수 있게 OpenID Connect를 활성화합니다. 신규 소셜 가입 화면에는 `MOIMIN_POLICIES_FILE` 또는 `MOIMIN_POLICIES_JSON`의 승인된 약관이 필요합니다.
- Android 푸시는 Firebase Cloud Messaging HTTP v1을 사용합니다. Firebase Android 앱을 실제 APK의 패키지명으로 등록하고 Firebase 설정으로 APK를 빌드합니다. 같은 프로젝트의 서비스 계정 JSON을 컨테이너에서 읽을 수 있게 마운트하고 `MOIMIN_FCM_SERVICE_ACCOUNT_FILE`을 지정합니다. Vercel에는 서비스 계정 JSON 전체를 민감 환경 변수 `MOIMIN_FCM_SERVICE_ACCOUNT_JSON`으로 설정할 수 있습니다. 서비스 계정과 대상 프로젝트가 다르면 `MOIMIN_FCM_PROJECT_ID`도 지정합니다. 앱에서 알림을 허용한 뒤 화면을 닫아 두고 다른 계정으로 태그 또는 답장을 보냅니다. 운영 키 보관 및 빌드 방법은 [Android 안내](../android-native/README.md#android-시스템-푸시-빌드)를 참고하세요.
- 애플 키·Firebase 서비스 계정·약관 파일은 Compose 재정의 파일의 읽기 전용 마운트로 연결할 수 있습니다. 예시의 왼쪽 경로는 호스트에서 파일을 보관하는 실제 경로입니다. 환경 변수에는 오른쪽 컨테이너 경로를 지정합니다.

```yaml
services:
  moimin:
    volumes:
      - "${MOIMIN_OAUTH_APPLE_HOST_FILE}:/run/secrets/moimin-apple.p8:ro"
      - "${MOIMIN_FCM_HOST_FILE}:/run/secrets/moimin-fcm.json:ro"
    environment:
      MOIMIN_OAUTH_APPLE_PRIVATE_KEY_FILE: /run/secrets/moimin-apple.p8
      MOIMIN_FCM_SERVICE_ACCOUNT_FILE: /run/secrets/moimin-fcm.json
```

## 서버 AI 연결

서버에 OpenAI 호환 `MOIMIN_AI_MODEL_URL` (경로 끝 `/v1/chat/completions`), `MOIMIN_AI_MODEL`, 필요한 경우 `MOIMIN_AI_MODEL_KEY`를 설정합니다. 기동 시 공개 장소 목록을 사용합니다.

- 장소 추천과 모임·일정 초안을 웹에서 연결하려면 빌드할 때 `VITE_PLANNING_AI_ENDPOINT=/api/planning-ai`를 지정합니다.
- 대화 요약·검색과 후기 초안 도우미를 켜려면 `MOIMIN_CHAT_AI_ENABLED=1`과 `VITE_CHAT_AI_ENDPOINT=/api/chat-ai`를 함께 지정합니다. 요청한 사용자의 세션, 모임 가입 상태, 선택한 원문을 서버에서 검사합니다. 원문 요청을 보낼 모델의 운영 정책을 확인한 뒤 활성화합니다.
- 모임 질문·기록 검색은 모델 설정 없이 사용할 수 있습니다. 승인된 모델의 근거 기반 생성 답변은 `MOIMIN_ROOM_AI_ENABLED=1`로 설정합니다. Gemini 합성 데이터 개발 검수는 `MOIMIN_AI_PROVIDER=gemini`, `MOIMIN_AI_GEMINI_DEVELOPMENT_ENABLED=1`, 공식 호환 주소, 발급한 모델명과 서버 키를 로컬 환경에 설정합니다. [AI·RAG 인수인계](AI_RAG_HANDOFF.md)
- `MOIMIN_RAG_SEMANTIC_ENABLED=1`은 한국어 임베딩 및 SQLite 영속 벡터 색인을 사용합니다. 기본 Compose 설정은 켜져 있으며 원본과 색인은 같은 `moimin-data` 볼륨에 저장됩니다. 생성 모델 없이 근거 검색과 비용 계산을 사용할 수 있습니다.
- 기존 DB의 초기 적재 또는 재색인은 서버를 중지하고 아래 유지 관리 명령으로 수행합니다. 지정된 볼륨의 원본 데이터를 변경하지 않습니다.

```sh
docker compose stop moimin
docker compose run --rm --no-deps moimin node scripts/rebuild-rag-index.mjs --data /var/lib/moimin --stats
docker compose run --rm --no-deps moimin node scripts/rebuild-rag-index.mjs --data /var/lib/moimin --batch 128
docker compose up -d --wait
```

파생 벡터를 초기화해 완전히 다시 계산하려면 DB 백업 후 정지 상태에서 위 두 번째 유지 관리 호출의 `--batch 128` 대신 `--reset`을 지정합니다. 초기화는 벡터 테이블에만 적용됩니다. 생성 모델 서버는 별도 운영하며 승인된 HTTPS OpenAI 호환 API를 연결합니다. [로컬 Qwen 설치 및 RAG 실행](AI_RAG_HANDOFF.md)
- 모델 키는 런타임의 서버 환경에만 설정합니다. 모델 공급자가 정해지지 않은 환경에서는 브라우저·기기의 기본 도구를 사용할 수 있습니다.

## 팀에서 HTTPS로 연결

- TLS를 처리하는 리버스 프록시에서 웹과 `/api`를 같은 도메인으로 연결합니다. 서버에 `MOIMIN_ORIGIN=https://<서비스 도메인>`을 지정합니다. 앱의 계정 서버 주소에도 같은 HTTPS 주소를 사용합니다.
- `/api/events`는 서버 전송 이벤트 연결입니다. 프록시에서 이 경로의 응답 버퍼링과 캐시를 끄고 읽기 제한 시간을 25초보다 길게 지정합니다.
- 실제 이메일 가입에는 승인된 약관 JSON, 인증번호 발송 서비스, 서버 전용 토큰이 필요합니다. 별도의 Compose 설정에서 약관 파일을 읽기 전용으로 마운트하고, 컨테이너 안의 경로를 `MOIMIN_POLICIES_FILE`에 지정합니다. Vercel처럼 파일 마운트가 없는 환경에서는 승인된 약관 JSON의 전체 내용을 `MOIMIN_POLICIES_JSON`에 설정합니다. 두 약관 설정 중 하나를 사용합니다. 기존 전용 발송 서비스는 `MOIMIN_MAIL_URL`과 `MOIMIN_MAIL_TOKEN`을 사용합니다. [Resend](https://resend.com/domains)에서 발송할 경우 `MOIMIN_RESEND_API_KEY`와 확인된 도메인의 `MOIMIN_MAIL_FROM`을 설정합니다. [Brevo](https://app.brevo.com/)를 사용할 경우 검증을 완료한 발신자 이메일 주소(이름 없이)를 `MOIMIN_MAIL_FROM`에, SMTP & API 화면에서 발급한 API 키를 `MOIMIN_BREVO_API_KEY`에 설정합니다. 발송 서비스는 하나만 선택합니다. Brevo의 무료 이메일 발신자 주소는 발송 시 Brevo 주소로 변경될 수 있으므로 정식 서비스는 소유 도메인을 인증합니다. 카카오 자동차 길찾기 키는 `SPOTLOG_KAKAO_REST_API_KEY`에 설정합니다.
- [`web/src/accountPolicies.ts`](../web/src/accountPolicies.ts)는 2026년 12월 22일 기준 클라우드 모임 서비스의 검토용 초안입니다. 운영자가 운영 주체·개인정보 보호 담당자 및 문의처, 처리 목적과 항목별 보유·파기, 실제 수탁자·제공자·국외 이전 국가와 근거·방법·시기·기간·거부 경로, 권리 행사와 실제 시행일을 확인한 뒤 승인된 별도 약관 JSON을 배포합니다. 참고 기준은 [개인정보보호위원회 2026년 개인정보 처리방침 작성지침 개정 안내](https://pipc.go.kr/np/cop/bbs/selectBoardArticle.do?bbsId=BS074&nttId=12021)입니다. 초안의 상태는 `DRAFT`로 유지합니다.
- `MOIMIN_WEB_PUSH_VAPID_JWK`에 P-256 VAPID 비공개 키 JWK JSON, `MOIMIN_WEB_PUSH_SUBJECT`에 연락 가능한 `mailto:` 또는 HTTPS 주소를 설정하면 웹 푸시를 켤 수 있습니다. 브라우저에서 알림 권한을 허용해야 합니다. 키는 배포 서버에서 관리합니다.
- `docker compose stop`으로 서비스를 멈춘 뒤 `moimin-data`와 `moimin-photos` 볼륨을 같은 시점으로 백업합니다. 컨테이너를 다시 만들어도 볼륨의 데이터는 유지됩니다. 운영에서는 SQLite 파일 하나에 서버 인스턴스 한 개를 연결합니다.
