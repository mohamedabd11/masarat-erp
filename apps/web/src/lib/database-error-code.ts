/** Drizzle wraps the driver error in cause. Keep SQL/parameters out of responses. */
export function databaseErrorCode(error:unknown):string|undefined {
  let current=error;const seen=new Set<unknown>();
  while(current&&typeof current==='object'&&!seen.has(current)){
    seen.add(current);const value=current as {code?:unknown;cause?:unknown};
    if(typeof value.code==='string')return value.code;
    current=value.cause;
  }
}
