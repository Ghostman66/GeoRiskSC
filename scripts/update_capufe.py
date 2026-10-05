"""Actualiza el catálogo desde la página oficial; publica sólo después de validar."""
import argparse, datetime as dt, hashlib, json, os, re, tempfile, urllib.request
from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
import pdfplumber

ROOT = Path(__file__).resolve().parents[1]
PAGE = 'https://pot.capufe.mx/gobmx/Transparencia/Tarifas.html'
CODES = ['M','A','B2','B3','B4'] + ['C'+str(n) for n in range(2,10)] + ['EEA','EEC']
MONTHS = {'ene':1,'feb':2,'mar':3,'abr':4,'may':5,'jun':6,'jul':7,'ago':8,'sep':9,'oct':10,'nov':11,'dic':12}

def parse_pdf(path, source_url):
    records=[]
    with pdfplumber.open(path) as pdf:
        for number,page in enumerate(pdf.pages,1):
            words=page.extract_words(x_tolerance=1,y_tolerance=2)
            c2=next((w for w in words if w['text']=='C2'),None)
            if not c2: continue  # peatones/triciclos no pertenecen al catálogo de carga
            header=[w for w in words if abs(w['top']-c2['top'])<2 and w['text'] in CODES]
            centers={w['text']:(w['x0']+w['x1'])/2 for w in header}
            if set(centers)!=set(CODES): raise ValueError('Columnas desconocidas en página '+str(number))
            text=page.extract_text()
            network=next((s.strip() for s in text.splitlines() if 'TARIFAS' in s and 'RED' in s or 'FIDEICOMISO' in s),'CAPUFE')
            tramo=next((w for w in words if w['text']=='TRAMO'),None)
            split=tramo['x0']-35 if tramo else None
            rows=[]
            previous_name=""
            for word in sorted(words,key=lambda w:(w['top'],w['x0'])):
                if word['top']<=c2['top']+4: continue
                if not rows or abs(rows[-1][0]['top']-word['top'])>2: rows.append([word])
                else: rows[-1].append(word)
            for row in rows:
                row=sorted(row,key=lambda w:w['x0'])
                month=next((w for w in row if w['text'].lower().rstrip('.') in ('abr','abril','julio','jul','ene','enero','feb','febrero','mar','marzo','may','mayo','jun','junio','ago','agosto','sep','septiembre','oct','octubre','nov','noviembre','dic','diciembre') and w['x0']<centers['M']),None)
                if not month: continue
                if not any(re.fullmatch(r'\d[\d,]*(?:\.\d+)?',w['text']) and w['x0']>centers['M']-12 for w in row): continue
                date_words=[w['text'] for w in row if month['x0']<=w['x0']<centers['M']-12]
                date_text=' '.join(date_words)
                date_match=re.search(r'(\d{1,2})[ /]+(20\d{2})',date_text)
                if not date_match: raise ValueError('Fecha ilegible: '+date_text)
                effective=dt.date(int(date_match[2]),MONTHS[month['text'][:3].lower()],int(date_match[1])).isoformat()
                left=sorted([w for w in words if w['x0']<month['x0']-1 and abs(w['top']-month['top'])<=6],key=lambda w:(round(w['top']/2),w['x0']))
                name=' '.join(w['text'] for w in left if split is None or w['x0']<split)
                section=' '.join(w['text'] for w in left if split is not None and w['x0']>=split)
                if not name: raise ValueError('Plaza sin nombre en página '+str(number))
                if split is not None and re.match(r'^\d+\s',name): continue # total de autopista: no sumar como caseta
                name=re.sub(r'^\d+\s+','',name)
                mode_match=re.search(r'\((D|I\d*)\)',name)
                mode=mode_match[1] if mode_match else ''
                name=re.sub(r'\s*\((D|I\d*)\)','',name).strip()
                if not name and mode: name=previous_name
                if not name: raise ValueError('Plaza sin nombre después de normalizar')
                previous_name=name
                if name=='Cuautla B - La Pera B' and not section: continue
                rates={code:None for code in CODES}
                for w in [item for item in words if abs(item['top']-month['top'])<=3]:
                    if w['x0']<centers['M']-12: continue
                    if not re.fullmatch(r'\d[\d,]*(?:\.\d+)?',w['text']): continue
                    center=(w['x0']+w['x1'])/2
                    code=min(centers,key=lambda c:abs(centers[c]-center))
                    if abs(centers[code]-center)>13: raise ValueError('Importe desalineado')
                    if rates[code] is not None: raise ValueError('Importe duplicado')
                    rates[code]=float(w['text'].replace(',',''))
                if not any(rates['C'+str(n)] is not None for n in range(2,10)): continue
                key=network+'|'+name+'|'+section+'|'+mode
                records.append({'id':hashlib.sha256(key.encode()).hexdigest()[:16], 'name':name,'section':section or name,'mode':mode,'network':network,'effective':effective,'rates':rates,'page':number})
    if len(records)<100 or len({r['id'] for r in records})!=len(records):
        raise ValueError('Catálogo incompleto o plazas duplicadas; se conserva el anterior')
    now=dt.datetime.now(dt.timezone.utc).isoformat()
    return {'schema':1,'currency':'MXN','sourceUrl':source_url,'sourcePage':PAGE,'importedAt':now,'checkedAt':None,'sha256':hashlib.sha256(Path(path).read_bytes()).hexdigest(),'records':records}

