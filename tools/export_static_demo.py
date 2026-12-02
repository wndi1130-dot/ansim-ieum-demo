"""Export deterministic static JSON snapshots for GitHub Pages hosting."""
import argparse
import gzip
import json
from pathlib import Path
import shutil
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ansim.store import Store  # noqa: E402
from sim.richdata import raw_sample  # noqa: E402


def dump_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def export_static(cache_gz: Path | None, out_dir: Path) -> None:
    tmp = Path(tempfile.mkdtemp(prefix='ansim_export_'))
    try:
        if cache_gz and cache_gz.is_file():
            with gzip.open(cache_gz, 'rb') as src, (tmp / 'demo.sqlite3').open('wb') as dst:
                shutil.copyfileobj(src, dst)
        store = Store(tmp)
        try:
            snap = store.snapshot()
            cursor = snap['cursor']
            today = cursor // 24
            state_payload = {
                **snap,
                'clock': {'running': False, 'speed': 1, 'cursor': cursor, 'state': 'paused'},
                'shared_demo': None,
                'static_demo': True,
            }
            dump_json(out_dir / 'state.json', state_payload)
            dump_json(out_dir / 'overview.json', store.overview())

            field_src = ROOT / 'data' / 'field' / 'field_summary.json'
            if field_src.is_file():
                (out_dir / 'field.json').write_text(field_src.read_text(encoding='utf-8'), encoding='utf-8')
            learn_src = ROOT / 'data' / 'learning_progress.json'
            if learn_src.is_file():
                (out_dir / 'learning.json').write_text(learn_src.read_text(encoding='utf-8'), encoding='utf-8')

            for hid in store.hids:
                tech = store.technical(hid)
                card_hours = list(dict.fromkeys(tech.get('focus', {}).get('card_hours') or []))
                tech_by_hour = {str(tech['hour']['h']): tech}
                for h in card_hours:
                    if str(h) not in tech_by_hour:
                        tech_by_hour[str(h)] = store.technical(hid, h)

                days = {}
                for day in range(today + 1):
                    dv = store.day(hid, day)
                    days[str(day)] = {
                        k: dv[k]
                        for k in ('day', 'minutes', 'zones', 'channels', 'bins', 'band', 'summary', 'usual', 'runs')
                    }

                bundle = {
                    'detail': store.detail(hid),
                    'control': store.control_state(hid),
                    'technical': tech,
                    'technical_by_hour': tech_by_hour,
                    'raw': raw_sample(hid, cursor, store.seed),
                    'reports': {
                        m: store.report(hid, m)
                        for m in ('2026-01', '2026-02', '2026-03')
                    },
                    'days': days,
                }
                dump_json(out_dir / 'households' / f'{hid}.json', bundle)
        finally:
            store.close()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description='Export static demo JSON files for GitHub Pages')
    parser.add_argument('--cache', type=Path, default=None, help='Path to startup.sqlite.gz')
    parser.add_argument('--out', type=Path, default=ROOT / 'static' / 'static-data', help='Output directory')
    args = parser.parse_args()
    export_static(args.cache, args.out)
    files = list(args.out.rglob('*.json'))
    total_mb = sum(p.stat().st_size for p in files) / (1024 * 1024)
    print(f'Exported {len(files)} JSON files ({total_mb:.2f} MB) to {args.out}')


if __name__ == '__main__':
    main()
