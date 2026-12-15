# 모이민 Android 체험판

Android 8.0(API 26) 이상에서 설치하는 패키지 `kr.moimin.android.preview`입니다. 기존 모이민 앱과 함께 설치할 수 있습니다.

## 사용 범위

- 첫 실행 시 미리 채워진 체험 계정으로 로그인합니다. 모임, 약속, 글, 채팅, 사진과 저장한 장소는 기기 안에서만 변경됩니다. 앱 데이터를 지우면 직접 작성한 내용도 삭제됩니다.
- 모임과 장소 찾기는 APK에 포함된 한국어 임베딩과 지역·업종 조건을 이용합니다. 약속 초안과 대화 정리는 로컬 규칙을 사용합니다. 운영 계정 로그인, 다른 사용자와의 실시간 동기화, 백그라운드 푸시는 연결되지 않았습니다.
- 앱의 화면은 Android View로 구성했습니다. 지도 영역만 Kakao Maps JavaScript SDK를 표시합니다. 지도와 경로 조회는 인터넷이 필요합니다. 사용자가 길찾기를 요청하고 권한을 허용하면 현재 위치와 목적지 좌표를 경로 서비스로 전달합니다. 제공되지 않는 경로는 조회 불가로 표시합니다.
- 첫 실행 날짜에 맞춰 예시 약속 날짜와 대화 시각을 조정합니다. 재실행이나 덮어쓰기 설치 시 저장된 일정과 글을 유지합니다.

## 빌드

Windows PowerShell 7, Node 22 이상, JDK 21, Android SDK Platform 34와 Build Tools 36.0.0을 사용합니다. 기존 web 프로젝트의 의존성과 공개 지도 설정이 필요합니다. 저장소 루트에서 실행합니다.

```powershell
./android-native/build.ps1 -LegacyPreview
node --test android-native/export.test.mjs
```

다른 PC에서는 JAVA_HOME을 설정하고 `-ToolsRoot` 인수로 Android SDK 폴더를 지정할 수 있습니다. 생성 결과는 `android-native/build/moimin-native-preview.apk`입니다. 서명 키와 Windows 사용자별 암호화 파일은 저장소 바깥의 `%LOCALAPPDATA%/Moimin/AndroidPreview`에 보관합니다. 같은 기기에서 업데이트하려면 기존 서명 키가 필요합니다.

## 에뮬레이터 확인

`probe.py`는 Android SDK의 adb와 UIAutomator로 설치된 체험판을 확인합니다. ANDROID_SERIAL은 emulator-로 시작해야 합니다. ADB 환경 변수로 adb.exe 경로를 지정할 수 있습니다.

```powershell
Set-Location android-native
python probe.py start show
python probe.py 'tap=이메일로 로그인' 'see=다가오는 약속' shot=home
python probe.py 'tap=AI 장소 추천' 'tap=부산 바다 카페' 'see=카페 EL 16.52' show
```