class Links(HTMLParser):
    def __init__(self): super().__init__(); self.urls=[]
    def handle_starttag(self,tag,attrs):
        if tag=='a':
            href=dict(attrs).get('href','')
            if '.pdf' in href.lower() and '/vigentes/' in href.lower(): self.urls.append(urljoin(PAGE,href))

def fetch(url):
    if urlparse(url).hostname!='pot.capufe.mx': raise ValueError('Fuente fuera de CAPUFE')
    req=urllib.request.Request(url,headers={'User-Agent':'GeoRiskSC/54 (tarifas CAPUFE)'})
    with urllib.request.urlopen(req,timeout=40) as r:
        if urlparse(r.geturl()).hostname!='pot.capufe.mx': raise ValueError('Redirección fuera de CAPUFE')
        data=r.read(25*1024*1024+1)
        if len(data)>25*1024*1024: raise ValueError('Archivo demasiado grande')
        return data

def atomic_json(path,data):
    path=Path(path); path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(data,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
    os.replace(temp,path)

def update(pdf_path=None, source_url=None):
    output=ROOT/'data/capufe-tarifas.json'
    if pdf_path: data=parse_pdf(pdf_path,source_url or PAGE)
    else:
        parser=Links(); parser.feed(fetch(PAGE).decode('utf-8',errors='replace'))
        if not parser.urls: raise ValueError('No se encontró enlace vigente')
        urls=sorted(set(parser.urls),key=lambda u:max([int(v) for v in re.findall(r'20\d{2}',u)] or [0]),reverse=True)
        url=urls[0]; raw=fetch(url)
        digest=hashlib.sha256(raw).hexdigest()
        old=json.loads(output.read_text()) if output.exists() else None
        if old and old.get('sha256')==digest: data=old
        else:
            with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
                f.write(raw); f.flush(); data=parse_pdf(f.name,url)
        data['checkedAt']=dt.datetime.now(dt.timezone.utc).isoformat()
    if output.exists():
        previous=json.loads(output.read_text())
        if len(data['records'])<len(previous.get('records',[]))*.8:
            raise ValueError('Disminución inesperada del catálogo; requiere revisión')
    atomic_json(output,data)
    atomic_json(ROOT/'data/capufe-status.json',{'ok':True,'lastAttempt':dt.datetime.now(dt.timezone.utc).isoformat(),'checkedAt':data['checkedAt'],'error':None})
    print(str(len(data['records']))+' tarifas disponibles')
    return data

if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--pdf'); parser.add_argument('--source-url'); args=parser.parse_args()
    try: update(args.pdf,args.source_url)
    except Exception as e:
        atomic_json(ROOT/'data/capufe-status.json',{'ok':False,'lastAttempt':dt.datetime.now(dt.timezone.utc).isoformat(),'error':str(e)})
        raise
