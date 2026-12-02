"""담당자 한 명의 명시적 상태 전이와 모의 처리."""
from enum import Enum

CALL_RESULTS = ('응답', '무응답', '거절', '청취 어려움', '기술 실패', '사람 연결 필요')
ACTIONS = ('방문 요청 모의', '보호자 연락 모의', '긴급 연계 모의', '추가 확인 계획 모의')
RESULTS = ('모의 조치 기록 완료', '후속 확인 계획 기록', '장비 점검 모의 완료')
DECISIONS = ('직접 확인 필요', '방문 확인 필요', '추가 관찰 계획', '긴급 연계 확인')
# 긴급(빨강) 짧은 처리: 확인 → 연락 → 자유 메모 → 결과 둘 중 하나(조치 필요면 모의 조치) → 닫기
CONTACTS = ('안부전화 모의', '직접 확인 모의')
OUTCOMES = ('이상 없음 · 원상 복귀', '조치 필요')
MEMO_MAX = 300
# 한 카드에 남길 수 있는 메모 수. 메모는 카드 JSON 에 함께 저장·조회되므로 끝없이 늘지 않게 묶는다.
NOTES_MAX = 20
# 값을 받는 동작과 그 값의 허용 목록. 여기 없는 동작(claim·call·equipment_check·close)은 값을 쓰지 않는다.
VALUE_ACTIONS = {'call_result': CALL_RESULTS, 'judge': DECISIONS, 'act': ACTIONS, 'record': RESULTS,
                 'contact': CONTACTS, 'resolve': OUTCOMES}
STATES = {'new': '새 카드', 'review': '확인 중', 'calling': '안부전화 모의 진행',
          'called': '안부전화 결과', 'judged': '담당자 판단 완료', 'acted': '모의 조치 완료',
          'recorded': '결과 기록 완료', 'closed': '닫힘', 'equipment': '장비 점검 중',
          'contacted': '연락 완료', 'noted': '메모 기록', 'restored': '원상 복귀',
          'needs_action': '조치 필요', 'handled': '모의 조치 기록'}
# 이미 확인한 카드가 더 위험해져 확인 전(new)으로 돌아온 경우의 화면 상태 이름. 상태 값은 new 그대로라 확인 단추가 다시 나온다.
RECONFIRM = '긴급도 상승 · 다시 확인 필요'


class Episode(Enum):
    """같은 가구·같은 종류의 가장 최근 카드와 새 판단의 관계."""
    CONTINUE = '같은 사건 지속'
    NEW = '새 사건'
    ESCALATE = '긴급도 상승'


RANK = {'gray': 0, 'yellow': 1, 'red': 2}
COLOR_NAMES = {'gray': '회색', 'yellow': '노랑', 'red': '빨강'}
# 같은 종류 판단이 이 시간(시간 줄 수) 안에 이어지면 같은 사건. 장기 변화(drift)·누워 지냄(m_rest)은 하루 단위로 본다.
MERGE_HOURS = {'drift': 25, 'm_rest': 12}


def episode(card, finding, h):
    """가장 최근 카드(card, 없으면 None)와 시간 줄 h 의 새 판단(finding)의 관계. 시계를 읽지 않는 순수 함수.
    닫힌 카드·되돌린 시연 샘플 뒤이거나 이어 붙는 시간을 넘으면 새 사건, 이어지는데 색이 더 높으면 긴급도 상승, 아니면 같은 사건 지속."""
    if card is None or card['state'] == 'closed' or card.get('archived') or h - card['last_h'] > MERGE_HOURS.get(finding['kind'], 1):
        return Episode.NEW
    return Episode.ESCALATE if RANK[finding['color']] > RANK[card['color']] else Episode.CONTINUE


def extend(card, finding, h):
    """같은 사건 지속: 같거나 높은 색이면 새 판단 내용으로 바꾸고, 낮은 색이면 높은 쪽 판단을 그대로 둔다(빨강→노랑 낮춤 없음)."""
    c = {**card, **finding} if RANK[finding['color']] >= RANK[card['color']] else dict(card)
    c['last_h'] = h
    return c


