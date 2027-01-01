// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuotesClient } from '@/components/quotes/QuotesClient';
import { ChequesClient } from '@/components/cheques/ChequesClient';
import CustomerPage from '@/app/[locale]/(dashboard)/customers/[id]/page';
import { printDocument } from '@/lib/isolated-print';
import { useDocumentPrint } from '@/hooks/useDocumentPrint';

const fixture = vi.hoisted(() => ({ user: { uid:'fixture-owner',agencyId:'fixture',claims:{role:'owner'} },
 auth:{currentUser:{uid:'fixture-owner',getIdToken:async()=> 'synthetic-local'}},allowed:true }));
vi.mock('@masarat/firebase',()=>({getApp:()=>({}),useAuth:()=>({user:fixture.user,loading:false})}));
vi.mock('firebase/auth',()=>({getAuth:()=>fixture.auth}));
vi.mock('next-intl',()=>({useLocale:()=> 'en',useTranslations:()=> (key:string)=>key}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:()=>{},replace:()=>{}})}));
vi.mock('next/link',()=>({default:({children,...props}:React.AnchorHTMLAttributes<HTMLAnchorElement>)=><a {...props}>{children}</a>}));
vi.mock('@/providers/SubscriptionProvider',()=>({useSubscription:()=>({canAccess:()=>fixture.allowed,canWrite:()=>fixture.allowed,isLoading:false})}));
let host: HTMLDivElement, root: Root, captured: {title:string;text:string;html:string}[];
let send: ReturnType<typeof vi.fn<[path:string,options?:RequestInit],Promise<Response>>>;
const quote=(id:string)=>({id,agencyId:'fixture',quoteNumber:'QT-'+id,customerNameAr:'Customer '+id,customerNameEn:'Customer '+id,
 customerPhone:id==='one'?'0500000001':'OTHER-CUSTOMER-PHONE',customerEmail:'',issueDate:Date.UTC(2026,11,30),expiryDate:Date.UTC(2026,11,31),status:'expired',
 items:[{serviceType:'hotel',description:'SELECTED-LINE-'+id,quantity:1,unitPriceSAR:100}],subtotalHalalas:10000,vatHalalas:1500,grandTotalHalalas:11500,notes:'Selected note',terms:'Terms',createdAt:'2026-12-30'});
const customerSource={customer:{id:'one',nameAr:'SELECTED-CUSTOMER',nameEn:'SELECTED-CUSTOMER',createdAt:'2026-12-30',updatedAt:'version',isActive:true},
 statement:{openingBalanceHalalas:0,totalInvoiced:1150,totalPaid:0,outstanding:1150,netBalanceHalalas:1150,refundableCreditHalalas:0,unappliedReceiptHalalas:0},
 recentInvoices:[{id:'invoice',invoiceNumber:'INV-SELECTED',type:'388',status:'issued',totalHalalas:1150,paidHalalas:0,issueDate:'2026-12-30',createdAt:'2026-12-30T08:00:00Z'}],
 internalFields:{approval:'DO-NOT-PRINT-INTERNAL-APPROVAL'}};
const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,10));});
async function waitForPrint(){for(let attempt=0;attempt<100&&!captured.length&&!host.querySelector('[role=alert]');attempt++)await settle();}
async function mount(node:React.ReactNode){await act(async()=>root.render(node));await settle();await settle();}
async function click(text:string){const buttons=[...host.querySelectorAll<HTMLButtonElement>('button')];const target=buttons.find(node=>node.textContent?.trim()===text);expect(target, text).toBeTruthy();await act(async()=>target!.click());await settle();}
beforeEach(()=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);fixture.allowed=true;captured=[];window.history.replaceState(null,'','/');
 fixture.user={uid:'fixture-owner',agencyId:'fixture',claims:{role:'owner'}};
 host=document.body.appendChild(document.createElement('div'));root=createRoot(host);
 const descriptor=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'contentWindow')!;
 vi.spyOn(HTMLIFrameElement.prototype,'contentWindow','get').mockImplementation(function(this:HTMLIFrameElement){
  const win=descriptor.get!.call(this) as Window|null;
  if(win){win.requestAnimationFrame=(callback:FrameRequestCallback)=>{callback(0);return 1;};win.print=()=>{captured.push({title:win.document.title,text:win.document.body.textContent||'',html:win.document.body.innerHTML});win.dispatchEvent(new Event('afterprint'));};}
  return win;
 });
 send=vi.fn(async(path:string,options?:RequestInit)=>{
  expect(!options?.method||options.method==='GET').toBe(true);
  if(path==='/api/cheques')return Response.json({cheques:['SELECTED','OTHER'].map(value=>({id:value,type:'incoming',chequeNumber:'CH-'+value,amountHalalas:1234,status:'pending',issueDate:'2026-12-01',dueDate:'2027-01-15',payerName:'Synthetic '+value}))});
  if(path==='/api/quotes')return Response.json({quotes:[quote('one'),quote('two')]});
  if(path==='/api/quotes/one')return Response.json({quote:quote('one')});
  if(path.startsWith('/api/settings'))return Response.json({agency:{nameAr:'Agency fixture',nameEn:'Agency fixture',isVatRegistered:true,vatRate:15}});
  if(path==='/api/customers/one')return Response.json(customerSource);
  if(path.includes('/bookings?'))return Response.json({bookings:[],pagination:{total:0}});
  if(path.includes('/opening'))return Response.json({customer:{openingBalanceHalalas:0,updatedAt:'version'},entries:[]});
  if(path==='/api/accounting/coa')return Response.json({accounts:[]});
  throw Error('Unexpected test request: '+path);
 });vi.stubGlobal('fetch',send);
});
afterEach(async()=>{await act(async()=>root.unmount());document.body.replaceChildren();vi.restoreAllMocks();vi.unstubAllGlobals();});

