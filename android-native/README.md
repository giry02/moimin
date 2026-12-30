# 스팟인모임 Android

기본 빌드는 Java와 Android View를 사용합니다. Android 8 이상에 설치되며 컴파일과 대상 SDK는 Android 16(API 36)입니다. 기기의 상태 표시줄, 내비게이션 바, 키보드 및 화면 잘림 영역은 공통 인셋 처리기가 반영합니다.

## 직접 빌드

Windows PowerShell 7, JDK 21, Node.js 22.18 이상, Android SDK Platform 36과 Build Tools 36.0.0을 준비합니다. JAVA_HOME과 ANDROID_HOME을 지정하거나 빌드할 때 SDK 루트를 `-ToolsRoot`로 지정합니다. 저장소 루트에서 실행합니다.

```powershell
npm ci
./android-native/build.ps1
node --test android-native/export.test.mjs
python -B android-native/verify-apk.py
```

기본 결과물은 `android-native/build/스팟인모임-네이티브-1.1.43.apk`이며 패키지는 `kr.moimin.android.nativeapp`입니다. 개발 서명 키는 저장소 외부의 `%LOCALAPPDATA%/Moimin/AndroidPreview`에 보관합니다. Play 배포를 위한 운영 서명 및 AAB 생성은 별도 작업입니다.

- 현재 체크아웃의 TypeScript 카탈로그에서 JSON, 사진과 검색 모델을 추출합니다. APK에 검수 계정 비밀번호, 웹 배포 파일, Supabase 주소 및 개발자 키를 넣지 않습니다.
- 기본값은 검수 모드입니다. 인터넷 서버가 없으면 로컬 검수 계정으로 화면과 기기 저장 기능을 사용할 수 있습니다. 위치를 포함한 유료 경로 API 요청은 서버 로그인 후에만 보냅니다.

## 계정 전용 APK

계정 전용 APK의 첫 화면에서 이메일로 로그인할 수 있습니다. 운영 설정을 마친 제공사는 소셜 로그인에도 표시됩니다. 모임·약속·대화·게시글은 접속한 서버의 SQLite에서 가져옵니다. 로그인할 때 서버의 장소 목록을 갱신하며, 서버에 목록이 없거나 연결이 끊기면 기기에 저장된 장소와 검색 모델을 사용합니다.

| 용도 | 빌드 옵션 | APK와 패키지 |
|---|---|---|
| 로컬 서버 연결 | `-LocalAccountPort 8793` | `moimin-native-local-account-1.1.43.apk` · `kr.moimin.android.localaccount` |
| HTTPS 서버 연결 | `-AccountOnly` | `moimin-native-account-1.1.43.apk` · `kr.moimin.android.account` |

로컬 계정 APK는 Android 기기의 `127.0.0.1:8793`로만 연결합니다. 개발 PC에서 로컬 서버를 시작한 후 `adb reverse tcp:8793 tcp:8793`로 연결하세요. 테스트 계정을 만드는 순서는 [검수 안내](PREVIEW.md)에 있습니다.

HTTPS 계정 APK는 신뢰할 수 있는 인증서와 Android 기기에서 접근할 수 있는 API 주소가 필요합니다. 아래 예시의 주소를 배포할 서버의 HTTPS 원점으로 바꿔 빌드하세요.

```powershell
$env:MOIMIN_ANDROID_API_ORIGIN='https://api.example.org'
./android-native/build.ps1 -AccountOnly
Remove-Item Env:MOIMIN_ANDROID_API_ORIGIN
```

Android SDK의 `aapt2` 경로를 지정하면 APK의 패키지·버전과 통신 정책까지 함께 확인할 수 있습니다.

```powershell
python -B android-native/verify-apk.py android-native/build/moimin-native-local-account-1.1.43.apk --variant local-account --aapt2 "$env:ANDROID_HOME/build-tools/36.0.0/aapt2.exe"
```

## 데이터 불러오기

로그인과 저장된 세션 확인, 모임·약속·채팅·게시판·앨범·알림·정산 조회, 명시적 등록·검색 및 지도 경로 요청 중에는 원형 진행 표시와 상태 안내를 제공합니다. 성공 또는 실패 시 표시가 종료되고, 백그라운드 갱신 중에는 조회된 내용을 유지합니다.

## 자체 서버 계정 연결

