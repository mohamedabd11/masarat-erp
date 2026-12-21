// Test-only SDK replacement; this fixture never initializes external credentials.
export const getApps=()=>[{}];
export const cert=value=>value;
export const initializeApp=()=>({});
