# Vercel 검수 서버 데이터 이관

기존 Node SQLite 계정·그룹·일정·정산 데이터를 Vercel에서 사용할 Turso 데이터베이스와 비공개 Blob에 이전합니다. SQLite 파일과 원본 사진은 저장소에 넣지 않습니다.

## 준비

- Vercel의 무료 Hobby 플랜은 개인·비상업용 테스트용입니다.
- Turso Marketplace 연동을 만들고 빈 데이터베이스를 사용합니다.
- 사진은 Private Vercel Blob 저장소를 사용합니다. 기존 `/api/media/:id`의 접근 권한 검사를 유지하며 원본 UUID는 그대로 사용합니다.
- 배포 환경 변수 `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `BLOB_READ_WRITE_TOKEN`을 설정합니다. 키는 서버 환경에만 보관합니다. 로컬 데이터 이관에 사용할 환경 파일도 Git 저장소 외부에 둡니다.

## 이전 순서

1. SQLite 백업 API를 이용해 현재 WAL까지 반영한 일관된 SQLite 스냅샷을 확보합니다. DB 쓰기를 중지할 수 있는 경우 원본 사진까지 동일 시점으로 보존합니다. 쓰기 중인 서버에서는 SQLite 스냅샷이 가리키는 사진 파일이 보존되어 있는지 확인합니다.
2. 원본 사진 디렉터리의 UUID 파일명을 유지한 상태로 백업합니다.
3. 빈 Turso로 데이터와 사진을 이전합니다. 예시 경로는 실제 백업 경로로 바꿉니다.

```powershell
node --env-file='D:/moimin/cloud.env' web/server/cloud/migrate.mjs 'D:/moimin/snapshot.sqlite' 'D:/moimin/photos'
```

SQLite 테이블, 인덱스, 트리거, 관계, 원본 행 ID 및 자동 증가 순서를 이전합니다. 행별 타입·내용 해시와 외래 키 무결성 검사까지 통과했을 때 트랜잭션을 확정합니다. 기존 로그인 세션과 재인증 임시 정보의 행은 만료 처리하며, 사용자 ID·비밀번호 검증 정보·소셜 계정 연결·모임·활동·게시물·정산·투표·알림 이력 등 데이터는 그대로 이전합니다. 이동 후 다시 로그인합니다.

기존 데이터베이스에 덮어쓰기하지 않습니다. DB가 이전되었으나 사진 업로드가 중간에 실패하면 사진 단계만 재실행할 수 있습니다. 기존 UUID 파일의 SHA-256을 비교하고 일치하는 파일은 건너뜁니다.

```powershell
node --env-file='D:/moimin/cloud.env' web/server/cloud/migrate.mjs 'D:/moimin/snapshot.sqlite' 'D:/moimin/photos' --media-only
node --env-file='D:/moimin/cloud.env' web/server/cloud/migrate.mjs 'D:/moimin/snapshot.sqlite' 'D:/moimin/photos' --verify-only
```

전체 검증은 첫 배포 및 로그인 전, DB에 추가 변경이 발생하지 않은 시점에 수행합니다. 데이터베이스 검증은 테이블별 행 수와 원본 내용 해시를 비교합니다. 사진 검증은 비공개 객체를 읽어 원본과 SHA-256을 비교합니다. 출력에는 개수와 총 바이트만 포함합니다.

## Vercel 배포 및 앱 연결

- 검수 프로젝트는 `spotinmoim-cloud`, 원격 DB는 Turso Starter, 사진 저장소는 Private Vercel Blob입니다. 데이터베이스와 함수 실행 지역은 일본 도쿄(hnd1)로 설정합니다.
- Vercel 프로젝트 환경에 `MOIMIN_ORIGIN`을 실제 HTTPS 원점으로 설정하고, 길찾기에 사용할 `SPOTLOG_KAKAO_REST_API_KEY`도 서버 비밀값으로 설정합니다. 메일, 소셜 로그인, 외부 AI 모델, FCM은 각각 운영 공급자 환경값이 있어야 활성화됩니다.
- `vercel.json`은 공개 Vite 빌드와 `/api/*`용 Node.js 함수를 함께 배포합니다. `.vercelignore`는 로컬 DB, 계정 환경값, 원본 사진 백업, APK 및 키 파일을 업로드 대상에서 제외합니다.

```powershell
vercel link --project spotinmoim-cloud
vercel deploy --prod --archive=tgz
```

[검수 웹](https://spotinmoim-cloud.vercel.app/) · [서버 상태](https://spotinmoim-cloud.vercel.app/healthz) · [HTTPS 계정 APK 빌드](../../../android-native/README.md#카카오맵-네이티브-sdk-빌드)

클라우드에서만 연결 여부를 확인할 때는 에뮬레이터의 로컬 ADB 포트 포워딩을 제거하고 로컬 QA 서버를 정지한 뒤 HTTPS 계정 APK로 로그인합니다. 다시 로그인하면 원격 DB가 동일한 계정과 모임 데이터를 돌려줍니다. 로컬 원본은 별도로 보관합니다.

## 검수

```powershell
node --test web/tests/cloudDatabase.test.mjs
```

서버는 원격 SQLite 연결에서 트랜잭션을 유지하도록 실행 시점에 SQL을 준비합니다. 일부 libsql SDK의 서버 전용 PRAGMA는 원격에서 사용할 수 없으므로 SQLite 파일의 WAL 설정은 로컬 환경에만 적용합니다. 원격에서는 외래 키 제한이 실제로 활성화되었는지 확인합니다.

공식 참고 자료

- [Vercel 서버 런타임](https://vercel.com/docs/functions/runtimes)
- [Turso Marketplace](https://vercel.com/marketplace/tursocloud)
- [비공개 Blob](https://vercel.com/docs/vercel-blob/private-storage)