이메일 로그인에 성공한 사용자는 서버 모임을 찾고 만들고 가입할 수 있습니다. 모임장은 신청 승인 및 거절, 모임장 위임을 처리합니다. 홈과 모임 목록에서 약속의 날짜·장소·참석 여부를 확인하고 참석 상태를 바꿀 수 있습니다. 모임과 약속 대화, 게시글과 댓글, 사진과 앨범, 신고, 계정 탈퇴가 같은 API를 사용합니다. 서버 계정과 검수 기록은 분리됩니다. 내 동네와 저장한 장소는 기기별로 유지됩니다. 공유 정산, 투표, 준비물·할 일 및 일회성 모임도 서버에 저장합니다. 계정 전용 APK의 모임 정산과 약속 비용 정산에서 월별 정산 목록·달력과 AI 예상 예산을 열 수 있습니다. 실제 공유 기록과 계획용 기준 단가를 구분하며, 예상 예산은 사용자의 확인 후 저장합니다.

- 세션은 Android Keystore로 암호화해 이 기기에 보관합니다. 앱 시작 시 서버에서 세션을 다시 확인합니다. 탈퇴는 이메일 비밀번호 또는 소셜 로그인 재인증과 최종 확인을 거쳐 서버 성공 응답을 받은 다음 기기 계정 파일과 전용 사진 접근 권한을 지웁니다. 다른 멤버가 있는 모임의 모임장은 먼저 권한을 넘겨야 합니다.
- 실시간 이벤트는 앱이 보이는 동안 `/api/events`에서 구독합니다. 연결이 끊기면 재연결 간격을 늘리고, 재연결 시 현재 화면을 새로 읽습니다. 대화 및 게시글은 30개씩 커서 방식으로 봅니다. 대화 고급 검색은 작성자·내용 유형·최대 90일 범위를 설정한 뒤 명시적으로 조회하며, 최근 최대 150개 원문을 30개씩 불러옵니다. 입력할 때마다 DB 전체를 조회하지 않습니다. AI 요약은 현재 불러온 원문에서 최대 80개·12,000자를 사용합니다.
- 게시글은 JPG·PNG·WebP 원본 각 5MB 이내, 최대 4장(압축 후 합계 2MB), 여러 장소의 별점을 지원합니다. 채팅은 사진·2MB 이하 MP4·PDF를 직접 전송할 수 있습니다. 파일은 인증된 모임원에게만 제공되는 SQLite 외부 파일 저장소에 남으며 메시지를 삭제하면 연결된 파일도 회수합니다.
- Android 시스템 푸시는 Firebase Messaging 빌드와 일치하는 서버 설정을 사용합니다. 아래의 Android 시스템 푸시 빌드 항목을 참고하세요.

## 카카오맵 네이티브 SDK 빌드