it('prints one selected quote, excluding the complete list and another customer phone',async()=>{
 await mount(<QuotesClient locale="en"/>);
 const cell=[...host.querySelectorAll('td')].find(node=>node.textContent==='QT-one')!;
 await act(async()=>cell.closest('tr')!.dispatchEvent(new MouseEvent('click',{bubbles:true})));await settle();await click('Print');await waitForPrint();
 expect(captured, JSON.stringify({requests:send.mock.calls.map(([path])=>path),error:host.querySelector('[role=alert]')?.textContent})).toHaveLength(1);const paper=captured[0]!;
 expect(paper.text).toContain('QT-one');expect(paper.text).toContain('Customer one');expect(paper.text).toContain('115.00');
 expect(paper.text).not.toContain('QT-two');expect(paper.text).not.toContain('OTHER-CUSTOMER-PHONE');expect(paper.text).not.toContain('Total Quotes');
 expect(send.mock.calls.some(([path])=>path==='/api/quotes/one')).toBe(true);
});
it('prints the selected customer ledger, excluding an expanded opening approval form',async()=>{
 await mount(<CustomerPage params={{locale:'en',id:'one'}}/>);await click('Manage opening document');
 expect(host.querySelector('[name=openingReference]')).not.toBeNull();await click('Print Statement');await waitForPrint();
 expect(captured).toHaveLength(1);expect(captured[0]!.text).toContain('SELECTED-CUSTOMER');expect(captured[0]!.text).toContain('INV-SELECTED');
 expect(captured[0]!.text).not.toContain('Approve and post');expect(captured[0]!.text).not.toContain('Opening approval reference');
 expect(captured[0]!.text).not.toContain('DO-NOT-PRINT-INTERNAL-APPROVAL');expect(captured[0]!.html).not.toContain('<form');
});
it('removes every control, navigation and explicitly excluded administration region from a print clone',async()=>{
 const selected=document.createElement('article');selected.innerHTML='<p>ONLY-DOCUMENT</p><nav>PRIVATE NAV</nav><form>PRIVATE FORM<input value="secret"></form><div class="print:hidden">PRIVATE ACTION</div><div data-document-controls>FILTERS</div>';
 const unrelated=document.createElement('p');unrelated.textContent='OTHER CUSTOMER';document.body.append(unrelated);
 await printDocument(selected,{title:'Scoped',locale:'en',agencyName:'Agency'});
 expect(captured[0]!.text).toContain('ONLY-DOCUMENT');for(const value of ['PRIVATE','FILTERS','OTHER CUSTOMER'])expect(captured[0]!.text).not.toContain(value);
});
it.each(['resource','identity','denied','unmount'])('does not print a late document after %s changes',async mode=>{
 let run!:ReturnType<typeof useDocumentPrint>['print'],finish!:()=>void;
 function Probe({id}:{id:string}){run=useDocumentPrint(['quotes'],'en',id).print;return null;}
 await mount(<Probe id="one"/>);let pending!:Promise<void>; await act(async()=>{pending=run(async()=>{await new Promise<void>(resolve=>{finish=resolve;});return{element:document.createElement('article'),options:{title:'Secret'}};});});
 await settle();if(mode==='identity')fixture.user={...fixture.user,uid:'different'};if(mode==='denied')fixture.allowed=false;
 await mount(mode==='unmount'?null:<Probe id={mode==='resource'?'two':'one'}/>);finish();await pending;expect(captured).toHaveLength(0);
});

it.each(['ar','en'])('opens the treasury cheque reference with the selected cheque filtered in %s', async locale=>{
 window.history.replaceState(null,'','/'+locale+'/cheques?q=CH-SELECTED');
 await mount(<ChequesClient locale={locale}/>);
 await vi.waitFor(()=>{expect(host.textContent).toContain('CH-SELECTED');expect(host.textContent).not.toContain('CH-OTHER');});
 expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('CH-SELECTED');
 expect(send.mock.calls.every(([,options])=>!options?.method||options.method==='GET')).toBe(true);
});

it.each(['ar','en'])('keeps a real warning but omits balanced screen status and optional reconciliation in %s default print',async locale=>{
 const selected=document.createElement('article');selected.innerHTML='<p role="alert">REAL-DIFFERENCE -22.22</p><p class="print:hidden">BALANCED-DIAGNOSTIC</p><details data-print-appendix><summary>Reconciliation</summary><p>FULL-BRIDGE 888.18</p></details><div data-document-controls>CALCULATION HELP</div>';
 await printDocument(selected,{title:'Scoped',locale});expect(captured[0]!.text).toContain('REAL-DIFFERENCE -22.22');expect(captured[0]!.text).not.toContain('FULL-BRIDGE');expect(captured[0]!.text).not.toContain('BALANCED-DIAGNOSTIC');expect(captured[0]!.text).not.toContain('CALCULATION HELP');
 await printDocument(selected,{title:'Scoped',locale,includeAppendix:true});expect(captured[1]!.text).toContain('FULL-BRIDGE 888.18');expect(captured[1]!.html).toContain('open');expect(captured[1]!.text).toContain('REAL-DIFFERENCE -22.22');
});
