#!/usr/bin/env python3
"""Genera el índice local de Red Nacional de Caminos usado por GeoRisk SC.

Acepta como fuente:
  - red_vial.csv
  - un ZIP que contenga red_vial.csv (por ejemplo RNC_CSV.zip)

Uso:
    python scripts/build_rnc_index.py --source /ruta/red_vial.csv
    python scripts/build_rnc_index.py --source /ruta/RNC_CSV.zip

Regla operativa solicitada para GeoRisk:
    VELOCIDAD > 80 km/h -> 80 km/h

El navegador NO carga el CSV completo de varios cientos de MB. Este script
consolida únicamente los atributos técnicos necesarios para consultar los
tramos desde la interfaz y el reporte.
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import re
import unicodedata
import zipfile
from contextlib import contextmanager
from datetime import date
from pathlib import Path

EMPTY = {
    '', 'N/A', 'NA', 'N/D', 'ND', 'NULL', 'NONE',
    'SIN DATO', 'SIN INFORMACION', 'SIN INFORMACIÓN'
}


def clean(value):
    s = str(value or '').strip()
    return '' if s.upper() in EMPTY else s


def norm(value):
    s = clean(value).lower()
    s = ''.join(c for c in unicodedata.normalize('NFD', s)
                if unicodedata.category(c) != 'Mn')
    return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9]+', ' ', s)).strip()


def number(value):
    try:
        return float(str(value).strip())
    except Exception:
        return None


def add_sample(items, value, limit=4):
    value = clean(value)
    if value and value not in items and len(items) < limit:
        items.append(value)


@contextmanager
def open_red_vial(source: Path):
    """Abre red_vial.csv directamente o desde un ZIP sin extraerlo a disco."""
    if source.suffix.lower() == '.zip':
        zf = zipfile.ZipFile(source)
        names = {Path(n).name.lower(): n for n in zf.namelist()}
        member = names.get('red_vial.csv')
        if not member:
            zf.close()
            raise FileNotFoundError('El ZIP no contiene red_vial.csv')
        raw = zf.open(member, 'r')
        text = io.TextIOWrapper(raw, encoding='utf-8-sig', errors='replace', newline='')
        try:
            yield text
        finally:
            text.close()
            zf.close()
    else:
        with source.open('r', encoding='utf-8-sig', errors='replace', newline='') as f:
            yield f


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True, help='Ruta a red_vial.csv o al ZIP RNC que lo contiene')
    parser.add_argument(
        '--output',
        default=str(Path(__file__).resolve().parents[1] / 'data' / 'rnc_red_vial_index.json')
    )
    args = parser.parse_args()

    source = Path(args.source)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)

    agg = {}
    rows = capped = missing_speed = 0

    with open_red_vial(source) as f:
        reader = csv.DictReader(f)
        required = {'ID_RED', 'TIPO_VIAL', 'NOMBRE', 'CODIGO', 'CARRILES', 'VELOCIDAD', 'LONGITUD'}
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f'Faltan columnas esperadas en red_vial.csv: {sorted(missing)}')

        for row in reader:
            rows += 1
            name, code = clean(row.get('NOMBRE')), clean(row.get('CODIGO'))
            if not name and not code:
                continue

            # La llave mantiene separados nombres iguales cuando la RNC sí ofrece código.
            key = norm(name) + '|' + norm(code)
            a = agg.setdefault(key, {
                'n': name or 'Sin nombre RNC',   # NOMBRE
                'c': code,                       # CODIGO
                't': '',                         # TIPO_VIAL
                'p': '',                         # COND_PAV
                'r': '',                         # RECUBRI
                'e': '',                         # ESTATUS
                'co': '',                        # CONDICION
                'pe': '',                        # PEAJE
                'a': '',                         # ADMINISTRA
                'j': '',                         # JURISDI
                'ci': '',                        # CIRCULA
                'q': '',                         # CALIREPR
                'nl': '',                        # NIVEL
                'ev': '',                        # ESCALA_VIS
                'f': '',                         # FECHA_ACT
                'sg': 0,                         # segmentos fuente agrupados
                'len': 0.0,                      # longitud acumulada (m antes de finalizar)
                'ids': [],                       # ejemplos ID_RED
                'ui': [],                        # ejemplos UNION_INI
                'uf': [],                        # ejemplos UNION_FIN
                'vmin': None,
                'vmax': None,
                'carmin': None,
                'carmax': None,
                'w_sum': 0.0,
                'w_n': 0,
            })
            a['sg'] += 1

            length = number(row.get('LONGITUD'))
            if length is not None and length >= 0:
                a['len'] += length

            add_sample(a['ids'], row.get('ID_RED'))
            add_sample(a['ui'], row.get('UNION_INI'))
            add_sample(a['uf'], row.get('UNION_FIN'))

            for dst, src in [
                ('t', 'TIPO_VIAL'), ('p', 'COND_PAV'), ('r', 'RECUBRI'),
                ('e', 'ESTATUS'), ('co', 'CONDICION'), ('pe', 'PEAJE'),
                ('a', 'ADMINISTRA'), ('j', 'JURISDI'), ('ci', 'CIRCULA'),
                ('q', 'CALIREPR'), ('nl', 'NIVEL'), ('ev', 'ESCALA_VIS')
            ]:
                if not a[dst]:
                    a[dst] = clean(row.get(src))

            fdate = clean(row.get('FECHA_ACT'))
            if fdate and fdate > a['f']:
                a['f'] = fdate

            speed = number(row.get('VELOCIDAD'))
            if speed is None:
                missing_speed += 1
            else:
                # Regla solicitada: ningún valor operativo mayor a 80 km/h.
                if speed > 80:
                    speed = 80.0
                    capped += 1
                a['vmin'] = speed if a['vmin'] is None else min(a['vmin'], speed)
                a['vmax'] = speed if a['vmax'] is None else max(a['vmax'], speed)

            lanes = number(row.get('CARRILES'))
            if lanes is not None:
                a['carmin'] = lanes if a['carmin'] is None else min(a['carmin'], lanes)
                a['carmax'] = lanes if a['carmax'] is None else max(a['carmax'], lanes)

            width = number(row.get('ANCHO'))
            if width is not None and width >= 0:
                a['w_sum'] += width
                a['w_n'] += 1

    records = []
    for a in agg.values():
        rec = {k: v for k, v in a.items() if k not in {'w_sum', 'w_n'}}
        rec['len'] = round(rec['len'] / 1000, 3)
        if a['w_n']:
            rec['w'] = round(a['w_sum'] / a['w_n'], 2)
        for k in ('vmin', 'vmax', 'carmin', 'carmax'):
            if rec.get(k) is not None and float(rec[k]).is_integer():
                rec[k] = int(rec[k])
        records.append(rec)

    records.sort(key=lambda x: (norm(x.get('c')), norm(x.get('n'))))
    payload = {
        'meta': {
            'source': 'red_vial.csv · Red Nacional de Caminos (RNC) / SICT-IMT-INEGI',
            'generated': str(date.today()),
            'rows_read': rows,
            'grouped_records': len(records),
            'speed_rule': 'VELOCIDAD > 80 km/h se limita a 80 km/h para GeoRisk SC',
            'speed_values_capped': capped,
            'missing_speed_rows': missing_speed,
            'fields_used': [
                'ID_RED','TIPO_VIAL','NOMBRE','CODIGO','COND_PAV','RECUBRI','CARRILES',
                'ESTATUS','CONDICION','NIVEL','PEAJE','ADMINISTRA','JURISDI','CIRCULA',
                'ESCALA_VIS','VELOCIDAD','UNION_INI','UNION_FIN','LONGITUD','ANCHO',
                'FECHA_ACT','CALIREPR'
            ],
            'match_note': (
                'La ruta se vincula por código/ref y nombre de vialidad. '
                'Si no hay coincidencia suficiente, GeoRisk conserva el tramo visible '
                'pero no inventa atributos RNC.'
            ),
        },
        'records': records,
    }
    output.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(',', ':')),
        encoding='utf-8'
    )
    print(json.dumps(payload['meta'], ensure_ascii=False, indent=2))
    print(f'Índice generado: {output}')


if __name__ == '__main__':
    main()
