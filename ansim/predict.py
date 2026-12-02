"""생활 리듬 모델(시연 전용). 관측(분 활동·구역·연결·도착 시각·현관 문)만 읽는다.

지금 이상
  사람마다 지난 28일 동안 날마다·시작 시각대마다 「가장 길게 이어진 구간」을 모은다.
    멈춤     같은 구역(침실·거실·부엌·현관)에서 몸 움직임이 거의 없이(활동값 0~1, 2~3은 2분까지 허용) 이어진 시간
    욕실     욕실 안에 이어서 머문 시간
    외출     현관 문이 열린 뒤 집 안에서 사람이 안 보인 시간(주중·주말 따로)
    안 보임  현관 문 열림 없이 레이더에 사람이 안 보인 시간(집 안 어딘가에 있을 수 있음)
    자료 빔  연결은 살아 있는데 센서 자료가 비어 있는 시간
    무동작   집 안 어느 구역에서든 가만히 있는 시간과 현관 문 열림 없이 안 보이는 시간을 한 구간으로 이은 것
  기준 길이(min_length)보다 짧은 구간은 지나가는 움직임으로 보고 세지 않는다.
  누워 지냄은 구간이 아니라 하루에 쌓이는 값으로 본다: 08시부터 지금까지 침실에서 가만히 있은 분을
  그 사람의 지난 28일 같은 시간대 값과 비교한다(13~21시에 판단).
  모델은 규칙 카드를 지우거나 늦추지 않는다. 낙상 표시가 켜진 시간에 움직임이 한 분도 없으면 카드는 그대로 내고
  「센서 헛표시일 수도, 쓰러진 뒤 움직이지 못하는 경우일 수도 있다」는 메모만 붙인다.
  하루에 이 길이 이상이 나올 확률 = (그 시각대에 구간이 생기는 비율) × (생긴 날 최장값이 이 길이 이상일 확률).
    생기는 비율   그 사람의 28일 기록을 모집단 비율 쪽으로 조금 당긴 값
    길이          그 사람의 하루 최장값(로그)에 맞춘 굼벨 분포(극값 분포)와 모집단 분포를 확률로 섞은 값
                  (자료가 적은 사람은 모집단 쪽 비중이 커진다)
  지금 이어지는 구간이 「평소라면 며칠에 한 번 나올 길이인가」를 계산해 기준보다 드물면 확인 카드를 낸다.
  지난 28일에 이 길이 이상인 날이 두 번 이상 있었으면 카드를 내지 않는다(한 번은 지난 사고일 수 있어 빼고 센다).

앞으로 7일 위험도(forecast)
  날마다 14시에 지난 날들의 생활 지표가 그 사람의 평소에서 얼마나 벗어났는지를 모아,
  다음 7일 안에 건강 관련 급성 사건이 시작될 확률을 계산한다. 매개변수가 없으면 내지 않는다.
  시연 웹은 rhythm-2(rhythm2.py, 그 사람의 전체 이력 기준 하루 지표를 더함)를 쓰고, 둘 다 「시험 중」이다.
매개변수는 같은 폴더의 model_params.json 에 있다(오프라인 학습 도구 tools/model_fit.py 가 만든다).
"""
from functools import lru_cache
import json
import math
from pathlib import Path
import re

from . import rhythm2

PARAMS_PATH = Path(__file__).with_name('model_params.json')

FAMILIES = ('still', 'bath', 'out', 'hidden', 'lost', 'quiet')
STILL_ZONES = 'BLKE'
MOVING = frozenset('23456789')
GAP = 2             # 이 길이 이하의 관측 빈칸은 같은 구간으로 잇는다
WINDOW_H = 36       # 지금 구간을 찾을 때 거슬러 보는 시간
HISTORY_DAYS = 28
EULER = 0.5772156649
ZONE_LABEL = {'B': '침실', 'L': '거실', 'K': '부엌', 'E': '현관', 'T': '욕실', '-': '집 밖', '.': '신호 없음'}

DEFAULTS = {
    'version': 'default-3',
    # 시작 시각대 하나에서 하루 최장 구간이 이 길이 이상일 확률이 alpha 이하이면 카드(rest 는 그날 누적값)
    'alpha': {'still': 0.002, 'bath': 0.002, 'out': 0.002, 'hidden': 0.002, 'lost': 0.002, 'quiet': 0.002,
              'rest': 0.002},
    'k_prior': 6.0, 'window_h': 1, 'min_person_days': 3,
    'min_length': {'still': 20, 'bath': 25, 'out': 90, 'hidden': 20, 'lost': 10, 'quiet': 30},
    'beta_floor': 0.25,
    # 모집단 값(갈래:구역 → 24시간 × [mu, beta, 표본 수, 생기는 비율]). 없으면 아래 약한 기본값.
    # rest:B 는 판단 시각(시) → [평균 분, 표준편차 분, 표본 수, 0].
    'priors': {},
    # 아무 자료가 없을 때의 보수적 기본값(로그 분 기준 mu, beta, 생기는 비율)
    'default_prior': {'still': [4.0, 0.6, 0.3], 'bath': [2.8, 0.4, 0.3], 'out': [5.0, 0.6, 0.3],
                      'hidden': [3.4, 0.6, 0.3], 'lost': [3.0, 0.5, 0.3], 'quiet': [4.2, 0.6, 0.5]},
    # 누워 지냄: 08시부터 판단 시각 끝까지 침실에서 가만히 있은 분. 평소보다 margin 분 넘게 길고 min_minutes 이상일 때만 본다.
    'rest': {'from_hour': 8, 'first': 12, 'last': 20, 'sd_floor': 30.0, 'margin': 120, 'min_minutes': 180,
             'default': [60.0, 60.0]},
    # 낙상 표시 메모: 관측된 분이 known_min 이상인데 움직인 분이 0 이면 카드에 메모를 붙인다(카드는 그대로)
    'fall_check': {'known_min': 50},
    'forecast': None,
}


def load_params(path=PARAMS_PATH):
    params = json.loads(json.dumps(DEFAULTS))
    if Path(path).exists():
        for key, value in json.loads(Path(path).read_text(encoding='utf-8')).items():
            # 예전 파일에 없는 갈래 값은 기본값을 남긴다
            if isinstance(value, dict) and isinstance(params.get(key), dict) and key != 'priors':
                params[key].update(value)
            else:
                params[key] = value
    if Path(path) == PARAMS_PATH:
        # 시연 웹의 7일 위험도는 rhythm-2(사용자 결정 10-23, 「시험 중」 그대로). 지금 이상은 위 파일의 rhythm-1 그대로.
        params['forecast'] = rhythm2.load() or params['forecast']
    return params


PARAMS = load_params()