def escalate(card, finding, h):
    """긴급도 상승: 높은 색 판단으로 바꾸고 상승 기록을 더한다. 담당자가 이미 확인한 카드는 확인 전(new)으로 되돌려 다시 확인을 받는다."""
    c = {**card, **finding, 'last_h': h}
    c['escalations'] = [*card.get('escalations', []), {'h': h, 'from': card['color'], 'to': finding['color']}]
    if card['state'] != 'new':
        c.update(state='new', human_confirmed=False, reconfirm=True)
    return c


def state_label(card):
    """화면 상태 이름. 다시 확인이 필요한 new 카드는 새 카드와 구별한다."""
    return RECONFIRM if card['state'] == 'new' and card.get('reconfirm') else STATES[card['state']]


def memo_text(value):
    """담당자 자유 메모: 앞뒤 공백을 뺀 1~MEMO_MAX 자, 줄바꿈 말고 제어 문자 없음."""
    text = value.strip() if isinstance(value, str) else ''
    if not 1 <= len(text) <= MEMO_MAX or any(ord(ch) < 32 and ch != '\n' for ch in text):
        raise ValueError(f'메모 1~{MEMO_MAX}자 필요')
    return text


def transition(card, action, value=None):
    c = dict(card)
    state = c['state']
    confirmed = bool(c.get('human_confirmed'))
    if action == 'claim' and state == 'new':
        c['state'] = 'equipment' if c['color'] == 'gray' else 'review'
        c['human_confirmed'] = True
        c.pop('reconfirm', None)
    elif action == 'call' and state == 'review' and c.get('human_confirmed'):
        c['state'] = 'calling'
    elif action == 'call_result' and state == 'calling' and value in CALL_RESULTS:
        c.update(state='called', call_result=value)
    elif action == 'judge' and state == 'called' and value in DECISIONS and c.get('human_confirmed'):
        c.update(state='judged', decision=value)
    elif action == 'act' and state == 'judged' and c.get('human_confirmed') and value in ACTIONS:
        c.update(state='acted', simulated_action=value)
    elif action == 'equipment_check' and state == 'equipment' and c.get('human_confirmed'):
        c.update(state='acted', simulated_action='장비 점검 모의')
    elif action == 'record' and state == 'acted' and value in RESULTS:
        c.update(state='recorded', result=value)
    elif action == 'contact' and state == 'review' and c['color'] == 'red' and confirmed and value in CONTACTS:
        c.update(state='contacted', contact=value)
    elif action == 'note' and state in ('contacted', 'noted') and confirmed:
        if len(c.get('notes', [])) >= NOTES_MAX: raise ValueError(f'메모는 카드당 {NOTES_MAX}개까지')
        c.update(state='noted', notes=[*c.get('notes', []), memo_text(value)])
    elif action == 'resolve' and state == 'noted' and confirmed and c.get('notes') and value in OUTCOMES:
        c.update(state='restored' if value == OUTCOMES[0] else 'needs_action', outcome=value)
    elif action == 'act' and state == 'needs_action' and confirmed and value in ACTIONS:
        c.update(state='handled', simulated_action=value)
    elif action == 'close' and state in ('recorded', 'restored', 'handled'):
        c['state'] = 'closed'
    else:
        raise ValueError('허용되지 않은 상태 전이 · 담당자 확인과 앞 단계 필요')
    return c


def ledger_reason(card, action, value):
    """처리 한 번의 원장 사유(전이를 마친 card 기준, 순수 함수). 메모는 검사를 거친 마지막 메모,
    값을 받는 동작은 허용 목록 안의 값, 그 밖(값이 없는 동작·목록 밖 값)은 카드 근거. 요청이 붙인 임의 문자열은 원장에 들어가지 않는다."""
    if action == 'note' and card.get('notes'):
        return card['notes'][-1]
    return value if value in VALUE_ACTIONS.get(action, ()) else card['reason']
