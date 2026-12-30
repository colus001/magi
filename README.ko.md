# Magi

[English](README.md) · [설치 파일](https://github.com/colus001/magi/releases) · [보안 제보](SECURITY.md)

Magi는 같은 대화에서 AI 모델을 바꿔 쓸 수 있는 개인용 채팅 앱입니다. 컴퓨터에서 계정 없이 시작하거나 원하는 Magi 클라우드 서버에 연결하세요.

## 설치

macOS는 Apple Silicon(`mac-arm64`) 또는 Intel(`mac-x64`) DMG, Windows는 x64 EXE, Linux는 x64 AppImage 또는 Debian 패키지를 선택하세요. 릴리스의 `SHA256SUMS`와 서명 상태를 확인하세요. 미공증·미서명 시험판은 운영체제가 차단할 수 있습니다. iOS는 [Expo 개발 안내](apps/mobile/README.md)를 제공합니다.

## 소스로 실행

Node.js 24.15.0과 pnpm 10.33.4를 사용합니다.

```sh
git clone https://github.com/colus001/magi.git
cd magi
pnpm install --frozen-lockfile
pnpm start
```

<http://127.0.0.1:4121>을 열고 **설정 → 제공업체**에서 모델 계정을 연결하세요. API 사용료는 제공업체 정책에 따릅니다.

## 데이터와 권한

- 대화와 첨부파일은 선택한 서버에 저장됩니다. 모델에 보낸 내용은 해당 제공업체가 처리합니다. 로컬 서버에는 로그인 절차가 없으므로 인터넷에 직접 노출하지 마세요.
- 대화 검색은 같은 계정의 과거 대화를 찾습니다. 설정에서 자동 메모리를 끄거나 저장한 선호를 삭제할 수 있습니다.
- MCP로 외부 서비스를 연결하면 조회 요청이 자동 실행될 수 있습니다. 변경을 승인하기 전에 대상과 전송 내용을 확인하세요.
- [개인정보와 데이터 흐름](docs/privacy.md) · [서버 설치](docs/self-hosting.md) · [기여 안내](CONTRIBUTING.md)

© 2026 Magi 기여자. [GNU AGPL 3.0 단일 버전](LICENSE)으로 배포하며 보증을 제공하지 않습니다. 수정한 프로그램을 네트워크로 제공할 때는 사용자에게 해당 버전의 전체 소스를 받을 방법을 제공하세요. [배포 안내](docs/licensing.md)와 [외부 저작물 고지](THIRD_PARTY_NOTICES.md)를 확인하세요.
