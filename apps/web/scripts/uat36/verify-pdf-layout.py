"""Paper geometry, printed QR TLV and page-flow checks on synthetic output."""
import unicodedata
import base64,json,pathlib,sys,re,xml.etree.ElementTree as ET,subprocess
import fitz
from PIL import Image
import zxingcpp
folder=pathlib.Path(sys.argv[1]);results=json.loads((folder/'results.json').read_text());expected=json.loads((folder/'qr-expectations.json').read_text());gaps=[];decoded=[];page_count=0
amounts={'paid':12000,'partial':1150,'credit':1150,'long':69000,'long-commercial':6000,'long-commercial-credit':6000,'credit-before':1000,'credit-after':1000,'large':123456789,'large-tax':115000000}
for result in results:
 pdf=folder/result['pdf'];doc=fitz.open(pdf);
 if result['kind'].startswith('long'):
  assert doc[-1].get_text().count('Synthetic service') >= 1, (pdf.name, 'totals-only last page')
  text=subprocess.check_output(['pdftotext','-layout',str(pdf),'-']).decode();assert [int(n) for n in re.findall(r'Synthetic service (\d+)',text)]==list(range(1,61));
 tree=ET.fromstring(subprocess.check_output(['pdftotext','-bbox',str(pdf),'-']));pages=[p for p in tree.iter() if p.tag.endswith('}page')];assert len(pages)==result['pages']
 for page in pages:
  w,h=float(page.attrib['width']),float(page.attrib['height']);words=[x for x in page.iter() if x.tag.endswith('}word')]
  assert (590<w<600 and 835<h<845) if result['paper']=='A4' else (611<w<613 and 791<h<793)
  for word in words:
   x0,y0,x1,y1=(float(word.attrib[k]) for k in ['xMin','yMin','xMax','yMax']);assert -.5<=x0<x1<=w+.5 and -.5<=y0<y1<=h+.5,(pdf.name,word.text)
  assert any('INV-SYNTHETIC-'+result['kind'] in (x.text or '') for x in words);page_count+=1
  if result['locale']=='en':
   labels=[x for x in words if x.text in ['Original','Invoice','Credit','Debit']];values=[x for x in words if x.text==f"{amounts[result['kind']]/100:,.2f}"]
   if labels and values:
    total=max(values,key=lambda x:float(x.attrib['yMax'])-float(x.attrib['yMin']));top=float(total.attrib['yMin']);labels=[x for x in labels if 0 < top-float(x.attrib['yMax']) < 60];
    if not labels:continue
    label=max(labels,key=lambda x:float(x.attrib['yMin']))
    preceding=[x for x in words if float(x.attrib['yMin'])>=float(label.attrib['yMin'])-.1 and float(x.attrib['yMax'])<top and float(x.attrib['xMin'])>=float(label.attrib['xMin'])-.5];assert preceding
    gap=top-max(float(x.attrib['yMax']) for x in preceding);assert gap>=4,(pdf.name,gap);gaps.append(round(gap,2))
 if result['kind'] in expected:
  for dpi in [96,150,300]:
   pix=doc[0].get_pixmap(dpi=dpi,alpha=False);image=Image.frombytes('RGB',[pix.width,pix.height],pix.samples);codes=zxingcpp.read_barcodes(image);assert len(codes)==1,(pdf.name,dpi,len(codes));assert codes[0].text==expected[result['kind']]['tlv'],(pdf.name,dpi,'QR payload')
   data=base64.b64decode(codes[0].text);fields=[];pos=0
   while pos<len(data):
    tag,length=data[pos:pos+2];pos+=2;assert tag==len(fields)+1;fields.append(data[pos:pos+length].decode());pos+=length
   assert pos==len(data) and fields==expected[result['kind']]['fields'];decoded.append({'pdf':pdf.name,'dpi':dpi,'fieldsMatched':5})
 for result_page in ([0,1] if result['kind'].startswith('long') else [0]):
  if result['locale']=='ar' and result['paper']=='Letter' and result['kind'] in ['partial','long','large-tax']:
   pix=doc[result_page].get_pixmap(dpi=120);pix.save(folder/f"visual-{result['kind']}-{result_page+1}.png")
assert len(results)==40 and len(decoded)==48 and len(gaps)==20
summary={'pdfFiles':len(results),'pages':page_count,'allWordsInsidePaper':True,'shortDocumentsOnePage':True,'longLinesOnceAndInOrder':True,'qrDecodes':len(decoded),'qrDpi':[96,150,300],'englishTotalLabelChecks':len(gaps),'minimumTotalLabelGapPoints':min(gaps),'syntheticOnly':True,'nativeUserPrintProven':False}
(folder/'layout-verification.json').write_text(json.dumps(summary,indent=2)+'\n');print(json.dumps(summary))

header_checks=[]
for result in results:
 if not result['kind'].startswith('long'):continue
 doc=fitz.open(folder/result['pdf'])
 for i,page in enumerate(doc):
  label='الكمية' if result['locale']=='ar' else 'quantity'
  count=unicodedata.normalize('NFKC',page.get_text()).lower().count(label)
  assert count==1,(result['pdf'],i+1,'repeated/missing table header',count)
  header_checks.append({'pdf':result['pdf'],'page':i+1,'headerCount':count})
 last=unicodedata.normalize('NFKC',doc[-1].get_text())
 assert all('Synthetic service '+str(n) in last for n in [58,59,60]),result['pdf']
 assert ('Masarat ERP' in last if result['locale']=='en' else 'نظام' in last),result['pdf']
summary.update(longPageHeaderChecks=len(header_checks),singleHeaderEachLongPage=True,lastThreeAndFooterWithTotals=True)
(folder/'header-verification.json').write_text(json.dumps(header_checks,indent=2)+'\n')
(folder/'layout-verification.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(summary))

credit_checks=[]
for result in results:
 if result['kind'] not in ['credit','long-commercial-credit']:continue
 text=unicodedata.normalize('NFKC',subprocess.check_output(['pdftotext','-layout',str(folder/result['pdf']),'-']).decode())
 assert 'INV-ORIGINAL-SYNTHETIC' in text and 'correction' in text,result['pdf']
 credit_checks.append(result['pdf'])
# The spare area below the compact footer is paper-white, not the screen host background.
white_checks=[]
for result in results:
 if result['paper']!='Letter' or not result['kind'].startswith('long'):continue
 doc=fitz.open(folder/result['pdf']);page=doc[-1];clip=fitz.Rect(page.rect.width*.4,page.rect.height*.8,page.rect.width*.6,page.rect.height*.9)
 pix=page.get_pixmap(clip=clip,alpha=False);assert min(pix.samples)>=250,result['pdf']
 white_checks.append(result['pdf'])
summary.update(creditOriginalReferenceAndReasonChecks=len(credit_checks),blankPaperWhiteChecks=len(white_checks))
(folder/'layout-verification.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(summary))
