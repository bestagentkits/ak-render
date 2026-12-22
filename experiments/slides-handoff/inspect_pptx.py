"""Inspect the spike's PPTX output. Usage: python3 -I inspect_pptx.py <out-dir>

Checks XML well-formedness, relationship targets and content types, compares
normalized parts of two runs, inventories objects with python-pptx, edits text,
picture and chart data, and converts with LibreOffice. None of this is evidence
about Microsoft PowerPoint or Keynote.
"""
import io, json, os, posixpath, re, shutil, subprocess, sys, tempfile, zipfile
from lxml import etree
from pptx import Presentation
from pptx.chart.data import CategoryChartData

out = sys.argv[1]


def parts(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    return {n: z.read(n) for n in z.namelist()}


def normalized(data, prefix=''):
    """Part name to bytes, with embedded packages opened and timestamps removed."""
    result = {}
    for name, body in parts(data).items():
        if name.endswith('.xlsx'):
            result.update(normalized(body, prefix + name + '!'))
            continue
        body = re.sub(rb'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z', b'T', body)
        result[prefix + name] = body
    return result


def integrity(data):
    files = parts(data)
    problems = []
    types = etree.fromstring(files['[Content_Types].xml'])
    defaults = {e.get('Extension').lower() for e in types if e.get('Extension')}
    overrides = {e.get('PartName') for e in types if e.get('PartName')}
    for name, body in files.items():
        if name.endswith(('.xml', '.rels')):
            try:
                etree.fromstring(body)
            except etree.XMLSyntaxError as error:
                problems.append(f'{name}: {error}')
        if not name.endswith('/') and '/' + name not in overrides and name.rsplit('.', 1)[-1].lower() not in defaults:
            problems.append(f'{name}: no content type')
        if name.endswith('.rels'):
            base = posixpath.dirname(posixpath.dirname(name))
            for rel in etree.fromstring(body):
                if rel.get('TargetMode') == 'External':
                    problems.append(f'{name}: external {rel.get("Target")}')
                    continue
                target = rel.get('Target')
                path = target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join(base, target))
                if path not in files:
                    problems.append(f'{name}: missing {target}')
    problems += [f'{o}: override without part' for o in overrides if o.lstrip('/') not in files]
    return problems


def inventory(path):
    deck = Presentation(path)
    result = []
    for index, slide in enumerate(deck.slides, 1):
        shapes = []
        for s in slide.shapes:
            kind = ('table' if s.has_table else 'chart' if s.has_chart else
                    'picture' if s.shape_type == 13 else
                    'title' if s.is_placeholder else
                    'text' if s.has_text_frame and s.text_frame.text else 'shape')
            shapes.append({'name': s.name, 'kind': kind})
        notes = slide.notes_slide.notes_text_frame.text if slide.has_notes_slide and slide.notes_slide.notes_text_frame else ''
        result.append({'slide': index, 'hidden': slide._element.get('show') == '0', 'objects': shapes, 'notes': bool(notes)})
    return result


def edit_round_trip(path, work):
    deck = Presentation(path)
    done = {'text': False, 'picture': False, 'chart': False}
    for slide in deck.slides:
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text and not done['text']:
                shape.text_frame.paragraphs[0].runs[0].text = 'Edited title'
                done['text'] = True
            if shape.shape_type == 13 and not done['picture']:
                image = next(r for r in slide.part.rels.values() if r.reltype.endswith('/image'))
                image.target_part._blob = image.target_part.blob[:-12] + image.target_part.blob[-12:]
                done['picture'] = True
            if shape.has_chart and not done['chart']:
                data = CategoryChartData()
                data.categories = ['Q1', 'Q2', 'Q3', 'Q4']
                data.add_series('Edited', (1, 2, 3, 4))
                shape.chart.replace_data(data)
                done['chart'] = True
    saved = os.path.join(work, 'edited.pptx')
    deck.save(saved)
    reopened = Presentation(saved)
    values = [list(s.chart.plots[0].series[0].values) for sl in reopened.slides for s in sl.shapes if s.has_chart]
    done['reopened_chart_values'] = values[0] if values else None
    return done


