# 스팟인모임 Docker 실행

Docker Compose에서 웹과 계정·모임·약속·대화 API를 한 주소로 실행합니다. SQLite 파일과 업로드한 사진은 `moimin-data` 볼륨에 보관합니다.

## 실행

저장소 루트에서 실행합니다.

```sh
docker compose up -d --build --wait
docker compose logs --tail 100 moimin
```

[스팟인모임 열기](http://127.0.0.1:8080/) · [서버 상태](http://127.0.0.1:8080/healthz)

`/healthz`가 HTTP 204를 반환하면 웹 서버가 SQLite에 연결된 상태입니다. 포트를 바꾸려면 `MOIMIN_HTTP_PORT`를 설정하고 표시된 포트의 `127.0.0.1` 주소를 사용합니다. `localhost` 등 다른 주소로 접속하려면 `MOIMIN_ORIGIN`에 그 주소를 지정합니다.

## 샘플 데이터 넣기

이 명령은 `moimin-sample` 프로젝트의 별도 볼륨에 예시를 넣습니다. 처음 적재할 때 정한 암호로 `sample-owner@moimin.example.test`와 `sample-member@moimin.example.test` 계정에 로그인할 수 있습니다.

```powershell
docker compose -p moimin-sample build moimin
$env:MOIMIN_SAMPLE_PASSWORD = Read-Host -MaskInput '검수용 암호'
docker compose -p moimin-sample run --rm -e MOIMIN_SAMPLE_PASSWORD moimin node web/server/local/seed-sample.mjs --catalog /srv/moimin/sample-catalog
Remove-Item Env:MOIMIN_SAMPLE_PASSWORD
docker compose -p moimin-sample up -d --wait
```

명령 결과에서 적재 건수를 확인할 수 있습니다. 같은 볼륨에 다시 실행하면 기존 예시가 그대로 유지됩니다.

기본 Docker 주소는 두 프로젝트가 같은 포트를 사용합니다. 함께 실행하려면 샘플 프로젝트 명령을 사용하는 터미널에 `MOIMIN_HTTP_PORT`를 다른 포트로 설정합니다.

## Android 연결

계정 전용 APK를 설치한 기기나 에뮬레이터를 ADB에 연결합니다. 기본 Docker 포트에서는 `adb reverse tcp:8793 tcp:8080`을 사용합니다. Windows 개발 서버의 API 포트가 8793이면 `adb reverse tcp:8793 tcp:8793`을 사용합니다. 같은 컴퓨터에 기기가 여럿 연결된 경우 `-s <기기 ID>`를 붙입니다.

기존 모임, 약속, 대화, 후기, 사진과 공개 장소 목록을 읽는 API를 검수할 수 있습니다. 투표·할 일·초대 등 별도로 보관한 원본 예시는 해당 기능의 동기화 개발에 사용합니다.

## 팀에서 HTTPS로 연결

- TLS를 처리하는 리버스 프록시에서 웹과 `/api`를 같은 도메인으로 연결합니다. 서버에 `MOIMIN_ORIGIN=https://<서비스 도메인>`을 지정합니다. 앱의 계정 서버 주소에도 같은 HTTPS 주소를 사용합니다.
- `/api/events`는 서버 전송 이벤트 연결입니다. 프록시에서 이 경로의 응답 버퍼링과 캐시를 끄고 읽기 제한 시간을 25초보다 길게 지정합니다.
- 실제 이메일 가입에는 승인된 약관 JSON, 인증번호 발송 서비스, 서버 전용 토큰이 필요합니다. 별도의 Compose 설정에서 약관 파일을 읽기 전용으로 마운트하고, 컨테이너 안의 경로를 `MOIMIN_POLICIES_FILE`에 지정합니다. 발송 서비스에는 `MOIMIN_MAIL_URL`과 `MOIMIN_MAIL_TOKEN`을 사용합니다. 카카오 자동차 길찾기 키는 `SPOTLOG_KAKAO_REST_API_KEY`에 설정합니다.
- `docker compose stop`으로 서비스를 멈춘 뒤 SQLite와 사진 폴더를 같은 시점으로 백업합니다. 컨테이너를 다시 만들어도 볼륨의 데이터는 유지됩니다. 운영에서는 SQLite 파일 하나에 서버 인스턴스 한 개를 연결합니다.
