from pathlib import Path
import shutil
source=Path('/workspace/masarat-1339/apps/web')
target=Path('/workspace/audit1339/fixture')
assert not target.exists(),'Fresh fixture required'
# Reuse the isolated SDKs and minimal Next app; never rewrite production config.
code=(source/'scripts/phase-13-38/prepare.py').read_text().replace('masarat-1338','masarat-1339').replace('audit1338','audit1339')
exec(compile(code,'phase38-prepare','exec'))
p=target/'next.config.mjs';p.write_text(p.read_text().replace('masarat-1338','masarat-1339').replace('audit1338','audit1339').replace('masarat1338','masarat1339').replace('55440','55441').replace('isolated-13.38','isolated-13.39'))
for name in ['credit-note','debit-note']:
 p=target/'app/api/invoices'/name/'route.ts';p.parent.mkdir(parents=True,exist_ok=True)
 p.write_text("export {POST} from '"+str(source/'src/app/api/invoices'/name/'route')+"';\n")