def libreoffice(path, work, fmt):
    subprocess.run(['soffice', f'-env:UserInstallation=file://{work}/profile', '--headless', '--convert-to', fmt, '--outdir', work, path],
                   check=True, capture_output=True, timeout=120)
    return os.path.join(work, os.path.splitext(os.path.basename(path))[0] + '.' + fmt)


summary = {}
results = os.path.join(os.path.dirname(os.path.abspath(out)), 'results')
os.makedirs(results, exist_ok=True)
for variant in ('handoff', 'missing-font'):
    entry = {}
    for name in ('geometry', 'html'):
        ext = 'json' if name == 'geometry' else 'html'
        a, b = (open(f'{out}/{variant}.{name}-{r}.{ext}', 'rb').read() for r in (1, 2))
        entry[f'{name}_identical'] = a == b
    for adapter in ('native', 'gen'):
        one, two = (open(f'{out}/{variant}.{adapter}-{r}.pptx', 'rb').read() for r in (1, 2))
        a, b = normalized(one), normalized(two)
        info = {
            'bytes': len(one),
            'byte_identical': one == two,
            'normalized_identical': a == b,
            'differing_parts': sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k)),
            'integrity_problems': integrity(one),
        }
        with tempfile.TemporaryDirectory() as work:
            source = os.path.join(work, f'{variant}-{adapter}.pptx')
            shutil.copy(f'{out}/{variant}.{adapter}-1.pptx', source)
            try:
                info['inventory'] = inventory(source)
                info['python_pptx_edit'] = edit_round_trip(source, work)
                pdf = libreoffice(source, work, 'pdf')
                subprocess.run(['pdftoppm', '-r', '32', '-png', pdf, os.path.join(work, 'p')], check=True)
                pages = sorted(f for f in os.listdir(work) if f.startswith('p-'))
                subprocess.run(['montage', *[os.path.join(work, p) for p in pages], '-tile', '2x', '-geometry', '+6+6', os.path.join(results, f'{variant}-{adapter}-libreoffice.jpg')], check=True)
                info['libreoffice_pdf_pages'] = len(pages)
                text = subprocess.run(['pdftotext', '-layout', pdf, '-'], check=True, capture_output=True, text=True).stdout
                info['libreoffice_title_text_present'] = 'Chiến lược' in text
                os.mkdir(os.path.join(work, 're'))
                subprocess.run(['soffice', f'-env:UserInstallation=file://{work}/profile', '--headless', '--convert-to', 'pptx:Impress MS PowerPoint 2007 XML', '--outdir', os.path.join(work, 're'), source], check=True, capture_output=True, timeout=120)
                info['libreoffice_resave'] = inventory(os.path.join(work, 're', f'{variant}-{adapter}.pptx'))
            except Exception as error:  # a failed step is a finding
                info['error'] = f'{type(error).__name__}: {error}'
        entry[adapter] = info
    summary[variant] = entry
for variant in ('handoff',):
    data = open(f'{out}/{variant}.audience.pptx', 'rb').read()
    blob = b''.join(parts(data).values())
    summary['audience_pptx_private_text'] = [t for t in ('Chào mừng', 'Internal only', 'Pause on', 'Backup') if t.encode() in blob]
with open(os.path.join(results, 'summary.json'), 'w', encoding='utf-8') as handle:
    json.dump(summary, handle, indent=1, ensure_ascii=False)
    handle.write('\n')
brief = json.loads(json.dumps(summary))
for v in ('handoff', 'missing-font'):
    for a in ('native', 'gen'):
        info = brief[v][a]
        for key in ('inventory', 'libreoffice_resave'):
            if key in info:
                info[key] = [' '.join(o['kind'] for o in s['objects']) + (' +notes' if s['notes'] else '') for s in info[key]]
print(json.dumps(brief, indent=1, ensure_ascii=False))
