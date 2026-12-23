import { sql } from 'drizzle-orm';
import type { Tx } from './db';
import { BusinessError } from './api-auth';

export function employeeIdentity(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > 64) throw new BusinessError('رقم الهوية أو الإقامة غير صالح', 400);
  return value.trim().replace(/[٠-٩۰-۹]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.includes(digit) ? '٠١٢٣٤٥٦٧٨٩'.indexOf(digit) : '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))).replace(/[\s-]/g, '').toLowerCase() || null;
}

export async function reserveEmployeeIdentity(tx: Tx, agencyId: string, values: unknown[], employeeId?: string) {
  const identities = [...new Set(values.map(employeeIdentity).filter((id): id is string => !!id))].sort();
  for (const identity of identities) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['employee-identity', agencyId, identity])},0))`);
    const found = await tx.execute(sql`select 1 from employees e where e.agency_id=${agencyId}
      and (${employeeId ?? null}::text is null or e.id <> ${employeeId ?? null}) and (
        lower(regexp_replace(translate(coalesce(e.national_id,''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[[:space:]-]', '', 'g'))=${identity}
        or lower(regexp_replace(translate(coalesce(e.iqama_number,''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[[:space:]-]', '', 'g'))=${identity}
      ) limit 1`);
    if (found.rows.length) throw new BusinessError('الهوية أو الإقامة مسجلة لموظف آخر في هذه الوكالة', 409);
  }
}

export function employeeEmail(value:unknown):string|null {
  if(value==null||value==='')return null;
  if(typeof value!=='string')throw new BusinessError('بريد الموظف غير صالح',400);
  const email=value.trim().toLowerCase();
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new BusinessError('بريد الموظف غير صالح',400);
  return email||null;
}
export async function reserveEmployeeEmail(tx:Tx,agencyId:string,value:unknown,employeeId?:string){
  const email=employeeEmail(value);if(!email)return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['employee-email',agencyId,email])},0))`);
  const duplicate=await tx.execute(sql`select 1 from employees e where e.agency_id=${agencyId} and lower(btrim(e.email))=${email} and (${employeeId??null}::text is null or e.id<>${employeeId??null}) limit 1`);
  if(duplicate.rows.length)throw new BusinessError('البريد مسجل لموظف آخر في هذه الوكالة؛ استخدم السجل الحالي أو بريدًا مختلفًا',409);
}
