export function isPublicInformationPath(pathname:string) {
 return /^\/(ar|en)\/(terms|privacy|support)\/?$/.test(pathname);
}
