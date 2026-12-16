# 스팟인모임 네이티브 검수

## 자체 서버에 연결하는 에뮬레이터 검수

아래 명령은 저장소 루트 기준입니다. SDK의 adb가 PATH에 있어야 합니다. 실제 운영 계정 및 운영 DB를 사용하지 마세요.

1. 로컬 서버에서 `MOIMIN_DATA_DIR`을 독립된 검수 폴더로 설정합니다. `MOIMIN_QA_EMAIL`에 .test 주소를, `MOIMIN_QA_PASSWORD`에 테스트 전용 비밀번호를, `MOIMIN_QA_NAME`에 이름을 지정한 뒤 `node web/server/local/provision.mjs`로 두 계정을 만듭니다.
2. 같은 검수 폴더로 `node web/server/local/server.mjs`를 실행합니다. 기본 포트는 8793입니다.
3. 다른 PowerShell 창에서 에뮬레이터를 선택한 다음 빌드합니다.

```powershell
$env:ANDROID_SERIAL='emulator-5566'
./android-native/build.ps1 -LocalApiQaPort 8793
adb reverse tcp:8793 tcp:8793
adb install -r android-native/build/moimin-native-local-qa.apk
adb shell am start -n kr.moimin.android.localqa/kr.moimin.android.MainActivity
```

4. 첫 계정으로 공개 모임과 약속을 만들고 다른 계정으로 모임 찾기에서 가입합니다. 각각 모임 대화와 약속 대화에서 서로 전송한 글이 나타나는지 봅니다. 이전 기록과 최신 보기는 30건을 초과하는 방에서 확인합니다. 게시글의 신고 사유를 선택하면 서버에 신고가 등록됩니다.
5. 마이 → 계정 관리에서 비밀번호가 틀릴 때 탈퇴가 거절되는지 확인합니다. 폐기할 검수 계정에서만 올바른 비밀번호로 탈퇴하고 재로그인이 거절되는지 확인합니다. 다른 멤버가 있는 모임을 운영하면 위임 안내가 먼저 표시됩니다.
6. 테스트를 마치면 `adb reverse --remove tcp:8793`으로 전달 포트를 닫습니다.

## 기기 단독 검수

`./android-native/build.ps1`로 만든 기본 APK에서 홈 → 로그인 → 검수 계정으로 체험하기를 선택합니다. 모임과 장소 검색, 약속, 대화, 사진, 일정과 정산은 기기에서 확인할 수 있습니다. 마이 → 계정 관리 → 체험 기록 삭제는 해당 기기 검수 기록만 지웁니다.

지도 배경은 OpenStreetMap을 Android Canvas로 그립니다. 서버에 로그인했고 경로 공급자가 설정된 경우 앱 내 이동 경로를 요청합니다. 검수 계정의 DAY 지도는 방문 지점을 직선으로 연결해 표시하며 길찾기에는 외부 카카오맵을 사용합니다.

```powershell
Set-Location android-native
python -B probe.py start show
python -B probe.py 'tap=로그인' 'tap=검수 계정으로 체험하기' 'see=내 약속' shot=home
```

`probe.py`는 에뮬레이터에서만 사용합니다. adb 위치는 ADB 환경 변수로 지정할 수 있습니다.