def set_params(params):
    """시험·학습 도구가 매개변수를 바꿀 때 쓴다. 캐시도 비운다."""
    global PARAMS
    PARAMS = params
    _profile.cache_clear()


# ── 관측 문자열 ──────────────────────────────────────────────────────────

def _entry(r):
    return (r['h'], r.get('minutes') or '.' * 60, r.get('zones') or '.' * 60,
            bool(r.get('comm_ok')), bool(r.get('sensing_online')), r.get('arrived_h', r['h']), bool(r.get('door')))


_BLANK, _UNLINKED, _LINKED = '.' * 60, '0' * 60, '1' * 60


def assemble(rows, first, last, now):
    """시간 first~last 의 관측을 이어 붙인 (활동, 구역, 연결) 문자열과 시간별 현관 문 목록.
    연결은 시간 단위로만 안다. 그래서 앞뒤 시간의 연결이 확인되지 않은 쪽 끝 빈칸은 「연결 모름」으로 둔다
    (연결이 끊기기 직전·되살아난 직후의 빈칸을 「연결 중 자료 빔」으로 잘못 보지 않게)."""
    acts, zones, oks, doors = [], [], [], []
    for t in range(first, last + 1):
        # 판단 시각 now(시간 번호)에 알 수 있는 (활동, 구역, 연결 확인, 현관 문): 줄이 없거나 아직 도착하지 않았거나
        # 연결이 확인되지 않으면 빈칸·연결 없음, 센서가 꺼져 있으면 빈칸·연결 있음
        e = rows.get(t)
        if e is None or e[5] > now or not e[3]:
            a, z, ok, door = _BLANK, _BLANK, False, False
        elif not e[4]:
            a, z, ok, door = _BLANK, _BLANK, True, False
        else:
            a, z, ok, door = e[1], e[2], True, e[6]
        acts.append(a)
        zones.append(z)
        oks.append(ok)
        doors.append(door)
    conn = []
    last_i = len(oks) - 1
    for i, ok in enumerate(oks):
        if not ok:
            conn.append(_UNLINKED)
            continue
        z = zones[i]
        lead = 0 if i and oks[i - 1] else len(z) - len(z.lstrip('.'))
        trail = 0 if i < last_i and oks[i + 1] else len(z) - len(z.rstrip('.'))
        if not lead and not trail:
            conn.append(_LINKED)
        else:
            conn.append('0' * lead + '1' * (60 - lead - trail) + '0' * trail if lead + trail < 60 else _UNLINKED)
    return ''.join(acts), ''.join(zones), ''.join(conn), doors


_GAP2 = re.compile(r'\.\.(?<=([^.])\.\.)(?=\1)')   # 앞뒤가 같은 구역인 두 칸 빈칸
_GAP1 = re.compile(r'\.(?<=([^.])\.)(?=\1)')        # 앞뒤가 같은 구역인 한 칸 빈칸


def _fill_gaps(z):
    """양쪽이 같은 구역인 GAP 분 이하의 빈칸('.')을 그 구역으로 잇는다."""
    if '.' not in z:
        return z
    if GAP == 2:
        # 콜백 없이 두 번 바꾼다. 두 칸을 채워도 한 칸 빈칸과 그 앞뒤 글자는 그대로라 아래 일반식과 결과가 같다.
        return _GAP1.sub(r'\1', _GAP2.sub(r'\1\1', z))

    def fill(m):
        left = z[m.start() - 1] if m.start() else ''
        right = z[m.end()] if m.end() < len(z) else ''
        return left * (m.end() - m.start()) if left and left == right else m.group(0)
    return re.sub(r'\.{1,%d}' % GAP, fill, z)


_RUN = re.compile(r'(.)\1*')
_CLASS = str.maketrans('0123456789', 'qqssMMMMMM')
_SMALL2 = re.compile(r'(?<!s)ss(?!s)')
_SMALL1 = re.compile(r'(?<!s)s(?!s)')
_QUIET = re.compile(r'[q.]+')
_QUIET_RUN = re.compile(r'q+')


def _flags(*chars):
    """바이트 → 1(chars 가운데 하나)·0 표. bytes.translate 와 int.from_bytes 로 글자마다 한 바이트짜리 표시를 만든다."""
    return bytes(1 if chr(i) in chars else 0 for i in range(256))


_S_FLAG = _flags('s')
_S_TO_Q = bytes.maketrans(b's', b'q')


def quiet_mask(a):
    """활동 문자열 → 멈춤 판정 문자열. 0~1 은 q, 2~3 이 3분 이상 이어지거나 4 이상이면 M."""
    c = a.translate(_CLASS)
    if 's' not in c:
        return c
    if c.isascii():
        # 글자마다 한 바이트인 큰 정수로 셈한다. s 가 세 분 이상 이어진 자리만 M 이고 나머지 s 는 q 다.
        raw = c.encode('ascii')
        s = int.from_bytes(raw.translate(_S_FLAG), 'big')
        after, before = s << 8, s >> 8   # 한 칸 뒤·한 칸 앞 글자가 s 인지
        long_run = s & ((after & (s << 16)) | (after & before) | (before & (s >> 16)))
        base = int.from_bytes(raw.translate(_S_TO_Q), 'big')
        return (base - long_run * (ord('q') - ord('M'))).to_bytes(len(raw), 'big').decode('ascii')
    # 2~3 이 한두 분만 이어지면 q, 세 분 이상이면 M (콜백 없이 정확히 길이 1·2 인 묶음만 먼저 바꾼다)
    return _SMALL1.sub('q', _SMALL2.sub('qq', c)).replace('s', 'M')


def segments(a, z, conn, base, doors, min_end=None):
    """문자열(같은 길이)에서 구간 목록: (갈래, 구역, 시작 분(절대), 길이, 끝이 열림).
    doors 는 문자열 첫 시간부터의 시간별 현관 문 신호다. 사람이 안 보이기 시작한 시간과 그 앞뒤 한 시간에
    문 신호가 있으면 외출, 없으면 「안 보임」으로 나눈다(문자열 맨 앞에서 시작한 구간은 시작을 몰라 외출로 둔다).
    min_end(절대 분)를 주면 그 시각 이전에 끝난 구간은 건너뛴다."""
    return _segments(_fill_gaps(z), quiet_mask(a), conn, base, doors, min_end)


