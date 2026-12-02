"""SQLite 자료·수신·카드·변경 불가 원장 저장소."""
from collections import Counter, OrderedDict
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import threading
import time

import os

from sim import generator as _basic_data, richdata as _rich_data
# 시연 자료 고르기: 기본은 분 단위 자료(rich). 옛 시험 장면은 ANSIM_DATASET=basic 으로 고정한다.
DATASET = 'basic' if os.environ.get('ANSIM_DATASET', 'rich') == 'basic' else 'rich'
_DATA = _basic_data if DATASET == 'basic' else _rich_data
hour_row, raw_sample = _DATA.hour_row, _DATA.raw_sample
from .engine import evaluate, baseline
from . import predict, notify, demo
from .workflow import transition, STATES, Episode, episode, extend, escalate, state_label, COLOR_NAMES, ledger_reason
from .control import (Control, configured_findings, technical_trace, default_config,
                      absence_view, baseline_fits, hour_findings)
from .startup_cache import fingerprint as input_fingerprint

ROOT = Path(__file__).resolve().parents[1]
START = datetime(2026, 1, 1)
HIDDEN = {'truth', 'baseline_frozen', 'minutes', 'zones'}


def stamp(h):
    return (START + timedelta(hours=h)).isoformat(timespec='minutes')


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True)


# 분 단위 화면 자료. 분 자료(minutes·zones)가 있는 줄은 그대로, 없는 옛 줄은 시간 값으로 채운다.
ZONE_OF = {'bedroom': 'B', 'living': 'L', 'kitchen': 'K', 'bath': 'T', 'bathroom': 'T', 'entrance': 'E'}


def minute_text(row):
    """시간 줄 하나의 분 활동 60자: 0~9, 관측 불명은 '.'."""
    if row.get('minutes'):
        return row['minutes']
    if not row['comm_ok'] or row['activity'] is None:
        return '.' * 60
    return str(min(9, round(row['activity'] * 9 / 100))) * 60


def zone_text(row):
    """시간 줄 하나의 분 구역 60자: B 침실 · L 거실 · K 부엌 · T 욕실 · E 현관 · - 집 밖 · . 관측 불명."""
    if row.get('zones'):
        return row['zones']
    if not row['comm_ok']:
        return '.' * 60
    zones = row.get('presence_zones') or []
    return (ZONE_OF.get(zones[0], 'L') if zones else '-') * 60


