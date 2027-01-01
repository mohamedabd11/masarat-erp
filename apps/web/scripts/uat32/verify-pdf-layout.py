"""Check delivered PDF geometry, reference placement and total-label separation."""
import json, pathlib, subprocess, sys, xml.etree.ElementTree as ET
folder=pathlib.Path(sys.argv[1]);results=json.loads((folder/'results.json').read_text());gaps=[];pages_checked=0
amounts={'paid':12000,'partial':1150,'credit':1150,'long':69000,'credit-before':1000,'credit-after':1000,'large':123456789,'large-tax':115000000}
for result in results:
    pdf=folder/result['pdf'];root=ET.fromstring(subprocess.check_output(['pdftotext','-bbox',str(pdf),'-']))
    pages=[e for e in root.iter() if e.tag.endswith('}page')]
    assert len(pages)==result['pages']
    for page in pages:
        width,height=float(page.attrib['width']),float(page.attrib['height'])
        words=[e for e in page.iter() if e.tag.endswith('}word')]
        for word in words:
            x0,y0,x1,y1=(float(word.attrib[k]) for k in ['xMin','yMin','xMax','yMax'])
            assert -.5<=x0<x1<=width+.5 and -.5<=y0<y1<=height+.5,(pdf.name,word.text)
        assert any(('INV-SYNTHETIC-'+result['kind']) in (w.text or '') for w in words),(pdf.name,'page reference')
        pages_checked+=1
        if result['locale']!='en':continue
        expected=f"{amounts[result['kind']]/100:,.2f}"
        values=[w for w in words if w.text==expected]
        labels=[w for w in words if w.text=='Original']
        if not labels:continue
        assert values,(pdf.name,'missing total')
        total=max(values,key=lambda w:float(w.attrib['yMax'])-float(w.attrib['yMin']))
        label=labels[0];top=float(total.attrib['yMin'])
        label_words=[w for w in words if float(w.attrib['yMin'])>=float(label.attrib['yMin'])-.1 and float(w.attrib['yMax'])<top and float(w.attrib['xMin'])>=float(label.attrib['xMin'])-.5]
        assert label_words,(pdf.name,'title must stay above amount')
        gap=top-max(float(w.attrib['yMax']) for w in label_words)
        assert gap>=4,(pdf.name,'title/amount gap',gap)
        gaps.append({'pdf':pdf.name,'gapPoints':round(gap,2)})
assert len(results)==48 and len(gaps)==24
summary={'pdfFiles':len(results),'pagesChecked':pages_checked,'wordsWithinPaperBounds':True,'referenceOnEveryPage':True,'englishTotalSeparationsChecked':len(gaps),'minimumTotalTitleGapPoints':round(min(r['gapPoints'] for r in gaps),2),'gaps':gaps}
(folder/'layout-verification.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps({k:v for k,v in summary.items() if k!='gaps'}))
