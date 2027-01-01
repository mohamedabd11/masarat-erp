"""Validate complete synthetic evidence, including every PDF page and CSS-only orientation."""
from pathlib import Path
from html.parser import HTMLParser
import fitz,re,json,sys
root=Path(sys.argv[1]);rows=[]
assert len(list(root.glob('*.pdf')))==142, 'Collect the complete evidence set first'
class Body(HTMLParser):
 def __init__(self):super().__init__();self.body=False;self.chunks=[]
 def handle_starttag(self,tag,attrs):
  if tag=='body':self.body=True
 def handle_endtag(self,tag):
  if tag=='body':self.body=False
 def handle_data(self,data):
  if self.body:self.chunks.append(data)
for html in sorted([*root.glob('all-*.html'),*root.glob('appendix-*.html'),*root.glob('landscape-*.html'),*root.glob('header-en-*.html')]):
 parser=Body();source=html.read_text();parser.feed(source);body=' '.join(parser.chunks)
 expected=set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',body));markers=set(re.findall(r'ROW-\d+',body))
 negatives=set(re.findall(r'(?:[-−]\s*|\()\s*(\d[\d,]*\.\d{2})',body))
 assert source.count('data-print-heading="true"')==1,html.name
 assert 'text-align: center' in source and 'AGENCY-A' in body,html.name
 assert 'data-document-controls' not in source and 'data-financial-report-header' not in source,html.name
 for paper in ['A4','Letter']:
  path=html.with_name(html.stem+'-'+paper+'.pdf');doc=fitz.open(path);text='\n'.join(page.get_text() for page in doc);text=re.sub(r'(ROW-)\s+(\d+)',r'\1\2',text)
  actual=set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',text));assert expected<=actual,(path.name,'missing amounts',expected-actual)
  assert markers<=set(re.findall(r'ROW-\d+',text)),(path.name,'missing rows')
  normalized=re.sub(r'\s+',' ',re.sub(r'[\u200e\u200f\u202a-\u202e\u2066-\u2069]','',text))
  for value in negatives:
   n=re.escape(value);assert re.search(rf'(?:[-−]\s*{n}|{n}\s*[-−]|\(\s*{n}\s*\))',normalized),(path.name,'lost negative sign',value)
  if html.stem.startswith('all-ap-en-'):assert any(w[4].casefold()=='unallocated' for p in doc for w in p.get_text('words')),(path.name,'broken header')
  if 'ROW-0' in markers:assert re.search(r'ROW-\s*0\b',doc[0].get_text()),(path.name,'blank first data page')
  landscape='-trial-' in html.stem
  for index,page in enumerate(doc):
   content=page.get_text();assert 'AGENCY-A' in content,(path.name,index,'missing repeating agency')
   assert ('ريال' in content and 'سعودي' in content) or 'Currency: Saudi riyal' in content,(path.name,index,'missing currency')
   if '-ar-' in path.name:assert 'SAR' not in content,(path.name,index,'redundant Arabic ISO header')
   assert re.search(rf'\b{index+1}\s*/\s*{len(doc)}\b',content),(path.name,index,'page counter')
   assert (page.rect.width>page.rect.height)==landscape and page.rotation==0,(path.name,index,'orientation')
   target=(841.89,595.28) if landscape and paper=='A4' else (792,612) if landscape else (595.28,841.89) if paper=='A4' else (612,792)
   assert abs(page.rect.width-target[0])<2 and abs(page.rect.height-target[1])<2,(path.name,'paper size',page.rect)
   assert not [w for w in page.get_text('words') if w[0]<-.5 or w[1]<-.5 or w[2]>page.rect.width+.5 or w[3]>page.rect.height+.5],(path.name,index,'page overflow')
  rows.append({'file':path.name,'pages':len(doc),'allAmountsAndSignsPresent':True,'allMarkersPresent':True,'repeatingAgencyAndCurrency':True,'pageCounters':True,'pageBounds':True,'orientation':'landscape' if landscape else 'portrait'})
for path in sorted(root.glob('document-*.pdf')):
 doc=fitz.open(path);text='\n'.join(page.get_text() for page in doc)
 assert 'OTHER-PRIVATE-PHONE' not in text and 'DO-NOT-PRINT-APPROVAL' not in text,path.name
 for index,page in enumerate(doc):
  assert re.search(rf'\b{index+1}\s*/\s*{len(doc)}\b',page.get_text()),(path.name,index,'page counter')
  assert not [w for w in page.get_text('words') if w[0]<-.5 or w[1]<-.5 or w[2]>page.rect.width+.5 or w[3]>page.rect.height+.5],(path.name,index,'page overflow')
 if 'customer' in path.name:assert 'SAR' not in text,path.name
 rows.append({'file':path.name,'pages':len(doc),'foreignDetailsAndOpeningApprovalExcluded':True,'pageBounds':True,'pageCounters':True})
assert len(rows)==142
assert len(fitz.open(root/'all-cashflow-ar-short-A4.pdf'))==1
assert len(fitz.open(root/'all-cashflow-en-short-Letter.pdf'))==1
result={'pdfCount':len(rows),'pages':sum(r['pages'] for r in rows),'shortCashflowOnePage':True,'cssOnlyLandscapeFiles':10,'nativeWindowsVerified':False,'rows':rows};(root/'pdf-results.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items() if k!='rows'}))