def bins15(text):
    """분 활동 글자열을 15분 칸 평균(0~9)으로 묶는다. 아는 분이 5개보다 적은 칸은 관측 불명(None)."""
    out = []
    for i in range(0, len(text) // 15 * 15, 15):
        known = [int(ch) for ch in text[i:i + 15] if ch != '.']
        out.append(round(sum(known) / len(known), 2) if len(known) >= 5 else None)
    return out


def quantile(values, q):
    values = sorted(values)
    if not values:
        return None
    pos = (len(values) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(values) - 1)
    return round(values[lo] + (values[hi] - values[lo]) * (pos - lo), 2)


def neighbors(hid, hids):
    """가구 번호 목록 안의 앞·뒤 가구. 끝에서 처음으로 이어져 가구 수와 상관없이 모두 돈다."""
    order = sorted(hids)
    if hid not in order:
        raise ValueError('가구 번호 확인 필요')
    i = order.index(hid)
    return {'prev': order[i - 1], 'next': order[(i + 1) % len(order)]}


def runs(zones, code, min_len=1):
    """구역 글자열에서 같은 구역이 이어진 [시작 분, 끝 분) 목록."""
    out, start = [], None
    for i, ch in enumerate(zones + '#'):
        if ch == code and start is None:
            start = i
        elif ch != code and start is not None:
            if i - start >= min_len:
                out.append([start, i])
            start = None
    return out


# 가구·날짜마다 쌓이는 계산 보관의 상한(항목 수). 환경변수 ANSIM_CACHE_<이름> 으로 바꾼다.
# 측정(out/submit_srv/cache_before.json · 100가구를 42일째에 차례로 연 뒤): 항목 하나 band 5.5KB · day_bins 3.3KB ·
# band15 9.9KB · 하루 요약 0.4KB · 생활 지표 0.7KB, 가구 하나 열 때 약 0.34MB. 기본값은 100가구를 한 바퀴 다 열어도
# 다시 계산하지 않는 크기(band 2800 · day_bins 3600 · 요약·지표는 가구 × 지난 날 수)에 여유를 둔 값이다. 모두 차도 약 62MB.
# 가구 번호만 키로 쓰는 보관(profiles·histories·entries)은 가구 수(100)를 넘지 않아 따로 상한을 두지 않는다.
# 수신 표시 줄(received)은 지금 회차만 읽는다. 처음으로·자동 초기화마다 새 회차가 생겨 한 번에 약 3.3MB(100가구 × 998시간)씩
# 늘므로, 지금 회차를 포함해 이 수만큼만 남긴다. 카드·원장은 지우지 않는다(원장 보존).
KEEP_RECEIVED_RUNS = 3
# 처음 상태 사본(meta 의 이 열쇠): 시작 시각까지 받은, 사람 손이 닿지 않은 기본 설정 회차의 카드·원장.
# 처음으로·자동 초기화는 다시 계산(리눅스 실측 약 6분) 대신 이 사본을 새 회차로 복사한다.
BASELINE_KEY = 'baseline'
CACHE_LIMITS = {'bands': 4000, 'daybins': 6000, 'bands15': 1000, 'summaries': 9000, 'dailies': 9000}


def cache_limits(environ=None):
    """보관 이름별 상한. 환경변수 값은 1 이상의 정수만 받는다."""
    environ = os.environ if environ is None else environ
    limits = {}
    for name, default in CACHE_LIMITS.items():
        key = f'ANSIM_CACHE_{name.upper()}'
        text = environ.get(key, '').strip()
        if text and not (text.isdigit() and int(text) >= 1):
            raise ValueError(f'{key} 1 이상 정수 필요')
        limits[name] = int(text) if text else default
    return limits


def space_short(value, min_free_mb, max_db_mb):
    """저장 공간 기준(순수 함수): 남은 디스크가 min_free_mb 보다 적거나 DB(본문+WAL)가 max_db_mb 이상이면 True. max_db_mb 0 은 DB 크기 기준 끔."""
    return value['free_mb'] < min_free_mb or (max_db_mb > 0 and value['db_mb'] >= max_db_mb)


class StaleRun(Exception):
    """화면이 본 회차와 지금 회차가 다름(공용 시연에서 다른 방문자의 시각 이동). 서버가 409 로 답한다. 입력 오류(ValueError)와 구분한다."""


class Bounded:
    """계산 결과 보관. 최근에 쓴 순서로 limit 개까지만 두고, 넘치면 가장 오래 안 쓴 것부터 버린다. 부르는 쪽이 저장소 잠금을 잡는다."""
    def __init__(self, limit):
        self.limit = limit
        self.data = OrderedDict()

    def get(self, key, make):
        if key in self.data:
            self.data.move_to_end(key)
            return self.data[key]
        value = self.data[key] = make()
        while len(self.data) > self.limit:
            self.data.popitem(last=False)
        return value

    def __len__(self):
        return len(self.data)


def summarize(minutes, zones):
    """하루(또는 받은 시각까지)의 관측 요약. 판단 근거가 아니라 화면 비교용 숫자다."""
    known = [int(ch) for ch in minutes if ch != '.']
    first = next((i for i in range(240, len(minutes)) if minutes[i] not in '.01' and zones[i] != '-'), None)
    night = [int(ch) for ch in minutes[:300] if ch != '.']
    return {'mean': round(sum(known) / len(known), 2) if known else None,
            'first_active': first,
            'out_minutes': zones.count('-'),
            'kitchen_minutes': zones.count('K'),
            'bath_visits': len(runs(zones, 'T', 2)),
            'night_activity': sum(night) if len(minutes) >= 300 else None,
            'unknown_minutes': minutes.count('.'),
            'minutes': len(minutes)}


class Store:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.folder/'demo.sqlite3', check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS source(hid INTEGER,h INTEGER,payload TEXT,PRIMARY KEY(hid,h));
        CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,cursor INTEGER NOT NULL DEFAULT -1,created TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS received(run INTEGER,hid INTEGER,h INTEGER,PRIMARY KEY(run,hid,h));
        CREATE TABLE IF NOT EXISTS cards(id INTEGER PRIMARY KEY,run INTEGER,hid INTEGER,kind TEXT,payload TEXT);
        CREATE INDEX IF NOT EXISTS cards_run ON cards(run,hid,kind);
        CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY,run INTEGER,hid INTEGER,at TEXT,actor TEXT,action TEXT,reason TEXT,previous TEXT,digest TEXT);
        CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TABLE IF NOT EXISTS plans(id INTEGER PRIMARY KEY,run INTEGER,hid INTEGER,month TEXT,payload TEXT);
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);
        -- 늘어나는 표의 조회 조건 색인: 가구 원장 최근순(detail) · 회차·가구·달의 최신 계획(report)
        CREATE INDEX IF NOT EXISTS ledger_hid ON ledger(hid,id);
        CREATE INDEX IF NOT EXISTS plans_run ON plans(run,hid,month,id);
        ''')
        self.settings = json.loads((ROOT/'data/settings.json').read_text(encoding='utf-8'))
        if DATASET == 'rich':
            # 분 단위 자료의 시연은 운영 14일째(42일째 14시)에서 연다. 앞 28일은 평소를 익히는 기간이라 카드가 없다.
            self.settings['start_hour'] = self.settings.get('start_hour_rich', self.settings['start_hour'])
        self.households = json.loads((ROOT/'data/households.json').read_text(encoding='utf-8'))
        self.hids = tuple(house['hid'] for house in self.households)
        self.control = Control(self.db)
        self.control_configs = {hid: self.control.get(hid) for hid in self.hids}
        if DATASET == 'rich':
            # 등록 때 담당자가 아는 생활 결(13가지)만 붙인다. 사건·장기 변화 정답은 내보내지 않는다.
            for house in self.households:
                house['persona'] = _rich_data.PERSONAS[_rich_data._PERSONA_IDS[house['hid']]][0]
        for house in self.households:
            house['phone'] = notify.household_phone(house['hid'])   # 합성 가구라 가린 시연용 번호만
        # 긴급 카드 1차 문자 뒤 담당자 확인을 기다리는 시간(시연 시계 분). 넘으면 2차 담당자 재발송 모의.
        self.escalate_minutes = int(self.settings.get('escalate_minutes', notify.ESCALATE_MIN))
        self.pending = {}   # 2차 재발송을 기다리는 긴급 카드: 카드 번호 → 1차 문자 시각(분)
        self.seed = self.settings['seed']
        self.rows = {}
        limits = cache_limits()
        self.bands = Bounded(limits['bands'])
        self.daybins = Bounded(limits['daybins'])
        self.bands15 = Bounded(limits['bands15'])
        self.summaries = Bounded(limits['summaries'])
        self.dailies = Bounded(limits['dailies'])
        self.profiles = {}
        self.histories = {}
        self.entries = {}
        # 생활 리듬 모델(지금 이상 판단 · 낙상 메모)은 분 단위 자료에서만 돈다. 시험은 기본 자료에서 이 값과 _model_findings 를 바꿔 끼운다.
        self.use_model = DATASET == 'rich'
        t = time.perf_counter()
        if not self.db.execute('SELECT 1 FROM source LIMIT 1').fetchone():
            totals = [0, 0]
            def values():
                for hid in self.hids:
                    for h in range(90*24):
                        row = hour_row(hid,h,self.seed)
                        self.rows[hid,h] = row
                        payload = encode(row)
                        totals[0] += 1
                        totals[1] += len(payload.encode())
                        yield hid,h,payload
            with self.db:
                self.db.executemany('INSERT INTO source VALUES(?,?,?)',values())
                info = {'seconds': round(time.perf_counter()-t,3), 'rows':totals[0],
                        'payload_bytes':totals[1], 'seed':self.seed, 'dataset':DATASET}
                self.db.execute('INSERT OR REPLACE INTO meta VALUES(?,?)',('generation',encode(info)))
        made = self.db.execute("SELECT value FROM meta WHERE key='generation'").fetchone()
        if made and json.loads(made[0]).get('dataset', 'basic') != DATASET:
            raise RuntimeError('다른 시연 자료 폴더 · ANSIM_DATA_DIR 새 폴더 지정 필요')
        if not self.rows:
            for r in self.db.execute('SELECT hid,h,payload FROM source'):
                # 줄마다 따로 읽으면 키 문자열 24개가 21만6천 줄마다 새로 생긴다(약 270MB). 키는 한 벌만 두고 같이 쓴다.
                self.rows[(r['hid'],r['h'])] = {sys.intern(k): v for k, v in json.loads(r['payload']).items()}
        if len(self.rows) != len(self.hids) * 90 * 24:
            raise RuntimeError('시연 가구 수 변경 · 새 자료 폴더 필요')
        # 처음 상태 사본이 지금 코드·자료로 만든 것인지 가리는 입력 지문(시작 캐시와 같은 계산)
        self.inputs = input_fingerprint()
        last = self.db.execute('SELECT id FROM runs ORDER BY id DESC LIMIT 1').fetchone()
        self.run_id = last['id'] if last else self.new_run()
        for r in self.db.execute('SELECT id,payload FROM cards WHERE run=?',(self.run_id,)):
            self._wait_second(r['id'], json.loads(r['payload']))
        self.revision = 0

    @property
    def cursor(self):
        with self.lock:
            return self.db.execute('SELECT cursor FROM runs WHERE id=?',(self.run_id,)).fetchone()[0]

    @contextmanager
    def transaction(self):
        """카드·대기 알림·원장을 한 SQLite 거래로 쓴다. 중간에 실패하면 거래를 되돌리고 메모리의 대기 알림(pending)·회차 번호도
        거래 전으로 되돌린다. 가장 바깥에서만 연다(sqlite3 의 with 는 안쪽에서 끝나도 거래를 확정한다)."""
        with self.lock:
            saved = getattr(self, 'run_id', None), dict(self.pending)
            try:
                with self.db:
                    yield
            except BaseException:
                self.run_id, self.pending = saved
                raise

    def new_run(self):
        with self.transaction():
            cur = self.db.execute('INSERT INTO runs(created) VALUES(?)',(datetime.now(timezone.utc).isoformat(),))
            self.run_id = cur.lastrowid
            self.db.execute('DELETE FROM received WHERE run<=?',(self.run_id-KEEP_RECEIVED_RUNS,))
            self.pending = {}
            self.append(None,'새 재생 회차','이전 원장 보존 · 처음 상태부터 재생','담당자')
            return self.run_id

    def _wait_second(self, card_id, card):
        """1차 문자만 나간 미확인 긴급 카드는 2차 재발송 대기 목록에 올린다(저장소를 열 때·처음 상태 사본을 복사할 때)."""
        if card['color']=='red' and card['state']=='new' and not card.get('archived') and len(card.get('sms') or [])==1:
            self.pending[card_id] = card['sms'][0]['at']

    def settings_default(self):
        """모든 가구 설정이 기본인가(부재 기간 없음 포함). 처음 상태 사본은 기본 설정에서만 만든다."""
        default = default_config()
        return all(state['config'] == default for state in self.control_configs.values())

    def _pristine(self):
        """지금 회차가 사람 손이 닿지 않은 기본 설정 회차인가: 담당자 기록은 회차 시작 한 줄뿐, 시연 샘플 없음, 설정 모두 기본(부재 없음)."""
        people = self.db.execute("SELECT COUNT(*) FROM ledger WHERE run=? AND actor='담당자'",(self.run_id,)).fetchone()[0]
        samples = self.db.execute('SELECT COUNT(*) FROM cards WHERE run=? AND kind=?',(self.run_id,demo.KIND)).fetchone()[0]
        return people == 1 and samples == 0 and self.settings_default()

    def baseline(self):
        """지금 코드·자료로 만든 처음 상태 사본. 없거나 입력 지문이 다르면 None."""
        with self.lock:
            row = self.db.execute('SELECT value FROM meta WHERE key=?',(BASELINE_KEY,)).fetchone()
        value = json.loads(row[0]) if row else None
        return value if value and value.get('inputs') == self.inputs else None

    def _capture_baseline(self):
        """지금 회차(시작 시각까지 받음)의 카드·원장을 처음 상태 사본으로 남긴다. 회차를 여는 원장 한 줄은 뺀다. 부르는 쪽이 거래를 연다."""
        cards = [json.loads(r[0]) for r in self.db.execute('SELECT payload FROM cards WHERE run=? ORDER BY id',(self.run_id,))]
        ledger = [dict(r) for r in self.db.execute('SELECT hid,at,actor,action,reason FROM ledger WHERE run=? ORDER BY id',(self.run_id,))]
        if ledger and ledger[0]['action'] == '새 재생 회차': ledger = ledger[1:]
        value = {'inputs': self.inputs, 'cursor': self.cursor, 'cards': cards, 'ledger': ledger}
        self.db.execute('INSERT OR REPLACE INTO meta VALUES(?,?)',(BASELINE_KEY,encode(value)))

    def restore_baseline(self, target):
        """처음 상태 사본을 새 회차로 복사한다(다시 계산하지 않음). 사본이 없거나 지금 코드·자료와 다르거나, 설정이 기본이 아니거나
        (부재 기간은 모두 사본 시각 뒤에서 시작하면 됨 — 그 앞 판단은 부재와 상관없어 복사 뒤 이어 받은 결과가 다시 계산과 같다),
        target 이 사본 시각보다 앞이면 아무것도 하지 않고 False(부르는 쪽이 새 회차를 열어 다시 계산한다)."""
        with self.lock:
            snap = self.baseline()
            if not snap or type(target) is not int or target < snap['cursor']: return False
            if not baseline_fits([state['config'] for state in self.control_configs.values()], snap['cursor']): return False
            with self.transaction():
                cur = self.db.execute('INSERT INTO runs(created) VALUES(?)',(datetime.now(timezone.utc).isoformat(),))
                self.run_id = cur.lastrowid
                self.db.execute('DELETE FROM received WHERE run<=?',(self.run_id-KEEP_RECEIVED_RUNS,))
                self.pending = {}
                self.append(None,'새 재생 회차','이전 원장 보존 · 처음 상태 사본에서 시작','담당자')
                self.db.execute('INSERT INTO received SELECT ?,hid,h FROM source WHERE h<=?',(self.run_id,snap['cursor']))
                self.db.execute('UPDATE runs SET cursor=? WHERE id=?',(snap['cursor'],self.run_id))
                for entry in snap['ledger']:
                    self.append(entry['hid'],entry['action'],entry['reason'],entry['actor'],at=entry['at'])
                for card in snap['cards']:
                    cur = self.db.execute('INSERT INTO cards(run,hid,kind,payload) VALUES(?,?,?,?)',(self.run_id,card['hid'],card['kind'],encode(card)))
                    card = {**card,'id':cur.lastrowid}
                    self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(card),card['id']))
                    self._wait_second(card['id'],card)
                self.revision += 1
            return True

    def append(self,hid,action,reason,actor='판단 엔진',h=None,at=None):
        # 시간 줄을 주지 않은 기록(담당자 동작)은 화면 시계의 '지금'(받은 시간 줄이 끝난 시각)에 남긴다. 문자 모의 시각과 같은 기준이다.
        at = at or stamp(max(0,self.cursor+1 if h is None else h))
        prev = self.db.execute('SELECT digest FROM ledger ORDER BY id DESC LIMIT 1').fetchone()
        previous = prev[0] if prev else '0'*64
        fields = [self.run_id,hid,at,actor,action,reason,previous]
        digest = hashlib.sha256(encode(fields).encode()).hexdigest()
        self.db.execute('INSERT INTO ledger(run,hid,at,actor,action,reason,previous,digest) VALUES(?,?,?,?,?,?,?,?)',(*fields,digest))

    def space(self):
        """남은 디스크(MB)와 DB 파일(본문 · WAL · 공유 메모리) 크기(MB). 디스크를 못 읽으면 OSError."""
        free = shutil.disk_usage(self.folder).free
        size = 0
        for name in ('demo.sqlite3', 'demo.sqlite3-wal', 'demo.sqlite3-shm'):
            try: size += (self.folder/name).stat().st_size
            except FileNotFoundError: pass   # WAL·공유 메모리는 없을 수 있다
        return {'free_mb': round(free/2**20, 1), 'db_mb': round(size/2**20, 1)}

    def probe(self):
        """운영 점검용 가벼운 쓰기 확인: meta 한 줄을 바꾸고 커밋한다. 못 쓰면 sqlite3.Error·OSError."""
        with self.lock, self.db:
            self.db.execute("INSERT INTO meta VALUES('health_probe',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (datetime.now(timezone.utc).isoformat(),))

    def failure(self):
        with self.lock,self.db:
            self.db.execute("INSERT INTO meta VALUES('input_failures','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1")

    def ingest(self, rows):
        if not isinstance(rows,list) or not rows or len(rows)>1440: raise ValueError('입력 묶음 크기 확인 필요')
        with self.transaction():
            cursor = self.cursor
            grouped = {}
            for row in rows:
                if not isinstance(row,dict): raise ValueError('시간 줄 형식 확인 필요')
                hid,h = row.get('hid'),row.get('h')
                if type(hid) is not int or type(h) is not int or self.rows.get((hid,h)) != row:
                    raise ValueError('함께 제공한 합성 자료만 수신 가능')
                grouped.setdefault(h,[]).append(row)
            new_hours = sorted(h for h in grouped if h>cursor)
            if new_hours and new_hours != list(range(cursor+1,max(new_hours)+1)):
                raise ValueError('수신 시간 순서 확인 필요')
            if any(sorted(r['hid'] for r in items)!=list(self.hids) for items in grouped.values()):
                raise ValueError(f'시간마다 {len(self.hids)}가구가 한 번씩 필요')
            for h in new_hours:
                for row in grouped[h]:
                    hid = row['hid']
                    self.db.execute('INSERT INTO received VALUES(?,?,?)',(self.run_id,hid,h))
                    if h < 672: continue
                    day_start = h//24*24
                    # 앞 28일 기록은 그날 안에서 같으므로 가구마다 하루 한 번만 만든다
                    cached = self.histories.get(hid)
                    if not cached or cached[0] != day_start:
                        cached = self.histories[hid] = (day_start,[self.rows[(hid,i)] for i in range(max(0,day_start-28*24),day_start)])
                    history = cached[1]
                    recent = [self.rows[(hid,i)] for i in range(max(0,h-24),h)]
                    control = self.control_configs[hid]
                    rules = []
                    for finding in (configured_findings(row,history,recent,control['config']) if control['version']
                                    else evaluate(row,history,recent)):
                        if self.use_model and finding['kind'] == 'fall' and (note := predict.fall_note(row)):
                            # 생활 리듬 모델: 규칙 카드는 그대로 내고, 움직임이 없던 시간의 낙상 표시라는 메모만 붙인다
                            finding = {**finding, 'reason': f"{finding['reason']} {note}"}
                        rules.append(finding)
                    models = self._model_findings(hid,row,history,day_start,recent) if self.use_model else ()
                    # 카드로 낼 것 가르기는 설정 미리보기·기술 흐름과 같은 순수 함수 하나(감도 · 부재 보류 · 같은 시간 규칙과 같은 일)
                    for decided in hour_findings(control['config'],h,rules,models,control['version'] > 0):
                        if decided['card']: self.add_card(row,decided['finding'])
                self.db.execute('UPDATE runs SET cursor=? WHERE id=?',(h,self.run_id))
                # 시간 줄 h 를 받은 시각은 h+1 시(시연 시계). 그때 2차 재발송 기한이 지난 긴급 카드를 본다.
                self._escalate((h+1)*60)
                if h == self.settings['start_hour'] and self.baseline() is None and self._pristine():
                    self._capture_baseline()
            if new_hours: self.revision += 1
            return {'accepted':len(new_hours)*len(self.hids),'duplicates':len(rows)-len(new_hours)*len(self.hids),'cursor':self.cursor}

    def _model_findings(self, hid, row, history, day_start, recent):
        """생활 리듬 모델의 지금 이상 판단(분 단위 자료만). 시간 줄마다 모델 입력(_entry)과 그날 개인 기준은 가구마다 한 번만 만들어
        다시 쓴다(합성 자료는 처음에 모두 읽어 두고 바뀌지 않음). 수신과 기술 흐름이 같이 쓴다."""
        entries = self.entries.get(hid)
        if entries is None:
            entries = self.entries[hid] = [predict._entry(self.rows[(hid,i)]) for i in range(90*24)]
        profile = self.profiles.get(hid)
        if not profile or profile[0] != day_start:
            past = tuple(entries[max(0,day_start-28*24):day_start])
            profile = self.profiles[hid] = (day_start, predict.day_profile(history,day_start,entries=past))
        return predict.evaluate_now(row,history,recent,profile=profile[1],entries=entries)

    def control_state(self, hid):
        if hid not in self.hids:
            raise ValueError('가구 번호 확인 필요')
        with self.lock:
            return {**self.control.get(hid), 'history': self.control.history(hid),
                    'preview': self.control_preview(hid)}

    def control_preview(self, hid, config=None):
        """같은 수신 24시간을 실제 규칙으로 재판단(부재 기간 보류 포함). 기존 처리 기록은 보존."""
        config = config or self.control_configs[hid]['config']
        cards, last = [], {}
        cursor = self.cursor
        for h in range(max(672, cursor - 23), cursor + 1):
            day_start = h // 24 * 24
            history = [self.rows[hid,i] for i in range(max(0, day_start - 672), day_start)]
            recent = [self.rows[hid,i] for i in range(max(0,h-24),h)]
            for decided in hour_findings(config, h, configured_findings(self.rows[hid,h], history, recent, config)):
                if not decided['card']: continue
                finding = decided['finding']
                previous = last.get(finding['kind'])
                gap = 25 if finding['kind'] == 'drift' else 1
                if previous and h - previous['last_h'] <= gap:
                    previous['last_h'] = h
                else:
                    card = {**finding, 'hid': hid, 'first_h': h, 'last_h': h}
                    cards.append(card)
                    last[finding['kind']] = card
        digest = hashlib.sha256(encode([self.rows[hid,h] for h in range(max(0,cursor-23),cursor+1)]).encode()).hexdigest()
        return {'cards': cards, 'count': len(cards), 'by_color': dict(Counter(c['color'] for c in cards)),
                'start_h': max(672,cursor-23), 'end_h': cursor, 'input_sha256': digest,
                'scope': '같은 수신 24시간 · 규칙 카드 재판단 · 기존 긴급 기록 보존'}

    def set_control(self, hid, payload):
        if hid not in self.hids:
            raise ValueError('가구 번호 확인 필요')
        with self.lock:
            before = self.control_preview(hid)
            state = self.control.apply(hid, payload)
            self.control_configs[hid] = state
            self.revision += 1
            return {**self.control_state(hid), 'before_preview': before}

    # ── 부재 기간(가구 설정의 한 칸) ─────────────────────────────────────
    # 지금 = 받은 마지막 시간 줄 다음 시각(화면 시계 · 담당자 원장 시각과 같음). 바꾸는 쪽(서버)이 replay.control 잠금을 먼저 잡는다.

    def absences(self, hid, cursor=None):
        """가구 하나의 화면용 부재 기간(끝나지 않은 것만). cursor 를 주면 그 시각 기준(여러 가구를 한 번에 볼 때). 부르는 쪽이 저장소 잠금을 잡는다."""
        return absence_view(self.control_configs[hid]['config']['absences'], (self.cursor if cursor is None else cursor) + 1)

    def set_absence(self, hid, run, value):
        """부재 기간 등록·일찍 끝냄·지움(value 는 동작과 그 칸). 화면이 본 회차(run)와 지금 회차가 다르면 StaleRun.
        바꾼 것은 설정 변경 장부(해시 사슬)에 담당자로 남는다. 이미 만든 카드는 건드리지 않는다."""
        if hid not in self.hids:
            raise ValueError('가구 번호 확인 필요')
        with self.lock:
            if run != self.run_id: raise StaleRun('회차 바뀜 · 다른 사람의 시각 이동 · 부재 기간 다시 확인 필요')
            self.control_configs[hid] = self.control.absence(hid, value, self.cursor + 1)
            self.revision += 1
            return {'hid': hid, 'run': self.run_id, 'absences': self.absences(hid)}

    def clear_absences(self, hid, actor, note):
        """공용 시연 초기화: 가구 하나의 부재 기간을 모두 지운다(지울 것이 있을 때만 장부에 한 줄). 지웠으면 True."""
        with self.lock:
            state = self.control.clear_absences(hid, actor, note)
            if state is None: return False
            self.control_configs[hid] = state
            self.revision += 1
            return True

    def technical(self, hid, h=None):
        if hid not in self.hids:
            raise ValueError('가구 번호 확인 필요')
        with self.lock:
            cards = [c for c in self.cards() if c['hid'] == hid]
            hours = sorted({c['first_h'] for c in cards}, reverse=True)
            config = self.control_configs[hid]['config']
            def inputs(h):
                day_start = h // 24 * 24
                return ([self.rows[hid,i] for i in range(max(0,day_start-672),day_start)],
                        [self.rows[hid,i] for i in range(max(0,h-24),h)])
            if h is not None:
                reason = '선택 시각'
            elif not hours:
                h, reason = self.cursor, '카드 없음 · 마지막 수신 시각'
            else:
                # 기본 시각: 이 가구에 카드가 생긴 가장 최근 시각. 그 시각 모델 판단(규칙 판정)에 같은 종류가 보이는 카드를 먼저 고른다.
                h, reason = hours[0], '최근 카드 시각'
                for first in hours[:6]:
                    kinds = {c['kind'] for c in cards if c['first_h'] == first}
                    if kinds & {f['kind'] for f in configured_findings(self.rows[hid,first], *inputs(first), config)}:
                        h = first
                        break
            if type(h) is not int or not 0 <= h <= self.cursor:
                raise ValueError('수신된 합성 시각만 선택 가능')
            history, recent = inputs(h)
            # 리듬 모델 판단도 수신과 같은 길(_model_findings → hour_findings)로 보여 준다: 카드 여부와 보류·같은 일·감도 까닭
            models = self._model_findings(hid, self.rows[hid,h], history, h // 24 * 24, recent) if self.use_model and h >= 672 else ()
            trace = technical_trace(raw_sample(hid,h,self.seed), config, history, recent, models, self.control_configs[hid]['version'] > 0)
            return {**trace, 'hid': hid, 'config_version': self.control_configs[hid]['version'],
                    'cards': [c for c in cards if c['first_h'] <= h <= c['last_h']],
                    'focus': {'h': h, 'reason': reason, 'card_hours': hours[:6]},
                    'preview': self.control_preview(hid), 'risk': self.risk(hid,h)}

    def add_card(self,row,finding):
        """새 판단 하나를 같은 가구·같은 종류의 가장 최근 카드와 견주어(workflow.episode) 이어 붙이거나, 긴급도를 올리거나,
        새 카드로 넣는다. 긴급도 상승은 원장에 남기고 빨강이 되면 새 빨강 카드처럼 1차 문자 모의와 2차 대기를 둔다. 부르는 쪽이 거래를 연다."""
        hid,h = row['hid'],row['h']
        last = self.db.execute('SELECT id,payload FROM cards WHERE run=? AND hid=? AND kind=? ORDER BY id DESC LIMIT 1',
                               (self.run_id,hid,finding['kind'])).fetchone()
        old = json.loads(last['payload']) if last else None
        relation = episode(old,finding,h)
        if relation is Episode.NEW:
            return self._insert_card(hid,h,finding,row['raw_count'])
        card = escalate(old,finding,h) if relation is Episode.ESCALATE else extend(old,finding,h)
        card['raw_count']+=row['raw_count']
        card['signals']+=1
        if relation is Episode.ESCALATE:
            reason=f"{COLOR_NAMES[old['color']]} → {COLOR_NAMES[card['color']]} · {finding['reason']}"
            self.append(hid,relation.value,reason+(' · 다시 확인 필요' if card.get('reconfirm') else ''),h=h)
            if card['color']=='red': self._alert(card,h)
        self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(card),last['id']))
        return card

    def _insert_card(self,hid,h,finding,raw_count):
        """새 카드 한 장을 넣고 원장에 남긴다. 빨강이면 1차 담당자 문자 알림 모의를 함께 기록한다(실제 발송 없음)."""
        card = {**finding,'hid':hid,'state':'new','human_confirmed':False,'first_h':h,'last_h':h,
                'raw_count':raw_count,'signals':1}
        cur = self.db.execute('INSERT INTO cards(run,hid,kind,payload) VALUES(?,?,?,?)',(self.run_id,hid,finding['kind'],encode(card)))
        card['id']=cur.lastrowid
        self.append(hid,'카드 생성',finding['reason'],h=h)
        if card['color']=='red': self._alert(card,h)
        self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(card),card['id']))
        return card

    def _alert(self,card,h):
        """빨강 카드의 1차 담당자 문자 알림 모의를 카드·2차 대기 목록·원장에 함께 남긴다(실제 발송 없음). 부르는 쪽이 거래를 연다."""
        # 시간 줄 h 는 h+1 시에 도착하므로 그 시각에 1차 문자를 보낸 것으로 남긴다.
        first = notify.message(f"가구 {card['hid']:02d}",card['title'],h,(h+1)*60,'first',self.escalate_minutes)
        card['sms'] = [first]
        card['alert_h'] = h   # 2차 문자도 1차와 같은 시각을 적는다(긴급도 상승 카드는 first_h 가 노랑 시작 시각)
        self.pending[card['id']] = first['at']
        self.append(card['hid'],f"문자 알림 모의 · {first['to']}",f"{first['text']} · {first['number']} · 실제 발송 없음",'알림 모의',at=notify.stamp(first['at']))

    def _escalate(self,now):
        """시연 시계 now 분에 2차 재발송 기한이 지난 미확인 긴급 카드마다 2차 담당자 문자 모의를 한 번 남긴다. 부르는 쪽이 잠금과 거래를 연다."""
        sent = []
        for cid in sorted(self.pending):
            if not notify.due(self.pending[cid],now,self.escalate_minutes): continue
            del self.pending[cid]
            row = self.db.execute('SELECT payload FROM cards WHERE id=? AND run=?',(cid,self.run_id)).fetchone()
            card = json.loads(row[0]) if row else None
            record = notify.escalation(card,now,self.escalate_minutes) if card and not card.get('archived') else None
            if record is None: continue
            card['sms'] = [*card['sms'],record]
            self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(card),cid))
            self.append(card['hid'],f"문자 재발송 모의 · {record['to']}",f"{record['text']} · {record['number']} · 실제 발송 없음",'알림 모의',at=notify.stamp(record['at']))
            sent.append(record)
        return sent

    def escalate(self,now):
        """시연 시계 값을 직접 넣어 2차 재발송을 판정한다(시험·수동 확인용). 수신 경로는 시간 줄마다 같은 판정을 한다."""
        with self.transaction():
            sent = self._escalate(now)
            if sent: self.revision += 1
            return sent

    def cards(self):
        with self.lock:
            cards = [json.loads(r[0]) for r in self.db.execute('SELECT payload FROM cards WHERE run=?',(self.run_id,))]
            # 되돌린 시연 샘플은 화면에서 빼고 원장과 카드 기록은 그대로 둔다.
            cards = [c for c in cards if not c.get('archived')]
            for c in cards:
                c['state_label']=state_label(c)
                c['name']=f"가구 {c['hid']:02d}"
            return sorted(cards,key=lambda c:({'red':0,'yellow':1,'gray':2}[c['color']],-c['risk'],-int(self.households[c['hid']-1]['age_band'][:2]),c['first_h']))

    def band(self,hid,day):
        """그날 앞 28일의 같은 시간대 범위. 엔진 기준선과 같은 계산이며 원본 합성 자료가 고정이라 보관해 둔다(상한 안에서)."""
        days=range(max(0,day-28),day)
        return self.bands.get((hid,day),lambda:[baseline([self.rows[(hid,d*24+hour)] for d in days],hour) for hour in range(24)])

    def day_values(self,hid,day,cursor):
        """받은 시각까지만 그날의 시간별 활동을 돌려준다. 관측 불명은 None."""
        values=[]
        for h in range(day*24,min(cursor,day*24+23)+1):
            row=self.rows[(hid,h)]
            values.append(row['activity'] if row['comm_ok'] and row['activity'] is not None else None)
        return values

    # ── 분 단위 화면 자료 ─────────────────────────────────────────────
    # 원본 합성 자료는 90일 전체가 미리 만들어져 있으므로, 받은 시각(cursor) 뒤의 값은 잘라서만 내보낸다.

    def day_text(self,hid,day,upto=None):
        """그날 0시부터 upto 시(포함)까지의 분 활동·구역 글자열."""
        last = day*24+23 if upto is None else min(upto,day*24+23)
        rows = [self.rows[(hid,h)] for h in range(day*24,last+1)]
        return ''.join(minute_text(r) for r in rows),''.join(zone_text(r) for r in rows)

    def day_channels(self,hid,day,upto):
        """그날 분 단위 현관 문·욕실 문·레이더 낙상 표시·전력 글자열(1 켜짐 · 0 꺼짐 · . 관측 불명). 받은 시각까지만."""
        if DATASET!='rich': return None
        n=(min(upto,day*24+23)-day*24+1)*60
        obs=_DATA.minute_observations(hid,day,self.seed)[:n]
        text=lambda key:''.join('.' if r[key] is None else '1' if r[key] else '0' for r in obs)
        return {'door':text('door'),'bath_door':text('bath_door'),'fall':text('fall'),'plug':text('plug')}

    def day_bins(self,hid,day,upto=None):
        """그날 15분 칸 96개의 평균 활동(0~9). upto 시각까지만 돌려준다."""
        full=self.daybins.get((hid,day),lambda:bins15(self.day_text(hid,day)[0]))
        if upto is None or upto>=day*24+23: return full
        return full[:max(0,(upto-day*24+1)*4)]

    def band15(self,hid,day):
        """그날 앞 28일 같은 15분 칸의 10·50·90 백분위. 7일보다 적게 관측된 칸은 비운다."""
        def make():
            days=range(max(0,day-28),day)
            cols=[[] for _ in range(96)]
            for d in days:
                for i,v in enumerate(self.day_bins(hid,d)):
                    if v is not None: cols[i].append(v)
            band={'days':len(days),'p10':[],'p50':[],'p90':[]}
            for col in cols:
                ok=len(col)>=7
                for name,q in (('p10',.1),('p50',.5),('p90',.9)): band[name].append(quantile(col,q) if ok else None)
            return band
        return self.bands15.get((hid,day),make)

    def day_summary(self,hid,day,upto=None):
        if upto is not None and upto<day*24+23: return summarize(*self.day_text(hid,day,upto))
        return self.summaries.get((hid,day),lambda:summarize(*self.day_text(hid,day)))

    def usual(self,hid,day,length=1440):
        """그날 앞 28일을 같은 시각까지만 잘라 낸 하루 요약의 가운데 값(평소)."""
        sums=[]
        for d in range(max(0,day-28),day):
            m,z=self.day_text(hid,d)
            sums.append(summarize(m[:length],z[:length]))
        out={'days':len(sums)}
        for k in ('mean','first_active','out_minutes','kitchen_minutes','bath_visits','night_activity','unknown_minutes'):
            vals=[s[k] for s in sums if s[k] is not None]
            out[k]=quantile(vals,.5) if vals else None
        return out

    # ── 시연 샘플을 화면에만 덧그리기 ──────────────────────────────────
    # 샘플 카드가 있는 시간 줄은 샘플 신호(낙상 표시 뒤 움직임 없음)로 바꿔 보여 준다. 원본 합성 자료와 계산 캐시는 바꾸지 않고,
    # 되돌리기(archived) 하면 덧그림도 사라진다.

    def _samples(self,hid,day):
        rows=self.db.execute('SELECT payload FROM cards WHERE run=? AND hid=? AND kind=?',(self.run_id,hid,demo.KIND)).fetchall()
        cards=[json.loads(r[0]) for r in rows]
        return [c for c in cards if c.get('sample') and not c.get('archived') and c['first_h']//24==day]

    def sample_text(self,hid,day,minutes,zones,channels=None):
        """받은 시각까지의 그날 분 글자열에 샘플 시간 줄을 덧씌운 (활동, 구역, 채널)."""
        for c in self._samples(hid,day):
            lo=c['first_h']%24*60
            if lo+60>len(minutes): continue
            s=c['sample']
            minutes=minutes[:lo]+s['minutes']+minutes[lo+60:]
            zones=zones[:lo]+s['zones']+zones[lo+60:]
            if channels: channels={**channels,'fall':channels['fall'][:lo]+s['falls']+channels['fall'][lo+60:]}
        return minutes,zones,channels

    def view_bins(self,hid,day,cursor):
        """화면용 그날 15분 칸: 샘플이 없으면 캐시 값 그대로, 있으면 덧씌운 글자열로 다시 센 새 목록."""
        if not self._samples(hid,day): return self.day_bins(hid,day,cursor)
        return bins15(self.sample_text(hid,day,*self.day_text(hid,day,cursor))[0])

    def day(self,hid,day):
        """가구 하루의 분 단위 자료: 활동·구역 글자열, 15분 칸, 평소 범위, 요약과 평소 요약, 구역 구간, 그날 카드."""
        if hid not in self.hids: raise ValueError('가구 번호 확인 필요')
        with self.lock:
            cursor=self.cursor
            if cursor<0 or not 0<=day<=cursor//24: raise ValueError('아직 재생하지 않은 날')
            minutes,zones,channels=self.sample_text(hid,day,*self.day_text(hid,day,cursor),self.day_channels(hid,day,cursor))
            return {'hid':hid,'household':self.households[hid-1],'day':day,'cursor':cursor,'today':cursor//24,
                    'minutes':minutes,'zones':zones,'channels':channels,
                    'bins':bins15(minutes),'band':self.band15(hid,day),
                    'summary':summarize(minutes,zones),'usual':self.usual(hid,day,len(minutes)),
                    'runs':{'out':runs(zones,'-',3),'bath':runs(zones,'T',2),'kitchen':runs(zones,'K',3)},
                    'cards':[c for c in self.cards() if c['hid']==hid and c['first_h']//24<=day<=c['last_h']//24]}

    def daily(self,hid,day):
        """생활 지표 하루치(다음 날 14시까지 도착한 자료 기준). 원본 합성 자료가 고정이라 보관해 둔다(상한 안에서)."""
        return self.dailies.get((hid,day),lambda:predict.daily_metrics({h:self.rows[(hid,h)] for h in range(day*24,day*24+24)},day))

    def risk(self,hid,cursor,history=True):
        """받은 시각까지의 가장 최근 14시 기준 앞으로 7일 위험도. 분 단위 자료가 아니거나 매개변수가 없으면 None."""
        f=predict.PARAMS.get('forecast')
        if DATASET!='rich' or not f or cursor<0: return None
        last=cursor//24 if cursor%24>=14 else cursor//24-1
        first=max(28,last-27) if history else last
        house=self.households[hid-1]
        daily={d:self.daily(hid,d) for d in range(0,max(0,last))}   # rhythm-2 는 0일부터 전체 이력을 쓴다
        now=predict.forecast(last,daily,house) if last>=28 else None
        out={'day':last,'status':f.get('status','시험 중'),'base_rate':f['base_rate'],'now':now}
        if history:
            out['history']=[{'day':d,'p':(lambda r:round(r['p'],4) if r else None)(predict.forecast(d,daily,house))}
                            for d in range(first,last+1)]
        return out

    def overview(self):
        """전체 가구의 오늘 15분 칸과 평소 가운데 값, 평소 범위 대비 차이."""
        with self.lock:
            cursor=self.cursor
            if cursor<0: return {'cursor':cursor,'day':0,'households':[]}
            day=cursor//24; out=[]
            for hid in self.hids:
                bins=self.view_bins(hid,day,cursor); band=self.band15(hid,day); dev=[]
                for i,v in enumerate(bins):
                    lo,mid,hi=band['p10'][i],band['p50'][i],band['p90'][i]
                    dev.append(None if v is None or mid is None else round(max(-3,min(3,(v-mid)/max(.6,hi-lo))),2))
                known=[abs(x) for x in dev if x is not None]
                minutes,zones,_=self.sample_text(hid,day,*self.day_text(hid,day,cursor))
                out.append({'hid':hid,'bins':bins,'p50':band['p50'],'dev':dev,
                            'score':round(sum(known)/len(known),2) if known else None,
                            'unknown_bins':sum(v is None for v in bins),
                            'zone_now':next((z for z in reversed(zones) if z!='.'),None),
                            'summary':summarize(minutes,zones)})
            return {'cursor':cursor,'day':day,'households':out}

    def trend(self,hid,cursor):
        """첫날부터 오늘까지 날마다의 요약(오늘은 받은 시각까지)."""
        if cursor<0: return []
        today=cursor//24; out=[]
        for d in range(today+1):
            s=self.day_summary(hid,d,cursor if d==today else None)
            out.append({'day':d,'mean':s['mean'],'first_active':s['first_active'],'night':s['night_activity'],
                        'out':s['out_minutes'],'kitchen':s['kitchen_minutes'],'unknown':s['unknown_minutes'],
                        'partial':d==today and cursor%24!=23})
        return out

    def action(self,card_id,action,value=None):
        with self.transaction():
            row=self.db.execute('SELECT payload FROM cards WHERE id=? AND run=?',(card_id,self.run_id)).fetchone()
            if not row: raise ValueError('현재 회차의 카드 아님')
            old=json.loads(row[0])
            if old.get('archived'): raise ValueError('되돌린 시연 샘플 · 처리 불가')
            card=transition(old,action,value)
            if action=='claim': card['review_h']=self.cursor
            if old['state']=='new': self.pending.pop(card_id,None)   # 담당자가 확인하면 2차 재발송을 멈춘다
            card['human_minutes']=old.get('human_minutes',0)+{'claim':1,'call':1,'call_result':1,'judge':3,'act':3,'record':2,'close':1,'equipment_check':3,
                                                               'contact':1,'note':2,'resolve':1}.get(action,1)
            self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(card),card_id))
            self.append(card['hid'],f"{state_label(old)} → {STATES[card['state']]}",ledger_reason(card,action,value),'담당자')
            self.revision+=1
            return card

    # ── 발표용 긴급 샘플 ─────────────────────────────────────────────

    def demo_emergency(self):
        """지금 시간 줄에 '레이더 낙상 감지 뒤 움직임 없음' 시연 샘플 카드를 하나 만든다(합성 신호 · 1차 문자 알림 모의 포함)."""
        with self.transaction():
            cursor=self.cursor
            if cursor<672: raise ValueError('긴급 샘플은 운영 28일째부터 가능')
            cards=self.cards()
            if any(c.get('demo') and c['state']!='closed' for c in cards): raise ValueError('진행 중 긴급 샘플 있음 · 처리나 되돌리기 뒤 다시 시작')
            hid=demo.pick_household(self.households,cards)
            finding=demo.finding(demo.sample_signal(),cursor,self.band(hid,cursor//24)[cursor%24])
            card=self._insert_card(hid,cursor,finding,3600)
            self.revision+=1
            return card

    def demo_reset(self):
        """이 회차의 시연 샘플만 처음 상태로 되돌린다. 카드는 화면에서 빼고(archived) 원장은 지우지 않고 되돌린 기록을 더한다."""
        with self.transaction():
            rows=self.db.execute('SELECT id,payload FROM cards WHERE run=? AND kind=?',(self.run_id,demo.KIND)).fetchall()
            samples=[(r['id'],json.loads(r['payload'])) for r in rows]
            samples=[(i,c) for i,c in samples if c.get('demo') and not c.get('archived')]
            if not samples: raise ValueError('되돌릴 시연 샘플 없음')
            for i,c in samples:
                c['archived']=True
                self.db.execute('UPDATE cards SET payload=? WHERE id=?',(encode(c),i))
                self.pending.pop(i,None)
                self.append(c['hid'],'시연 샘플 되돌리기',f"{c['title']} · {STATES[c['state']]}에서 되돌림 · 시연 상태만 처음으로 · 원장 보존",'담당자')
            self.revision+=1
            return {'reset':len(samples)}

    # ── 공용 시연 마지막 초기화 ─────────────────────────────────────

    def mark_reset(self,record,note=None):
        """마지막 초기화(record: 시각·이유·명령)를 남겨 재시작 뒤에도 보인다. note 가 있으면(자동 초기화) 같은 거래로 원장에 한 줄 더한다."""
        with self.transaction():
            self.db.execute('INSERT OR REPLACE INTO meta VALUES(?,?)',('last_reset',encode(record)))
            if note: self.append(None,record['reason'],note,'공용 시연')
            self.revision+=1

    def last_reset(self):
        with self.lock:
            row=self.db.execute("SELECT value FROM meta WHERE key='last_reset'").fetchone()
            return json.loads(row[0]) if row else None

    def bulk(self,ids):
        if not isinstance(ids,list) or not ids or len(set(ids))!=len(ids): raise ValueError('카드 선택 확인 필요')
        with self.lock:
            cards={c['id']:c for c in self.cards()}
            if len(ids)>len(cards) or any(i not in cards or cards[i]['color']!='yellow' or cards[i]['state']!='new' for i in ids):
                raise ValueError('새 노랑 카드만 일괄 허가 가능')
            for i in ids: self.action(i,'claim'); self.action(i,'call')
            return {'approved':len(ids)}

    def metrics(self):
        cards=self.cards(); completed=sum(c['state']=='closed' for c in cards)
        reviewed=[c for c in cards if 'review_h' in c]
        failure=self.db.execute("SELECT value FROM meta WHERE key='input_failures'").fetchone()
        return {'total':len(cards),'completed':completed,'completion_rate':round(completed/len(cards)*100,1) if cards else 0,
                'review_rate':round(len(reviewed)/len(cards)*100,1) if cards else 0,
                'average_wait_minutes':round(sum((c['review_h']-c['first_h'])*60 for c in reviewed)/len(reviewed),1) if reviewed else 0,
                'pending_wait_minutes':round(sum(max(0,self.cursor-c['first_h'])*60 for c in cards if 'review_h' not in c)/max(1,len(cards)-len(reviewed)),1),
                'input_failures':int(failure[0]) if failure else 0,'human_minutes':sum(c.get('human_minutes',0) for c in cards),
                'by_color':dict(Counter(c['color'] for c in cards)), 'by_kind':dict(Counter(c['title'] for c in cards)),
                'call_success':sum(c.get('call_result')=='응답' for c in cards)}

    def snapshot(self):
        with self.lock:
            cursor=self.cursor
            cards=self.cards()
            # 카드마다 작은 그림 자료: 그날 앞 28일 같은 시간대 범위 띠와 받은 시각까지의 그날 곡선.
            for c in cards:
                day=c['last_h']//24
                band=self.band(c['hid'],day)
                c['spark']={'day':day,'low':[b['low'] for b in band],'high':[b['high'] for b in band],
                            'mean':[b['mean'] for b in band],'values':self.day_values(c['hid'],day,cursor)}
            # 열린 카드 앞쪽 80장에는 15분 칸 그림 자료(그날 곡선과 앞 28일 범위)를 더한다.
            for c in [c for c in cards if c['state']!='closed'][:80]:
                day=c['last_h']//24; band15=self.band15(c['hid'],day)
                c['mini']={'day':day,'bins':self.view_bins(c['hid'],day,cursor),
                           'p10':band15['p10'],'p50':band15['p50'],'p90':band15['p90']}
            # 시연 샘플 카드의 시간별 곡선은 그 시간 줄을 샘플 신호 값으로 바꿔 그린다.
            for c in cards:
                if c.get('sample') and c['spark']['day']==c['first_h']//24 and c['first_h']%24<len(c['spark']['values']):
                    c['spark']['values'][c['first_h']%24]=demo.activity(c['sample'])
            staff={level:{'to':to,'number':number} for level,(to,number) in notify.STAFF.items()}
            # 부재 기간이 있는 가구만(끝나지 않은 것): 카드·가구 줄·휴대폰 목록의 「부재 · 입원 · 2/20까지」 표시
            absences={hid:view for hid in self.hids if (view:=self.absences(hid,cursor))}
            return {'cursor':cursor,'time':stamp(max(0,cursor)),'run':self.run_id,'revision':self.revision,
                    'households':self.households,'cards':cards,'metrics':self.metrics(),'absences':absences,
                    'alerting':{'escalate_minutes':self.escalate_minutes,'staff':staff},
                    'received':self.db.execute('SELECT COUNT(*) FROM received WHERE run=?',(self.run_id,)).fetchone()[0]}

    def detail(self,hid):
        if hid not in self.hids: raise ValueError('가구 번호 확인 필요')
        with self.lock:
            cursor=self.cursor; day=cursor//24; start=max(0,(day-6)*24)
            # 시나리오 정답(truth 등)과 분 글자열은 화면에 보내지 않는다. 분 자료는 /api/day 로 따로 받는다.
            rows=[{k:v for k,v in self.rows[(hid,h)].items() if k not in HIDDEN} for h in range(start,cursor+1)]
            history=[self.rows[(hid,h)] for h in range(max(0,(day-28)*24),max(0,day*24))]
            ledger=[dict(r) for r in self.db.execute('SELECT id,run,at,actor,action,reason,digest FROM ledger WHERE hid=? ORDER BY id DESC LIMIT 150',(hid,))]
            # 리듬 지도: 최근 28일(오늘 포함) × 24시간. 오늘은 받은 시각까지만 담는다.
            grid=[{'day':d,'values':self.day_values(hid,d,cursor),'mean':[b['mean'] for b in self.band(hid,d)]}
                  for d in range(max(0,day-27),day+1)] if cursor>=0 else []
            # 리듬 지도(15분 칸): 최근 28일(오늘 포함) × 96칸과 날짜별 평소 가운데 값
            acto=[{'day':d,'bins':self.view_bins(hid,d,cursor)} for d in range(max(0,day-27),day+1)] if cursor>=0 else []
            return {'household':self.households[hid-1],'neighbors':neighbors(hid,self.hids),'rows':rows,'baseline':[baseline(history,h) for h in range(24)],
                    'cards':[c for c in self.cards() if c['hid']==hid],'ledger':ledger,'cursor':cursor,'absences':self.absences(hid,cursor),
                    'latest':rows[-1] if rows else None,'grid':grid,'acto':acto,'trend':self.trend(hid,cursor),
                    'usual':self.usual(hid,day) if cursor>=0 else None,'risk':self.risk(hid,cursor)}

    def report(self,hid,month):
        if hid not in self.hids or month not in ('2026-01','2026-02','2026-03'): raise ValueError('리포트 범위 확인 필요')
        with self.lock:
            rows=[self.rows[(hid,h)] for h in range(self.cursor+1) if stamp(h).startswith(month)]
            cards=[c for c in self.cards() if c['hid']==hid and stamp(c['first_h']).startswith(month)]
            unknown=sum(not r['comm_ok'] for r in rows)
            kinds={c['kind'] for c in cards}
            plan={'visits':2 if kinds else 1,'meal':'식사 준비 시간대 확인' if 'inactive' in kinds else '정기 안부 시 식사 계획 확인',
                  'accompany':'희망 여부 확인 후 동행 제안','night':'야간 생활 일정 확인' if 'night_out' in kinds else '필요 시 야간 확인 계획 협의',
                  'reason':'생활 신호 기반 제안 · 건강·식사 섭취 여부 확정 불가'}
            last=self.db.execute('SELECT payload FROM plans WHERE run=? AND hid=? AND month=? ORDER BY id DESC LIMIT 1',(self.run_id,hid,month)).fetchone()
            daily=[]
            for day in sorted({r['h']//24 for r in rows}):
                items=[r for r in rows if r['h']//24==day]
                known=[r['activity'] for r in items if r['activity'] is not None]
                daily.append({'day':int(stamp(day*24)[8:10]),'hours':len(items),
                              'unknown':len(items)-len(known),
                              'activity':round(sum(known)/len(known),1) if known else None})
            return {'hid':hid,'name':f'가구 {hid:02d}','month':month,'run':self.run_id,'hours':len(rows),'unknown_hours':unknown,
                    'activity_mean':round(sum(r['activity'] for r in rows if r['activity'] is not None)/max(1,sum(r['activity'] is not None for r in rows)),1),
                    'cards':len(cards),'plan':json.loads(last[0]) if last else {**plan,'approved':False},
                    'days':daily,
                    'card_marks':[{'day':int(stamp(c['first_h'])[8:10]),'color':c['color']} for c in cards]}

    def save_plan(self,hid,month,plan,run=None):
        # 승인 가능 여부(그달 수신 시간 수)를 본 회차와 저장하는 회차가 같도록 검증부터 저장까지 저장소 잠금 하나 안에서(RLock).
        # 사이에 다른 방문자가 처음으로 돌리면 새 회차에 옛 회차 기준 승인이 남던 틈을 막는다.
        # run 을 주면(화면이 본 회차) 지금 회차와 다를 때 저장하지 않는다(늦게 도착한 옛 회차 요청).
        with self.lock:
            if run is not None and run!=self.run_id: raise StaleRun('회차 바뀜 · 다른 사람의 시각 이동 · 새 회차 계획 다시 확인 필요')
            return self._save_plan(hid,month,plan)

    def _save_plan(self,hid,month,plan):
        report=self.report(hid,month)
        allowed={'visits','meal','accompany','night','approved'}
        if set(plan)!=allowed or type(plan['visits']) is not int or not 0<=plan['visits']<=12 or type(plan['approved']) is not bool:
            raise ValueError('돌봄 계획 항목 확인 필요')
        if plan['approved'] and not report['hours']:
            raise ValueError('수신 자료 없는 달의 계획 승인 불가')
        # 개인정보 자유 입력을 받지 않고 담당자가 제안 항목을 선택해 수정한다.
        choices={'meal':('식사 준비 시간대 확인','정기 안부 시 식사 계획 확인','방문 때 식사 지원 희망 확인'),
                 'accompany':('희망 여부 확인 후 동행 제안','동행 일정 협의 제안','현재 동행 제안 없음'),
                 'night':('야간 생활 일정 확인','필요 시 야간 확인 계획 협의','방문 때 야간 생활 확인')}
        if any(plan[k] not in opts for k,opts in choices.items()): raise ValueError('허용된 제안 항목 선택 필요')
        with self.lock,self.db:
            self.db.execute('INSERT INTO plans(run,hid,month,payload) VALUES(?,?,?,?)',(self.run_id,hid,month,encode(plan)))
            self.append(hid,'돌봄 계획 승인' if plan['approved'] else '돌봄 계획 수정',f"{month} · 방문 {plan['visits']}회 제안 · {plan['meal']}",'담당자')
            self.revision+=1
        return plan

    def close(self):
        self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        self.db.close()
