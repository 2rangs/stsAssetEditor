# STS2 Mod Studio — 설계 문서

작성일: 2026-11-30 · 대상 게임: Slay the Spire 2 v0.111.1 (Steam, macOS arm64, Godot 4.5.1 + C#)

## 1. 의도 (Why)

사용자는 슬더스2의 **캐릭터와 적 스프라이트를 직접 만든 Spine 애니메이션으로 교체하는 모드**를 만들고 싶다.
지금은 pck 추출 → 파일 변환 → pck 패킹 → 모드 폴더 설치를 손으로(또는 Claude가 스크립트로) 해야 한다.
이걸 **브라우저에서 클릭으로**: 경로 잡기 → 교체할 에셋 고르기 → 내 Spine 파일 올리기 → 원본과 나란히 미리보기 → 모드 설치까지 하게 만든다.

## 2. 목표 / 비목표 / 안티골

**목표**
- G1. 첫 실행 시 게임 설치 경로, pck 경로, 모드 폴더 경로를 자동 탐지하고, 사용자가 확인·수정할 수 있다.
- G2. pck에서 교체 가능한 Spine 에셋(캐릭터 5종의 전투/선택화면/휴식처/상점, 몬스터 102종)을 목록·검색·썸네일로 탐색할 수 있다.
- G3. 에셋 하나를 골라 사용자의 Spine 4.2 `.skel` + `.atlas` + `.png`(여러 장)를 업로드해 교체본으로 지정할 수 있다.
- G4. 원본과 교체본을 **나란히** Spine 웹 플레이어로 재생하고, 애니메이션을 골라 비교할 수 있다.
- G5. 교체본 검증: Spine 버전 4.2.x, 원본에 있는 애니메이션 이름이 교체본에 모두 있는지(누락 경고), atlas 페이지 이미지가 모두 올라왔는지.
- G6. 여러 교체를 하나의 "모드 프로젝트"로 묶고, 버튼 하나로 `manifest.json` + `<id>.pck`를 생성해 모드 폴더에 설치/제거할 수 있다.
- G7. 원본 에셋을 Spine 에디터에서 참고할 수 있게 다운로드(skel/atlas/png zip)할 수 있다.

**비목표**
- Spine 애니메이션 자체의 편집(뼈대, 키프레임) — Spine 에디터의 일이다.
- 한 장짜리 일러스트를 Spine으로 자동 변환, atlas 조각 다시 그리기 — 이번 범위 밖(사용자가 Spine 직접 제작을 선택).
- 카드 일러스트, 유물, UI 텍스처 교체 — 구조는 재사용 가능하게 두되 이번 UI에는 넣지 않는다.
- 게임 로직(C# DLL) 모드, Steam Workshop 업로드.
- Windows/Linux 지원 (경로 탐지만 macOS 기준; 코드상 막지는 않음).

**안티골 (기술적으로 돌아가도 실패인 것)**
- 게임 설치 폴더 안의 원본 파일(`Slay the Spire 2.pck`, DLL)을 수정하거나 덮어쓰는 것. 모드 폴더 밖의 게임 파일은 **읽기 전용**.
- 세이브 파일을 건드리는 것.
- 미리보기에선 멀쩡한데 게임에서 깨지는 결과물을 "성공"으로 보고하는 것 — 검증에서 확신할 수 없는 부분은 경고로 드러낸다.

## 3. 제약

- 게임 pck: Godot PCK v3, 플래그 2(REL_FILEBASE), 암호화 없음, 1.9GB, 파일 12,451개. 인덱스만 읽고 필요한 파일만 오프셋으로 읽는다(전체 로드 금지).
- 에셋 구조(확인됨): `res://animations/<분류>/<이름>/<이름>.skel|.atlas|.png(+_2,_3…)`. 실제 데이터는 `.import` 리맵을 통해
  - `.skel` → `.godot/imported/<name>.skel-<md5>.spskel` (내용 = Spine 바이너리 그대로)
  - `.atlas` → `.godot/imported/<name>.atlas-<md5>.spatlas` (JSON: `atlas_data`(atlas 텍스트), `normal_texture_prefix`, `specular_texture_prefix`, `source_path`)
  - `.png` → `.godot/imported/<name>.png-<md5>[.s3tc|.bptc].ctex` (GST2 헤더 + WebP 또는 DXT/BC7)
- Spine 런타임 버전: 4.2 (스켈레톤 헤더 `4.2.43`). 교체본도 4.2.x 바이너리 `.skel`이어야 한다(JSON 스켈레톤은 이번 범위 밖, 업로드 시 거부).
- 게임 모드 로더: 모드 폴더에서 `*.json` manifest를 찾고, `has_pck: true`면 같은 폴더의 `.pck`를 `ProjectSettings.LoadResourcePack`으로 로드. manifest 필드: `id, name, author, description, version, has_pck, has_dll, dependencies, affects_gameplay, min_game_version`.
- Node v18.20.5 설치됨.

### 확인 안 된 가정 (마일스톤 1에서 실험으로 확정)
- A1. ✅ 확인됨(2026-11-30 게임 로그): 로컬 모드 폴더 = `SlayTheSpire2.app/Contents/MacOS/mods/<mod>/` (실행 파일 폴더 기준 `mods`). 다른 후보(Resources/mods 등)는 탐색하지 않음. Windows는 같은 규칙으로 `<설치폴더>/mods` 추정 (DLL 문자열상 "local mods directory", 상대경로 `mods`. 실행 파일 기준으로 추정).
- A2. ✅ 확인됨: pck 파일명 = `<id>.pck` (manifest 옆), `Loading Godot PCK` 후 오류 없음.
- A3. 모드 pck에 원본과 **같은 경로**(`.godot/imported/<원본 이름>-<md5>.spskel` 등)로 파일을 넣으면 원본을 덮어쓴다(Godot `load_resource_pack` 기본 replace_files=true).
- A4. ctex를 `data_format=PNG(1)`로 만들어도 Godot가 읽는다(WebP 인코더 의존성을 피하려고).

## 4. 접근법 (Approaches)

| | 방식 | 장점 | 단점 |
|---|---|---|---|
| **A (선택)** | 로컬 Node 서버 + 브라우저 UI | 파일 시스템 제약 없음, 어느 브라우저나, pck 오프셋 읽기 쉬움 | Node 필요(이미 있음) |
| B | 서버 없는 단일 HTML (File System Access API) | 설치 없음 | Chrome 계열만, 큰 폴더 권한 반복 요청, `.app` 내부 쓰기 불편 |
| C | Godot 에디터 플러그인 | 엔진 네이티브 | "웹으로" 요구와 불일치, 무거움 |

사용자가 **A를 선택**했다.

## 5. 설계

### 5.1 구성
```
sts2-mod-studio/
  server/            Node (의존성 최소: express 없이 node:http 가능, 혹은 express 1개)
    pck.js           PCK v3 인덱스 읽기 / 파일 읽기 / PCK v3 쓰기
    ctex.js          ctex → PNG/WebP 디코드(미리보기용), PNG → ctex(PNG 포맷) 인코드
    assets.js        .import 리맵 해석, Spine 에셋 목록 생성
    mod.js           모드 프로젝트 저장/불러오기, 빌드, 설치/제거
    config.js        경로 탐지/저장
  web/               정적 UI (빌드 도구 없이 바닐라 JS + Spine 웹 플레이어 4.2)
  projects/          모드 프로젝트 데이터(업로드 파일 포함)
  cache/             원본 에셋 디코드 캐시
```

### 5.2 화면 흐름
```
[1. 설정]  게임 경로 ✔ 자동탐지   pck ✔   모드 폴더 ✔(없으면 생성 버튼)   게임 버전 v0.111.1
              │
[2. 에셋 브라우저]  탭: 캐릭터 | 몬스터    검색창    카드 그리드(썸네일 = atlas 첫 페이지)
              │ 클릭
[3. 교체 편집]  ┌ 원본 플레이어 ┐ ┌ 교체본 플레이어 ┐   애니메이션 선택 ▼  재생/정지  배경색
               │  idle_loop   │ │  (드롭존: skel/  │   검증 결과: ✔ 4.2.x  ⚠ 'die' 없음
               └──────────────┘ └  atlas/png)     ┘   [원본 zip 다운로드] [교체 해제]
              │
[4. 모드]  모드 이름/ID/작성자/버전   교체 목록(에셋 → 상태)   [빌드 & 설치] [제거]   마지막 빌드 로그
```

### 5.3 원본 에셋 읽기
- 서버 시작 시 pck 인덱스를 읽어 메모리에 둔다(경로 → offset,size). 12k 항목, 수 MB.
- 에셋 목록: `animations/(characters|character_select|rest_site|merchant|monsters)/<name>/` 아래 `.skel.import` 기준으로 그룹. 각 에셋 = {skel, atlas, pages[], skel_data.tres}.
- 원본 파일 제공 API: `.import`를 읽어 리맵 경로를 찾고, spskel→그대로, spatlas→`atlas_data`, ctex→브라우저용 이미지(WebP는 그대로 서빙, DXT/BC7은 미리보기 대상 Spine 에셋에선 거의 없음; 나오면 `sips` 변환 후 캐시).

### 5.4 교체본 업로드와 검증
- 업로드: `.skel` 1개, `.atlas` 1개, atlas가 참조하는 페이지 PNG 전부. 파일명은 자유, 서버가 저장.
- 검증(브라우저에서 Spine 런타임으로 로드해 수행 + 서버 헤더 검사):
  - skel 헤더 버전 문자열이 `4.2.`로 시작 (아니면 오류)
  - atlas의 페이지 이름 집합 = 업로드된 PNG 파일명 집합 (모자라면 오류)
  - 원본 애니메이션 이름 ⊆ 교체본 애니메이션 이름 (빠지면 경고: 게임이 그 애니메이션을 호출하면 문제)
  - 바운딩 박스 크기를 원본과 비교해 2배 이상 차이 나면 경고 (스케일 실수 방지)
  - **씬이 이름으로 참조하는 본/슬롯** (확인됨: 크리처 씬 71개가 `SpineBoneNode.bone_name` / `SpineSlotNode.slot_name`으로 파티클·이펙트를 붙임, 예: 아이언클래드 슬롯 `slash_mesh`, `eye_attach_slot`, axebot 본 `spark_attach`). 서버가 `scenes/creature_visuals/<이름>.tscn`(및 rest_site/merchant 씬)을 파싱해 참조 이름 목록을 만들고, 교체본에 없으면 **강한 경고**(이펙트가 엉뚱한 곳에 뜨거나 안 뜸).
  - **Spine 이벤트 이름**: 게임 C#이 `OnAnimationEvent`/`ConnectAnimationEvent`로 Spine 이벤트를 받고 `FindBone`도 쓴다(확인됨). 원본 skeleton의 이벤트 이름 ⊆ 교체본 이벤트 이름이 아니면 경고(타격 타이밍·효과음 누락 가능). C#에서 코드로 찾는 본 이름은 정적으로 다 알 수 없으므로, 원본 본 이름 중 교체본에 없는 것은 "참고" 수준으로 목록만 보여준다.
  - 검증 화면은 오류(빌드 막음: 버전, 페이지 누락) / 경고(빌드 허용) 두 단계.
- 미리보기: 두 플레이어를 **같은 월드 스케일/카메라**로 맞춰 크기 차이가 보이게 한다.

### 5.5 모드 빌드 (pck 생성)
교체 하나(원본 에셋 X, 교체본 Y)마다 pck에 넣을 파일:
1. `X.skel`의 리맵 경로(`.godot/imported/…spskel`)에 Y.skel 바이트 그대로.
2. `X.atlas`의 리맵 경로(`…spatlas`)에 원본 JSON을 복사하고 `atlas_data`만 교체본 atlas 텍스트로 바꾼 것. 단, 페이지 이름은 **원본 규칙으로 리네임**: 1페이지=`<이름>.png`, 2페이지=`<이름>_2.png`, … .
3. 각 페이지:
   - 원본에 같은 이름의 페이지가 있으면 그 ctex 리맵 경로에 새 ctex(PNG 포맷, 원본 헤더의 플래그 유지, 크기는 새 이미지)
   - 원본보다 페이지가 많으면 새 `res://…/<이름>_N.png.import`(리맵 경로 새로 생성)와 그 ctex를 추가
   - 원본보다 페이지가 적으면 남는 원본 페이지는 그대로 둔다(참조 안 됨)
4. 노멀/스페큘러 맵: 조사 결과 `animations/` 아래 어떤 에셋에도 `n_`/`s_` 페이지가 없다. spatlas의 `normal_texture_prefix`/`specular_texture_prefix`는 원본 값 그대로 두고, 맵은 다루지 않는다(작성자 판단).
5. `_skel_data.tres`의 애니메이션 mix는 그대로 둔다(이름이 없으면 무시됨으로 추정 — 검증 경고로 안내).
- pck 쓰기: PCK v3 포맷(헤더 + 파일 데이터 + 디렉토리), 플래그 0 또는 2, md5 채움.
- manifest: `{id, name, author, description, version, has_pck:true, has_dll:false, dependencies:[], affects_gameplay:false, min_game_version:"0.111.1"}`.
- 설치 = 모드 폴더에 `<id>/manifest.json` + `<id>/<id>.pck` 쓰기. 제거 = 그 폴더만 삭제(자기가 만든 폴더인지 표식 파일로 확인).

### 5.6 경로 탐지 (설정 화면)
- Steam 라이브러리: `~/Library/Application Support/Steam/steamapps/` + `libraryfolders.vdf`의 다른 라이브러리. `appmanifest_2868840.acf`로 설치 폴더 확인.
- pck: `<설치>/SlayTheSpire2.app/Contents/Resources/Slay the Spire 2.pck`, 버전: 같은 폴더 `release_info.json`.
- 모드 폴더 기본값: A1 경로. 화면에 "확인 안 됨" 배지 + "게임 로그로 확인" 버튼: `~/Library/Application Support/SlayTheSpire2/logs/godot.log`에서 `Found mod manifest file`/`Loading Godot PCK`/오류 줄을 찾아 보여준다.
- 설정은 `config.json`에 저장.

### 5.7 마일스톤
1. **스모크 테스트(가정 A1~A4 확정)**: UI 없이 스크립트로 두 가지 모드를 만든다. (a) 아이언클래드 `ironclad.png` 1페이지 색만 바꾼 것(텍스처 덮어쓰기 확인), (b) 아이언클래드 skel+atlas+모든 페이지를 빌드 파이프라인(페이지 리네임·ctex PNG 인코드 포함)으로 다시 패킹한 것(스켈레톤 교체 경로 확인). 설치 → 사용자가 게임 실행 → 로그와 화면으로 확인. 실패 시 대안 조사(경로/파일명/리맵 대신 `.import` 자체 덮어쓰기 등) 후 설계 갱신.
2. 서버 코어(pck 읽기/쓰기, ctex, 에셋 목록) + 설정 화면.
3. 에셋 브라우저 + 원본 미리보기.
4. 업로드 + 검증 + 나란히 미리보기.
5. 모드 프로젝트 + 빌드/설치/제거 + 로그 확인.

## 6. 빌더에게 남긴 것
- 서버 프레임워크(node:http vs express), UI 스타일 세부, 썸네일 생성 방식, 캐시 정책.
- Spine 웹 플레이어는 `@esotericsoftware/spine-player@4.2.x`를 로컬에 vendoring(오프라인 동작) — 설치 시 npm에서 받는다.
- 테스트: pck 읽기/쓰기 왕복, ctex 인코드/디코드 왕복, atlas 페이지 리네임은 단위 테스트. 게임 내 확인은 수동(사용자).