Android 1.1.11 릴리스의 로컬 계정 APK는 카카오맵 Android SDK 2.15.2를 포함합니다. 카카오 Developers 앱의 네이티브 앱 키에 Android 빌드의 실제 패키지명과 서명 키 해시를 등록하고 카카오맵 제품 사용 설정을 켭니다. 로컬 계정 패키지는 `kr.moimin.android.localaccount`입니다. 운영 계정과 기기 체험판 패키지는 각각 등록된 전용 네이티브 키를 사용합니다. [카카오맵 SDK 설정](https://apis.map.kakao.com/android_v2/docs/getting-started/quickstart/)

Gradle 8.13, JDK 21, Android SDK Platform/Build Tools 36을 준비하고 네이티브 앱 키 파일을 저장소 외부에 둡니다.

```powershell
./android-native/build-kakao.ps1 -LocalAccountPort 8793 `
    -KakaoKeyFile 'D:/moimin/kakao-native-client.key' `
    -BuildDirectory 'D:/moimin/build-kakao' `
    -Gradle 'D:/gradle-8.13/bin/gradle.bat' `
    -AndroidSdk 'D:/android-sdk' `
    -Output 'D:/moimin/spotinmoim-local-account-1.1.43.apk'
```

HTTPS 계정 APK도 같은 SDK 빌드로 구성할 수 있습니다. 해당 패키지 `kr.moimin.android.account` 전용 네이티브 키와 기존 APK 서명을 사용하세요.

```powershell
$env:MOIMIN_ANDROID_API_ORIGIN='https://spotinmoim-cloud.vercel.app'
./android-native/build-kakao.ps1 -AccountOnly `
    -KakaoKeyFile 'D:/moimin/kakao-https-client.key' `
    -BuildDirectory 'D:/moimin/build-kakao' `
    -Gradle 'D:/gradle-8.13/bin/gradle.bat' `
    -AndroidSdk 'D:/android-sdk' `
    -Output 'D:/moimin/spotinmoim-cloud-account-1.1.43.apk'
Remove-Item Env:MOIMIN_ANDROID_API_ORIGIN
```

HTTPS 계정 APK는 서버로 직접 통신하므로 PC 서버 실행이나 ADB 포트 포워딩이 필요하지 않습니다. 아래 검증 명령은 앱에 들어간 주소와 SDK, 패키지·통신 정책까지 확인합니다.

```powershell
python -B android-native/verify-apk.py 'D:/moimin/spotinmoim-cloud-account-1.1.43.apk' --variant account --require-kakao --api-origin 'https://spotinmoim-cloud.vercel.app' --aapt2 "$env:ANDROID_HOME/build-tools/36.0.0/aapt2.exe"
```

앱 키는 빌드 시 생성한 Android 리소스에 들어갑니다. 카카오 REST API 키는 기존처럼 서버에서 사용합니다. 지도 SDK가 시작되지 않는 환경에서는 동일한 방문 순서와 경로를 OpenStreetMap 배경에 표시하며 지도 출처를 표시합니다. 공식 SDK 지원 아키텍처는 ARMv7과 ARM64입니다.

## DAY 동선 지도

약속 일정의 각 DAY 지도에서 카카오맵 배경과 방문 순서를 따라 이동하는 화살표를 볼 수 있습니다. 여러 장소가 있는 날은 자동 재생되며 일시정지와 재생으로 제어할 수 있습니다. 상세 지도에서 서버가 계산한 카카오 자동차 경로를 수신하면 화살표가 해당 경로를 따라갑니다. 미리보기와 경로 조회에 실패한 경우에는 추정 동선을 표시합니다. 화면 밖 지도와 앱이 보이지 않을 때는 애니메이션이 멈추며, 시스템에서 애니메이션을 끈 설정을 반영합니다.

## 로컬 검증

기존 `-LocalApiQaPort`는 `kr.moimin.android.localqa` APK를 만듭니다. 이메일 로그인과 기기 체험을 함께 비교할 때 사용합니다.

구형 웹 화면과 기존 1.0.5의 호환성 점검이 필요한 경우에만 `./android-native/build.ps1 -QaPackage` 또는 `-WebPreview`를 사용합니다. 이 선택 빌드도 현재 체크아웃의 Vite 산출물로만 구성되며 GitHub Pages를 다운로드하지 않습니다. 기존 1.0.5와 현재 소스의 결과는 다를 수 있습니다. 기본 네이티브 APK에는 이 호환성 코드가 들어가지 않습니다.

## Android 시스템 푸시 빌드

실행 중인 앱의 대화 알림은 서버 연결형 APK에서 확인할 수 있습니다. 앱이 닫혀 있을 때 시스템 알림도 받으려면 Firebase Messaging을 포함한 별도 서버 연결형 빌드를 사용합니다. Google Play 서비스가 지원되는 Android 기기나 에뮬레이터가 필요합니다. [Firebase Android 설정](https://firebase.google.com/docs/cloud-messaging/android/get-started)

운영 HTTPS APK는 `build-fcm.ps1 -RuntimeFirebaseConfig`로도 빌드할 수 있습니다. 이 빌드는 Firebase SDK와 Android 알림 권한을 포함하며, 앱의 시스템 알림 설정에서 HTTPS 서버가 제공하는 Android 클라이언트 설정을 조회합니다. 운영 서버의 `MOIMIN_FCM_ANDROID_CONFIG_JSON`에 `kr.moimin.android.account`용 Firebase `google-services.json` 내용을 넣고, 동일 프로젝트의 서비스 계정 비밀값 `MOIMIN_FCM_SERVICE_ACCOUNT_JSON`을 별도로 등록하세요. 서버는 프로젝트가 일치할 때 필요한 공개 클라이언트 옵션만 반환합니다. 시스템 알림을 켤 때 기기 권한 및 FCM 등록을 확인하며 구성 전에는 앱 내 알림을 사용할 수 있습니다. `verify-apk.py --require-runtime-fcm`은 이 빌드의 SDK와 권한을 검사합니다.

1. Firebase 프로젝트에 Android 앱을 등록합니다. HTTPS 계정용의 패키지는 `kr.moimin.android.account`이고, 로컬 계정 시험용은 `kr.moimin.android.localaccount`입니다. 빌드 옵션에 맞는 `google-services.json`을 준비하고 저장소 외부에 둡니다.
2. 같은 Firebase 프로젝트에서 FCM HTTP v1 API 권한이 있는 서비스 계정 JSON을 준비합니다. 서버의 `MOIMIN_FCM_SERVICE_ACCOUNT_FILE`은 읽기 전용 서비스 계정 파일 경로입니다. 다른 권한 프로젝트의 키를 쓰는 경우에만 대상 Firebase 프로젝트 ID를 `MOIMIN_FCM_PROJECT_ID`로 지정합니다. 개인키는 서버에 보관합니다. [FCM HTTP v1 인증](https://firebase.google.com/docs/cloud-messaging/send/v1-api)
3. Docker로 서버를 운영한다면 호스트의 JSON을 컨테이너에 읽기 전용으로 마운트하고, 환경값에는 컨테이너 경로를 넣습니다. 예를 들어 저장소 외부의 Compose 추가 설정에 아래 내용을 둡니다.

```yaml
services:
  moimin:
    environment:
      MOIMIN_FCM_SERVICE_ACCOUNT_FILE: /run/secrets/moimin-fcm-service-account.json
    volumes:
      - type: bind
        source: ${MOIMIN_FCM_CREDENTIALS_HOST_FILE:?Set the host-side service account path}
        target: /run/secrets/moimin-fcm-service-account.json
        read_only: true
```

4. JDK 21, Gradle 8.13, Android Platform 및 Build Tools 36을 지정하고 APK를 빌드합니다.

```powershell
$env:MOIMIN_ANDROID_API_ORIGIN='https://api.example.org'
./android-native/build-fcm.ps1 -FirebaseConfig 'D:/moimin/google-services.json' `
    -KakaoKeyFile 'D:/moimin/kakao-https-client.key' `
    -AndroidSdk 'D:/android-sdk' -Gradle 'D:/gradle-8.13/bin/gradle.bat' `
    -BuildDirectory 'D:/moimin/build-fcm' -Output 'D:/moimin/spotinmoim-account-fcm.apk'
```

빌드 스크립트는 Android 앱의 공개 설정에서 필요한 항목만 리소스로 생성하며, 서버 서비스 계정 파일을 APK에 넣지 않습니다. 기존 모이민 서명으로 APK를 서명합니다. `-KakaoKeyFile`을 지정하면 카카오맵 Android SDK도 같은 APK에 포함되며, 기존 운영 앱의 패키지 및 키를 계속 사용합니다. 로컬 에뮬레이터로 확인할 때는 해당 Firebase 및 카카오 패키지 설정으로 `-LocalAccountPort 8793`을 추가합니다. Firebase 빌드에도 한국어 영수증 문자 인식을 위한 오프라인 ML Kit SDK가 들어갑니다. 운영 APK에 필요한 세 SDK는 `verify-apk.py`의 `--require-fcm --require-kakao --require-ocr` 옵션으로 함께 검증합니다.

로그인한 뒤 **대화함 → 대화 알림 → 시스템 알림 설정**에서 이 기기의 알림을 켭니다. 승인된 모임에서 받은 새 대화나 공지가 수신 대상입니다. 화면에 표시하는 문구는 일반 안내이며 알림을 탭하면 현재 계정의 권한을 서버에서 확인한 뒤 해당 모임 또는 약속으로 이동합니다. 로그아웃하면 기기의 알림 등록이 해제됩니다. 앱이 강제 종료되어 Android의 실행 제한을 받는 동안에는 푸시를 받을 수 없습니다.

책임 관리자와 신고 담당자는 같은 설정에서 **관리자 감지 알림 켜기**를 선택할 수 있습니다. 공개 모임 채팅에서 검토할 메시지가 감지되면 이 기기의 Android 알림에 표시합니다. 알림을 누르면 브라우저에서 해당 신고 상세를 엽니다. 브라우저 로그인과 관리자 인증을 완료하면 선택한 신고로 이동합니다.


카카오 지도 SDK 포함 APK는 ARM64(arm64-v8a)와 ARMv7(armeabi-v7a)을 지원합니다. Android 에뮬레이터는 ARM 번역 지원 시스템 이미지를 사용해야 합니다. x86/x86_64 전용 기기에서는 카카오 SDK를 로드할 수 없습니다.
