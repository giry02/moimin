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

기본 결과물은 `android-native/build/스팟인모임-네이티브-1.1.5.apk`이며 패키지는 `kr.moimin.android.nativeapp`입니다. 개발 서명 키는 저장소 외부의 `%LOCALAPPDATA%/Moimin/AndroidPreview`에 보관합니다. Play 배포를 위한 운영 서명 및 AAB 생성은 별도 작업입니다.

- 현재 체크아웃의 TypeScript 카탈로그에서 JSON, 사진과 검색 모델을 추출합니다. APK에 검수 계정 비밀번호, 웹 배포 파일, Supabase 주소 및 개발자 키를 넣지 않습니다.
- 기본값은 검수 모드입니다. 인터넷 서버가 없으면 로컬 검수 계정으로 화면과 기기 저장 기능을 사용할 수 있습니다. 위치를 포함한 유료 경로 API 요청은 서버 로그인 후에만 보냅니다.

## 계정 전용 APK

계정 전용 APK는 첫 화면에서 이메일 로그인을 받습니다. 모임·약속·대화·게시글은 접속한 서버의 SQLite에서 가져옵니다. 로그인할 때 서버의 장소 목록을 갱신하며, 서버에 목록이 없거나 연결이 끊기면 기기에 저장된 장소와 검색 모델을 사용합니다.

| 용도 | 빌드 옵션 | APK와 패키지 |
|---|---|---|
| 로컬 서버 연결 | `-LocalAccountPort 8793` | `moimin-native-local-account-1.1.5.apk` · `kr.moimin.android.localaccount` |
| HTTPS 서버 연결 | `-AccountOnly` | `moimin-native-account-1.1.5.apk` · `kr.moimin.android.account` |

로컬 계정 APK는 Android 기기의 `127.0.0.1:8793`로만 연결합니다. 개발 PC에서 로컬 서버를 시작한 후 `adb reverse tcp:8793 tcp:8793`로 연결하세요. 테스트 계정을 만드는 순서는 [검수 안내](PREVIEW.md)에 있습니다.

HTTPS 계정 APK는 신뢰할 수 있는 인증서와 Android 기기에서 접근할 수 있는 API 주소가 필요합니다. 아래 예시의 주소를 배포할 서버의 HTTPS 원점으로 바꿔 빌드하세요.

```powershell
$env:MOIMIN_ANDROID_API_ORIGIN='https://api.example.org'
./android-native/build.ps1 -AccountOnly
Remove-Item Env:MOIMIN_ANDROID_API_ORIGIN
```

Android SDK의 `aapt2` 경로를 지정하면 APK의 패키지·버전과 통신 정책까지 함께 확인할 수 있습니다.

```powershell
python -B android-native/verify-apk.py android-native/build/moimin-native-local-account-1.1.5.apk --variant local-account --aapt2 "$env:ANDROID_HOME/build-tools/36.0.0/aapt2.exe"
```

## 자체 서버 계정 연결

이메일 로그인에 성공한 사용자는 서버 모임을 찾고 만들고 가입할 수 있습니다. 모임장은 신청 승인 및 거절, 모임장 위임을 처리합니다. 홈과 모임 목록에서 약속의 날짜·장소·참석 여부를 확인하고 참석 상태를 바꿀 수 있습니다. 모임과 약속 대화, 게시글과 댓글, 사진과 앨범, 신고, 계정 탈퇴가 같은 API를 사용합니다. 서버 계정과 검수 기록은 분리됩니다. 내 동네와 저장한 장소는 기기별로 유지됩니다. 기존 정산 달력과 예산 추정은 기기 검수 모드에서 확인할 수 있습니다.

- 토큰은 앱 프로세스 메모리에만 유지합니다. 프로세스를 종료한 다음에는 다시 로그인합니다. 탈퇴는 비밀번호 재확인과 최종 확인을 거쳐 서버 성공 응답을 받은 다음 기기 계정 파일과 전용 사진 접근 권한을 지웁니다. 다른 멤버가 있는 모임의 모임장은 먼저 권한을 넘겨야 합니다.
- 실시간 이벤트는 앱이 보이는 동안 `/api/events`에서 구독합니다. 연결이 끊기면 재연결 간격을 늘리고, 재연결 시 현재 화면을 새로 읽습니다. 대화 및 게시글은 30개씩 커서 방식으로 봅니다. 검색은 열어 둔 페이지에서 최근 30일 항목을 대상으로 수행하므로 검색어를 입력할 때마다 서버를 조회하지 않습니다.
- 첨부 파일은 한 글에 한 장, JPG·PNG·WebP 5MB 이내를 지원합니다. 기기에서 크기를 줄여 JPEG로 다시 인코딩하고, 전송 시에만 문자열로 감쌉니다. 서버의 사진 파일은 SQLite 외부 파일 저장소에 남습니다.
- Android 앱에서는 서버에 등록된 이메일 계정으로 로그인할 수 있습니다. 네이티브 회원가입, 카카오 소셜 로그인 및 앱을 닫은 뒤의 푸시는 추가 구현이 필요합니다.

## 로컬 검증

기존 `-LocalApiQaPort`는 `kr.moimin.android.localqa` APK를 만듭니다. 이메일 로그인과 기기 체험을 함께 비교할 때 사용합니다.

구형 웹 화면과 기존 1.0.5의 호환성 점검이 필요한 경우에만 `./android-native/build.ps1 -QaPackage` 또는 `-WebPreview`를 사용합니다. 이 선택 빌드도 현재 체크아웃의 Vite 산출물로만 구성되며 GitHub Pages를 다운로드하지 않습니다. 기존 1.0.5와 현재 소스의 결과는 다를 수 있습니다. 기본 네이티브 APK에는 이 호환성 코드가 들어가지 않습니다.
