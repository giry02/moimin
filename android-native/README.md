# 스팟인모임 Android 1.0.2

기존 웹과 같은 화면을 표시하는 Android 하이브리드 앱입니다. 기존 체험판과 같은 패키지(kr.moimin.android.preview)와 서명으로 업데이트할 수 있습니다. 설치한 뒤에는 스팟인모임 홈이 열립니다. 일반 로그인과 검수 계정은 배포본과 똑같이 분리됩니다. 검수 화면은 홈의 로그인에서 ‘검수 계정으로 체험하기’를 선택합니다. 이전 Java 체험판의 기기 전용 기록은 새 웹 저장소로 복사되지 않습니다.

## 빌드

Windows PowerShell 7, Node 22 이상, JDK 21, Android SDK Platform 34, Build Tools 36.0.0을 사용합니다. 저장소 루트에서 의존성을 설치한 다음 실행합니다.

```powershell
./android-native/build.ps1
```

- parity/prepare.mjs는 GitHub Pages의 현재 HTML과 스크립트, 스타일을 가져옵니다. 웹 소스의 Vite 빌드에서 해당 미디어, 한국어 검색 모델, 영수증 인식 자료를 가져옵니다. 배포할 커밋의 웹 소스를 사용하세요.
- 결과 파일은 parity/build/스팟인모임-1.0.2.apk입니다. 같은 스냅샷으로 다시 빌드할 때는 -ReuseAssets를 사용합니다. parity/build/release.json에 파일별 SHA-256을 기록합니다. 웹이 업데이트돼도 APK 내부 화면은 해당 빌드 시점을 유지합니다.
- 기기 기능은 Android에서 담당합니다. WebView는 패키지에 들어 있는 웹 화면을 표시하고 서버, 지도, 인증 기능은 네트워크를 사용합니다. Android WebView에서 지원하지 않는 웹 푸시 등의 동작은 별도 확인이 필요합니다.
- 설치 서명은 저장소 외부의 %LOCALAPPDATA%/Moimin/AndroidPreview에 보관합니다. 서명 암호는 Windows 사용자별로 보호합니다. 빌드 도구 경로는 JAVA_HOME 환경 변수와 -ToolsRoot 인수로 지정할 수 있습니다.

## 검증

- -QaPackage로 빌드한 앱은 kr.moimin.android.parityqa에 따로 설치합니다. 실제 배포 APK는 WebView 디버깅을 끕니다.
- 에뮬레이터에서 새 QA 앱을 연 다음 Node로 parity/compare.cjs를 실행하면 모바일 브라우저 배포본과 패키지의 10개 화면, 로그인 방식, 메뉴 배치와 지도 표시를 비교합니다. 검수 계정만 사용합니다.
- -QaPackage -LiveReference로 빌드한 테스트 전용 kr.moimin.android.webref에는 웹 파일이 없습니다. 이 앱을 열고 compare.cjs --same-device를 실행하면 같은 Android 엔진에서 온라인 배포본을 별도로 캡처합니다. 이전 실행에서 만든 apk.json과 비교합니다. 두 테스트 전용 APK는 배포하지 않습니다.
- 비교가 끝나면 parity/deliver.mjs에 새 출력 폴더를 전달해 설치 파일과 오프라인 비교 페이지를 만들 수 있습니다.
- 이전 독립 Java 체험판은 -LegacyPreview로만 빌드됩니다. 해당 버전은 PREVIEW.md를 참고하세요.
