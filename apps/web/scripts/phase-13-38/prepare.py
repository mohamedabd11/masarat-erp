#!/usr/bin/env python3
"""Create a disposable Next.js app. Never edit the production app/config."""
from pathlib import Path
import json,shutil
source=Path('/workspace/masarat-1338/apps/web')
target=Path('/workspace/audit1338/fixture')
assert not target.exists(),'A fresh fixture destination is required'
shutil.copytree(source/'scripts/phase-13-38/fixture',target)
(target/'node_modules').symlink_to(source/'node_modules',target_is_directory=True)
for name in ['invoices/create-direct','settings']:
 p=target/'app/api'/name/'route.ts';p.parent.mkdir(parents=True,exist_ok=True)
 exports='POST' if name.startswith('invoices') else 'GET, PATCH'
 p.write_text("export { "+exports+" } from '"+str(source/'src/app/api'/name/'route')+"';\n")
(target/'app/layout.tsx').write_text("export default function Layout({children}:{children:React.ReactNode}){return <html><body>{children}</body></html>}\n")
p=target/'app/[locale]/page.tsx';p.parent.mkdir(parents=True,exist_ok=True)
p.write_text("""'use client';
import {NextIntlClientProvider} from 'next-intl';
import {CreateDirectInvoiceModal} from '@/components/invoices/CreateDirectInvoiceModal';
export default function Page({params}:{params:{locale:string}}){return <NextIntlClientProvider locale={params.locale} messages={{}}><CreateDirectInvoiceModal onClose={()=>{}} onSuccess={(id,number)=>{(window as any).__done={id,number}}}/></NextIntlClientProvider>}
""")
(target/'tsconfig.json').write_text(json.dumps({'compilerOptions':{'target':'ES2020','lib':['dom','dom.iterable','esnext'],'allowJs':True,'skipLibCheck':True,'strict':True,'noEmit':True,'esModuleInterop':True,'module':'esnext','moduleResolution':'bundler','resolveJsonModule':True,'isolatedModules':True,'jsx':'preserve','plugins':[{'name':'next'}],'paths':{'@/*':[str(source/'src/*')]}},'include':['next-env.d.ts','**/*.ts','**/*.tsx','.next/types/**/*.ts'],'exclude':['node_modules']}))
