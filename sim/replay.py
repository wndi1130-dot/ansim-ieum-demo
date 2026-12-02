"""수신 전용 포트에만 합성 자료를 보내는 내부 시뮬레이터."""
from enum import Enum
import http.client
import json
import logging
import threading
import time

LOG = logging.getLogger('ansim')
# 합성 수신 연결이 응답 없이 끊길 때(윈도우 loopback WinError 10060 실측 1회) 같은 묶음을 다시 보내는 간격(초).
# 수신(store.ingest)은 이미 받은 시간 줄을 건너뛰므로 같은 묶음을 다시 보내도 두 번 세지 않는다.
RETRY_DELAYS = (0.5, 1.5)


class Playback(Enum):
    """시연 시계 재생 상태. 값은 화면 이름. 상태는 이 열거 하나로만 정한다."""
    PLAYING = '재생'
    PAUSED = '멈춤'
    SEEKING = '이동 중'
    FAILED = '실패'
    STOPPING = '끝내는 중'


SPEEDS = (1, 6, 24)
SEEK_FAILED = '시각 이동 실패 · 다시 이동이나 처음으로 필요'
FEED_FAILED = '합성 입력 중단 · 서버 로그와 수신 상태 확인 필요'


class Replay:
    """시연 시계. 상태를 바꾸는 일은 모두 control 잠금 안에서 한다(서버의 시계·시연 명령과 1초마다 도는 재생이 같은 잠금을 쓴다)."""
    def __init__(self, store, port, token, connect=None, sleep=time.sleep, retry_delays=RETRY_DELAYS):
        self.store, self.port, self.token = store, port, token
        # 연결 만들기·기다리기는 주입할 수 있다(시험에서 끊기는 연결을 흉내 냄).
        self.connect = connect or (lambda: http.client.HTTPConnection('127.0.0.1', self.port, timeout=300))
        self.sleep, self.retry_delays = sleep, tuple(retry_delays)
        self._state = Playback.PAUSED
        self.speed = 1
        self.error = None
        self.stop = threading.Event()
        self.control = threading.RLock()
        self.thread = threading.Thread(target=self.loop, name='demo-clock', daemon=True)

    @property
    def state(self):
        return Playback.STOPPING if self.stop.is_set() else self._state

    @property
    def running(self):
        return self.state is Playback.PLAYING

    @property
    def busy(self):
        return self.state is Playback.SEEKING

    def send_until(self, target):
        while self.store.cursor < target:
            end = min(target,self.store.cursor+max(1, min(24, 1440 // len(self.store.hids))))
            rows = [self.store.rows[(hid,h)] for h in range(self.store.cursor+1,end+1) for hid in self.store.hids]
            self.post(rows)

    def post(self, rows):
        """묶음 하나를 수신 포트로 보낸다. 연결이 끊기거나 응답 없이 끝나면 정한 간격으로 같은 묶음을 다시 보내고,
        끝내 안 되면 마지막 오류를 올린다. 수신이 거절한 답(200 아님)은 다시 보내도 같으므로 바로 실패로 본다."""
        body = json.dumps({'rows':rows})
        headers = {'Content-Type':'application/json','Authorization':'Bearer '+self.token}
        for attempt, delay in enumerate((*self.retry_delays, None), start=1):
            # 28일째(672시)부터는 묶음마다 규칙·모델 판정이 돌아 부하가 큰 컴퓨터에서 60초를 넘길 수 있다(실측 39초 · CPU 100%).
            connection = self.connect()
            try:
                connection.request('POST','/api/ingest',body,headers)
                response = connection.getresponse(); response.read()
            except (OSError, http.client.HTTPException):
                if delay is None or self.stop.is_set(): raise
                LOG.warning('합성 수신 연결 끊김 · %s초 뒤 같은 묶음 다시 보냄(%d번째)', delay, attempt)
                self.sleep(delay)
                continue
            finally:
                connection.close()
            if response.status!=200: raise RuntimeError('합성 수신 실패: '+str(response.status))
            return

    def play(self):
        """멈춤·실패에서 재생. 실패 안내는 지운다."""
        with self.control:
            if self._state in (Playback.PAUSED, Playback.FAILED):
                self._state, self.error = Playback.PLAYING, None

    def pause(self):
        """재생 중이면 멈춤. 실패는 다음 이동·재생까지 그대로 보인다."""
        with self.control:
            if self._state is Playback.PLAYING:
                self._state = Playback.PAUSED

    def set_speed(self, speed):
        if type(speed) is not int or speed not in SPEEDS: raise ValueError('시계 명령 확인 필요')
        with self.control:
            self.speed = speed

    def seek(self,target):
        """새 회차를 열고 target 시간 줄까지 받는다. 끝나면 멈춤, 도중에 실패하면 실패 상태로 두고 예외를 다시 던진다."""
        with self.control:
            if type(target) is not int or not 0<=target<2160: raise ValueError('90일 안 시각 선택 필요')
            self._state, self.error = Playback.SEEKING, None
            try:
                # 처음 상태 사본을 쓸 수 있으면 복사(빠름), 아니면 새 회차를 열어 처음부터 다시 계산한다.
                if not self.store.restore_baseline(target): self.store.new_run()
                self.send_until(target)
            except Exception:
                self._state, self.error = Playback.FAILED, SEEK_FAILED
                raise
            else:
                self._state = Playback.PAUSED
            finally:
                self.store.revision+=1

    def finish(self):
        """서버 종료: 재생 스레드를 멈춘다. 이 뒤 상태는 끝내는 중."""
        self.stop.set()

    def loop(self):
        while not self.stop.wait(1):
            with self.control:
                if self.state is not Playback.PLAYING: continue
                try:
                    self.send_until(min(2159,self.store.cursor+self.speed))
                    if self.store.cursor==2159: self._state=Playback.PAUSED
                except Exception:
                    LOG.exception('합성 입력 중단')
                    self._state, self.error = Playback.FAILED, FEED_FAILED

    def status(self):
        state = self.state
        return {'running':state is Playback.PLAYING,'speed':self.speed,'busy':state is Playback.SEEKING,'error':self.error,
                'state':state.name.lower(),'state_label':state.value}
