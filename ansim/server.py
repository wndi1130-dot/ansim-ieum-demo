"""외부 연결 없는 담당자 웹 서버와 분리된 내부 수신 서버."""
from datetime import datetime
from enum import Enum
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import SimpleCookie
import hmac
import io
import ipaddress
import json
import logging
from logging.handlers import RotatingFileHandler
import math
import os
import re
from pathlib import Path
import secrets
import socket
import sqlite3
import threading
import time
from urllib.parse import urlsplit, parse_qs

from .store import Store, ROOT, encode, raw_sample, DATASET, StaleRun, space_short
from .startup_cache import restore_archive, CACHE
from .decisions import Advisor
from .control import default_config, fields as control_fields
from sim.replay import Replay, Playback, FEED_FAILED

LOG = logging.getLogger('ansim')

# 세션·로그인 실패 표: 주기 점검(WATCH_SECONDS)과 로그인 때 끝난 것을 지우고, 상한을 넘으면 오래된 것부터 지운다.
SESSION_SECONDS = 8 * 3600
SESSION_LIMIT = 500
ATTEMPT_WINDOW = 60
ATTEMPT_MAX = 8
ATTEMPT_LIMIT = 1000
WATCH_SECONDS = 15
# 공개 주소 보호: 연결 하나의 읽기·쓰기 기한(멈춘 연결이 스레드를 붙잡지 않게), 처리 요청 본문 상한(내부 수신만 크게),
# 실시간 알림(SSE) 연결 수 — 세션 하나에 SSE_PER_SESSION 개, 서버 전체 ANSIM_SSE_MAX 개(기본 64).
SOCKET_TIMEOUT = 60
PUBLIC_BODY_MAX = 64_000
INGEST_BODY_MAX = 2_000_000
SSE_PER_SESSION = 3
SSE_LIMIT = 64
# 작업 자리: 연결 하나 = 작업 스레드 하나(HTTP/1.0). 스레드를 만들기 전에 자리를 잡고(ANSIM_HTTP_MAX, 기본 96), 실시간 알림은
# RESERVED_SLOTS 만큼 일반 요청 자리를 늘 남긴다. 요청 줄·머리글·본문은 ANSIM_READ_DEADLINE_SEC(기본 20초) 안에 다 와야 한다
# (받을 때마다 남은 시간을 소켓 기한으로 걸어 조금씩 보내는 연결도 끊음 — SOCKET_TIMEOUT 은 한 번 읽기·쓰기 기한이라 이것만으로는 못 막음).
HTTP_SLOTS = 96
RESERVED_SLOTS = 32
READ_DEADLINE = 20
BUSY_BODY = json.dumps({'error': '요청 많음 · 잠시 후 다시'}, ensure_ascii=False).encode('utf-8')
# 공용 시연의 초기화 성격 명령(사람 명령 셋은 공용 간격 하나를 같이 쓴다)과 자동 초기화: 명령 → 화면·원장 이유
RESETS = {'seek': '시각 이동', 'reset': '시계 처음으로', 'demo_reset': '시연 샘플 되돌리기', 'auto_reset': '공용 시연 자동 초기화'}
# 처음으로·자동 초기화가 가구 설정(감도·장비 칸과 부재 기간)을 되돌릴 때 설정 변경 장부에 남기는 누가·이유(초기화 종류마다 실제 사유)
RESET_SETTINGS = {'reset': ('담당자', '처음으로 · 기본 설정으로'),
                  'auto_reset': ('공용 시연', '공용 시연 자동 초기화 · 기본 설정으로')}
RUN_ACTIONS = ('seek', 'reset', 'auto_reset')   # 새 회차를 여는 명령(저장 공간 기준을 먼저 본다)
# 운영 중 장애(/health degraded): 저장 실패 · 저장 공간 부족 · 자동 초기화 실패 · 합성 입력 중단. 이 순서로 보인다.
FAULT_KINDS = ('storage', 'storage_space', 'auto_reset', 'feed')
SPACE_SHORT = '저장 공간 부족 · 새 회차 만들기 멈춤 · 운영자 확인 필요'
AUTO_RESET_RETRY = 300   # 자동 초기화가 실패하면 이만큼(초) 뒤 다시
PROBE_SECONDS = 60       # 장애가 없을 때 가벼운 쓰기 확인 간격(장애가 있으면 점검마다)
VERIFY_SECONDS = 600     # 설정 변경 장부 전체 사슬 다시 검사 간격
MIN_FREE_MB = 256        # 남은 디스크가 이보다 적으면 새 회차를 만들지 않는다(ANSIM_MIN_FREE_MB)
MAX_DB_MB = 2048         # DB(본문+WAL) 가 이만큼이면 새 회차를 만들지 않는다(ANSIM_MAX_DB_MB, 0 은 끔)


class Readiness(Enum):
    """시연 준비 상태(/health 의 status). 상태는 이 열거 하나로만 정한다."""
    PREPARING = 'preparing'
    READY = 'ready'
    FAILED = 'failed'


# 준비 단계(/health 의 step): 시작 캐시 풀기 · 합성 자료 열기(없으면 만들기) · 첫 재생(시작 시각까지 받기)
PREPARE_STEPS = ('cache', 'data', 'replay')
PREPARE_RETRY = 5   # 준비 중 답의 Retry-After(초)
UNREADY = {Readiness.PREPARING: '시연 준비 중', Readiness.FAILED: '시연 준비 실패 · 운영자 확인 필요'}


def health_reply(readiness, step, faults=()):
    """/health 답(HTTP 상태 · 본문 · 머리글). 준비 완료이고 운영 중 장애(faults)가 없을 때만 200.
    준비 중·실패는 503(RFC 9110 15.6.4 '지금은 요청을 처리할 수 없음'): 배포 곳 상태 확인(Dockerfile HEALTHCHECK 의 urlopen,
    부하 분산기·k8s readiness)은 2xx 가 아니면 아직 못 받는 곳으로 본다. 500 은 요청 하나의 처리 실패라 상태 확인 답으로 쓰지 않는다.
    준비 중은 다시 볼 때(Retry-After)를 알리고, 실패는 기다려도 낫지 않아 알리지 않는다. 본문은 상태·단계·장애 종류 이름만(까닭은 서버 로그에만).
    준비를 마친 뒤 저장·초기화·합성 입력이 실패하면 503 degraded(장애 종류) — 복구를 확인하면 다시 200."""
    if readiness is Readiness.READY:
        if faults: return 503,{'status':'degraded','faults':list(faults),'synthetic':True},{}
        return 200,{'status':'ready','synthetic':True},{}
    headers={'Retry-After':str(PREPARE_RETRY)} if readiness is Readiness.PREPARING else {}
    return 503,{'status':readiness.value,'step':step,'synthetic':True},headers


