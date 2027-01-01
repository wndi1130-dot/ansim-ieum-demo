<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/brand/hero-dark.svg">
  <img src=".github/brand/hero-light.svg" alt="안심리듬 이음 (Ansim-ieum). Daily rhythms read without cameras, with an alert only when a day looks different. The banner shows a 24-hour rhythm chart for seven days, where one day's morning activity starts late and the empty slots are marked in amber." width="100%">
</picture>

# 안심리듬 이음 (Ansim-ieum)

[![Deploy static site to GitHub Pages](https://github.com/wndi1130-dot/ansim-ieum-demo/actions/workflows/pages.yml/badge.svg)](https://github.com/wndi1130-dot/ansim-ieum-demo/actions/workflows/pages.yml)

Care workers who look after older adults living alone have to keep an eye on many homes at once. I built this demo console for them. It learns each home's usual daily rhythm from in-home sensors that aren't cameras (motion, door, power and radar), and it only raises a card for the care worker when something breaks from that rhythm.

> **Demo notice.** Every household, phone number and record here is synthetic. Calls, texts, emergency hand-offs and dispatches are simulated inside the app and never reach a real person. There are no cameras, no real personal data and no 24-hour monitoring.

[Live demo](https://wndi1130-dot.github.io/ansim-ieum-demo/) · [Mobile view](https://wndi1130-dot.github.io/ansim-ieum-demo/m/) · [Structure and screens (Korean)](docs/structure.md) · [Data sources (Korean)](NOTICE.md) · [한국어](README.md)

## What's in the demo

| Item | Details |
|---|---|
| Households | 100 synthetic homes covering 13 lifestyle patterns |
| Period | A 90-day scenario. The GitHub Pages build is a static snapshot up to day 42 (hour 998) |
| Baseline | 28 days. The usual range comes from past records for the same time of day |
| Cards | Urgent (red), needs a check (yellow), device check (grey) |
| Real calls or dispatches | Zero. Every action is simulated |

## Getting started

Open the live demo and press **담당자 데모로 시작 →** ("start the care-worker demo"). To run it on your own machine you need Python. The code uses only the Python 3.13 standard library, so there's nothing to install.

Static site:

```sh
python -m http.server 8000 --directory static
```

Then open `http://127.0.0.1:8000/` in your browser.

Local Python server, which replays all 90 days and keeps runtime data in SQLite:

```sh
python -m ansim
```

It listens on `http://127.0.0.1:18765/` by default. Set the `PORT` or `ANSIM_PORT` environment variable to change the port.

## How it works

```mermaid
flowchart LR
  S["sim: synthetic sensor data"] --> E["ansim/engine.py: compare with usual rhythm"]
  E --> W["ansim/workflow.py: cards and simulated actions"]
  W --> C["Care-worker console"]
  W -->|"tools/export_static_demo.py"| P["static/static-data: snapshot for Pages"]
  P --> C
```

The detection engine only reads data observed up to the current moment. It never looks at the scenario's answers or at future data. In the static build, `static/static-demo.js` works on pre-exported JSON inside the browser and makes no outside network requests.

## Limits

- It doesn't connect to real sensors or devices. The sensor data is synthetic, and the simulator produces the same values every time for the same settings.
- No real call, text or dispatch ever happens. The buttons only write a log entry.
- It makes no promise to reduce loneliness or depression.
- The static build stops at day 42. You need the local server to see all 90 days.

## More

- [docs/structure.md](docs/structure.md) (Korean): repository layout, list of screens, and how to rebuild the static snapshot
- [NOTICE.md](NOTICE.md) (Korean): original data sources and terms of use
- [static/llms.txt](static/llms.txt) (Korean): a short summary of the demo

## License and fonts

I haven't picked a license for the repository as a whole yet. The RadarSans font in `static/fonts/` is derived from Pretendard and is under the SIL Open Font License 1.1 (`static/fonts/OFL.txt`). The house-model rendering kit in `static/vendor/anatomy/` is under the MIT License (`static/vendor/anatomy/LICENSE`).

<sub>Made by [Gwijebi](https://wndi1130-dot.github.io/).</sub>
