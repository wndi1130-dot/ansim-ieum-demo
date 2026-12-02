import signal
import threading
from .server import Application, configure_log


def main():
    app=Application(prepare=False)
    configure_log(app.folder)
    stop=threading.Event()
    signal.signal(signal.SIGINT,lambda *_:stop.set())
    signal.signal(signal.SIGTERM,lambda *_:stop.set())
    try:
        # 포트부터 열어 준비 중에도 /health 가 답한다(준비 중·실패는 503).
        app.serve()
        print(f'안심리듬 이음 준비 중 · 포트 {app.port} · 시연용 합성 데이터',flush=True)
        try:
            app.start()
            print(f'안심리듬 이음 준비 완료 · 포트 {app.port} · 시연용 합성 데이터',flush=True)
        except Exception:
            # 프로세스는 남아 /health 에 실패를 답한다. 까닭(예외·경로)은 서버 로그에만.
            print('안심리듬 이음 준비 실패 · 서버 로그 확인 필요',flush=True)
        stop.wait()
    finally:
        app.close()


if __name__=='__main__': main()