class Refused(Exception):
    """지금 받을 수 없는 시계·시연 명령: HTTP 상태 · 안내 · 다시 해 볼 때까지 남은 초(없으면 None)."""
    def __init__(self, status, error, wait=None):
        super().__init__(error)
        self.status, self.error, self.wait = status, error, wait


def local_sender(address):
    return address in ('127.0.0.1','::1')


HANGUL=re.compile('[가-힣]')
INPUT_ERROR='입력 항목 확인 필요'


def public_error(error):
    """처리 요청 400 답 문구. 우리 코드가 낸 한국어 안내(ValueError)만 그대로 보이고,
    파이썬 내부 영어 문구(숫자 변환·JSON 해석 등)와 그 밖의 오류는 고정 안내로 바꾼다."""
    text=str(error) if isinstance(error,ValueError) else ''
    return text if HANGUL.search(text) else INPUT_ERROR


def web_port(port=None, environ=None):
    """웹 포트: 직접 준 값 → 호스팅이 정해 주는 PORT → ANSIM_PORT → 18765(Dockerfile HEALTHCHECK 와 같은 순서). 빈 값은 없는 것으로 본다."""
    env=os.environ if environ is None else environ
    return int(port if port is not None else env.get('PORT') or env.get('ANSIM_PORT') or '18765')


def client_key(peer, headers, environ=None):
    """로그인 실패를 셀 방문자 주소. Fly 위(FLY_APP_NAME 있음)에서는 Fly 프록시가 넣는 Fly-Client-IP 가 올바른 주소일 때 그것을,
    그 밖에는 연결 주소(peer)를 쓴다. Fly 밖에서는 머리글을 믿지 않는다(누구나 넣을 수 있어 제한을 비켜 갈 수 있음)."""
    env=os.environ if environ is None else environ
    if env.get('FLY_APP_NAME'):
        try: return str(ipaddress.ip_address((headers.get('Fly-Client-IP') or '').strip()))
        except ValueError: pass
    return peer


def to_int(value):
    """요청 값(쿼리·JSON)을 정수로. 못 바꾸면 고정 안내 — 파이썬 변환 오류 원문(invalid literal … 입력값)은 돌려주지 않는다. 참·거짓은 받지 않는다."""
    if isinstance(value,bool): raise ValueError('숫자 입력 필요')
    try: return int(value)
    except (TypeError,ValueError): raise ValueError('숫자 입력 필요') from None


def body_limit(receiver):
    """처리 요청 본문 상한(바이트). 내부 수신(합성 시간 줄 묶음)만 크고, 공개 포트는 로그인·카드 처리 크기면 충분하다."""
    return INGEST_BODY_MAX if receiver else PUBLIC_BODY_MAX


def env_int(name, default, environ=None):
    """0 이상 정수 환경변수. 비었으면 default, 정수가 아니면 시작하지 않는다."""
    value=(os.environ if environ is None else environ).get(name,'').strip()
    if not value: return default
    if not (value.isascii() and value.isdigit()): raise ValueError(f'{name} 0 이상 정수 필요')
    return int(value)


def http_limits(environ=None):
    """작업 자리 수 · 실시간 알림 상한 · 읽기 기한(초). 실시간 알림은 RESERVED_SLOTS 만큼 일반 요청(로그인·조회·/health) 자리를 남긴다."""
    slots=env_int('ANSIM_HTTP_MAX',HTTP_SLOTS,environ)
    if slots<=RESERVED_SLOTS: raise ValueError(f'ANSIM_HTTP_MAX {RESERVED_SLOTS} 초과 필요')
    deadline=env_int('ANSIM_READ_DEADLINE_SEC',READ_DEADLINE,environ)
    if deadline<1: raise ValueError('ANSIM_READ_DEADLINE_SEC 1 이상 필요')
    return {'slots':slots,'streams':min(env_int('ANSIM_SSE_MAX',SSE_LIMIT,environ),slots-RESERVED_SLOTS),'read_deadline':deadline}


def storage_error(error):
    """운영 장애로 셀 저장 실패인가: SQLite 오류와 파일·디스크 오류(OSError). 상대가 연결을 끊은 것(ConnectionError)·기한 초과는 뺀다."""
    if isinstance(error,sqlite3.Error): return True
    return isinstance(error,OSError) and not isinstance(error,(ConnectionError,TimeoutError))


def refuse_busy(sock):
    """작업 자리가 없을 때: 스레드를 만들지 않고 짧은 503 을 쓴 뒤 쓰기 쪽을 닫는다. 이미 들어온 요청 바이트를 잠깐 비워
    닫을 때 연결 재설정(RST)으로 답이 사라지지 않게 한다. 받는 쪽 스레드(accept)를 오래 붙잡지 않게 기한은 짧게."""
    head=('HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json; charset=utf-8\r\n'
          f'Content-Length: {len(BUSY_BODY)}\r\nRetry-After: 2\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n').encode('ascii')
    try:
        sock.settimeout(.5)
        sock.sendall(head+BUSY_BODY)
        sock.shutdown(socket.SHUT_WR)
        sock.settimeout(.05)
        sock.recv(65536)
    except OSError: pass


def reset_wait(last, now, interval):
    """마지막 사람 초기화(last 초) 뒤 공용 간격(interval 초)까지 남은 초(올림). 0 이면 지금 가능, interval 0 은 간격 없음."""
    if last is None or interval<=0: return 0
    return max(0,math.ceil(last+interval-now))


def default_changes(config):
    """지금 가구 설정을 기본 설정으로 되돌리는 변경 목록(순수 함수). 이미 기본이면 빈 목록."""
    base={(f['target'],f['field']):f['value'] for f in control_fields(default_config())}
    now={(f['target'],f['field']):f['value'] for f in control_fields(config)}
    return [{'target':t,'field':k,'value':base[t,k]} for (t,k) in base if (t,k) in now and now[t,k]!=base[t,k]]


