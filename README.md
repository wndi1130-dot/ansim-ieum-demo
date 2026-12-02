# 안심리듬 이음 (Ansim Ieum Demo)

카메라 없이 집 안 센서(움직임·문·전력·레이더)로 혼자 사는 어르신의 하루 리듬을 읽고, 평소와 다른 순간만 담당자 확인 카드로 올리는 돌봄 담당자용 콘솔 시연 웹입니다.

- **라이브 시연 (GitHub Pages)**: https://wndi1130-dot.github.io/ansim-ieum-demo/
- **모바일 화면**: https://wndi1130-dot.github.io/ansim-ieum-demo/m/

> Fly.io 서버 비용 없이 GitHub Pages에서 100% 정적 브라우저 모드로 동작하도록 이전한 버전입니다. 모든 가구·전화번호·기록은 **합성 자료**이며, 연락·문자·긴급 연계는 모두 **앱 내 모의 처리**입니다.

## 주요 구성 및 수치

| 항목 | 내용 |
|---|---|
| 시연 규모 | 합성 100가구 · 90일 시나리오 (정적 스냅샷 42일 · 998시간) · 생활 결 13종 |
| 카드 처리 흐름 | 긴급(빨강: 확인 → 연락 → 메모 → 결과 → 닫기), 확인 필요(노랑: 일괄 허가·판단), 장비 점검(회색) |
| 지원 화면 | 오늘 대시보드 · 한눈에(100가구 15분 편차) · 가구 상세(3D 집 모형·원장) · 월간 리포트 · 지표 · 기술 시연 · 현장 시험 |
| 정적 호스팅 | `static/static-data/` (104 JSON 파일) + `static/static-demo.js` 브라우저 상태 엔진 |
| 실제 연락·출동 | 0건 (카메라·실데이터·24시간 관제 없음) |

## 실행 방법

### 1. 정적 웹 바로 확인 (별도 서버/패키지 불필요)

```sh
python -m http.server 8000 --directory static
```

브라우저에서 `http://127.0.0.1:8000/`를 열고 **담당자 데모로 시작 →** 버튼을 누릅니다.

### 2. Python 로컬 서버 모드로 실행

```sh
python -m ansim
```

`http://127.0.0.1:18765/`에서 전체 90일 재생 및 SQLite 런타임 저장소와 함께 실행할 수 있습니다.

### 3. 정적 스냅샷 재생성

```sh
python tools/export_static_demo.py
```

## 저장소 구조

| 경로 | 역할 |
|---|---|
| `static/` | GitHub Pages 정적 웹 앱 (`index.html`, `m/index.html`, `static-demo.js`, `static-data/`) |
| `ansim/` | Python stdlib HTTP 서버, 상태 전이(`workflow.py`), 판정 엔진(`engine.py`), 저장소(`store.py`) |
| `sim/` | 결정적 합성 센서 시뮬레이터 (`richdata.py`, `generator.py`, `replay.py`) |
| `data/` | 합성 100가구 프로필, 설정, 누적 학습·현장 실측 요약 JSON |
| `tools/` | 정적 스냅샷 내보내기(`export_static_demo.py`) 등 보조 도구 |

## 저작권 및 글꼴

- `static/fonts/` 내 RadarSans 글꼴은 Pretendard 파생 글꼴로 SIL Open Font License 1.1 (`static/fonts/OFL.txt`)을 따릅니다.