def _segments(z2, quiet, conn, base, doors, min_end=None):
    """segments 의 본체. 빈칸을 이은 구역 문자열 z2 와 멈춤 판정 문자열 quiet 를 미리 만들어 받는다."""
    out = []
    n = len(z2)
    skip = -1 if min_end is None else min_end - base
    # 무동작 표시: 멈춤 구역의 가만히 있음·문 열림 없이 안 보임·짧은 빈칸은 'q', 나머지는 'x'(구간마다 조각을 이어 붙임)
    marks = []
    for m in _RUN.finditer(z2):
        c, s, e = m.group(1), m.start(), m.end()
        door = None
        if c == '-':
            hour = s // 60
            door = s == 0 or any(doors[max(0, hour - 1):hour + 2])
            marks.append(('x' if door else 'q') * (e - s))
        elif c in STILL_ZONES:
            marks.append(quiet[s:e].replace('M', 'x').replace('.', 'q'))
        elif c == '.' and e - s <= GAP:
            marks.append('q' * (e - s))
        else:
            marks.append('x' * (e - s))
        if e <= skip:
            continue
        open_end = e == n
        if c == '-':
            out.append(('out' if door else 'hidden', '-', base + s, e - s, open_end))
        elif c == 'T':
            out.append(('bath', 'T', base + s, e - s, open_end))
        elif c == '.':
            if '0' not in conn[s:e]:
                out.append(('lost', '.', base + s, e - s, open_end))
        elif c in STILL_ZONES:
            for q in _QUIET.finditer(quiet, s, e):
                if q.end() > skip:
                    out.append(('still', c, base + q.start(), q.end() - q.start(), open_end and q.end() == e))
    for q in _QUIET_RUN.finditer(''.join(marks)):
        if q.end() > skip:
            out.append(('quiet', 'H', base + q.start(), q.end() - q.start(), q.end() == n))
    return out


_STILL_FLAG = _flags(*STILL_ZONES)
_QUIET_FLAG = _flags('q', '.')
_ZONE_CODE = bytes(STILL_ZONES.index(chr(i)) + 1 if chr(i) in STILL_ZONES else 0 for i in range(256))
_DASH_RUN = re.compile(r'--*')   # 맨 앞이 글자여야 정규식이 그 글자로 건너뛰며 훑는다('-+' 는 자리마다 맞춰 본다)
_DOT_RUN = re.compile(r'\.\.*')
_AT_LEAST = {}


def _at_least(unit, k):
    """unit(글자 하나, str 또는 bytes)이 k 번 이상 이어진 가장 긴 묶음. 맨 앞이 글자라 정규식이 빠르게 훑는다."""
    pattern = _AT_LEAST.get((unit, k))
    if pattern is None:
        pattern = _AT_LEAST[unit, k] = re.compile(re.escape(unit) * k + (b'+' if isinstance(unit, bytes) else '+'))
    return pattern


def _long_segments(z2, quiet, conn, base, doors, min_end=None):
    """_segments 결과 가운데 길이가 기준 길이(PARAMS['min_length']) 이상인 구간만 같은 순서로 돌려준다.
    _profile·evaluate_now 는 기준 길이보다 짧은 구간을 쓰지 않는다. 짧은 구간을 하나씩 만들지 않고
    정규식으로 긴 묶음만 찾는다. 기준 길이가 1 이상 정수가 아니거나 낯선 글자가 있으면 _segments 를 걸러 쓴다."""
    floor = PARAMS['min_length']
    n = len(z2)
    if not (n and len(quiet) == n and z2.isascii() and quiet.isascii() and '\n' not in z2
            and all(type(floor[f]) is int and floor[f] >= 1 for f in FAMILIES)):
        return [s for s in _segments(z2, quiet, conn, base, doors, min_end) if s[3] >= floor[s[0]]]
    skip = -1 if min_end is None else min_end - base
    zb = z2.encode('ascii')
    calm = int.from_bytes(quiet.encode('ascii').translate(_QUIET_FLAG), 'big')   # 멈춤 판정이 q·빈칸인 자리(바이트마다 1)
    found = []   # (시작 자리, 구간) — 구역 묶음은 서로 겹치지 않으므로 시작 자리로 늘어놓으면 _segments 순서와 같다
    k_out, k_hidden = floor['out'], floor['hidden']
    for m in _at_least('-', min(k_out, k_hidden)).finditer(z2):
        s, e = m.span()
        if e <= skip:
            continue
        hour = s // 60
        door = s == 0 or any(doors[max(0, hour - 1):hour + 2])
        if e - s >= (k_out if door else k_hidden):
            found.append((s, ('out' if door else 'hidden', '-', base + s, e - s, e == n)))
    for m in _at_least('T', floor['bath']).finditer(z2):
        s, e = m.span()
        if e > skip:
            found.append((s, ('bath', 'T', base + s, e - s, e == n)))
    for m in _at_least('.', floor['lost']).finditer(z2):
        s, e = m.span()
        if e > skip and '0' not in conn[s:e]:
            found.append((s, ('lost', '.', base + s, e - s, e == n)))
    # 멈춤: 구역 묶음 안에서 q·빈칸이 이어진 묶음 = 「같은 멈춤 구역이면서 q·빈칸」인 자리가 이어진 묶음
    # (구역 번호 1~4 를 바이트로 적고 q·빈칸이 아닌 자리는 0 으로 지운 뒤 같은 번호가 k 개 이상 이어진 곳을 찾는다)
    codes = (int.from_bytes(zb.translate(_ZONE_CODE), 'big') & (calm * 0xFF)).to_bytes(n, 'big')
    for code, zone in enumerate(STILL_ZONES, 1):
        for m in _at_least(bytes((code,)), floor['still']).finditer(codes):
            s, e = m.span()
            if e > skip:
                found.append((s, ('still', zone, base + s, e - s, e == n)))
    found.sort()
    out = [segment for _, segment in found]
    # 무동작 표시(_segments 의 marks 와 같음): 멈춤 구역의 가만히 있음·빈칸, 문 열림 없이 안 보임, GAP 이하 빈칸
    spans = []
    for m in _DASH_RUN.finditer(z2):
        s = m.start()
        hour = s // 60
        if not (s == 0 or any(doors[max(0, hour - 1):hour + 2])):
            spans.append(m.span())
    spans += [m.span() for m in _DOT_RUN.finditer(z2) if m.end() - m.start() <= GAP]
    marks = int.from_bytes(zb.translate(_STILL_FLAG), 'big') & calm
    if spans:
        spans.sort()
        pieces, at = [], 0
        for s, e in spans:
            pieces += (bytes(s - at), b'\x01' * (e - s))
            at = e
        pieces.append(bytes(n - at))
        marks |= int.from_bytes(b''.join(pieces), 'big')
    for q in _at_least(b'\x01', floor['quiet']).finditer(marks.to_bytes(n, 'big')):
        if q.end() > skip:
            out.append(('quiet', 'H', base + q.start(), q.end() - q.start(), q.end() == n))
    return out


def _weekend(day):
    return (day + 3) % 7 >= 5   # 0일(2026-01-01)은 목요일


