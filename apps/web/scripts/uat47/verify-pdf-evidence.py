"""Validate synthetic native/direct report PDFs against their captured source, not screenshots alone."""
from pathlib import Path
from html.parser import HTMLParser
import fitz,re,json,sys,unicodedata
root=Path(sys.argv[1]);results=[]
assert len(list(root.glob('*.pdf')))==24
class Body(HTMLParser):
 def __init__(self):super().__init__();self.body=False;self.parts=[]
 def handle_starttag(self,tag,attrs):
  if tag=='body':self.body=True
 def handle_endtag(self,tag):
  if tag=='body':self.body=False
 def handle_data(self,data):
  if self.body:self.parts.append(data)
def normal(text):
 text=unicodedata.normalize('NFKC',text)
 return re.sub(r'(ROW-)\s*([ALE]?\d+)',r'\1\2',re.sub(r'[\u200e\u200f\u202a-\u202e\u2066-\u2069]','',text))
def amounts(text):return set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',text))
def markers(text):return set(re.findall(r'ROW-[ALE]?\d+',normal(text)))
for source in sorted(root.glob('all-*.html')):
 parser=Body();html=source.read_text();parser.feed(html);body=' '.join(parser.parts)
 is_trial='-trial-' in source.stem;is_ar='-ar-' in source.stem
 assert html.count('data-print-heading="true"')==1,source.name
 if not is_trial:
  assert 'data-balance-sheet-kpis' not in html
  assert html.count('data-balance-print-section=')==3
 prefixes=[source.stem]+(['direct-'+source.stem.removeprefix('all-')] if is_trial else [])
 for prefix in prefixes:
  for paper in ['A4','Letter']:
   file=root/(prefix+'-'+paper+'.pdf');doc=fitz.open(file);text=normal('\n'.join(p.get_text() for p in doc))
   assert amounts(body)<=amounts(text),(file.name,'lost values',amounts(body)-amounts(text))
   assert markers(body)<=markers(text),(file.name,'lost account rows',markers(body)-markers(text))
   for value in re.findall(r'(?:[-−]\s*|\()\s*(\d[\d,]*\.\d{2})',body):
    v=re.escape(value);assert re.search(rf'(?:[-−]\s*{v}|{v}\s*[-−]|\(\s*{v}\s*\))',text),(file.name,'lost sign',value)
   if is_trial and 'long' in file.name:
    assert len(doc)>1
    assert {'1,380,000,000.00','1,380,000,370.20','1,380,000,280.20','460.20','1,380,000,460.20'}<=amounts(text),file.name
   continuation=0
   for i,page in enumerate(doc):
    content=normal(page.get_text());assert 'AGENCY-A' in content,(file.name,i,'agency')
    assert ('ريال' in content and 'سعودي' in content) or 'Currency: Saudi riyal' in content,(file.name,i,'currency')
    assert '2026' in content and '31' in content,(file.name,i,'period')
    assert re.search(rf'\b{i+1}\s*/\s*{len(doc)}\b',content),(file.name,i,'counter')
    assert page.rotation==0 and (page.rect.width>page.rect.height)==is_trial,(file.name,i,'orientation')
    target=(841.89,595.28) if is_trial and paper=='A4' else (792,612) if is_trial else (595.28,841.89) if paper=='A4' else (612,792)
    assert abs(page.rect.width-target[0])<2 and abs(page.rect.height-target[1])<2,(file.name,i,'MediaBox')
    assert not [w for w in page.get_text('words') if w[0]<-.5 or w[1]<-.5 or w[2]>page.rect.width+.5 or w[3]>page.rect.height+.5],(file.name,i,'page bounds')
    if is_trial:
     assert all(w in content for w in (['المدة','الفترة','المجاميع','الختامية'] if is_ar else ['Opening','Period','Totals','Closing'])),(file.name,i,'repeated group headers')
    elif re.search(r'ROW-L\d+',content):
     assert (any(label in content for label in ['الالتزامات','االلتزامات']) if is_ar else 'Liabilities' in content) and '9,000.00' in content,(file.name,i,'liability continuation heading')
     continuation+=1
   if not is_trial and 'long' in file.name:assert continuation>=2,(file.name,'long section did not span pages')
   results.append({'file':file.name,'pages':len(doc),'amountsAndSignsComplete':True,'rowsComplete':True,'repeatingHeader':True,'pageBounds':True,'pageCounters':True,'rotation':0,'landscape':is_trial,'liabilityContinuationPages':continuation})
assert len(results)==24
record={'pdfCount':len(results),'pages':sum(r['pages'] for r in results),'directPdfCount':8,'nativePdfCount':16,'nativeWindowsVerified':False,'rows':results}
(root/'pdf-results.json').write_text(json.dumps(record,indent=2)+'\n')
print(json.dumps({k:v for k,v in record.items() if k!='rows'}))
