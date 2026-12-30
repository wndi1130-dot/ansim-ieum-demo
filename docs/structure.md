# 저장소 구조와 화면 구성

README에 있던 자세한 설명을 이쪽으로 옮겼음. 가구·전화번호·기록은 전부 **합성 자료**이고, 연락·문자·긴급 연계도 앱 안에서만 하는 모의 처리임.

## 구성과 수치

| 항목 | 내용 |
|---|---|
| 시연 규모 | 합성 100가구 · 90일 시나리오 (정적 스냅샷 42일 · 998시간) · 생활 결 13종 |
| 카드 처리 흐름 | 긴급(빨강: 확인 → 연락 → 메모 → 결과 → 닫기), 확인 필요(노랑: 일괄 허가·판단), 장비 점검(회색) |
| 지원 화면 | 오늘 대시보드 · 한눈에(100가구 15분 편차) · 가구 상세(3D 집 모형·원장) · 월간 리포트 · 지표 · 기술 시연 · 현장 시험 |
| 정적 호스팅 | `static/static-data/` (104 JSON 파일) + `static/static-demo.js` 브라우저 상태 엔진 |
| 실제 연락·출동 | 0건 (카메라·실데이터·24시간 관제 없음) |

## 저장소 구조

| 경로 | 하는 일 |
|---|---|
| `static/` | GitHub Pages 정적 웹 앱 (`index.html`, `m/index.html`, `static-demo.js`, `static-data/`) |
| `ansim/` | Python stdlib HTTP 서버, 상태 전이(`workflow.py`), 판정 엔진(`engine.py`), 저장소(`store.py`) |
| `sim/` | 같은 설정이면 늘 같은 값을 내는 합성 센서 시뮬레이터 (`richdata.py`, `generator.py`, `replay.py`) |
| `data/` | 합성 100가구 프로필, 설정, 누적 학습·현장 실측 요약 JSON |
| `tools/` | 정적 스냅샷 내보내기(`export_static_demo.py`) 같은 보조 도구 |

## 정적 스냅샷 다시 만드는 법

```sh
python tools/export_static_demo.py
```

기본으로 `static/static-data/`에 써 넣음. `--out <폴더>`로 다른 폴더에 쓸 수 있고, `--cache <startup.sqlite.gz>`를 주면 미리 만들어 둔 시작 캐시에서 바로 내보냄.
