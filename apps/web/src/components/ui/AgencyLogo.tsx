import { MasaratLogo } from './MasaratLogo';

export function AgencyLogo({ logoUrl, name, inverse = false }: { logoUrl?: string; name: string; inverse?: boolean }) {
  return logoUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logoUrl} alt={name} data-agency-logo
      style={{ width: 144, height: 64, objectFit: 'contain', background: 'white', borderRadius: 6, padding: 4,
        printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' }} />
  ) : <MasaratLogo size={48} tone={inverse ? 'inverse' : 'mono'} alt="Masarat" />;
}
