# 스팟인모임 Android 1.1.3

기본 빌드는 Java와 Android View를 사용합니다. Android 8 이상에 설치되며 컴파일과 대상 SDK는 Android 16(API 36)입니다. 기기의 상태 표시줄, 내비게이션 바, 키보드 및 화면 잘림 영역은 공통 인셋 처리기가 반영합니다.

## 직접 빌드

Windows PowerShell 7, JDK 21, Node.js 22.18 이상, Android SDK Platform 36과 Build Tools 36.0.0을 준비합니다. JAVA_HOME과 ANDROID_HOME을 지정하거나 빌드할 때 SDK 루트를 `-ToolsRoot`로 지정합니다. 저장소 루트에서 실행합니다.

```powershell
npm ci
./android-native/build.ps1
node --test android-native/export.test.mjs
python -B android-native/verify-apk.py
```

기본 결과물은 `android-native/build/스팟인모임-네이티브-1.1.3.apk`이며 패키지는 `kr.moimin.android.nativeapp`입니다. 개발 서명 키는 저장소 외부의 `%LOCALAPPDATA%/Moimin/AndroidPreview`에 보관합니다. Play 배포를 위한 운영 서명 및 AAB 생성은 별도 작업입니다.

- 현재 체크아웃의 TypeScript 카탈로그에서 JSON, 사진과 검색 모델을 추출합니다. APK에 검수 계정 비밀번호, 웹 배포 파일, Supabase 주소 및 개발자 키를 넣지 않습니다.
- 기본값은 검수 모드입니다. 인터넷 서버가 없으면 로컬 검수 계정으로 화면과 기기 저장 기능을 사용할 수 있습니다. 위치를 포함한 유료 경로 API 요청은 서버 로그인 후에만 보냅니다.
- 운영용 서버 주소가 정해지면 다음과 같이 HTTPS 원점만 지정합니다. 서명 전에 서버에서 개인 정보 처리 정책과 회원가입 설정도 확인하세요.

```powershell
$env:MOIMIN_ANDROID_API_ORIGIN='https://api.example.org'
./android-native/build.ps1
Remove-Item Env:MOIMIN_ANDROID_API_ORIGIN
```

## 자체 서버 계정 연결

이메일 로그인에 성공한 사용자는 서버 모임을 찾고 만들고 가입할 수 있습니다. 모임장은 신청 승인 및 거절, 모임장 위임을 처리합니다. 홈과 모임 목록에서 약속의 날짜·장소·참석 여부를 확인하고 참석 상태를 바꿀 수 있습니다. 모임과 약속 대화, 게시글과 댓글, 게시글 사진 열람·첨부, 신고, 계정 탈퇴가 같은 API를 사용합니다. 서버 계정과 검수 기록은 분리됩니다. 내 동네와 저장한 장소는 기기별로 유지됩니다. 정산 달력, 예산 추정, 상세 앨범 등 기존 검수 기능은 검수 계정에서 확인할 수 있으며 서버 동기화를 제공하지 않습니다.

- 토큰은 앱 프로세스 메모리에만 유지합니다. 프로세스를 종료한 다음에는 다시 로그인합니다. 탈퇴는 비밀번호 재확인과 최종 확인을 거쳐 서버 성공 응답을 받은 다음 기기 계정 파일과 전용 사진 접근 권한을 지웁니다. 다른 멤버가 있는 모임의 모임장은 먼저 권한을 넘겨야 합니다.
- 실시간 이벤트는 앱이 보이는 동안 `/api/events`에서 구독합니다. 연결이 끊기면 재연결 간격을 늘리고, 재연결 시 현재 화면을 새로 읽습니다. 대화 및 게시글은 30개씩 커서 방식으로 봅니다. 검색은 열어 둔 페이지에서 최근 30일 항목을 대상으로 수행하므로 검색어를 입력할 때마다 서버를 조회하지 않습니다.
- 첨부 파일은 한 글에 한 장, JPG·PNG·WebP 5MB 이내를 지원합니다. 기기에서 크기를 줄여 JPEG로 다시 인코딩하고, 전송 시에만 문자열로 감쌉니다. 서버의 사진 파일은 SQLite 외부 파일 저장소에 남습니다.
- 네이티브 회원가입, 카카오 소셜 로그인, 백그라운드 푸시와 운영용 서버 주소 지정은 남은 과제입니다. 현재는 서버에 있는 이메일 계정으로 로그인합니다.

## 로컬 검증

에뮬레이터와 자체 서버를 연결하는 순서는 [검수 안내](PREVIEW.md)에 있습니다. 검수용 API 포트를 지정하면 별도 패키지 `kr.moimin.android.localqa`가 생성됩니다. 이 패키지에서만 루프백 평문 HTTP를 허용합니다.

구형 웹 화면과 기존 1.0.5의 호환성 점검이 필요한 경우에만 `./android-native/build.ps1 -QaPackage` 또는 `-WebPreview`를 사용합니다. 이 선택 빌드도 현재 체크아웃의 Vite 산출물로만 구성되며 GitHub Pages를 다운로드하지 않습니다. 기존 1.0.5와 현재 소스의 결과는 다를 수 있습니다. 기본 네이티브 APK에는 이 호환성 코드가 들어가지 않습니다.
