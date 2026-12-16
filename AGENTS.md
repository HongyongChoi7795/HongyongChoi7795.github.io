---
published: false
---

# AGENTS.md

이 문서는 ChatGPT, Gemini 등 모든 AI 에이전트가 `HongyongChoi7795.github.io` 저장소에서 일관된 기준으로 작업하기 위한 공통 지침입니다.

## 공통 원칙 (전 저장소 공통)

- **언어**: UI 문구, `README.md`, 사용자 응답은 기본적으로 한국어를 사용합니다.
- **GitHub Pages 비공개 메타 문서**: 루트 `AGENTS.md`와 `HANDOFF.md`는 Jekyll 배포 대상에서 제외되도록 상단에 `published: false` 프론트매터를 유지합니다.
- **작업 인계**: 작업을 시작하기 전에 루트의 `HANDOFF.md`를 먼저 읽고, 의미 있는 변경(설정기 추가, WebHID 필터·프로토콜 수정, UI 개편)을 마친 뒤에는 `HANDOFF.md`를 최신 상태로 갱신합니다.

## GitHub Pages & 웹 설정기 규칙 (기존 규칙 유지)

- 새 웹 설정기를 추가할 때는 루트 `README.md`의 `웹 설정기` 섹션 아래에 배포 페이지로 연결되는 직접 링크를 추가합니다. 기존 링크는 유지하고, 배포된 홈페이지에서도 새 링크가 동작하는지 확인합니다.
- 배포되는 홈페이지는 루트 `index.html`입니다. 새 설정기는 숨겨진 `#configurators` 요소 아래에 표시 이름(`textContent`), `data-vendor`, `data-product`, `data-usage-page`, `data-usage`를 함께 등록해야 합니다. 연결된 장치 목록(`devices.js`)이 이 정보를 읽어 홈페이지 바로가기를 렌더링합니다.

## 저장소 역할 및 구조

- `index.html`, `devices.js`, `theme.css`, `theme.js`: WebHID 컨트롤러 허브 홈페이지
- `djmax-gen2/`: `DJMAX-GEN2` 웹 설정기
- `fightingpad/`: `FightingPadv1` 웹 설정기
- `advisecollege/`: 별도 웹 페이지 디렉터리
- `images/`: 장치 카드 및 미리보기 이미지

## 저장소 간 연동 계약 (Cross-Repo Contract)

이 저장소는 아래 펌웨어·PC 앱 저장소의 WebHID 프론트엔드입니다.

- `HongyongChoi7795/DJMAX-GEN2` ↔ `/djmax-gen2/`
- `HongyongChoi7795/FightingPadv1` ↔ `/fightingpad/`

**연동 체크리스트**:
1. `djmax-gen2/` 또는 `fightingpad/`에서 HID 리포트 파싱·전송, VID/PID, Usage Page/Usage 필터를 수정할 때는 각 원본 저장소의 프로토콜 정의(`VERSION.json`, `settings_protocol.h`, `usb_descriptors.c`)와 일치하는지 확인합니다.
2. `devices.js`나 `theme.css`의 캐시 버스팅 쿼리(`?v=`)를 수정할 때 `index.html`의 스크립트/스타일시트 참조 버전도 함께 확인합니다.

## 주의 및 금지 사항

- 기존 동작 중인 설정기 링크나 `#configurators`의 HID 필터 값을 원본 펌웨어 확인 없이 임의로 변경하지 않습니다.
- 비밀 키, 개인 토큰, 로컬 절대 경로를 커밋하지 않습니다.
