"""Servidor local con revisión diaria de tarifas mientras permanezca encendido."""
import datetime as dt, json, os, threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from update_capufe import ROOT, update, atomic_json

def refresh():
    try: update()
    except Exception as e:
        print('CAPUFE: se conserva el último catálogo. '+str(e))
        atomic_json(ROOT/'data/capufe-status.json',{'ok':False,'lastAttempt':dt.datetime.now(dt.timezone.utc).isoformat(),'error':str(e)})
    try:
        from update_viapass import update as update_vp
        update_vp()
    except Exception as e:print('VíaPass: se conserva el catálogo. '+str(e))
    timer=threading.Timer(86400,refresh); timer.daemon=True; timer.start()

class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.split('?')[0].startswith('/data/capufe-'): self.send_header('Cache-Control','no-store')
        super().end_headers()

if __name__=='__main__':
    os.chdir(ROOT)
    threading.Thread(target=refresh,daemon=True).start()
    print('GeoRisk SC V55: http://localhost:8000 · revisión CAPUFE al iniciar y cada 24 h')
    ThreadingHTTPServer(('127.0.0.1',8000),Handler).serve_forever()
