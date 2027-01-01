"""Check every local PDF page, not a first-page screenshot; synthetic developer evidence."""
from pathlib import Path
from html.parser import HTMLParser
import fitz,re,json,sys
root=Path(sys.argv[1]);rows=[]
# Collect the complete run before validating; a partially generated evidence set is not a passing result.
assert len(list(root.glob('*.pdf')))==40, 'Expected complete 40-PDF evidence set'
class Body(HTMLParser):
 def __init__(self):super().__init__();self.body=False;self.chunks=[]
 def handle_starttag(self,tag,attrs):
  if tag=='body':self.body=True
 def handle_endtag(self,tag):
  if tag=='body':self.body=False
 def handle_data(self,data):
  if self.body:self.chunks.append(data)
for html in sorted([*root.glob('all-*.html'),*root.glob('appendix-*.html'),*root.glob('focused-*.html')]):
 parser=Body();parser.feed(html.read_text());body=' '.join(parser.chunks)
 expected=set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',body));markers=set(re.findall(r'ROW-\d+',body))
 for paper in ['A4','Letter']:
  path=html.with_name(html.stem+'-'+paper+'.pdf');doc=fitz.open(path);text='\n'.join(page.get_text() for page in doc);text=re.sub(r'(ROW-)\s+(\d+)',r'\1\2',text)
  actual=set(re.findall(r'(?<![\d.,])\d[\d,]*\.\d{2}(?!\d)',text));assert expected<=actual,(path.name,'missing amounts',expected-actual)
  assert markers<=set(re.findall(r'ROW-\d+',text)),(path.name,'missing rows')
  if html.stem.startswith('all-cashflow-') and html.stem.endswith('-long'):assert 'ROW-0' in doc[0].get_text(),(path.name,'blank first page')
  if html.stem.startswith('all-ap-en-'):assert any(word[4].casefold()=='unallocated' for page in doc for word in page.get_text('words')),(path.name,'broken header')
  if html.stem.startswith('voucher-'):
   assert 'PV-SELECTED-REV' in text and 'PV-ORIGINAL' in text and '12.34' in text,path.name
   assert 'PRIVATE-JOURNAL-LABEL' not in text,path.name
   if html.stem.endswith('-long'):assert 'REF-END' in text,path.name
  for index,page in enumerate(doc):
   content=page.get_text();assert re.search(rf'\b{index+1}\s*/\s*{len(doc)}\b',content),(path.name,index,'page counter')
   if not html.stem.startswith('voucher-'):assert 'SAR' in content,(path.name,index,'currency')
   outside=[word[:5] for word in page.get_text('words') if word[0]<-0.5 or word[1]<-0.5 or word[2]>page.rect.width+0.5 or word[3]>page.rect.height+0.5];assert not outside,(path.name,'page overflow',outside[:2])
  rows.append({'file':path.name,'pages':len(doc),'allAmountsPresent':True,'allMarkersPresent':True,'pageBounds':True,'pageCounters':True})
for path in sorted(root.glob('document-*.pdf')):
 doc=fitz.open(path);text='\n'.join(page.get_text() for page in doc);assert 'OTHER-PRIVATE-PHONE' not in text and 'DO-NOT-PRINT-APPROVAL' not in text,path.name
 for index,page in enumerate(doc):
  assert not [w for w in page.get_text('words') if w[0]<-0.5 or w[1]<-0.5 or w[2]>page.rect.width+0.5 or w[3]>page.rect.height+0.5],(path.name,'page overflow')
  assert re.search(rf'\b{index+1}\s*/\s*{len(doc)}\b',page.get_text()),(path.name,index,'page counter')
 rows.append({'file':path.name,'pages':len(doc),'unrelatedCustomerExcluded':True,'openingApprovalExcluded':True,'pageBounds':True,'pageCounters':True})
assert len([r for r in rows if r['file'].startswith('all-')])==16
assert len([r for r in rows if r['file'].startswith('appendix-')])==8
assert len([r for r in rows if r['file'].startswith('focused-')])==12
assert len([r for r in rows if r['file'].startswith('document-')])==4
assert len(rows)==40
result={'pdfCount':len(rows),'pages':sum(row['pages'] for row in rows),'scope':'UAT-44 changed reports and customer documents only','rows':rows};(root/'pdf-results.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items() if k!='rows'}))
