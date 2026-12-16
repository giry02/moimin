# 기존 사진 내보내기 파일 정리

Node 26 환경에서 저장소 루트를 기준으로 실행합니다. 이 도구는 이미 내보낸 자료만 읽고, 로컬 검수 폴더에 이미지와 대조표를 만듭니다. 네트워크 연결과 DB 쓰기는 없습니다.

1. 접근 권한을 제한한 로컬 폴더에 필요한 파일만 준비합니다. 파일별 형식은 UTF-8 JSON 배열입니다. 게시글의 `attachments`도 JSON 배열이어야 합니다.

   | 파일 | 사용하는 필드 |
   | --- | --- |
   | `moimin_board_posts.json` | `id`, `group_id`, 선택적 `activity_id`, `attachments[{id,url,caption}]` |
   | `moimin_appointments.json` | `id`, `group_id`, `cover` |
   | `moimin_groups.json` (선택) | `id`, `kind`, `published`, 선택적 `cover` |

2. 아래 명령에서 경로를 내보낸 폴더로 바꿔 실행합니다. 한 번에 세 파일 합계 64 MiB, 파일당 5만 행까지 처리합니다. 큰 자료는 행 단위로 나눠서 별도 폴더마다 실행합니다.

   ```powershell
   node web/server/local/stage-media.mjs "D:\private\moimin-export"
   ```

3. 출력된 `directory`에서 `manifest.json`의 행 ID와 첨부 순서, 파일별 SHA-256, 크기, 형식을 확인합니다. 동일한 원본은 한 번만 저장됩니다. 외부 HTTPS 표지는 내려받지 않으며 `skippedRemoteCovers`로 집계합니다. 작성자 정보, 본문, 사진 설명, 원격 주소, 계정 및 인증 정보는 대조표에서 제외합니다.

매번 `.local/moimin/staging/media-*` 아래 새 폴더를 만듭니다. `MOIMIN_DATA_DIR`로 비공개 저장 경로를 바꿀 수 있습니다. Windows에서는 상위 폴더의 접근 권한을 확인하세요. 원본 바이트에 사진 촬영 위치 등 메타데이터가 남을 수 있으니 입력과 출력 모두 외부에 공유하거나 Git에 올리지 마세요.

JPEG·PNG·WebP의 데이터 URL 형식, 파일 시그니처와 크기, 게시글당 4장 제한을 검사합니다. 검증 실패 시 표에 해당하는 파일명과 행 번호로 문제를 찾을 수 있습니다. 기록 중 실패해 대조표가 없는 폴더는 사용하지 마세요. 소유권 매핑, 원본 사진 내용 검수, 실제 서비스 반영은 별도 절차입니다.
