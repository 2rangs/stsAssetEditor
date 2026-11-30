# STS2 Mod Studio

Slay the Spire 2의 캐릭터·몬스터 Spine 애니메이션을 내가 만든 Spine 4.2 파일로 바꾸는 로컬 웹 도구입니다.
원본과 교체본을 같은 무대·같은 배율로 나란히 재생하고, 게임에서 깨질 만한 부분(빠진 애니메이션, 이펙트가 붙는 본/슬롯, 이벤트, 크기)을 검사합니다.

## 실행

Node.js 18 이상이 필요합니다.

```bash
npm install
npm run vendor
npm start
```

브라우저에서 http://127.0.0.1:5177 을 엽니다.

## 사용 순서

1. **설정** — macOS와 Windows에서 Steam 설치를 찾아 게임 `.pck`, 모드 폴더, 게임 로그 경로를 자동으로 채웁니다. 다른 라이브러리에 설치했다면 직접 고쳐 저장합니다.
2. **에셋** — 전투 캐릭터, 캐릭터 선택 화면, 휴식처, 상점, 몬스터의 Spine 애니메이션을 찾습니다.
3. **편집** — 에셋을 열면 왼쪽에 원본이 재생됩니다. 오른쪽에 `.skel` + `.atlas` + atlas가 쓰는 `.png`를 놓으면 교체본이 같은 배율로 재생되고 검사 결과가 나옵니다. 교체본은 위쪽에서 고른 모드 프로젝트에 저장됩니다.
4. **모드 빌드·설치** — 모드 이름·버전을 적고 "빌드해서 설치"를 누르면 `manifest.json` + `<id>.pck`를 만들어 모드 폴더에 넣습니다. 게임을 다시 실행하면 적용되고, "게임 로그 확인"으로 게임이 모드를 읽었는지 볼 수 있습니다. "설치 제거"는 이 도구가 설치한 폴더만 지웁니다.

## 확인된 게임 사실 (v0.111.1)

- 로컬 모드 폴더: macOS `SlayTheSpire2.app/Contents/MacOS/mods/<id>/`, Windows는 같은 규칙으로 `<설치 폴더>/mods/<id>/`(Windows는 실기 확인 전).
- 모드 = `manifest.json` + `<id>.pck`. 게임이 모드를 켜면 세이브는 `modded/` 아래 별도 세이브를 씁니다.
- 교체본은 Spine **4.0 / 4.1 / 4.2** 의 `.skel` 또는 `.json` 을 받습니다. 4.2가 아니면 올릴 때 4.2 바이너리로 자동 변환합니다(각 버전 공식 런타임으로 읽고 4.2 형식으로 다시 씀). 3.8 이하는 지원하지 않습니다.

## 아직 안 된 것

- Windows에서 DXT/BC7 압축 텍스처 미리보기 (변환에 macOS `sips` 사용). Spine 페이지 대부분은 WebP라 영향이 적습니다.

## 개발

```bash
npm test
STS2_PCK="<게임 .pck 경로>" npm test   # 실제 게임 파일을 쓰는 테스트 포함
npm run fixtures                          # 변환기 테스트용 Spine 공식 예제(hero 4.0/4.1/4.2)를 cache/ 에 받기
```

설계: `docs/2026-11-30-sts2-mod-studio-design.md` · 구현 계획: `docs/superpowers/plans/2026-11-30-sts2-mod-studio.md`
