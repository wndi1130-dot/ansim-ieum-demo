<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/brand/hero-dark.svg">
  <img src=".github/brand/hero-light.svg" alt="안심리듬 이음. 카메라 없이 읽는 하루 리듬, 평소와 다를 때만 알려 줌. 하루 24시간을 가로로 편 일곱 날의 생활 리듬표에서, 한 날만 아침 활동이 늦게 시작해 비어 버린 칸이 호박색으로 표시된 그림." width="100%">
</picture>

# 안심리듬 이음

[![Deploy static site to GitHub Pages](https://github.com/wndi1130-dot/ansim-ieum-demo/actions/workflows/pages.yml/badge.svg)](https://github.com/wndi1130-dot/ansim-ieum-demo/actions/workflows/pages.yml)

혼자 사는 어르신을 맡은 돌봄 담당자는 여러 가구를 한꺼번에 살펴야 함. 그래서 카메라 없이 집 안 센서(움직임·문·전력·레이더)로 가구마다 평소 하루 리듬을 익히고, 평소와 다른 순간만 확인 카드로 띄워 주는 담당자 콘솔 시연 웹을 만들었음.

> **시연 안내.** 가구·전화번호·기록은 전부 합성 자료임. 연락·문자·긴급 연계·출동도 앱 안에서만 흉내 내는 모의 처리라서 실제로는 누구에게도 연결되지 않음. 카메라, 실제 개인정보, 24시간 관제는 없음.

[라이브 시연](https://wndi1130-dot.github.io/ansim-ieum-demo/) · [모바일 화면](https://wndi1130-dot.github.io/ansim-ieum-demo/m/) · [구조와 화면 구성](docs/structure.md) · [자료 출처](NOTICE.md) · [English](README.en.md)

## 시연에 담긴 것

| 항목 | 내용 |
|---|---|
| 가구 | 합성 100가구. 생활 결(평소 생활 방식)은 13종 |
| 기간 | 90일 시나리오. GitHub Pages 판은 42일째(998시간)까지 찍어 둔 정적 스냅샷 |
| 기준 기간 | 28일. 같은 시간대의 지난 기록과 견줘서 평소 범위를 잡음 |
| 카드 | 긴급(빨강), 확인 필요(노랑), 장비 점검(회색) |
| 실제 연락·출동 | 0건. 조치는 전부 모의 처리 |

## 시작하기

라이브 시연 주소를 열고 **담당자 데모로 시작 →** 단추를 누르면 바로 볼 수 있음. 내 PC에서 돌리려면 Python이 있어야 함. Python 3.13 표준 라이브러리만 써서 따로 깔 패키지는 없음.

정적 웹으로 보기:

```sh
python -m http.server 8000 --directory static
```

띄운 뒤 브라우저에서 `http://127.0.0.1:8000/`을 열면 됨.

Python 로컬 서버로 보기. 90일 전체를 재생하고, 런타임 저장소로 SQLite를 씀:

```sh
python -m ansim
```

기본 주소는 `http://127.0.0.1:18765/`이고, 환경 변수 `PORT`나 `ANSIM_PORT`로 포트를 바꿀 수 있음.

## 어떻게 움직이나

```mermaid
flowchart LR
  S["sim: 합성 센서 자료"] --> E["ansim/engine.py: 평소 리듬과 비교"]
  E --> W["ansim/workflow.py: 카드와 모의 처리"]
  W --> C["담당자 콘솔"]
  W -->|"tools/export_static_demo.py"| P["static/static-data: Pages용 스냅샷"]
  P --> C
```

판정 엔진은 그 시각까지 들어온 자료만 읽고, 시나리오 정답이나 앞으로 올 자료는 보지 않음. 정적 판에서는 `static/static-demo.js`가 미리 내보낸 JSON을 브라우저 안에서만 다루고, 바깥 네트워크로는 요청을 보내지 않음.

## 못 하는 것

- 실제 센서나 기기와는 연결하지 않음. 센서 자료는 시뮬레이터가 만든 합성 자료이고, 같은 설정으로 돌리면 늘 같은 값이 나옴.
- 전화·문자·출동은 실제로 일어나지 않음. 단추를 눌러도 기록만 남음.
- 외로움이나 우울이 나아진다고 보장하지 않음.
- 정적 판은 42일째까지만 보여 줌. 90일 전체는 로컬 서버로 돌려야 볼 수 있음.

## 더 보기

- [docs/structure.md](docs/structure.md): 저장소 구조, 지원 화면 목록, 정적 스냅샷 다시 만드는 법
- [NOTICE.md](NOTICE.md): 원본 자료와 쓸 수 있는 범위
- [static/llms.txt](static/llms.txt): 시연 요약

## 라이선스와 글꼴

코드는 [MIT 라이선스](LICENSE)를 따름. `static/fonts/`의 RadarSans 글꼴은 Pretendard에서 파생한 글꼴이라 SIL Open Font License 1.1(`static/fonts/OFL.txt`)을 따름. `static/vendor/anatomy/`의 집 모형 렌더링 키트는 MIT 라이선스(`static/vendor/anatomy/LICENSE`)임.

<sub>[귀제비](https://wndi1130-dot.github.io/)가 만들었음</sub>
