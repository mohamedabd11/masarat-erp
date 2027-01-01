"""Check the actual native PDFs against captured print text, including long disclosure continuation."""
from pathlib import Path
from html.parser import HTMLParser
from collections import Counter
import fitz,json,re,sys,unicodedata
root=Path(sys.argv[1]);rows=[]
class Body(HTMLParser):
 def __init__(self):super().__init__();self.active=False;self.parts=[]
 def handle_starttag(self,tag,attrs):
  if tag=='body':self.active=True
 def handle_endtag(self,tag):
  if tag=='body':self.active=False
 def handle_data(self,text):
  if self.active:self.parts.append(text)
def norm(text):
 text=unicodedata.normalize('NFKC',text)
 return re.sub(r'(ROW-L|NOTE-)\s*(\d+)',r'\1\2',re.sub(r'[\u200e\u200f\u202a-\u202e\u2066-\u2069]','',text))
def amounts(text):return set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',text))
for group in ['print-final','long-notes']:
 folder=root/group
 for locale in ['ar','en']:
  html=(folder/f'draft-{locale}.html').read_text();parser=Body();parser.feed(html);source=' '.join(parser.parts)
  assert 'data-financial-review' not in html
  expected=amounts(source);expected_rows=Counter(re.findall(r'ROW-L\d+',source))
  for paper in ['A4','Letter']:
   path=folder/f'draft-{locale}-{paper}.pdf';doc=fitz.open(path);texts=[norm(p.get_text()) for p in doc];text='\n'.join(texts)
   assert expected<=amounts(text),(path,'missing amounts',expected-amounts(text))
   actual_rows=Counter(re.findall(r'ROW-L\d+',text));assert all(actual_rows[k]>=v for k,v in expected_rows.items()),(path,'missing liability rows')
   for value in re.findall(r'(?:[-−]\s*|\()\s*(\d[\d,]*\.\d{2})',source):
    n=re.escape(value);assert re.search(rf'(?:[-−]\s*{n}|{n}\s*[-−]|\(\s*{n}\s*\))',text),(path,'lost sign',value)
   if group=='long-notes':assert set(range(200))<=set(map(int,re.findall(r'NOTE-(\d+)',text))),(path,'lost disclosure tokens')
   liability_pages=0
   for i,page in enumerate(doc):
    t=texts[i];assert ('وكالة' in t and 'A' in t) if locale=='ar' else 'Agency B' in t,(path,i,'repeating agency')
    assert ('ريال' in t and 'سعودي' in t) or 'Saudi riyal' in t,(path,i,'currency')
    assert '2026' in t and '2025' in t,(path,i,'both periods')
    assert re.search(rf'\b{i+1}\s*/\s*{len(doc)}\b',t),(path,i,'page number')
    assert page.rotation==0 and page.rect.width<page.rect.height,(path,i,'orientation')
    target=(595.28,841.89) if paper=='A4' else (612,792)
    assert abs(page.rect.width-target[0])<2 and abs(page.rect.height-target[1])<2,(path,i,'paper dimensions')
    assert not [w for w in page.get_text('words') if w[0]<-.5 or w[1]<-.5 or w[2]>page.rect.width+.5 or w[3]>page.rect.height+.5],(path,i,'page bounds')
    assert any(token in t for token in (['قائمة','إيضاح','القراءة'] if locale=='ar' else ['Statement','Income','accounting review','analysis'])),(path,i,'missing substatement title')
    if re.search('ROW-L\\d+',t):
     if liability_pages:assert ('تابع' in t if locale=='ar' else 'continued' in t),(path,i,'missing continuation title')
     liability_pages+=1
   assert liability_pages>=2,(path,'long account sample did not continue')
   rows.append({'file':str(path.relative_to(root)),'pages':len(doc),'amountsAndSignsComplete':True,'liabilityRowsComplete':True,'disclosureTokensComplete':group=='long-notes','substatementTitles':True,'pageHeadersCountersAndBounds':True,'rotation':0,'nativeWindowsTested':False})
assert len(rows)==8
record={'pdfCount':8,'pages':sum(r['pages'] for r in rows),'nativeWindowsTested':False,'rows':rows};(root/'pdf-results.json').write_text(json.dumps(record,indent=2)+'\n');print(json.dumps({k:v for k,v in record.items() if k!='rows'}))
