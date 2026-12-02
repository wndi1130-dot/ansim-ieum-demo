"""합성 수집기 설정·부재 기간·추가 전용 장부·실제 카드 판단 연결. 네트워크 없음."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math

from .engine import evaluate
from .predict import SUPPRESS
from .workflow import memo_text

GLOBAL_BASE = {'speed_lo_ms': .05, 'speed_hi_ms': .25, 'energy_hi': .5,
               'bodymove_hi': .5, 'csi_motion_lo': .1, 'csi_motion_hi': .3}
ROOMS = ('B', 'L', 'K', 'T', 'E', None)
DEVICES = (
    ('living-fall', 'MR60FDA2', 'L'), ('bath-front-fall', 'MR60FDA2', 'T'),
    ('bed-c4002-a', 'C4002', 'B'), ('bed-c4002-b', 'C4002', 'B'),
    ('entrance_door', 'contact', 'E'), ('bathroom_door', 'contact', 'T'),
    ('living_motion', 'motion', 'L'), ('tv_plug', 'plug', 'L'))

# ── 부재 기간(집을 비우는 기간) ─────────────────────────────────────────
# 담당자가 보호자·본인 전화를 듣고 가구 설정의 한 칸(absences)으로 넣는다. 시각은 합성 시계의 시간 줄 번호(카드 first_h 와 같은 단위,
# 벽시계 아님)이고 기간은 [start, end) — start 시 줄부터 end 시 줄 앞까지. 「지금」(받은 마지막 시간 줄 + 1)이 start 와 같으면 이미 시작한
# 기간이다. 기간 안 시간 줄의 「집에 없음」 종류 판단만 카드 없이 보류하고(기술 흐름에 남김) 그 밖 판단은 그대로 카드가 된다(놓침을 늘리지 않음).
# 기간마다 번호(id) = 그 기간을 등록한 설정 변경 장부 줄의 판 번호. 장부는 추가 전용이라 지운 기간의 번호를 새 기간이 다시 쓰지 않는다.
ABSENCE_REASONS = ('입원', '여행·외출', '명절·가족 방문', '이사', '기타')
ABSENCE_SOURCES = ('보호자 연락', '본인 연락', '담당자 확인')
# 집에 없음 종류: 집을 비운 것만으로 생기는 판단 — 규칙 night_out(밤중 외출)·long_out(긴 외출), 리듬 모델 m_away(문 열린 뒤 긴 외출).
# 문 열림 없이 레이더에 안 보임(m_hidden)·집 안 무동작(m_quiet)은 집 안에 쓰러져 있을 수도 있어 보류하지 않는다.
ABSENCE_KINDS = ('night_out', 'long_out', 'm_away')
ABSENCE_ACTIONS = ('add', 'end', 'remove')
# 동작마다 받는 칸(memo 는 등록 때만, 선택). 끝냄·지움은 기간 번호로 고른다. 정해진 칸 말고는 받지 않는다.
ABSENCE_FIELDS = {'add': frozenset({'action', 'start', 'end', 'reason', 'source', 'memo'}),
                  'end': frozenset({'action', 'id'}), 'remove': frozenset({'action', 'id'})}
ABSENCE_HOURS = 60 * 24        # 한 기간 최대 길이(시간)
ABSENCE_LIMIT = 10             # 한 가구 기간 수 최대(끝난 기간도 셈 · 공용 시연 초기화 때 모두 비움)
TIMELINE_HOURS = 90 * 24       # 합성 시계 90일
CLOCK_START = datetime(2026, 1, 1)   # 합성 시계 0시(store.START 와 같음)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def default_config():
    return {'global': {**GLOBAL_BASE, 'settle_s': 90},
            'devices': {key: {'model': model, 'room': room,
                             **({'install_height_m': 2.5} if model == 'MR60FDA2' else {})}
                        for key, model, room in DEVICES},
            'absences': []}


def with_absences(config):
    """부재 칸이 생기기 전에 저장한 설정에 빈 부재 목록을 채운다(그 밖은 그대로)."""
    return config if 'absences' in config else {**config, 'absences': []}


def day_text(h):
    """시간 줄 번호 → 2/12."""
    t = CLOCK_START + timedelta(hours=h)
    return f'{t.month}/{t.day}'


def time_text(h):
    """시간 줄 번호(그 시각의 시작) → 2/12 14:00."""
    t = CLOCK_START + timedelta(hours=h)
    return f'{t.month}/{t.day} {t.hour:02d}:00'


def absence_label(period):
    """기술 흐름·표시용 짧은 글: 입원 · 2/12~2/20. 끝 날짜는 기간에 든 마지막 시간 줄(end-1)의 날짜."""
    return f"{period['reason']} · {day_text(period['start'])}~{day_text(period['end'] - 1)}"


def absence_text(period):
    """변경 장부용 글: 입원 · 2/12 14:00~2/20 10:00 · 보호자 연락."""
    return f"{period['reason']} · {time_text(period['start'])}~{time_text(period['end'])} · {period['source']}"


def absence_at(periods, h):
    """시간 줄 h 를 덮는 부재 기간. 없으면 None."""
    return next((p for p in periods if p['start'] <= h < p['end']), None)


def absence_hold(config, kind, h):
    """시간 줄 h 의 판단 종류 kind 를 부재 등록으로 보류하면 보류 글, 아니면 None(순수 함수). 집에 없음 종류만 보류한다."""
    if kind not in ABSENCE_KINDS:
        return None
    period = absence_at(config['absences'], h)
    return f'부재 등록으로 보류 · {absence_label(period)}' if period else None


def absence_period(value, now):
    """등록할 기간 하나를 검사해 저장할 꼴로(순수 함수). now 는 합성 시계의 지금(받은 마지막 시간 줄 + 1).
    시작은 지난 시각이어도 되지만(어제 입원) 끝은 지금보다 뒤여야 한다. 메모는 선택: 생략은 None·빈 글뿐이고, 준 글은 앞뒤를 줄이기 전에
    줄바꿈 말고 제어 문자부터 거절한 뒤 처리 메모와 같은 검사(memo_text: 1~300자)를 거친다 — 공백·줄바꿈만 든 메모도 거절."""
    start, end = value['start'], value['end']
    if not 0 <= start < TIMELINE_HOURS or not 0 < end <= TIMELINE_HOURS:
        raise ValueError('부재 기간은 합성 90일(1/1~3/31) 안에서')
    if end <= start:
        raise ValueError('부재 끝은 시작보다 뒤여야 함')
    if end - start > ABSENCE_HOURS:
        raise ValueError(f'부재 기간은 한 번에 {ABSENCE_HOURS // 24}일까지')
    if end <= now:
        raise ValueError(f'이미 지난 기간 · 끝은 지금({time_text(now)})보다 뒤여야 함')
    if value['reason'] not in ABSENCE_REASONS:
        raise ValueError('부재 이유는 목록에서 선택')
    if value['source'] not in ABSENCE_SOURCES:
        raise ValueError('들은 곳은 목록에서 선택')
    period = {'start': start, 'end': end, 'reason': value['reason'], 'source': value['source']}
    memo = value.get('memo')
    if memo is not None and memo != '':
        if isinstance(memo, str) and any(ord(ch) < 32 and ch != '\n' for ch in memo):
            raise ValueError('메모에 줄바꿈 말고 제어 문자 안 됨')
        period['memo'] = memo_text(memo)
    return period


def absence_change(periods, value, now, next_id):
    """부재 기간 바꾸기 한 번의 결과(순수 함수): (새 목록, 변경 장부 이유). 등록(add — 새 기간 번호는 next_id) ·
    일찍 끝냄(end: 시작 ≤ 지금 < 끝일 때 끝을 지금으로, 시작 = 지금이면 길이 0 기간을 남기지 않고 기간을 없앰) ·
    지움(remove: 지금 < 시작, 시작 전 기간만). 끝냄·지움은 기간 번호로 고른다(지운 번호는 다시 안 쓰여 옛 화면 요청이 새 기간을 못 건드림).
    정해진 칸·값만 받고, 틀리면 한글 ValueError."""
    action = value.get('action') if isinstance(value, dict) else None
    if action not in ABSENCE_ACTIONS:
        raise ValueError('부재 동작 확인 필요')
    allowed = ABSENCE_FIELDS[action]
    if not allowed - {'memo'} <= set(value) <= allowed:
        raise ValueError('부재 항목 확인 필요')
    if action == 'add':
        if type(value['start']) is not int or type(value['end']) is not int:
            raise ValueError('부재 시작·끝 시각 확인 필요')
        period = {'id': next_id, **absence_period(value, now)}
        if len(periods) >= ABSENCE_LIMIT:
            raise ValueError(f'부재 기간은 한 가구 {ABSENCE_LIMIT}개까지')
        if any(p['start'] < period['end'] and period['start'] < p['end'] for p in periods):
            raise ValueError('이미 등록한 부재 기간과 겹침')
        return sorted([*periods, period], key=lambda p: p['start']), f'부재 등록 · {absence_text(period)}'
    if type(value['id']) is not int:
        raise ValueError('부재 기간 번호 확인 필요')
    index = next((i for i, p in enumerate(periods) if p['id'] == value['id']), None)
    if index is None:
        raise ValueError('그 부재 기간 없음 · 화면을 새로 보고 다시')
    period, rest = periods[index], [*periods[:index], *periods[index + 1:]]
    if action == 'end':
        if now < period['start']:
            raise ValueError('아직 시작 전 기간 · 일찍 끝냄 대신 지움')
        if period['end'] <= now:
            raise ValueError('이미 끝난 기간')
        if period['start'] == now:
            return rest, f'부재 일찍 끝냄 · 시작 시각이라 기간 지움 · {absence_text(period)}'
        ended = {**period, 'end': now}
        return sorted([*rest, ended], key=lambda p: p['start']), f"부재 일찍 끝냄 · {absence_text(ended)} · 원래 끝 {time_text(period['end'])}"
    if period['start'] <= now:
        raise ValueError('이미 시작한 기간은 지울 수 없음 · 일찍 끝냄만 가능')
    return rest, f'부재 지움 · 시작 전 · {absence_text(period)}'


def absence_view(periods, now):
    """화면 표시용(순수 함수): 끝나지 않은 기간만 시작 순으로(끝난 기간은 변경 장부에만). 지금 이어짐(ongoing: 시작 ≤ 지금)·
    예정(upcoming: 지금 < 시작), 표시 글(badge), 할 수 있는 동작 — 예정이면 지움, 이어지면 일찍 끝냄(absence_change 와 같은 경계)."""
    out = []
    for p in sorted(periods, key=lambda p: p['start']):
        if p['end'] <= now:
            continue
        ongoing = p['start'] <= now
        badge = (f"부재 · {p['reason']} · {day_text(p['end'] - 1)}까지" if ongoing
                 else f"부재 예정 · {p['reason']} · {day_text(p['start'])}부터")
        out.append({**p, 'state': 'ongoing' if ongoing else 'upcoming', 'badge': badge, 'label': absence_label(p),
                    'span': f"{time_text(p['start'])} ~ {time_text(p['end'])}",
                    'action': 'end' if ongoing else 'remove'})
    return out


def hour_findings(config, h, rules, models=(), versioned=False):
    """한 시간 줄의 규칙·모델 판단을 카드로 낼 것과 아닌 것으로 가른다(순수 함수 · 실제 수신·설정 미리보기·기술 흐름이 같이 씀).
    돌려줌: 판단마다 {'finding', 'source'(rule·model), 'card', 'held'(부재 보류 글·None), 'covered', 'filtered'} — card 가 참인 것만 카드.
      규칙 판단: 부재 기간 안 집에 없음 종류는 보류, 나머지는 카드.
      모델 판단: 감도(versioned — 가구 설정을 바꾼 적이 있을 때만) → 부재 보류 → 같은 시간에 **카드로 낸** 규칙 판단이 같은 일을
      이미 말했으면(predict.SUPPRESS) 안 냄. 보류한 규칙 판단은 모델 판단을 가리지 않는다 — 카드로 안 나간 외출 판단 때문에
      「사각에 쓰러졌을 수도」(m_hidden·m_quiet) 같은 모델 카드까지 사라지면 놓침이 는다. 부재가 없으면 지금까지와 똑같다."""
    out, shown = [], set()
    for finding in rules:
        held = absence_hold(config, finding['kind'], h)
        out.append({'finding': finding, 'source': 'rule', 'card': not held, 'held': held, 'covered': False, 'filtered': False})
        if not held:
            shown.add(finding['kind'])
    for finding in models:
        filtered = bool(versioned) and sensitivity(config) < finding['risk'] / 100
        held = None if filtered else absence_hold(config, finding['kind'], h)
        covered = not filtered and not held and bool(SUPPRESS[finding['kind']] & shown)
        out.append({'finding': finding, 'source': 'model', 'card': not (filtered or held or covered),
                    'held': held, 'covered': covered, 'filtered': filtered})
    return out


def baseline_fits(configs, cursor):
    """처음 상태 사본(cursor 시각까지 기본 설정으로 받은 회차)을 지금 설정으로 이어 써도 처음부터 다시 계산한 것과 같은가(순수 함수):
    부재 기간 말고는 모두 기본 설정이고, 부재 기간이 모두 사본 시각 뒤에서 시작할 때만(그 앞 판단은 부재와 상관없음)."""
    base = default_config()
    return all({**config, 'absences': []} == base and all(p['start'] > cursor for p in config['absences'])
               for config in configs)


def fields(config):
    result = [{'target': 'global', 'field': field, 'type': 'number', 'min': base * .25,
               'max': base * 4, 'base': base, 'value': config['global'][field],
               'apply': '다음 1초부터'} for field, base in GLOBAL_BASE.items()]
    result.append({'target': 'global', 'field': 'settle_s', 'type': 'integer',
                   'min': 30, 'max': 300, 'value': config['global']['settle_s'], 'apply': '다시 켤 때'})
    for key, device in config['devices'].items():
        result.append({'target': key, 'field': 'room', 'type': 'room', 'choices': list(ROOMS),
                       'value': device['room'], 'apply': '다음 분부터'})
        if device['model'] == 'MR60FDA2':
            result.append({'target': key, 'field': 'install_height_m', 'type': 'number', 'min': 1.5,
                           'max': 3.5, 'value': device['install_height_m'], 'apply': '합성 보정 · 다음 판단부터'})
    return result


def set_sensitivity(config, factor):
    if type(factor) not in (int, float) or not math.isfinite(factor) or not .25 <= factor <= 4:
        raise ValueError('민감도 범위 0.25~4배')
    result = deepcopy(config)
    result['global'].update({key: base / factor for key, base in GLOBAL_BASE.items()})
    return result


def sensitivity(config):
    return math.prod(base / config['global'][key] for key, base in GLOBAL_BASE.items()) ** (1 / len(GLOBAL_BASE))


def adapt_row(row, config):
    """방 배치를 관측 해석에 반영. 원본과 과거 원장에는 쓰지 않음."""
    if config['devices'] == default_config()['devices'] or not row.get('zones'):
        return row
    devices = config['devices']
    mapped = []
    for minute, zone in enumerate(row['zones']):
        key = {'L': 'living-fall', 'T': 'bath-front-fall',
               'B': 'bed-c4002-a' if minute % 2 == 0 else 'bed-c4002-b'}.get(zone)
        mapped.append((devices[key]['room'] or '.') if key else zone)
    zones = ''.join(mapped)
    names = {'L': 'living', 'T': 'bathroom', 'B': 'bedroom', 'K': 'kitchen', 'E': 'entrance'}
    return {**row, 'zones': zones, 'bath_inside': 'T' in zones if row['sensing_online'] else None,
            'presence_zones': [name for code, name in names.items() if code in zones] if row['sensing_online'] else None,
            'door': row['door'] if devices['entrance_door']['room'] == 'E' else None,
            'bath_door': row['bath_door'] if devices['bathroom_door']['room'] == 'T' else None,
            'motion': row['motion'] if devices['living_motion']['room'] is not None else None,
            'power_load': row['power_load'] if devices['tv_plug']['room'] is not None else None}


def configured_findings(row, history, recent, config):
    changed = adapt_row(row, config)
    heights = [device['install_height_m'] for device in config['devices'].values()
               if 'install_height_m' in device and (device['room'] or '.') in changed.get('zones', '')]
    height_factor = 2.5 / (sum(heights) / len(heights)) if heights else 1.0
    return evaluate(changed, history, [adapt_row(r, config) for r in recent],
                    sensitivity=sensitivity(config) * height_factor)


def technical_trace(raw, config, history, recent, models=(), versioned=False):
    """기기에서 판단까지 한 시간 줄의 흐름. 카드로 낼지는 실제 수신과 같은 hour_findings 로 가른다:
    findings = 규칙 판단(보류했으면 held), models = 그 시간의 리듬 모델 판단(분 단위 자료만 — 카드 여부 card 와 까닭 held·covered·filtered).
    부재 등록 기간이면 그 기간(absence)도 적는다."""
    row = adapt_row(raw['hour'], config)
    safe = {k: v for k, v in row.items() if k not in ('truth', 'baseline_frozen')}
    h = raw['hour']['h']
    decided = hour_findings(config, h, configured_findings(raw['hour'], history, recent, config), models, versioned)
    findings = [{**d['finding'], 'held': d['held']} if d['held'] else d['finding'] for d in decided if d['source'] == 'rule']
    judged = [{**d['finding'], **{key: d[key] for key in ('card', 'held', 'covered', 'filtered')}}
              for d in decided if d['source'] == 'model']
    period = absence_at(config['absences'], h)
    return {'devices': deepcopy(config['devices']), 'seconds': raw['seconds'], 'minute': raw['minute'],
            'hour': safe, 'sensitivity': round(sensitivity(config), 6), 'findings': findings, 'models': judged,
            'absence': {**period, 'label': absence_label(period)} if period else None,
            'synthetic': True, 'seconds_note': '대표 첫 1분의 합성 60초 · 독립 실측 아님'}


ROOT_DIGEST = '0' * 64


def row_digest(row):
    """설정 장부 한 줄(version·hid·at·actor·note·before·after·previous)의 해시."""
    return hashlib.sha256(canonical(list(row[:8])).encode()).hexdigest()


def change_row(row):
    """설정 장부 한 줄 → 화면에 보낼 변경 기록(이전·적용 값 JSON 을 펼침)."""
    return {'version': row[0], 'hid': row[1], 'at': row[2], 'actor': row[3], 'note': row[4],
            'before': json.loads(row[5]), 'after': json.loads(row[6]), 'previous': row[7], 'digest': row[8]}


class Control:
    """가구별 설정과 추가 전용 변경 장부(해시 사슬). 사슬 검사는 확인한 끝(checked)부터 새 행만 이어서 하고,
    열 때와 verify_all(주기 점검 10분마다)에 처음부터 다시 한다. 한 번 깨진 것이 보이면 계속 깨짐(broken)."""

    def __init__(self, db, clock=None):
        self.db = db
        self.clock = clock or (lambda: datetime.now(timezone.utc).isoformat())
        db.executescript('''
        CREATE TABLE IF NOT EXISTS control_changes(
          version INTEGER PRIMARY KEY,hid INTEGER NOT NULL,at TEXT NOT NULL,actor TEXT NOT NULL,
          note TEXT NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,
          previous TEXT NOT NULL,digest TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS control_no_update BEFORE UPDATE ON control_changes
          BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE TRIGGER IF NOT EXISTS control_no_delete BEFORE DELETE ON control_changes
          BEGIN SELECT RAISE(ABORT,'append only'); END;
        CREATE INDEX IF NOT EXISTS control_hid ON control_changes(hid,version);
        ''')
        self.checked = (0, ROOT_DIGEST)   # 사슬을 확인한 마지막 (version, digest)
        self.broken = False
        self.verify_all()

    def _extend(self, start):
        """start=(version, digest) 뒤 행을 차례로 확인해 checked 를 늘린다. 끊긴 곳을 만나면 broken 으로 두고 멈춘다."""
        version, previous = start
        for row in self.db.execute('SELECT * FROM control_changes WHERE version>? ORDER BY version', (version,)):
            if row[7] != previous or row_digest(row) != row[8]:
                self.broken = True
                break
            version, previous = row[0], row[8]
        self.checked = (version, previous)

    def verify_all(self):
        """장부 전체 사슬을 처음부터 다시 확인한다(이미 확인한 옛 행을 몰래 고친 것도 잡음). 사슬이 온전하면 True."""
        self._extend((0, ROOT_DIGEST))
        return not self.broken

    def get(self, hid):
        row = self.db.execute('SELECT version,after_json FROM control_changes WHERE hid=? ORDER BY version DESC LIMIT 1', (hid,)).fetchone()
        config = with_absences(json.loads(row[1])) if row else default_config()
        return {'hid': hid, 'version': row[0] if row else 0, 'config': config,
                'fields': fields(config), 'sensitivity': round(sensitivity(config), 6),
                'synthetic': True, 'settle_s_status': '재시작용 저장 · 합성 장비'}

    def apply(self, hid, payload):
        actor, note = payload.get('actor'), payload.get('note')
        if not isinstance(actor, str) or not actor.strip() or len(actor) > 80:
            raise ValueError('변경 담당자 필요 · 80자 이하')
        if not isinstance(note, str) or not note.strip() or len(note) > 300:
            raise ValueError('변경 이유 필요 · 300자 이하')
        changes = payload.get('changes')
        if not isinstance(changes, list) or not 1 <= len(changes) <= 32:
            raise ValueError('변경 칸 1~32개 필요')
        before = self.get(hid)['config']
        after = deepcopy(before)
        permitted = {(f['target'], f['field']): f for f in fields(before)}
        seen = set()
        for change in changes:
            if not isinstance(change, dict) or set(change) != {'target', 'field', 'value'}:
                raise ValueError('변경 항목 형식 확인 필요')
            key = (change['target'], change['field'])
            if key not in permitted or key in seen:
                raise ValueError('고칠 수 없는 칸 또는 중복 칸')
            seen.add(key)
            spec, value = permitted[key], change['value']
            if spec['type'] == 'room':
                if value not in ROOMS:
                    raise ValueError('방 범위 B·L·K·T·E·미지정')
            elif (type(value) not in (int, float) or not math.isfinite(value)
                  or not spec['min'] <= value <= spec['max']
                  or spec['type'] == 'integer' and type(value) is not int):
                raise ValueError(f"{key[1]} 범위 {spec['min']}~{spec['max']}")
            target = after['global'] if key[0] == 'global' else after['devices'][key[0]]
            target[key[1]] = value
        if after['global']['speed_lo_ms'] > after['global']['speed_hi_ms'] or after['global']['csi_motion_lo'] > after['global']['csi_motion_hi']:
            raise ValueError('낮은 문턱은 높은 문턱 이하 필요')
        self._append(hid, actor.strip(), note.strip(), before, after)
        return self.get(hid)

    def absence(self, hid, value, now, actor='담당자'):
        """부재 기간 등록·일찍 끝냄·지움 한 번(absence_change)을 변경 장부에 한 줄로 남기고 고친 가구 설정을 돌려준다.
        now 는 합성 시계의 지금(받은 마지막 시간 줄 + 1). 새 기간 번호 = 이 장부 줄의 판 번호(추가 전용이라 다시 안 쓰임)."""
        before = self.get(hid)['config']
        version = self._next_version()
        periods, note = absence_change(before['absences'], value, now, version)
        self._append(hid, actor, note, before, {**deepcopy(before), 'absences': periods}, version)
        return self.get(hid)

    def clear_absences(self, hid, actor, note):
        """공용 시연 초기화: 이 가구의 부재 기간을 모두 지운다(변경 장부에 남김). 지울 것이 없으면 쓰지 않고 None."""
        before = self.get(hid)['config']
        if not before['absences']:
            return None
        self._append(hid, actor, note, before, {**deepcopy(before), 'absences': []})
        return self.get(hid)

    def _next_version(self):
        """장부에 다음으로 쓸 판 번호."""
        return (self.db.execute('SELECT MAX(version) FROM control_changes').fetchone()[0] or 0) + 1

    def _append(self, hid, actor, note, before, after, expect=None):
        """변경 한 줄(이전·적용 설정)을 해시 사슬 끝에 한 거래로 더한다. expect(판 번호)를 주면 그 번호로 써질 때만 쓴다
        (부재 기간 번호 = 판 번호. 쓰는 쪽은 저장소 잠금 하나 안이라 어긋나지 않지만, 어긋나면 쓰지 않고 멈춘다)."""
        with self.db:
            last = self.db.execute('SELECT version,digest FROM control_changes ORDER BY version DESC LIMIT 1').fetchone()
            version, previous = (last[0] + 1, last[1]) if last else (1, '0' * 64)
            if expect is not None and version != expect:
                raise RuntimeError('설정 변경 장부 판 번호 어긋남 · 다시 시도 필요')
            body = [version, hid, self.clock(), actor, note, canonical(before), canonical(after), previous]
            digest = hashlib.sha256(canonical(body).encode()).hexdigest()
            self.db.execute('INSERT INTO control_changes VALUES(?,?,?,?,?,?,?,?,?)', (*body, digest))

    def history(self, hid, limit=50):
        """가구 하나의 최근 변경 limit 건(최근 것부터)과 전체 건수. 펼치는 것은 보여 줄 행뿐이다(색인 hid,version).
        valid: 사슬을 이어서 확인(새 행만) + 보여 줄 행은 그때마다 자기 해시를 다시 잼 + 한 번 깨졌으면 계속 거짓."""
        if not self.broken:
            self._extend(self.checked)
        rows = self.db.execute('SELECT * FROM control_changes WHERE hid=? ORDER BY version DESC LIMIT ?', (hid, limit)).fetchall()
        if any(row_digest(row) != row[8] for row in rows):
            self.broken = True
        total = self.db.execute('SELECT COUNT(*) FROM control_changes WHERE hid=?', (hid,)).fetchone()[0]
        return {'valid': not self.broken, 'changes': [change_row(row) for row in rows], 'total': total}
