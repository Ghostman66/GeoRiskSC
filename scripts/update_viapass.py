"""Tarifas publicadas por VíaPass; conserva el archivo válido ante fallas."""
import datetime as dt,hashlib,html,json,re,urllib.request
from update_capufe import ROOT,atomic_json
URL='https://www.viapass.com.mx/Portal_web/tarifas'
def update():
    with urllib.request.urlopen(URL,timeout=30) as response: source=response.read(5*1024*1024).decode('utf-8')
    clean=lambda value:html.unescape(re.sub('<[^>]+>',' ',value)).strip()
    records=[]
    for match in re.finditer(r'<h5[^>]*>\s*CASETA:(.*?)</h5>(.*?)</table>',source,re.S|re.I):
        name=clean(match[1])
        for row in re.findall(r'<tr[^>]*>(.*?)</tr>',match[2],re.S|re.I):
            cells=[re.sub(r'\s+',' ',clean(c)) for c in re.findall(r'<t[dh][^>]*>(.*?)</t[dh]>',row,re.S|re.I)]
            if len(cells)!=16 or not cells[1].startswith('$'):continue
            codes=['A','AR1','AR2','B2','B3','B4']+['C'+str(n) for n in range(2,10)]+['M']
            rates={c:float(v.replace('$','').replace(',','').strip()) for c,v in zip(codes,cells[1:])}
            rid='vp-'+hashlib.sha256((name+'|'+cells[0]).encode()).hexdigest()[:16]
            if not any(r['id']==rid for r in records):records.append({'id':rid,'name':name,'section':cells[0],'mode':'','network':'VíaPass','effective':None,'rates':rates,'sourceUrl':URL})
    if len(records)<80:raise ValueError('Formato VíaPass incompleto o diferente')
    if not any(r['name']=='MARQUESA' and r['section']=='México-Toluca' for r in records):raise ValueError('Falta el corredor México–Toluca')
    data={'schema':1,'records':records,'sourceUrl':URL,'checkedAt':dt.datetime.now(dt.timezone.utc).isoformat(),'currency':'MXN'}
    atomic_json(ROOT/'data/viapass-tarifas.json',data)
    print('VíaPass: '+str(len(records))+' tarifas actualizadas')
    return data
if __name__=='__main__':update()