def idle_due(last_seen, now, minutes):
    """마지막 담당자 요청(last_seen 초) 뒤 minutes 분이 지났는가. minutes 0 은 끔, last_seen None 은 자동 초기화 뒤 아직 아무도 안 옴."""
    return minutes>0 and last_seen is not None and now-last_seen>=minutes*60


def prune_sessions(sessions, now, limit):
    """끝난 세션(끝 시각 ≤ now)을 지우고, limit 개를 넘으면 가장 먼저 끝나는 세션부터 지운다."""
    for key in [k for k,end in sessions.items() if end<=now]: del sessions[key]
    for key in sorted(sessions,key=sessions.get)[:max(0,len(sessions)-limit)]: del sessions[key]


def prune_attempts(attempts, now, limit, window=ATTEMPT_WINDOW):
    """주소별 로그인 실패 시각에서 window 초 지난 것을 지우고, 주소가 limit 개를 넘으면 마지막 실패가 가장 오래된 주소부터 지운다."""
    for address in list(attempts):
        recent=[t for t in attempts[address] if now-t<window]
        if recent: attempts[address]=recent
        else: del attempts[address]
    for address in sorted(attempts,key=lambda a:attempts[a][-1])[:max(0,len(attempts)-limit)]: del attempts[address]


class ReadTimeout(Exception):
    """요청 읽기 전체 기한이 지남(조금씩 보내거나 멈춘 연결). 답 없이 닫는다."""


class DeadlineIO(io.RawIOBase):
    """요청 읽기 전체 기한: 받을 때마다 남은 시간을 그 소켓의 기한으로 건다. 조금씩 보내도 전체 기한을 넘지 못하고,
    기다리는 쪽 스레드 안에서 끝나므로 다른 스레드가 소켓을 끊어 깨울 필요가 없다(윈도에서는 그렇게 해도 대기가 안 풀림)."""
    def __init__(self, conn):
        super().__init__()
        self.conn=conn

    def readable(self):
        return True

    def readinto(self, buffer):
        conn=self.conn
        if conn.deadline is not None:
            left=conn.deadline-conn.clock()
            if left<=0: raise TimeoutError('요청 읽기 기한 지남')
            conn.sock.settimeout(left if conn.base is None else min(conn.base,left))
        return conn.sock.recv_into(buffer)


class Deadline:
    """받은 연결 소켓의 대리: 읽기(makefile 'rb')에만 전체 기한을 걸고 나머지는 원래 소켓에 맡긴다.
    done() 뒤에는 기한 없이 처리기가 정한 소켓 기한(base)으로 돌아간다."""
    def __init__(self, sock, deadline, clock):
        self.sock=sock; self.deadline=deadline; self.clock=clock; self.base=sock.gettimeout()

    def settimeout(self, value):
        self.base=value; self.sock.settimeout(value)

    def makefile(self, mode='r', buffering=None, **options):
        if mode=='rb': return io.BufferedReader(DeadlineIO(self),buffering if buffering and buffering>0 else io.DEFAULT_BUFFER_SIZE)
        return self.sock.makefile(mode,buffering,**options)

    def done(self):
        self.deadline=None; self.sock.settimeout(self.base)

    def __getattr__(self, name):
        return getattr(self.sock,name)


class DemoServer(ThreadingHTTPServer):
    """연결마다 작업 스레드 하나. 스레드를 만들기 전에 자리(slots)를 잡고, 자리가 없으면 스레드 없이 바로 503 으로 거절한다.
    요청 줄·머리글·본문은 받은 때부터 read_deadline 초 안에 다 와야 한다(Deadline). 처리기가 다 읽으면 read_done 으로 기한을 푼다
    (GET 은 머리글, POST 는 본문까지 — 그 뒤 오래 답하는 실시간 알림은 기한 없음). 기한은 실제 시간(clock 기본 time.monotonic)."""
    daemon_threads=True
    allow_reuse_address=True

    def __init__(self, address, handler, slots=HTTP_SLOTS, read_deadline=READ_DEADLINE, clock=time.monotonic):
        self.capacity=slots; self.slots=threading.BoundedSemaphore(slots)
        self.read_deadline=read_deadline; self.clock=clock
        self.used=0; self.refused=0; self.count_lock=threading.Lock()
        super().__init__(address,handler)

    def in_use(self):
        """지금 잡힌 작업 자리 수."""
        with self.count_lock: return self.used

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            with self.count_lock: self.refused+=1
            refuse_busy(request)
            self.shutdown_request(request)
            return
        with self.count_lock: self.used+=1
        conn=Deadline(request,self.clock()+self.read_deadline,self.clock)
        try: super().process_request(conn,client_address)
        except BaseException:   # 스레드를 못 띄움(자원 부족): 자리를 돌려주고 연결을 닫는다
            self.release(); self.shutdown_request(conn)
            raise

    def process_request_thread(self, request, client_address):
        try: super().process_request_thread(request,client_address)
        finally: self.release()

    def release(self):
        with self.count_lock: self.used-=1
        self.slots.release()

    def read_done(self, request):
        """요청을 다 읽었다: 읽기 기한을 푼다(처리기 소켓 기한으로 돌아감)."""
        if isinstance(request,Deadline): request.done()


class Faults:
    """운영 중 장애 종류(FAULT_KINDS). 실패를 적고, 그 종류가 다시 되는 것을 확인했을 때만 지운다. /health 가 읽는다."""
    def __init__(self):
        self.lock=threading.Lock(); self.active=set()

    def fail(self, kind):
        """장애를 적는다. 새로 생긴 장애면 True(기록은 처음 한 번만 남기게)."""
        if kind not in FAULT_KINDS: raise ValueError('장애 종류 확인 필요')
        with self.lock:
            new=kind not in self.active; self.active.add(kind)
        return new

    def ok(self, kind):
        """다시 됨: 장애를 지운다. 있었으면 True."""
        with self.lock:
            had=kind in self.active; self.active.discard(kind)
        return had

    def kinds(self):
        with self.lock: return [kind for kind in FAULT_KINDS if kind in self.active]


