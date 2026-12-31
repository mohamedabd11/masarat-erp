"""Validate synthetic native/direct report PDFs against their captured source, not screenshots alone."""
from pathlib import Path
from html.parser import HTMLParser
import csv,fitz,re,json,sys,unicodedata
root=Path(sys.argv[1]);results=[]
sources=sorted(root.glob('all-*.html'))
expected=2*len(sources)+2*sum('-trial-' in s.stem for s in sources)
assert expected and len(list(root.glob('*.pdf')))==expected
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
def assert_trial_rows(doc, source, is_ar):
 # Compare every numeric cell to the CSV of the same scope, using PDF baselines
 # instead of text extraction order, which differs for right-to-left rows.
 with source.open(encoding='utf-8-sig',newline='') as handle:
  rows=[row for row in csv.reader(handle) if len(row)==12 and row[0].isdigit()]
 seen={}
 for p in doc:
  spans=[s for b in p.get_text('dict')['blocks'] for line in b.get('lines',[]) for s in line['spans']]
  for code,*fields in rows:
   hits=[r for r in p.search_for(code) if (r.x0>p.rect.width-67 if is_ar else r.x1<67)]
   if not hits:continue
   assert len(hits)==1 and code not in seen,(source.name,'duplicate account',code)
   hit=hits[0]
   baseline=next(s['origin'][1] for s in spans if code in s['text'] and abs(hit.y0-s['bbox'][1])<.1)
   numbers=sorted((s['origin'][0],s['text']) for s in spans if abs(s['origin'][1]-baseline)<.1 and re.fullmatch(r'—|-?\d[\d,]*\.\d{2}',s['text']))
   actual=[val for _,val in numbers][::-1 if is_ar else 1]
   expected=[f'{float(num):,.2f}' if float(num) else '—' for num in fields[3:]]
   assert actual==expected,(source.name,code,actual,expected)
   seen[code]=p.number
 assert set(seen)=={row[0] for row in rows},(source.name,'account rows missing')
 return seen
for source in sources:
 parser=Body();html=source.read_text();parser.feed(html);body=' '.join(parser.parts)
 is_trial='-trial-' in source.stem;is_ar='-ar-' in source.stem
 assert html.count('data-print-heading="true"')==1,source.name
 if not is_trial:
  assert 'data-balance-sheet-kpis' not in html
  assert html.count('data-balance-print-section=')>=3
 prefixes=[source.stem]+(['direct-'+source.stem.removeprefix('all-')] if is_trial else [])
 for prefix in prefixes:
  for paper in ['A4','Letter']:
   file=root/(prefix+'-'+paper+'.pdf');doc=fitz.open(file);text=normal('\n'.join(p.get_text() for p in doc))
   direct=prefix.startswith('direct-')
   if direct:
    account_pages=assert_trial_rows(doc,source.with_suffix('.csv'),is_ar)
    assert 'AGENCY-A' in doc.metadata['author'],file.name
    if not is_ar:assert doc.metadata['author']=='Synthetic Agency AGENCY-A',file.name
    assert text.count('التجميعية' if is_ar else 'hierarchy summaries')==1,file.name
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
     if direct:
      codes=[code for code,page_number in account_pages.items() if page_number==i]
      for digit,label in [('1','الأصول' if is_ar else 'Assets'),('3','حقوق الملكية' if is_ar else 'Equity')]:
       this_page=[code for code in codes if code.startswith(digit)]
       if not this_page:continue
       assert label in content,(file.name,i,'group label',label)
       earlier_page=any(page_number<i for code,page_number in account_pages.items() if code.startswith(digit))
       if earlier_page:assert ('تابع' if is_ar else 'continued') in content,(file.name,i,'continued group',label)
    elif re.search(r'ROW-L\d+',content):
     assert any(label in content for label in ['الالتزامات','االلتزامات','Liabilities']),(file.name,i,'liability heading')
     if continuation:
      assert ('تابع' if is_ar else 'continued') in content and '9,000.00' not in content,(file.name,i,'continuation without a duplicated subtotal')
     else:assert '9,000.00' in content,(file.name,i,'liability subtotal')
     continuation+=1
   if not is_trial and 'long' in file.name:
    assert continuation>=2,(file.name,'long section did not span pages')
    assert text.count('9,000.00')==1,(file.name,'duplicated liability subtotal')
   elif not is_trial:
    assert len(doc)==1,(file.name,'short balance sheet needs one page')
    # In the short fixture 9,490.02 is both an asset and the final total.
    # Compare its last occurrence with the liability column's right edge.
    if '9,490.02' in text and '19,686.98' in text:
     totals=doc[0].search_for('9,490.02');liabilities=doc[0].search_for('19,686.98')
     assert len(totals)>=2 and liabilities,file.name
     final=max(totals,key=lambda match:match.y0)
     assert abs(final.x1-liabilities[-1].x1)<.5,(file.name,'final amount misaligned')
   results.append({'file':file.name,'pages':len(doc),'amountsAndSignsComplete':True,'rowsComplete':True,'repeatingHeader':True,'pageBounds':True,'pageCounters':True,'rotation':0,'landscape':is_trial,'liabilityContinuationPages':continuation})
assert len(results)==expected
direct_count=sum(r['file'].startswith('direct-') for r in results)
record={'pdfCount':len(results),'pages':sum(r['pages'] for r in results),'directPdfCount':direct_count,'nativePdfCount':len(results)-direct_count,'nativeWindowsVerified':False,'rows':results}
(root/'pdf-results.json').write_text(json.dumps(record,indent=2)+'\n')
print(json.dumps({k:v for k,v in record.items() if k!='rows'}))
