'use client';
import { jsPDF } from 'jspdf';
import autoTable, { __createTable, type CellDef, type RowInput, type UserOptions } from 'jspdf-autotable';

export type PdfPaper = 'a4' | 'letter';
export type PdfAmounts = readonly number[];
export interface TrialPdfRow {code:string;name:string;level:number;summary:boolean;amounts:PdfAmounts}
export interface TrialPdfModel {
  isAr:boolean;agencyName:string;title:string;lines:string[];warning?:string;
  groups:{label:string;amounts:PdfAmounts;rows:TrialPdfRow[]}[];
  totals:PdfAmounts;
}
export type TrialPdfFonts={regular:Uint8Array;bold:Uint8Array;arabicRegular:Uint8Array;arabicBold:Uint8Array};

export async function loadTrialPdfFonts(signal:AbortSignal):Promise<TrialPdfFonts> {
  const load=async(name:string)=>{
    const response=await fetch('/fonts/'+name,{signal,cache:'force-cache'});
    if(!response.ok)throw Error('PDF font unavailable');
    return new Uint8Array(await response.arrayBuffer());
  };
  const [regular,bold,arabicRegular,arabicBold]=await Promise.all([load('Tajawal-Regular.ttf'),load('Tajawal-Bold.ttf'),load('Amiri-Regular.ttf'),load('Amiri-Bold.ttf')]);
  signal.throwIfAborted();return {regular,bold,arabicRegular,arabicBold};
}
function base64(bytes:Uint8Array) {
  let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(text);
}
/** Vector PDF with fixed MediaBox/zero rotation, independent of browser print tickets. */
export function createTrialBalancePdf(model:TrialPdfModel,paper:PdfPaper,fonts:TrialPdfFonts):Blob {
  const values=[model.totals,...model.groups.flatMap(group=>[group.amounts,...group.rows.map(entry=>entry.amounts)])];
  if(values.some(row=>row.length!==8||row.some(n=>!Number.isSafeInteger(n))))throw Error('Invalid PDF amount structure');
  const doc=new jsPDF({orientation:'landscape',unit:'pt',format:paper,compress:true,putOnlyUsedFonts:true});
  doc.addFileToVFS('Tajawal-Regular.ttf',base64(fonts.regular));doc.addFont('Tajawal-Regular.ttf','Tajawal','normal');
  doc.addFileToVFS('Tajawal-Bold.ttf',base64(fonts.bold));doc.addFont('Tajawal-Bold.ttf','Tajawal','bold');
  doc.addFileToVFS('Amiri-Regular.ttf',base64(fonts.arabicRegular));doc.addFont('Amiri-Regular.ttf','PDFText','normal');
  doc.addFileToVFS('Amiri-Bold.ttf',base64(fonts.arabicBold));doc.addFont('Amiri-Bold.ttf','PDFText','bold');
  const originalText=doc.text.bind(doc);
  doc.text=(text,x,y,options,transform)=>originalText(text,x,y,{...options,isInputVisual:false,isOutputVisual:true,isOutputRtl:false},transform);
  doc.setFont('Tajawal','normal');doc.setLanguage(model.isAr?'ar-SA':'en-US');
  doc.setProperties({title:model.title,subject:model.lines.join(' · '),author:model.agencyName,creator:'Masarat report exporter'});
  // Reject unavailable glyphs instead of silently omitting part of a registered name.
  const texts=[model.agencyName,model.title,...model.lines,model.warning??'',...model.groups.flatMap(group=>[group.label,...group.rows.flatMap(row=>[row.code,row.name])])];
  for(const style of ['normal','bold']){
    doc.setFont('PDFText',style);
    const font=doc.getFont().metadata as {characterToGlyph:(point:number)=>number};
    for(const text of texts)for(const char of doc.processArabic(text)){
      const point=char.codePointAt(0)!;
      if(!/\s|[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(char)&&(point>0xffff||!font.characterToGlyph(point)))throw Error('PDF text contains an unsupported glyph');
    }
  }
  doc.setFont('Tajawal','normal');
  const pageWidth=doc.internal.pageSize.getWidth(),pageHeight=doc.internal.pageSize.getHeight(),margin=24,available=pageWidth-2*margin;
  const format=(n:number,dash=true)=>n===0&&dash?'—':new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}).format(n/100);
  const groups=model.isAr?['رصيد أول المدة','حركة الفترة','المجاميع','الأرصدة الختامية']:['Opening balances','Period movements','Totals','Closing balances'];
  const debit=model.isAr?'مدين':'Debit',credit=model.isAr?'دائن':'Credit';
  const numeric=(amounts:PdfAmounts,grand=false,bold=false):CellDef[]=>amounts.map(n=>({content:format(n,!grand),styles:{halign:'right' as const,font:'Tajawal',fontStyle:bold?'bold' as const:'normal' as const}}));
  const row=(label:CellDef,amounts:PdfAmounts,grand=false):RowInput=>{
    const cells:CellDef[]=[{...label,colSpan:2},...numeric(amounts,grand,true)];
    return model.isAr?cells.reverse():cells;
  };
  const sections=model.groups.filter(group=>group.rows.length).map(group=>{
    const style: CellDef['styles'] = {fontStyle:'bold',fillColor:[241,245,249]};
    const heading=row({content:group.label,styles:style},group.amounts);
    const continued:RowInput=[{content:group.label+(model.isAr?' — تابع':' (continued)'),colSpan:10,
      styles:{...style,font:'PDFText',halign:model.isAr?'right':'left'}}];
    const accounts:RowInput[]=group.rows.map(entry=>{
      const cells:CellDef[]=[{content:entry.code},{content:entry.name,styles:{halign:model.isAr?'right':'left',cellPadding:{top:3,bottom:3,left:model.isAr?3:3+Math.min(6,Math.max(0,entry.level-1))*5,right:model.isAr?3+Math.min(6,Math.max(0,entry.level-1))*5:3}}},...numeric(entry.amounts,false,entry.summary)];
      if(entry.summary)for(const cell of cells)cell.styles={...cell.styles,fontStyle:'bold'};
      return model.isAr?cells.reverse():cells;
    });
    return {heading,continued,accounts};
  });
  const total=row({content:model.isAr?'الإجمالي الكلي':'Grand total',styles:{fontStyle:'bold',fillColor:[226,232,240]}},model.totals,true);
  doc.setFont('Tajawal','bold');doc.setFontSize(9);let numberWidth=0;
  for(const amounts of values)for(const n of amounts)numberWidth=Math.max(numberWidth,doc.getTextWidth(format(n,false))+8);
  const numericWidth=Math.max(54,numberWidth),codeWidth=40,nameWidth=available-8*numericWidth-codeWidth;
  // Never reduce font size or silently clip a financial value to make it fit.
  if(nameWidth<82)throw Error('PDF numeric columns exceed paper capacity');
  const widths=[codeWidth,nameWidth,...Array(8).fill(numericWidth)];if(model.isAr)widths.reverse();
  const note=model.isAr?'الإجماليات من الحسابات المباشرة؛ الصفوف التجميعية لا تُجمع مرة أخرى.':'Totals use direct accounts; hierarchy summaries are not added again.';
  const headings=[{text:model.agencyName,bold:false,size:10},{text:model.title,bold:true,size:12},...model.lines.map(text=>({text,bold:false,size:9})),{text:model.warning,bold:true,size:9}].filter(item=>!!item.text);
  const headerLines=headings.map(item=>{doc.setFont('PDFText',item.bold?'bold':'normal');doc.setFontSize(item.size);return {...item,lines:doc.splitTextToSize(item.text!,available) as string[]}});
  const headerHeight=headerLines.reduce((sum,item)=>sum+item.lines.length*(item.size+3),0)+margin+5;
  if(headerHeight>pageHeight/2)throw Error('PDF heading exceeds paper capacity');
  const head:RowInput[]=[model.isAr?[...groups.slice().reverse().map(content=>({content,colSpan:2})),{content:'اسم الحساب',rowSpan:2},{content:'الكود',rowSpan:2}]:[{content:'Code',rowSpan:2},{content:'Account name',rowSpan:2},...groups.map(content=>({content,colSpan:2}))],Array.from({length:4},()=>model.isAr?[credit,debit]:[debit,credit]).flat()];
  const bottom=38;
  const options:UserOptions={
    head,theme:'grid',startY:headerHeight,margin:{top:headerHeight,bottom,left:margin,right:margin},
    styles:{font:'PDFText',fontSize:9,cellPadding:3,textColor:20,lineColor:[210,215,220],lineWidth:0.3,overflow:'linebreak',valign:'middle'},
    headStyles:{font:'PDFText',fontStyle:'bold',halign:'center',fillColor:[238,242,247],textColor:20},
    columnStyles:Object.fromEntries(widths.map((width,index)=>[index,{cellWidth:width,font:(model.isAr?index<8:index>=2)?'Tajawal':'PDFText',halign:(model.isAr?index<8:index>=2)?'right':model.isAr?'right':'left'}])),
    showHead:'everyPage',rowPageBreak:'avoid',
    willDrawPage:()=>{
      let y=margin;
      for(const item of headerLines){
        doc.setFont('PDFText',item.bold?'bold':'normal');doc.setFontSize(item.size);
        for(const line of item.lines){doc.text(line,pageWidth/2,y,{align:'center'});y+=item.size+3;}
      }
    },
  };
  // Measure wrapped rows with the same fixed widths, fonts and padding used to draw them.
  const measured=__createTable(doc,{...options,body:[...sections.flatMap(section=>[section.heading,section.continued,...section.accounts]),total]});
  const capacity=pageHeight-headerHeight-bottom-measured.getHeadHeight(measured.columns)-1;
  const heights=new Map(measured.body.map(item=>[item.raw as RowInput,item.height]));
  const height=(item:RowInput)=>heights.get(item)!;
  const pagesToDraw:RowInput[][]=[[]];
  let page=pagesToDraw[0], remaining=capacity;
  const nextPage=()=>{page=[];pagesToDraw.push(page);remaining=capacity;};
  const add=(item:RowInput)=>{
    if(height(item)>remaining)throw Error('PDF account row exceeds paper capacity');
    page.push(item);
    remaining-=height(item);
  };
  for(const [sectionIndex,section] of sections.entries()){
    const lastSection=sectionIndex===sections.length-1;
    const bundle=(index:number)=>height(section.accounts[index])+(lastSection&&index===section.accounts.length-1?height(total):0);
    if(page.length&&height(section.heading)+bundle(0)>remaining)nextPage();
    add(section.heading);
    for(const [index,account] of section.accounts.entries()){
      if(index>0&&bundle(index)>remaining){nextPage();add(section.continued);}
      add(account);
    }
  }
  if(height(total)>remaining)nextPage();
  add(total);
  for(const [index,body] of pagesToDraw.entries()){
    if(index>0)doc.addPage(paper,'landscape');
    autoTable(doc,{...options,body});
  }
  const pages=doc.getNumberOfPages();
  if(pages!==pagesToDraw.length)throw Error('PDF pagination differs from the measured layout');
  doc.setFont('PDFText','normal');doc.setFontSize(9);
  doc.text(note,pageWidth/2,pageHeight-27,{align:'center'});
  for(let page=1;page<=pages;page++){doc.setPage(page);doc.setFont('Tajawal','normal');doc.setFontSize(9);doc.text(`${page} / ${pages}`,pageWidth/2,pageHeight-14,{align:'center'});}
  return doc.output('blob');
}
export function downloadPdf(blob:Blob,filename:string){
  const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;link.hidden=true;document.body.append(link);
  try{link.click()}finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000)}
}