def key_of(family, zone, start):
    """기준을 나누는 열쇠. 외출은 출발한 날의 주중·주말로 나눈다."""
    if family == 'out':
        return family, ('we' if _weekend(start // 1440) else 'wd')
    return family, zone


def slot_maxima(runs, first_day, n_days, valid):
    """구간 목록 → {열쇠: {(날, 시작 시): 그 칸의 최장 길이}}. 기준 길이 미만·끝이 열린 구간·관측이 모자란 날은 뺀다."""
    floor = PARAMS['min_length']
    maxima = {}
    for family, zone, start, length, open_end in runs:
        if open_end or length < floor[family]:
            continue
        d = start // 1440 - first_day
        if not 0 <= d < n_days or not valid[d]:
            continue
        key = key_of(family, zone, start)
        cell = maxima.setdefault(key, {})
        slot = (d, start // 60 % 24)
        if length > cell.get(slot, 0):
            cell[slot] = length
    return maxima


def hour_tables(cell, key, first_day, n_days, valid, win):
    """day_values 를 시작 시각대 24개에 한꺼번에 낸다(같은 결과, 날 순서도 같음). [(values, counted)] × 24."""
    wanted = None if key[1] not in ('wd', 'we') else (key[1] == 'we')
    days = [d for d in range(n_days) if valid[d] and (wanted is None or _weekend(first_day + d) == wanted)]
    grid = {}
    for (d, h), m in cell.items():
        grid.setdefault(d, [0] * 24)[h] = m
    filled = [d for d in days if d in grid]
    rows = [grid[d] for d in filled]
    # 날마다 시작 시각대 ±win 시간 안의 최장값을 24칸 한꺼번에 낸다(시각을 돌린 목록끼리 칸마다 max)
    shifts = sorted({dh % 24 for dh in range(-win, win + 1)})
    if len(shifts) > 1:
        rows = [list(map(max, *(row[s:] + row[:s] for s in shifts))) for row in rows]
    columns = zip(*rows) if rows else [()] * 24
    return [([(d, m) for d, m in zip(filled, column) if m > 0], len(days)) for column in columns]


def day_values(cell, key, hour, first_day, n_days, valid, win):
    """한 열쇠·시작 시각대(±win 시간)의 날별 최장값 목록과 셀 수 있는 날 수. 값이 없는 날은 넣지 않는다."""
    hours = [(hour + dh) % 24 for dh in range(-win, win + 1)]
    values, counted = [], 0
    for d in range(n_days):
        if not valid[d]:
            continue
        if key[1] in ('wd', 'we') and _weekend(first_day + d) != (key[1] == 'we'):
            continue
        counted += 1
        m = max(cell.get((d, h), 0) for h in hours)
        if m > 0:
            values.append((d, m))
    return values, counted


# ── 굼벨(로그 하루 최장값) ────────────────────────────────────────────────

def _prior(family, zone, hour):
    """모집단 (mu, beta, 생기는 비율)."""
    table = (PARAMS.get('priors') or {}).get(f'{family}:{zone}')
    if table:
        mu, beta, _, rate = table[hour % 24]
        return mu, beta, rate
    return tuple(PARAMS['default_prior'][family])


def exceed(mu, beta, d):
    """구간이 생긴 날, 하루 최장값이 d 분 이상일 확률(로그 분에 굼벨)."""
    x = (math.log(max(d, 1)) - mu) / beta
    if x > 30:
        return max(1e-12, math.exp(-x))
    return max(1e-12, 1 - math.exp(-math.exp(-x)))


def gumbel_fit(values):
    """적률로 (mu, beta). values 는 로그 분."""
    n = len(values)
    mean = sum(values) / n
    var = sum((x - mean) ** 2 for x in values) / n
    beta = math.sqrt(var) * math.sqrt(6) / math.pi
    return mean - EULER * beta, beta


@lru_cache(maxsize=64)
def _profile(entries, day_start):
    """그날 시작 전 28일 관측으로 열쇠·시작 시각대별 개인 굼벨 값과 근거 숫자를 만든다."""
    lo = day_start - HISTORY_DAYS * 24
    rows = {e[0]: e for e in entries if lo <= e[0] < day_start}
    a, z, c, doors = assemble(rows, lo, day_start - 1, day_start)
    z2, quiet = _fill_gaps(z), quiet_mask(a)
    runs = _long_segments(z2, quiet, c, lo * 60, doors)   # slot_maxima 는 기준 길이 미만 구간을 쓰지 않는다
    first_day = lo // 24
    # 관측이 충분한 날(아는 시간이 20시간 이상)만 「평소」를 이룬다
    known = [sum(rows.get(h) is not None and rows[h][3] and rows[h][4] for h in range(d * 24, d * 24 + 24))
             for d in range(first_day, first_day + HISTORY_DAYS)]
    valid = [k >= 20 for k in known]
    maxima = slot_maxima(runs, first_day, HISTORY_DAYS, valid)
    win = PARAMS['window_h']
    out = {}
    for key, cell in maxima.items():
        table = []
        for values, counted in hour_tables(cell, key, first_day, HISTORY_DAYS, valid, win):
            lengths = sorted(m for _, m in values)
            entry = {'n_days': len(values), 'counted': counted, 'lengths': tuple(lengths),
                     'usual': lengths[len(lengths) // 2] if lengths else 0, 'longest': lengths[-1] if lengths else 0}
            if len(values) >= PARAMS['min_person_days']:
                entry['mu'], entry['beta'] = gumbel_fit([math.log(m) for _, m in values])
            table.append(entry)
        out[key] = table
    days = [first_day + d for d in range(HISTORY_DAYS) if valid[d]]
    counted = {'all': len(days), 'wd': sum(not _weekend(d) for d in days), 'we': sum(_weekend(d) for d in days)}
    # 누워 지냄: 관측이 충분한 날마다 08시부터 각 판단 시각 끝까지 침실에서 가만히 있은 분
    rp = PARAMS['rest']
    per_hour = _bed_quiet(z2, quiet)
    rest = {}
    for hour in range(rp['first'], rp['last'] + 1):
        rest[hour] = tuple(sum(per_hour[d * 24 + t] for t in range(rp['from_hour'], hour + 1))
                           for d in range(HISTORY_DAYS) if valid[d])
    return {'table': out, 'valid_days': sum(valid), 'counted': counted, 'rest': rest}


def bed_quiet_by_hour(a, z):
    """시간마다 침실에서 가만히 있은 분(구역 'B' 이고 멈춤 판정 'q')."""
    return _bed_quiet(_fill_gaps(z), quiet_mask(a))


_IS_BED = {i: '0' for i in range(128)} | {ord('B'): '1'}
_BED_FLAG = _flags('B')
_IS_STILL = {i: '0' for i in range(128)} | {ord('q'): '1', ord('.'): '1'}


def _bed_quiet(z2, q):
    """bed_quiet_by_hour 의 본체. 두 조건을 0·1 문자열로 바꿔 큰 정수의 비트 곱으로 한 번에 센다."""
    n = min(len(z2), len(q))
    if not n:
        return []
    if z2.isascii() and q.isascii():
        # 글자마다 한 바이트(1·0)인 큰 정수로 곱한다(0·1 글자열을 2진수로 읽는 것보다 빠르다)
        flags = (int.from_bytes(z2[:n].encode('ascii').translate(_BED_FLAG), 'big')
                 & int.from_bytes(q[:n].encode('ascii').translate(_QUIET_FLAG), 'big')).to_bytes(n, 'big')
        return [flags.count(1, i, i + 60) for i in range(0, n, 60)]
    flags = format(int(z2[:n].translate(_IS_BED), 2) & int(q[:n].translate(_IS_STILL), 2), f'0{n}b')
    return [flags.count('1', i, i + 60) for i in range(0, n, 60)]


def day_profile(history, day_start, entries=None):
    """그날 판단에 쓸 개인 기준. 하루에 한 번 만들어 evaluate_now(profile=...)로 넘기면 된다.
    entries 는 history 줄마다 _entry 를 미리 만든 튜플이다(저장소가 한 번 만든 값을 다시 쓸 때). 결과는 같다."""
    return _profile(entries if entries is not None else tuple(_entry(r) for r in history), day_start)


def params_for(profile, family, zone, start):
    key = key_of(family, zone, start)
    table = profile['table'].get(key)
    if table:
        return table[start // 60 % 24]
    # 그 열쇠의 구간이 28일 동안 한 번도 없었다: 셀 수 있었던 날 수만 남긴다
    counted = profile['counted'][key[1] if key[0] == 'out' else 'all']
    return {'n_days': 0, 'counted': counted, 'lengths': (), 'usual': 0, 'longest': 0}


def rarity(entry, family, zone, start, length):
    """이 길이가 그 사람·시각대에서 하루에 나올 확률(개인·모집단 섞음, 지난 기록 보호 포함)."""
    mu0, beta0, rate0 = _prior(*key_of(family, zone, start), start // 60 % 24)
    k = PARAMS['k_prior']
    tail = exceed(mu0, beta0, length)
    if 'mu' in entry:
        w = entry['n_days'] / (entry['n_days'] + k)
        tail = w * exceed(entry['mu'], max(entry['beta'], PARAMS['beta_floor']), length) + (1 - w) * tail
    rate = (entry['n_days'] + k * rate0) / (entry['counted'] + k)
    p = rate * tail
    if entry['counted']:
        # 지난 28일에 이 길이 이상이었던 날이 두 번 이상이면 드물지 않다(한 번은 지난 사고일 수 있어 빼고 센다)
        at_least = sum(1 for m in entry['lengths'] if m >= length)
        p = max(p, (at_least - 1) / entry['counted'])
    return p


def limit_for(entry, family, zone, start):
    """rarity 가 alpha 가 되는 길이(분). 화면 근거용."""
    alpha = PARAMS['alpha'][family]
    lo, hi = math.log(PARAMS['min_length'][family]), math.log(20000)
    if rarity(entry, family, zone, start, math.exp(lo)) <= alpha:
        return PARAMS['min_length'][family]
    for _ in range(40):
        mid = (lo + hi) / 2
        if rarity(entry, family, zone, start, math.exp(mid)) > alpha:
            lo = mid
        else:
            hi = mid
    return math.exp(hi)


# ── 지금 이상 판단 ───────────────────────────────────────────────────────

KINDS = {'still': 'm_still', 'bath': 'm_bath', 'out': 'm_away', 'hidden': 'm_hidden', 'lost': 'm_lost',
         'quiet': 'm_quiet', 'rest': 'm_rest'}
# 같은 시간에 판단 규칙이 이미 같은 일을 말하면 모델 카드는 내지 않는다(규칙 카드가 먼저다)
SUPPRESS = {'m_still': {'fall', 'stuck_sensor'}, 'm_bath': {'bath_long'},
            'm_away': {'long_out', 'night_out'}, 'm_hidden': {'fall', 'long_out', 'night_out'},
            'm_lost': {'offline', 'late_data', 'battery', 'stuck_sensor'},
            'm_quiet': {'fall', 'stuck_sensor', 'long_out', 'night_out'}, 'm_rest': {'stuck_sensor'}}
TITLES = {'m_still': '평소와 다른 멈춤', 'm_bath': '평소보다 긴 욕실 체류', 'm_away': '평소보다 긴 외출',
          'm_hidden': '집 안에서 오래 안 보임(문 열림 없음)', 'm_lost': '연결 중 센서 자료 빔',
          'm_quiet': '집 안에서 오래 움직임 없음', 'm_rest': '평소보다 오래 누워 지냄'}
COLORS = {'bath': 'red', 'out': 'yellow', 'hidden': 'red', 'lost': 'yellow', 'quiet': 'red', 'rest': 'yellow'}


def _norm_sf(x):
    return 0.5 * math.erfc(x / math.sqrt(2))


def rest_rarity(x, values, hour):
    """오늘 08시부터 지금까지 침실에서 가만히 있은 분 x 가 그 사람의 하루에 나올 확률(개인·모집단 섞음, 지난 기록 보호 포함)."""
    rp = PARAMS['rest']
    table = (PARAMS.get('priors') or {}).get('rest:B')
    m0, s0 = (table[hour][0], table[hour][1]) if table else rp['default']
    floor = rp['sd_floor']
    p = _norm_sf((x - m0) / max(s0, floor))
    n = len(values)
    if n >= PARAMS['min_person_days']:
        m = sum(values) / n
        s = math.sqrt(sum((v - m) ** 2 for v in values) / (n - 1))
        w = n / (n + PARAMS['k_prior'])
        p = w * _norm_sf((x - m) / (max(s, floor) * math.sqrt(1 + 1 / n))) + (1 - w) * p
    if n:
        p = max(p, (sum(v >= x for v in values) - 1) / n)
    return max(p, 1e-12)


FALL_STILL_NOTE = ('다만 표시가 켜진 시간에 움직인 분이 없음 · 센서 헛표시일 수도 있고, 쓰러진 뒤 움직이지 못하는 '
                   '경우도 같은 모양이라 바로 확인이 필요')


def fall_note(row):
    """규칙 낙상 카드에 붙일 메모. 표시가 켜진 시간에 관측은 충분한데 움직인 분이 하나도 없으면 메모, 아니면 None.
    가상 세계마다 헛표시가 생기는 방식이 달라(v1 은 헛표시가 없고 v2 는 움직임 없는 시간에 몰림) 카드를 지우는 데는 쓰지 않는다."""
    a = row.get('minutes') or ''
    if not any(ch in MOVING for ch in a) and sum(ch != '.' for ch in a) >= PARAMS['fall_check']['known_min']:
        return FALL_STILL_NOTE
    return None


def _clock(minute):
    minute %= 1440
    return f'{minute // 60:02d}:{minute % 60:02d}'


def _every(p):
    days = 1 / max(p, 1e-12)
    if days >= 100000:
        return '평소라면 10만 일에 한 번보다 드묾'
    return f'평소라면 약 {days:,.0f}일에 한 번'


def evaluate_now(row, history, recent, collect=False, profile=None, entries=None):
    """한 시간 줄을 받은 시각에 모델이 내는 판단 목록. 엔진 판단과 같은 모양의 dict 를 돌려준다.
    profile 은 day_profile(history, 그날 0시)를 미리 만들어 넘기면 하루 동안 다시 쓴다.
    collect=True 이면 문턱 고르기용으로 카드 종류마다 가장 드문 구간의 (종류, 드문 정도, 색)만 돌려준다.
    entries 는 시간 번호로 바로 찾는 목록(entries[t] = _entry(t 시 줄))이다. 저장소처럼 0시부터 h-1 시까지 줄이
    빠짐없이 있고 history·recent 와 같은 줄일 때만 넘긴다. 그러면 결과가 같고 _entry 를 다시 만들지 않는다."""
    h = row['h']
    day_start = h // 24 * 24
    if profile is None:
        profile = day_profile(history, day_start)
    if profile['valid_days'] < 7:
        return []
    first = h - WINDOW_H + 1
    if entries is not None:
        lo = max(first, 0)
        rows = dict(zip(range(lo, h), entries[lo:h]))
    else:
        tail = history
        if history and history[0]['h'] + len(history) - 1 == history[-1]['h']:
            # 이어진 시간 순서 목록이면 뒤쪽만 본다(저장소·시험 도구가 넘기는 모양). 아니면 전부 훑는다.
            k = history[-1]['h'] - first + 1
            tail = history[-k:] if 0 < k < len(history) else (history if k > 0 else ())
        rows = {r['h']: _entry(r) for r in tail if first <= r['h'] < h}
        for r in recent:
            if max(first, h - 24) <= r['h'] < h:
                rows[r['h']] = _entry(r)
    rows[h] = _entry(row)
    a, z, c, doors = assemble(rows, first, h, h)
    hour_start = h * 60
    # 아래에서 기준 길이 미만 구간은 건너뛰므로 긴 구간만 찾는다(segments 와 같은 순서)
    runs = _long_segments(_fill_gaps(z), quiet_mask(a), c, first * 60, doors, min_end=hour_start)
    results = []
    seen = {}
    for family, zone, start, length, open_end in runs:
        end = start + length
        if end <= hour_start or length < PARAMS['min_length'][family]:
            continue
        if family in ('still', 'quiet'):
            values = set(a[start - first * 60:end - first * 60]) - {'.'}
            if len(values) == 1 and values != {'0'}:
                continue  # 0 이 아닌 같은 값이 그대로 이어지면 사람보다 센서 값 고정에 가깝다(규칙이 맡음)
        entry = params_for(profile, family, zone, start)
        p = rarity(entry, family, zone, start, length)
        if p > PARAMS['alpha'][family]:
            continue
        kind = KINDS[family]
        if collect:
            color = ('yellow' if zone == 'B' else 'red') if family == 'still' else COLORS[family]
            if kind not in seen or p < seen[kind][1]:
                seen[kind] = (kind, p, color)
            continue
        if kind in seen:
            continue
        seen[kind] = None
        limit = round(limit_for(entry, family, zone, start))
        where = ZONE_LABEL.get(zone, zone)
        status = '지금도 이어짐' if open_end else f'{_clock(end)}에 끝남'
        if family == 'still':
            color = 'yellow' if zone == 'B' else 'red'
            risk = 76 if zone == 'B' else 90
            reason = f'{where}에서 {_clock(start)}부터 {length}분 동안 몸 움직임이 거의 없음({status})'
            unknown = '쉬는 중인지, 넘어졌거나 몸이 불편한지는 사람 확인 전 알 수 없음'
        elif family == 'bath':
            color, risk = 'red', 91
            reason = f'욕실 체류가 {_clock(start)}부터 {length}분({status})'
            unknown = '욕실 안 행동과 몸 상태는 사람 확인 전 알 수 없음'
        elif family == 'out':
            color, risk = 'yellow', 70
            reason = f'{_clock(start)}쯤 현관 문이 열린 뒤 {length}분 동안 집 안에서 사람이 보이지 않음({status})'
            unknown = '외출이 길어진 것인지, 밖에서 도움이 필요한지는 사람 확인이 필요'
        elif family == 'hidden':
            color, risk = 'red', 88
            reason = (f'{_clock(start)}부터 {length}분 동안 레이더에 사람이 보이지 않는데, '
                      f'그 앞뒤로 현관 문 열림 신호가 없음({status})')
            unknown = '레이더가 못 보는 곳에 쓰러져 있는지, 문 신호 없이 나갔는지는 사람 확인 전 알 수 없음'
        elif family == 'quiet':
            color, risk = 'red', 89
            span = z[start - first * 60:end - first * 60]
            unseen = span.count('-')
            reason = (f'{_clock(start)}부터 {length}분 동안 집 안에서 몸 움직임이 보이지 않음'
                      f'(가만히 있음 {length - unseen}분, 레이더에 안 보임 {unseen}분, 그사이 현관 문 열림 없음, {status})')
            unknown = '쉬는 중인지, 쓰러져 움직이지 못하는지, 문 신호 없이 나갔는지는 사람 확인 전 알 수 없음'
        else:
            color, risk = 'yellow', 74
            reason = f'연결은 살아 있는데 {_clock(start)}부터 {length}분 동안 센서 자료가 비어 있음({status})'
            unknown = '센서 전원·고장 문제인지, 사람이 레이더가 못 보는 곳에 있는지는 확인 전 알 수 없음'
        days_seen = entry['n_days']
        evidence = {'이어진 시간': f'{length}분', '이 시각대 확인 기준': f'{limit}분',
                    '지난 28일 같은 시각대': (f"{days_seen}일 관측 · 하루 최장 가운데 {entry['usual']}분 · 가장 길었던 날 {entry['longest']}분"
                                         if days_seen else '같은 시각대 기록 없음(모집단 기준 사용)'),
                    '드문 정도': _every(p)}
        results.append({'kind': kind, 'source': 'model', 'color': color, 'risk': risk, 'title': TITLES[kind],
                        'reason': reason, 'evidence': evidence, 'unknown': unknown,
                        'baseline': {'days': profile['valid_days'], 'low': None, 'high': None, 'mean': None},
                        'model': {'family': family, 'zone': zone, 'start': start, 'length': length,
                                  'p_day': p, 'limit': limit, 'open': open_end}})
    found = _rest_now(h, day_start, first, a, z, profile, collect)
    if found and collect:
        seen[found[0]] = found
    elif found:
        results.append(found)
    if collect:
        return list(seen.values())
    return results


def _rest_now(h, day_start, first, a, z, profile, collect):
    """누워 지냄 판단. 13~21시(판단 시각 끝 기준)에 08시부터 지금까지 침실에서 가만히 있은 분을 본다."""
    rp = PARAMS['rest']
    clock = h % 24
    if not rp['first'] <= clock <= rp['last'] or not profile.get('rest'):
        return None
    lo, hi = (day_start + rp['from_hour'] - first) * 60, (h - first + 1) * 60
    span_a, span_z = a[lo:hi], z[lo:hi]
    if span_z.count('.') > (hi - lo) * 0.2:
        return None   # 오늘 관측이 모자라면 판단하지 않는다
    x = sum(bed_quiet_by_hour(span_a, span_z))
    values = profile['rest'][clock]
    ordered = sorted(values)
    usual = ordered[len(ordered) // 2] if ordered else 0
    if x < max(rp['min_minutes'], usual + rp['margin']):
        return None
    p = rest_rarity(x, values, clock)
    alpha = PARAMS['alpha']['rest']
    if p > alpha:
        return None
    if collect:
        return ('m_rest', p, 'yellow')
    limit = max(rp['min_minutes'], usual + rp['margin'])
    while limit < x and rest_rarity(limit, values, clock) > alpha:
        limit += 5
    since = f"{rp['from_hour']:02d}:00"
    evidence = {'오늘 침실에서 가만히 있음': f'{since}부터 {x}분', '확인 기준': f'{limit}분',
                '지난 28일 같은 시간대': (f'{len(values)}일 관측 · 가운데 {usual}분 · 가장 길었던 날 {ordered[-1]}분'
                                     if ordered else '기록 없음(모집단 기준 사용)'),
                '드문 정도': _every(p)}
    return {'kind': 'm_rest', 'source': 'model', 'color': 'yellow', 'risk': 80, 'title': TITLES['m_rest'],
            'reason': f'오늘 {since}부터 {clock + 1:02d}:00까지 침실에서 몸 움직임 없이 지낸 시간이 {x}분',
            'evidence': evidence,
            'unknown': '아파서 누워 계신지, 잠을 몰아서 자는 중인지는 안부 확인 전 알 수 없음',
            'baseline': {'days': profile['valid_days'], 'low': None, 'high': None, 'mean': None},
            'model': {'family': 'rest', 'zone': 'B', 'start': (day_start + rp['from_hour']) * 60, 'length': x,
                      'p_day': p, 'limit': limit, 'open': True}}


# ── 앞으로 7일 위험도 ────────────────────────────────────────────────────

METRICS = ('active', 'act_mean', 'bed_rest', 'day_bed', 'bath_visits', 'night_bath', 'kitchen', 'out',
           'transitions', 'night_active', 'wake', 'fall_flags', 'known')
METRIC_LABEL = {'active': '움직인 시간', 'act_mean': '평균 활동 세기', 'bed_rest': '침실에서 가만히 있는 시간',
                'day_bed': '낮에 침실에서 가만히 있는 시간', 'bath_visits': '욕실 출입', 'night_bath': '밤 욕실 출입',
                'kitchen': '부엌에 머문 시간', 'out': '외출 시간', 'transitions': '집 안 구역 이동',
                'night_active': '밤에 움직인 시간', 'wake': '기상 시각', 'fall_flags': '레이더 낙상 표시',
                'known': '관측된 시간 비율'}
# z 값 분모에 더하는 최소 흩어짐(지표 단위). 날마다 거의 같은 사람의 작은 흔들림이 큰 z 가 되지 않게 한다.
FLOOR = {'active': 30, 'act_mean': 0.1, 'bed_rest': 30, 'day_bed': 15, 'bath_visits': 0.7, 'night_bath': 0.5,
         'kitchen': 15, 'out': 20, 'transitions': 10, 'night_active': 10, 'wake': 20, 'fall_flags': 0.3,
         'known': 0.02}
AGE = {'60대': 0.0, '70대': 1.0, '80대': 2.0, '90대': 3.0}
HOUSING = ('one_room', 'blind_spots')
HOME = frozenset('BLKTE')
ACTIVE = frozenset('23456789')


def daily_metrics(rows, day):
    """하루(0~24시) 관측의 생활 지표. 다음 날 14시까지 도착한 자료만 쓴다. 관측이 반나절 미만이면 None.
    rows: {시간 번호: 시간 줄 dict}."""
    now = (day + 1) * 24 + 14
    first = day * 24
    entries = {h: _entry(rows[h]) for h in range(first, first + 24) if h in rows}
    a, z, c, doors = assemble(entries, first, first + 23, now)
    known = sum(ch != '.' for ch in z)
    if known < 720:
        return None
    scale = 1440 / known
    zf = _fill_gaps(z)

    def window(lo, hi, test):
        k = sum(z[m] != '.' for m in range(lo, hi))
        if k < (hi - lo) // 2:
            return None
        return sum(1 for m in range(lo, hi) if z[m] != '.' and test(m)) * (hi - lo) / k

    home_values = [int(x) for x, zc in zip(a, z) if zc in HOME and x != '.']
    bath_runs = [m.start() for m in re.finditer(r'T+', zf)]
    wake = None
    for m in range(240, 840):
        if all(zc in 'LKTE' for zc in z[m:m + 5]):
            wake = m
            break
    out_minutes = sum(length for family, _, _, length, _ in segments(a, z, c, 0, doors) if family == 'out')
    falls = 0
    for h in range(first, first + 24):
        r = rows.get(h)
        if r is not None and r.get('arrived_h', h) <= now and r.get('comm_ok') and 'fall' in (r.get('alarms') or ()):
            falls += 1
    return {
        'active': sum(1 for x, zc in zip(a, z) if zc in HOME and x in ACTIVE) * scale,
        'act_mean': sum(home_values) / len(home_values) if home_values else None,
        'bed_rest': sum(1 for x, zc in zip(a, z) if zc == 'B' and x in '01') * scale,
        'day_bed': window(540, 1080, lambda m: z[m] == 'B' and a[m] in '01'),
        'bath_visits': len(bath_runs),
        'night_bath': sum(1 for s in bath_runs if s < 360),
        'kitchen': z.count('K') * scale,
        'out': out_minutes * scale,
        'transitions': sum(1 for x, y in zip(zf, zf[1:]) if x != y and x in HOME and y in HOME),
        'night_active': window(0, 300, lambda m: z[m] in HOME and a[m] in ACTIVE),
        'wake': wake,
        'fall_flags': falls,
        'known': known / 1440,
    }


def _slope(points):
    """(날 번호, 값) 목록의 최소제곱 기울기(하루당)."""
    mx = sum(t for t, _ in points) / len(points)
    my = sum(v for _, v in points) / len(points)
    sxx = sum((t - mx) ** 2 for t, _ in points)
    return sum((t - mx) * (v - my) for t, v in points) / sxx if sxx else 0.0


def forecast_features(daily, d, household):
    """d 일 14시의 위험도 입력: 지표마다 최근 7일·3일 평균의 z(앞 28일 기준), z 전체 크기, 최근 7일 평균 원값(raw7,
    나이대 비교는 forecast_inputs 에서), 지난 28일 기울기(주당, 그 사람의 흩어짐으로 나눔), 나이대·집 형태.
    daily: {날: daily_metrics 결과 또는 None}. 기준 날이 모자란 지표는 z·기울기를 0 으로 둔다."""
    base = [daily.get(t) for t in range(d - 35, d - 7)]
    r7 = [daily.get(t) for t in range(d - 7, d)]
    r3 = [daily.get(t) for t in range(d - 3, d)]
    last28 = [(t, daily.get(t)) for t in range(d - 28, d)]
    x, z7s, z3s, ready = {}, [], [], 0
    for m in METRICS:
        bv = [v[m] for v in base if v and v[m] is not None]
        v7 = [v[m] for v in r7 if v and v[m] is not None]
        v3 = [v[m] for v in r3 if v and v[m] is not None]
        z7 = z3 = 0.0
        if len(bv) >= 14:
            mu = sum(bv) / len(bv)
            sd = math.sqrt(sum((b - mu) ** 2 for b in bv) / (len(bv) - 1))
            scale = math.sqrt(sd * sd + FLOOR[m] ** 2)
            if len(v7) >= 4:
                z7 = max(-6.0, min(6.0, (sum(v7) / len(v7) - mu) / scale))
                ready += 1
            if len(v3) >= 2:
                z3 = max(-6.0, min(6.0, (sum(v3) / len(v3) - mu) / scale))
        x[f'z7_{m}'], x[f'z3_{m}'] = z7, z3
        z7s.append(z7)
        z3s.append(z3)
        x[f'raw7_{m}'] = sum(v7) / len(v7) if len(v7) >= 4 else None
        pts = [(t, v[m]) for t, v in last28 if v and v[m] is not None]
        slope = 0.0
        if len(pts) >= 14:
            vals = [v for _, v in pts]
            mu28 = sum(vals) / len(vals)
            sd28 = math.sqrt(sum((v - mu28) ** 2 for v in vals) / (len(vals) - 1))
            slope = max(-6.0, min(6.0, _slope(pts) * 7 / math.sqrt(sd28 * sd28 + FLOOR[m] ** 2)))
        x[f'slope_{m}'] = slope
    x['dev7'] = math.sqrt(sum(v * v for v in z7s) / len(z7s))
    x['dev3'] = math.sqrt(sum(v * v for v in z3s) / len(z3s))
    x['age'] = AGE.get(household.get('age_band'), 1.5)
    housing = {'single_space': 'one_room'}.get(household.get('housing'), household.get('housing'))
    for k in HOUSING:
        x[f'house_{k}'] = 1.0 if housing == k else 0.0
    x['ready'] = ready >= len(METRICS) // 2
    return x


def forecast_inputs(x, household, level):
    """위험도 입력에 최근 7일 수준을 같은 나이대 모집단과 견준 값(lvl_*)을 더한다.
    level: {나이대 또는 'all': {지표: [평균, 표준편차]}}. 원값이 없거나 기준이 없으면 0(모집단 평균과 같음)."""
    ref = level.get(household.get('age_band')) or level.get('all') or {}
    out = dict(x)
    for m in METRICS:
        v, mu_sd = x.get(f'raw7_{m}'), ref.get(m)
        out[f'lvl_{m}'] = 0.0 if v is None or not mu_sd else max(-6.0, min(6.0, (v - mu_sd[0]) / mu_sd[1]))
    return out


def _factor_text(name, value):
    window, metric = name.split('_', 1)
    if metric == 'wake':
        way = ('늦음' if value > 0 else '이름') if window == 'lvl' else ('늦어짐' if value > 0 else '빨라짐')
    elif window == 'lvl':
        way = '많음' if value > 0 else '적음'
    else:
        way = '늘어남' if value > 0 else '줄어듦'
    if window == 'lvl':
        return f'최근 7일 {METRIC_LABEL[metric]} 같은 나이대보다 {way}({abs(value):.1f} 표준편차)'
    if window == 'slope':
        return f'지난 4주 {METRIC_LABEL[metric]} 꾸준히 {way}(주당 {abs(value):.1f} 표준편차)'
    days = '7일' if window == 'z7' else '3일'
    return f'최근 {days} {METRIC_LABEL[metric]} {way}(평소 대비 {abs(value):.1f} 표준편차)'


def forecast(d, daily, household):
    """d 일 14시 기준 앞으로 7일 안에 건강 관련 급성 사건이 시작될 확률과 그 근거. 매개변수가 없거나
    기준이 아직 모자라면 None."""
    f = PARAMS.get('forecast')
    if not f:
        return None
    if f.get('kind') == 'rhythm-2':
        daily = rhythm2.as_f32(daily)
        x = forecast_features(daily, d, household)
        if not x['ready']:
            return None
        p, parts = rhythm2.score(x, daily, d, f['model'])
        return {'p': p, 'relative': p / f['base_rate'], 'band': 'high' if p >= f['cut_high'] else 'usual',
                'factors': rhythm2.factors(parts, METRIC_LABEL), 'version': f['version']}
    x = forecast_features(daily, d, household)
    if not x['ready']:
        return None
    x = forecast_inputs(x, household, f.get('level', {}))
    s = f['intercept']
    parts = []
    for name, coef, mean, scale in zip(f['names'], f['coef'], f['mean'], f['scale']):
        part = coef * (x[name] - mean) / scale
        s += part
        parts.append((part, name))
    p = 1 / (1 + math.exp(-max(-30.0, min(30.0, s))))
    factors = [_factor_text(name, x[name]) for part, name in sorted(parts, reverse=True)
               if part > 0.15 and name.startswith(('z7_', 'z3_', 'lvl_', 'slope_')) and abs(x[name]) >= 1][:3]
    return {'p': p, 'relative': p / f['base_rate'], 'band': 'high' if p >= f['cut_high'] else 'usual',
            'factors': factors, 'version': f.get('version', '')}
