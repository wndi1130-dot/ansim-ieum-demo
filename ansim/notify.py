"""긴급 카드 문자 알림 모의(실제 발송 없음)와 2차 담당자 재발송 판정.

시간은 시연 시계 분(2026-01-01 00:00부터 센 분)으로만 받는다. 시계를 읽지 않는 순수 함수라 시험에서 시각을 그대로 넣는다.
번호는 모두 가린 시연용 번호다. 전화 걸리는 번호·링크를 만들지 않는다.
"""
from datetime import datetime, timedelta

START = datetime(2026, 1, 1)
# 1차 문자 뒤 이 시간(시연 시계 분) 안에 담당자 확인이 없으면 2차 담당자에게 다시 보낸다(모의). data/settings.json 의 escalate_minutes 가 앞선다.
ESCALATE_MIN = 15
STAFF = {'first': ('1차 담당자', '010-****-1001'), 'second': ('2차 담당자', '010-****-1002')}


def label(minute):
    """화면용 짧은 시각(예: 2/11 15:15)."""
    d = START + timedelta(minutes=minute)
    return f'{d.month}/{d.day} {d.hour:02d}:{d.minute:02d}'


def stamp(minute):
    """원장용 분 단위 시각(예: 2026-02-11T15:15)."""
    return (START + timedelta(minutes=minute)).isoformat(timespec='minutes')


def household_phone(hid):
    """합성 가구 연락처: 가운데를 가린 시연용 번호."""
    return f'010-****-{hid:04d}'


def due(sent, now, limit=ESCALATE_MIN):
    """1차 문자(sent 분) 뒤 limit 분이 지났는가. 정확히 limit 분이면 기한이 지난 것으로 본다."""
    return now - sent >= limit


def message(name, title, hour, at, level, limit=ESCALATE_MIN):
    """문자 알림 모의 한 건. hour 는 카드 시간 줄, at 은 보낸 시연 시계 분."""
    to, number = STAFF[level]
    when = label(hour * 60)
    if level == 'first':
        text = f'[안심리듬 이음 · 시연] {name} 긴급 · {title} · {when} · 확인 필요'
    else:
        text = f'[안심리듬 이음 · 시연] {name} 긴급 {limit}분 미확인 · {title} · {when} · 2차 확인 필요'
    return {'level': level, 'to': to, 'number': number, 'at': at, 'text': text}


def escalation(card, now, limit=ESCALATE_MIN):
    """확인 전(new) 빨강 카드의 1차 문자가 limit 분 안에 확인되지 않았으면 2차 담당자 재발송 기록 하나, 아니면 None.
    재발송 시각은 판정한 시각이 아니라 기한 시각(1차 + limit 분)이다. 한 카드에 한 번만 보낸다.
    문자에 적는 사건 시각은 1차 문자를 낸 시간 줄(alert_h, 없으면 카드 시작 시각)이다."""
    sms = card.get('sms') or []
    if card.get('color') != 'red' or card.get('state') != 'new' or not sms or any(s['level'] == 'second' for s in sms):
        return None
    sent = sms[0]['at']
    if not due(sent, now, limit):
        return None
    return message(f"가구 {card['hid']:02d}", card['title'], card.get('alert_h', card['first_h']), sent + limit, 'second', limit)
