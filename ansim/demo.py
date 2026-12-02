"""발표용 긴급 샘플(합성 신호): 레이더 낙상 표시 뒤 움직임 없음 → 긴급.

원본 합성 자료와 원장은 바꾸지 않고, 지금 시간 줄에 시연 샘플 카드 하나를 더한다. 화면과 원장에 시연 샘플임을 적는다.
"""
FALL_MINUTE = 12   # 받은 시간 줄 안에서 레이더 낙상 표시가 켜진 분
STILL_NEED = 10    # 낙상 표시 뒤 이만큼 이어서 움직임이 없으면 긴급
KIND = 'fall_still'
TITLE = '낙상 신호 뒤 움직임 없음'


def still_after_fall(minutes, falls, need=STILL_NEED):
    """마지막 낙상 표시 분과 그 뒤로 이어진 움직임 없음('0') 분 수. 표시가 없거나 need 분보다 짧으면 None.
    minutes 는 분 활동(0~9, '.' 관측 불명), falls 는 낙상 표시('1' 켜짐). 관측 불명은 움직임 없음으로 세지 않고 거기서 끊는다."""
    if '1' not in falls:
        return None
    at = falls.rindex('1')
    after = minutes[at + 1:]
    still = len(after) - len(after.lstrip('0'))
    return (at, still) if still >= need else None


def sample_signal(fall_minute=FALL_MINUTE):
    """한 시간 줄 60분 샘플: 거실에서 가벼운 움직임 → 낙상 표시 분에 큰 움직임 한 번 → 뒤로 움직임 없음."""
    rest = 59 - fall_minute
    return {'minutes': '3' * fall_minute + '7' + '0' * rest,
            'falls': '0' * fall_minute + '1' + '0' * rest,
            'zones': 'L' * 60}


def activity(sample):
    """샘플 한 시간의 활동(시간 줄 activity 와 같은 0~100 눈금)."""
    minutes = sample['minutes']
    return round(sum(int(ch) for ch in minutes) * 100 / (9 * len(minutes)), 1)


def finding(sample, h, baseline):
    """샘플 신호를 규칙(still_after_fall)으로 판정한 긴급 카드 내용. 규칙에 걸리지 않으면 None."""
    hit = still_after_fall(sample['minutes'], sample['falls'])
    if hit is None:
        return None
    at, still = hit
    clock = f'{h % 24:02d}:{at:02d}'
    return {'kind': KIND, 'color': 'red', 'risk': 100, 'title': TITLE,
            'reason': f'레이더 낙상 감지 {clock} · 뒤 움직임 없음 {still}분 · 시연 샘플',
            # 원장·화면 자료는 키 순서로 저장되므로 카드 아랫줄(앞 두 항목)이 낙상 감지 · 뒤 움직임 없음이 되게 이름을 고른다.
            'evidence': {'낙상 감지': clock, '뒤 움직임 없음': f'{still}분', '신호': '시연 샘플 · 합성',
                         '판정 기준': f'낙상 뒤 {STILL_NEED}분 이상 움직임 없음'},
            'unknown': '사람 확인 전 낙상·도움 필요 여부 확정 불가',
            'baseline': baseline, 'demo': True, 'source': 'demo',
            'sample': {**sample, 'fall_minute': at, 'still': still}}


def pick_household(households, cards):
    """샘플 가구: 열린 카드가 없는 가구 가운데 나이대가 가장 높고 번호가 작은 곳. 없으면 열린 긴급 카드가 없는 가구."""
    order = sorted(households, key=lambda house: (-int(house['age_band'][:2]), house['hid']))
    open_cards = [c for c in cards if c['state'] != 'closed']
    for busy in ({c['hid'] for c in open_cards}, {c['hid'] for c in open_cards if c['color'] == 'red'}):
        for house in order:
            if house['hid'] not in busy:
                return house['hid']
    return order[0]['hid']