class Application:
    def __init__(self, folder=None, host=None, port=None, ingest_port=None, password=None, startup_cache=True, clock=time.monotonic, prepare=True):
        """prepare 면 여기서 캐시·자료까지 준비한다. False 면 포트만 열어 두고 serve 로 /health 를 먼저 답한 뒤 start 에서 준비한다."""
        self.folder=Path(folder or os.environ.get('ANSIM_DATA_DIR',str(ROOT/'data/runtime')))
        if not self.folder.is_absolute(): self.folder=ROOT/self.folder
        self.folder.mkdir(parents=True,exist_ok=True)
        self.host=host if host is not None else os.environ.get('ANSIM_HOST','127.0.0.1')
        # 호스팅이 정해 주는 PORT 가 있으면 그것을 먼저 쓴다.
        self.port=web_port(port)
        self.ingest_port=int(ingest_port if ingest_port is not None else os.environ.get('ANSIM_INGEST_PORT','18766'))
        self.password=password if password is not None else os.environ.get('ANSIM_PASSWORD','')
        # 공개 배포(fly.toml 의 ANSIM_PUBLIC=1)는 비밀번호 없이 열지 않는다. 비밀 설정을 빠뜨린 배포는 포트를 열기 전에 멈춰 로그로 드러난다.
        if os.environ.get('ANSIM_PUBLIC','0')=='1' and not self.password:
            raise ValueError('공개 배포(ANSIM_PUBLIC=1)는 ANSIM_PASSWORD 필요 · fly secrets set ANSIM_PASSWORD=…')
        self.secure_cookie=os.environ.get('ANSIM_COOKIE_SECURE','0')=='1'
        limits=http_limits()
        self.streams={}; self.stream_limit=limits['streams']   # 세션별 열린 실시간 알림 수(session_lock 으로 지킴)
        # 운영 중 장애와 저장 공간 기준(/health degraded · 새 회차 거절). 자동 초기화 재시도·쓰기 확인·장부 전체 검사 시각은 clock 초.
        self.faults=Faults()
        self.min_free_mb=env_int('ANSIM_MIN_FREE_MB',MIN_FREE_MB); self.max_db_mb=env_int('ANSIM_MAX_DB_MB',MAX_DB_MB)
        self.auto_retry_at=None; self.probe_at=None; self.verified_at=None
        # 공용 시연 보호: 초기화 성격 명령 사이 공용 간격(초)과 무활동 자동 초기화(분, 0 은 끔). 시각은 모두 clock(초) 하나로 잰다.
        self.clock=clock
        self.reset_interval=env_int('ANSIM_RESET_INTERVAL_SEC',30)
        self.idle_minutes=env_int('ANSIM_IDLE_RESET_MIN',30)
        self.reset_at=None; self.last_reset=None; self.last_seen=clock()
        self.sessions={}; self.attempts={}; self.session_lock=threading.Lock()
        self.session_limit=SESSION_LIMIT; self.attempt_limit=ATTEMPT_LIMIT
        self.stopping=threading.Event()
        # 준비 상태: 포트를 먼저 열고, 시작 캐시·저장소·재생은 prepare(캐시·자료)와 start(첫 재생)에서 만든다.
        self.readiness=Readiness.PREPARING; self.step=PREPARE_STEPS[0]
        self.use_cache=startup_cache; self.startup_cache={'restored':False}
        self.store=None; self.replay=None
        token_file=self.folder/'receiver.token'
        self.token=os.environ.get('ANSIM_INGEST_TOKEN','')
        if not self.token:
            if token_file.exists(): self.token=token_file.read_text(encoding='utf-8').strip()
            else:
                self.token=secrets.token_urlsafe(36)
                fd=os.open(token_file,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
                with os.fdopen(fd,'w',encoding='utf-8') as file: file.write(self.token)
        if len(self.token)<24: raise ValueError('수신 비밀 토큰 24자 이상 필요')
        self.web=DemoServer((self.host,self.port),self.handler(False),slots=limits['slots'],read_deadline=limits['read_deadline'])
        self.receiver=DemoServer(('127.0.0.1',self.ingest_port),self.handler(True),read_deadline=limits['read_deadline'])
        self.port=self.web.server_address[1]; self.ingest_port=self.receiver.server_address[1]
        self.advisor=Advisor()
        self.threads=[]
        if prepare:
            try: self.prepare()
            except BaseException:
                for server in (self.web,self.receiver): server.server_close()
                raise

    def handler(self, receiver):
        app=self

        class Handler(BaseHTTPRequestHandler):
            server_version='AnsimDemo/1'
            timeout=SOCKET_TIMEOUT   # StreamRequestHandler.setup 이 소켓에 건다: 요청 줄·본문 읽기와 답·알림 쓰기가 이만큼 멈추면 연결을 닫는다

            def log_message(self,format,*args):
                # 요청 줄을 받기 전 기한 초과에도 불린다(그때는 command·path 가 아직 없음).
                LOG.info('%s %s',getattr(self,'command',None),(getattr(self,'path',None) or '').split('?')[0])

            def reply(self,status,payload,headers=None,kind='application/json; charset=utf-8'):
                body=payload if isinstance(payload,bytes) else encode(payload).encode('utf-8')
                self.send_response(status)
                self.send_header('Content-Type',kind)
                self.send_header('Content-Length',str(len(body)))
                self.send_header('Cache-Control','no-store')
                self.send_header('X-Content-Type-Options','nosniff')
                self.send_header('Referrer-Policy','no-referrer')
                self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
                for key,value in (headers or {}).items(): self.send_header(key,value)
                self.end_headers()
                try: self.wfile.write(body)
                except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError,TimeoutError): pass

            def session_key(self):
                """쿠키의 세션 열쇠(없거나 못 읽으면 None)."""
                cookie=SimpleCookie()
                try: cookie.load(self.headers.get('Cookie',''))
                except Exception: return None
                key=cookie.get('ansim_session')
                return key.value if key else None

            def authenticated(self, touch=True):
                """세션 확인. touch 면 담당자 요청으로 쳐서 무활동 자동 초기화 시각을 미룬다(열어 둔 변경 알림 연결은 치지 않는다)."""
                key=self.session_key()
                if not key: return False
                now=app.clock()
                with app.session_lock:
                    valid=app.sessions.get(key,0)>now
                if valid and touch: app.last_seen=now
                return valid

            def unready(self, readiness):
                """준비 전·준비 실패의 /api 답(503). 준비 중이면 다시 볼 때(Retry-After)를 알린다."""
                headers={'Retry-After':str(PREPARE_RETRY)} if readiness is Readiness.PREPARING else None
                return self.reply(503,{'error':UNREADY[readiness]},headers)

            def body(self):
                length=to_int(self.headers.get('Content-Length','0'))
                if not 0<length<=body_limit(receiver): raise ValueError('입력 크기 허용 범위 초과')
                if self.headers.get('Content-Type','').split(';')[0]!='application/json': raise ValueError('JSON 입력 필요')
                try: raw=self.rfile.read(length)
                except TimeoutError: raise ReadTimeout() from None
                self.server.read_done(self.request)   # 본문까지 다 읽음: 이 뒤 처리 시간은 읽기 기한에 넣지 않는다
                value=json.loads(raw)
                if not isinstance(value,dict): raise ValueError('객체 입력 필요')
                return value

            def same_origin(self):
                origin=self.headers.get('Origin')
                return self.headers.get('X-Requested-With')=='ansim-demo' and (not origin or urlsplit(origin).netloc==self.headers.get('Host'))

            def do_GET(self):
                self.server.read_done(self.request)   # 머리글까지 다 읽음(본문 없음)
                path=urlsplit(self.path).path
                try:
                    if receiver: return self.reply(404,{'error':'수신 전용 경로'})
                    # 조회(GET)·실시간 알림 연결은 담당자 활동으로 세지 않는다(touch=False). 화면을 열어 두기만 한 탭이 30분 자동 초기화를
                    # 끝없이 미루거나, 초기화 알림 뒤 자동 조회가 다음 초기화를 예약하지 않게. 활동은 로그인·처리 요청(POST)·/api/activity 만.
                    if path=='/api/session': return self.reply(200,{'authenticated':self.authenticated(touch=False),'password_required':bool(app.password)})
                    if path=='/health': return self.reply(*health_reply(app.readiness,app.step,app.fault_kinds()))
                    if path.startswith('/api/'):
                        if not self.authenticated(touch=False): return self.reply(401,{'error':'담당자 데모 시작 필요'})
                        readiness=app.readiness
                        if readiness is not Readiness.READY: return self.unready(readiness)
                        query=parse_qs(urlsplit(self.path).query)
                        if path=='/api/events': return self.events()
                        if path=='/api/state':
                            return self.reply(200,{**app.store.snapshot(),'clock':app.replay.status(),'shared_demo':app.shared_demo()})
                        if path=='/api/household': return self.reply(200,app.store.detail(to_int(query.get('id',['0'])[0])))
                        if path=='/api/day': return self.reply(200,app.store.day(to_int(query.get('id',['0'])[0]),to_int(query.get('day',['-1'])[0])))
                        if path=='/api/overview': return self.reply(200,app.store.overview())
                        if path=='/api/report': return self.reply(200,app.store.report(to_int(query.get('id',['0'])[0]),query.get('month',['2026-01'])[0]))
                        if path=='/api/control/config': return self.reply(200,app.store.control_state(to_int(query.get('hid',['0'])[0])))
                        if path=='/api/control/changes':
                            hid=to_int(query.get('hid',['0'])[0])
                            if hid not in app.store.hids: raise ValueError('가구 번호 확인 필요')
                            with app.store.lock: history=app.store.control.history(hid)
                            return self.reply(200,history)   # 보내기(직렬화·전송)는 저장소 잠금 밖에서
                        if path=='/api/technical':
                            h=query.get('h',[None])[0]
                            return self.reply(200,app.store.technical(to_int(query.get('hid',['0'])[0]),to_int(h) if h is not None else None))
                        if path=='/api/advice':
                            # 판단 보조 의견: 카드·원장은 읽기만 하고, 외부 판단(live)은 저장소 잠금 밖에서 묻는다.
                            card_id=to_int(query.get('id',['0'])[0])
                            card=next((c for c in app.store.cards() if c['id']==card_id),None)
                            if card is None: raise ValueError('카드 번호 확인 필요')
                            house=next(h for h in app.store.households if h['hid']==card['hid'])
                            return self.reply(200,app.advisor.opinion(card,house))
                        if path=='/api/learning':
                            result=ROOT/'data/learning_progress.json'
                            if not result.exists(): return self.reply(404,{'error':'누적 학습 결과 없음 · 로컬 재계산 필요'})
                            return self.reply(200,json.loads(result.read_text(encoding='utf-8')))
                        if path=='/api/field':
                            from .field import field_response
                            return self.reply(*field_response())
                        if path=='/api/raw':
                            hid=to_int(query.get('id',['0'])[0]); h=to_int(query.get('h',['-1'])[0])
                            if hid not in app.store.hids or not 0<=h<=app.store.cursor: raise ValueError('수신된 합성 시각만 확인 가능')
                            return self.reply(200,raw_sample(hid,h,app.store.seed))
                        if path=='/api/ledger':
                            hid=to_int(query.get('id',['0'])[0]); detail=app.store.detail(hid)
                            return self.reply(200,{'household':detail['household']['name'],'entries':detail['ledger']},
                                              {'Content-Disposition':f'attachment; filename="household-{hid:02d}-ledger.json"'})
                        return self.reply(404,{'error':'경로 없음'})
                    static=ROOT/'static'
                    # 웹판은 '/', 모바일판은 '/m/' 에서 연다. '/m' 은 상대 경로 기준을 맞추기 위해 '/m/' 로 보낸다.
                    if path=='/m':
                        return self.reply(302,b'',{'Location':'/m/'},kind='text/plain; charset=utf-8')
                    relative='index.html' if path=='/' else 'm/index.html' if path=='/m/' else path.lstrip('/')
                    target=(static/relative).resolve()
                    if not target.is_relative_to(static.resolve()) or not target.is_file(): return self.reply(404,{'error':'파일 없음'})
                    mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
                          '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml',
                          '.woff2':'font/woff2','.png':'image/png','.txt':'text/plain; charset=utf-8','.json':'application/json; charset=utf-8'}.get(target.suffix,'application/octet-stream')
                    body=target.read_bytes()
                    if target.name=='index.html':
                        body=body.replace(b'content="static"',b'content="live"')
                    self.reply(200,body,kind=mime)
                except (ValueError,KeyError,TypeError): self.reply(400,{'error':'요청 값 오류'})
                except Exception as error:
                    app.storage_failed(error)
                    LOG.exception('조회 처리 실패'); self.reply(500,{'error':'서버 처리 실패'})

            def events(self):
                # 연결 하나가 스레드 하나를 오래 쓰므로 세션당·전체 연결 수를 묶는다. 닫힌 연결은 다음 쓰기가 실패할 때 자리를 비운다.
                key=self.session_key()
                with app.session_lock:
                    full=app.streams.get(key,0)>=SSE_PER_SESSION or sum(app.streams.values())>=app.stream_limit
                    if not full: app.streams[key]=app.streams.get(key,0)+1
                if full: return self.reply(429,{'error':'실시간 알림 연결 수 초과 · 다른 탭 닫기 필요'})   # 답은 세션 잠금 밖에서
                try:
                    self.send_response(200); self.send_header('Content-Type','text/event-stream')
                    self.send_header('Cache-Control','no-cache'); self.send_header('X-Accel-Buffering','no'); self.end_headers()
                    last=None
                    while not app.stopping.wait(.4):
                        if not self.authenticated(touch=False): break
                        version=(app.store.run_id,app.store.revision,app.replay.state)
                        if version!=last:
                            self.wfile.write(('data: '+encode({'revision':app.store.revision})+'\n\n').encode());self.wfile.flush();last=version
                        else:
                            self.wfile.write(b': keepalive\n\n');self.wfile.flush()
                except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError,TimeoutError): pass
                finally:
                    with app.session_lock:
                        left=app.streams.get(key,1)-1
                        if left>0: app.streams[key]=left
                        else: app.streams.pop(key,None)

            def do_POST(self):
                path=urlsplit(self.path).path
                try:
                    if receiver:
                        if path!='/api/ingest': return self.reply(404,{'error':'수신 경로 아님'})
                        if app.store is None: return self.reply(503,{'error':UNREADY[Readiness.PREPARING]})
                        if not local_sender(self.client_address[0]) or not hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+app.token):
                            app.store.failure();return self.reply(403,{'error':'수신 권한 없음'})
                        data=self.body()
                        if set(data)!={'rows'}: raise ValueError('합성 시간 줄만 허용')
                        return self.reply(200,app.store.ingest(data['rows']))
                    if path=='/api/ingest':
                        # 공개 포트의 수신 시도는 거절만 한다(저장소 잠금·DB 쓰기 없음 — 밖에서 되풀이해도 시연을 늦추지 못하게).
                        return self.reply(403,{'error':'내부 시뮬레이터 전용'})
                    if not self.same_origin(): return self.reply(403,{'error':'동일 화면 요청 필요'})
                    data=self.body()
                    if path=='/api/login':
                        now=app.clock(); address=client_key(self.client_address[0],self.headers); refused=None
                        with app.session_lock:   # 판정·기록만 잠금 안에서, 답 보내기는 밖에서
                            prune_attempts(app.attempts,now,app.attempt_limit)
                            attempts=app.attempts.get(address,[])
                            if len(attempts)>=ATTEMPT_MAX: refused=(429,'잠시 후 재시도 필요')
                            # 바이트로 견준다(문자열 compare_digest 는 ASCII 만 받아 한글 비밀번호면 TypeError → 400 이 났다).
                            elif app.password and not hmac.compare_digest(str(data.get('password','')).encode('utf-8'),app.password.encode('utf-8')):
                                app.attempts[address]=attempts+[now]; refused=(403,'비밀번호 확인 필요')
                            else:
                                prune_sessions(app.sessions,now,app.session_limit-1)   # 새 세션 자리를 비운다
                                key=secrets.token_urlsafe(32);app.sessions[key]=now+SESSION_SECONDS
                        if refused: return self.reply(refused[0],{'error':refused[1]})
                        app.last_seen=now
                        cookie='ansim_session='+key+f'; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_SECONDS}'
                        if app.secure_cookie: cookie+='; Secure'
                        return self.reply(200,{'ok':True},{'Set-Cookie':cookie})
                    if not self.authenticated(): return self.reply(401,{'error':'담당자 데모 시작 필요'})   # 처리 요청은 활동(touch)
                    # 화면에서 사람이 누르거나 옮길 때 보내는 활동 신호: 위 확인이 활동 시각만 미루고 끝난다(자료는 바꾸지 않음).
                    if path=='/api/activity': return self.reply(200,{'ok':True})
                    if path=='/api/logout':
                        cookie=SimpleCookie();cookie.load(self.headers.get('Cookie',''))
                        with app.session_lock: app.sessions.pop(cookie['ansim_session'].value,None)
                        return self.reply(200,{'ok':True},{'Set-Cookie':'ansim_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict'})
                    readiness=app.readiness
                    if readiness is not Readiness.READY: return self.unready(readiness)
                    if app.replay.busy: return self.reply(409,{'error':'자료 재생 중 · 대기 필요'})
                    if path=='/api/control/config':
                        # 가구 설정 바꾸기는 시계 명령과 같은 잠금(replay.control → 저장소 잠금 순서) 안에서: 처음으로·자동 초기화가
                        # 기본 설정으로 되돌리는 도중에 끼어들어 한 가구만 방문자 설정으로 남는 일을 막는다.
                        with app.replay.control:
                            busy=app.replay.busy
                            result=None if busy else app.store.set_control(to_int(data['hid']),data)
                        if busy: return self.reply(409,{'error':'자료 재생 중 · 대기 필요'})
                        return self.reply(200,result)
                    if path=='/api/absence':
                        # 부재 기간(가구 설정의 한 칸)도 가구 설정과 같은 길: replay.control 잠금 안에서, 화면이 본 회차(run)를 꼭 같이 받는다
                        # (다르면 409 StaleRun). 처음으로·자동 초기화가 부재를 지우는 도중에 끼어들지 않고, 초기화 간격은 쓰지도 시작하지도 않는다.
                        hid,run=to_int(data['hid']),to_int(data['run'])
                        value={k:v for k,v in data.items() if k not in ('hid','run')}
                        with app.replay.control:
                            busy=app.replay.busy
                            result=None if busy else app.store.set_absence(hid,run,value)
                        if busy: return self.reply(409,{'error':'자료 재생 중 · 대기 필요'})
                        return self.reply(200,result)
                    if path=='/api/action': return self.reply(200,app.store.action(to_int(data['id']),data['action'],data.get('value')))
                    if path=='/api/bulk': return self.reply(200,app.store.bulk(data['ids']))
                    if path=='/api/plan':
                        # 화면이 본 회차(run)를 꼭 같이 받는다. 지금 회차와 다르면 409(StaleRun).
                        return self.reply(200,app.store.save_plan(to_int(data['hid']),data['month'],data['plan'],run=to_int(data['run'])))
                    if path=='/api/demo':
                        action={'emergency':'emergency','reset':'demo_reset'}.get(data.get('action'))
                        if action is None: raise ValueError('시연 도구 명령 확인 필요')
                        return self.reply(200,app.command(action,data))
                    if path=='/api/clock':
                        if data.get('action') not in ('play','pause','speed','seek','reset'): raise ValueError('시계 명령 확인 필요')
                        return self.reply(200,app.command(data['action'],data))
                    self.reply(404,{'error':'경로 없음'})
                except Refused as refused:
                    extra={'retry_after':refused.wait} if refused.wait else {}
                    self.reply(refused.status,{'error':refused.error,**extra},{'Retry-After':str(refused.wait)} if refused.wait else None)
                except StaleRun as stale: self.reply(409,{'error':str(stale)})
                except ReadTimeout:   # 본문을 기한 안에 다 보내지 않은 연결: 답 없이 닫는다(저장 장애 아님)
                    LOG.info('요청 읽기 기한 지남'); self.close_connection=True
                except (ValueError,KeyError,TypeError,json.JSONDecodeError) as error:
                    if receiver: app.store.failure()
                    self.reply(400,{'error':public_error(error)})
                except Exception as error:
                    app.storage_failed(error)
                    LOG.exception('변경 처리 실패');self.reply(500,{'error':'서버 처리 실패'})

        return Handler

    # ── 공용 시연: 시계·시연 명령은 command 하나와 replay.control 잠금 하나로만 바꾼다 ──

    def command(self, action, data=None):
        """시계·시연 명령 하나: play·pause·speed·seek·reset·emergency·demo_reset(사람) · auto_reset(주기 점검).
        끝내는 중이면 503, 사람 명령이 이동 중에 오면 409, 초기화 성격 사람 명령이 공용 간격 안이면 429(남은 초)로 거절한다(Refused)."""
        data=data or {}; replay=self.replay; person=action!='auto_reset'
        if replay.state is Playback.STOPPING: raise Refused(503,'서버 종료 중')
        if person and replay.busy: raise Refused(409,'자료 재생 중 · 대기 필요')
        with replay.control:
            if replay.state is Playback.STOPPING: raise Refused(503,'서버 종료 중')
            now=self.clock(); result=None
            if person and action in RESETS:
                wait=reset_wait(self.reset_at,now,self.reset_interval)
                if wait: raise Refused(429,f'초기화 간격 대기 · {wait}초 뒤 가능',wait)
            if action in RUN_ACTIONS and self.space_low():
                # 저장 공간이 모자라면 새 회차(카드·원장 복사)를 만들지 않는다. 자동 초기화는 실패로 세지 않고(활동 시각 그대로)
                # 공간이 돌아온 뒤 다음 점검이 이어서 한다.
                if not person: return None
                raise Refused(507,SPACE_SHORT)
            if action=='play': replay.play()
            elif action=='pause': replay.pause()
            elif action=='speed': replay.set_speed(data.get('speed'))
            elif action=='seek': replay.seek((to_int(data['day'])-1)*24+14)
            elif action=='reset':
                # 처음 상태는 하나: 시작 시각 · 기본 설정 · 시연 샘플 없음(자동 초기화와 같음). 기본 설정이면 처음 상태 사본으로 빠르게.
                self.restore_default_settings('reset'); replay.seek(self.store.settings['start_hour'])
                self.faults.ok('auto_reset')   # 같은 되돌리기 길이 다시 됨을 확인
            elif action=='emergency':
                # 발표용 긴급 샘플. 지나가던 재생 한 묶음은 끝까지 받고(같은 잠금) 시계를 멈춘 뒤 지금 시간 줄에 샘플을 더한다.
                replay.pause(); result={'card':self.store.demo_emergency()}
            elif action=='demo_reset': result=self.store.demo_reset()
            elif action=='auto_reset':
                seen=self.last_seen
                if not idle_due(seen,now,self.idle_minutes): return None   # 그사이 담당자가 왔거나 다른 점검이 먼저 했다
                # 방문자가 바꾼 가구 설정도 기본으로(변경 장부에 남김). 다음 방문자는 늘 같은 시작 화면을 본다.
                try: replay.pause(); replay.set_speed(1); self.restore_default_settings('auto_reset'); replay.seek(self.store.settings['start_hour'])
                except Exception:
                    # 실패: 운영 상태(/health degraded)에 남기고 AUTO_RESET_RETRY 초 뒤 다시 한다(점검마다 되풀이하지 않음).
                    self.faults.fail('auto_reset'); self.auto_retry_at=now+AUTO_RESET_RETRY
                    raise
                self.faults.ok('auto_reset'); self.auto_retry_at=None
                if self.last_seen==seen: self.last_seen=None   # 그 뒤 아무도 안 오면 다시 하지 않는다
            else: raise ValueError('시계 명령 확인 필요')
            if action in RESETS: self.reset_done(action,now)
            if action=='emergency': result['clock']=replay.status()
            return replay.status() if result is None else result

    def restore_default_settings(self, kind):
        """공용 시연 초기화(kind: 'reset' 처음으로 · 'auto_reset' 자동 초기화) 때 기본이 아닌 가구 설정(감도·장비 칸과 부재 기간)을
        기본으로 되돌린다. 설정 변경 장부의 누가·이유는 초기화 종류대로(RESET_SETTINGS). 되돌린 가구 수."""
        actor,note=RESET_SETTINGS[kind]
        count=0
        for hid in self.store.hids:
            changes=default_changes(self.store.control_configs[hid]['config'])
            if changes:
                self.store.set_control(hid,{'actor':actor,'note':note,'changes':changes})
            cleared=self.store.clear_absences(hid,actor,note)
            count+=bool(changes or cleared)
        return count

    def reset_done(self, action, now):
        """초기화가 끝남: 사람 명령이면 공용 간격을 시작하고, 마지막 초기화(시각·이유·명령)를 저장소에 남긴다. 자동 초기화는 원장에도 남긴다."""
        if action!='auto_reset': self.reset_at=now
        record={'at':datetime.now().astimezone().isoformat(timespec='seconds'),'reason':RESETS[action],'action':action}
        note=f'{self.idle_minutes}분 동안 담당자 요청 없음 · 시작 시각 · 시연 샘플 비움 · 이전 원장 보존' if action=='auto_reset' else None
        self.store.mark_reset(record,note)
        self.last_reset=record

    def shared_demo(self):
        """화면에 보낼 공용 시연 보호 상태."""
        return {'idle_reset_minutes':self.idle_minutes,'reset_interval_seconds':self.reset_interval,
                'reset_wait_seconds':reset_wait(self.reset_at,self.clock(),self.reset_interval),'last_reset':self.last_reset}

    def fault_kinds(self):
        """/health 에 보일 운영 중 장애: 적어 둔 것 + 합성 입력 중단(재생 상태에서 바로 읽음)."""
        kinds=self.faults.kinds()
        replay=self.replay
        if replay is not None and replay.state is Playback.FAILED and replay.error==FEED_FAILED: kinds.append('feed')
        return kinds

    def storage_failed(self, error):
        """요청 처리 중 오류가 저장 실패면 운영 장애로 적는다(복구는 주기 점검의 쓰기 확인이 확인)."""
        if storage_error(error) and self.faults.fail('storage'): LOG.error('저장 실패 · 운영 상태 degraded')

    def space_low(self):
        """저장 공간 기준 확인. 모자라면 장애로 적고 True, 넉넉하면 지우고 False. 공간을 못 읽으면 기준을 적용하지 않는다(로그만)."""
        try: short=space_short(self.store.space(),self.min_free_mb,self.max_db_mb)
        except OSError:
            LOG.exception('저장 공간 확인 실패'); return False
        if not short: self.faults.ok('storage_space')
        elif self.faults.fail('storage_space'): LOG.error('저장 공간 부족 · 새 회차 만들기 멈춤')
        return short

    def check_storage(self, now):
        """저장 공간 기준과 가벼운 쓰기 확인. 저장 장애가 있으면 점검마다, 없으면 PROBE_SECONDS 마다 쓴다. 되면 장애를 지운다."""
        self.space_low()
        if 'storage' in self.faults.kinds() or self.probe_at is None or now-self.probe_at>=PROBE_SECONDS:
            self.probe_at=now
            try: self.store.probe()
            except (sqlite3.Error,OSError):
                if self.faults.fail('storage'): LOG.exception('저장 쓰기 확인 실패')
            else: self.faults.ok('storage')

    def tick(self):
        """주기 점검 한 번: 끝난 세션·지난 로그인 실패 지우기 · 저장 상태 확인 · 설정 장부 전체 검사(10분마다) ·
        무활동이 길면 공용 시연을 처음 상태로(실패했으면 AUTO_RESET_RETRY 초 뒤 다시). 자동 초기화 실패는 예외로 올린다(watch 가 로그)."""
        now=self.clock()
        with self.session_lock:
            prune_sessions(self.sessions,now,self.session_limit)
            prune_attempts(self.attempts,now,self.attempt_limit)
        self.check_storage(now)
        if self.verified_at is None or now-self.verified_at>=VERIFY_SECONDS:
            self.verified_at=now
            with self.store.lock:
                if not self.store.control.verify_all(): LOG.error('설정 변경 장부 해시 사슬 오류')
        if idle_due(self.last_seen,now,self.idle_minutes) and (self.auto_retry_at is None or now>=self.auto_retry_at):
            self.command('auto_reset')

    def watch(self):
        while not self.stopping.wait(WATCH_SECONDS):
            try: self.tick()
            except Refused: pass
            except Exception: LOG.exception('공용 시연 점검 실패')

    # ── 준비: 포트 응답(serve) → 시작 캐시·합성 자료(prepare) → 첫 재생(start) → 준비 완료 ──

    def serve(self):
        """웹·수신 포트 응답을 시작한다(한 번만). 준비 전에도 /health · 로그인 · 화면 파일은 답한다."""
        if self.threads: return self
        for server in (self.receiver,self.web):
            thread=threading.Thread(target=server.serve_forever,daemon=True)
            thread.start(); self.threads.append(thread)
        return self

    def prepare(self):
        """준비 앞 두 단계: 시작 캐시 풀기(분 단위 자료일 때) · 합성 자료 열기(없으면 만들기)."""
        self.step='cache'
        if self.use_cache and DATASET=='rich': self.startup_cache=restore_archive(CACHE,self.folder)
        self.step='data'
        self.store=Store(self.folder)
        self.replay=Replay(self.store,self.ingest_port,self.token)

    def start(self, warmup=True):
        """준비를 끝내고 시연을 연다. 실패하면 실패 상태(/health 503)로 두고 까닭은 서버 로그에만 남긴 뒤 예외를 다시 던진다."""
        try:
            self.serve()
            if self.store is None: self.prepare()
            self.step='replay'
            if warmup and self.store.cursor<0: self.replay.send_until(self.store.settings['start_hour'])
            self.last_reset=self.store.last_reset()
            self.replay.thread.start()
            watcher=threading.Thread(target=self.watch,name='shared-demo',daemon=True)
            watcher.start(); self.threads.append(watcher)
        except Exception:
            self.readiness=Readiness.FAILED
            LOG.exception('시연 준비 실패')
            raise
        self.readiness=Readiness.READY
        return self

    def close(self):
        self.stopping.set()
        if self.replay is not None:
            self.replay.finish()
            if self.replay.thread.is_alive(): self.replay.thread.join(timeout=65)
        for server in (self.web,self.receiver):
            if self.threads: server.shutdown()   # serve_forever 를 시작하지 않은 서버에 shutdown 을 부르면 멈춰 기다린다
            server.server_close()
        for thread in self.threads: thread.join(timeout=5)
        if self.store is not None: self.store.close()


def configure_log(folder):
    handler=RotatingFileHandler(Path(folder)/'server.log',maxBytes=2_000_000,backupCount=3,encoding='utf-8')
    handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
    LOG.addHandler(handler);LOG.setLevel(logging.INFO)
