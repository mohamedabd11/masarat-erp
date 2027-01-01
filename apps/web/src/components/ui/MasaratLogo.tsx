interface MasaratLogoProps {
  size?: number;
  variant?: 'icon' | 'full';
  tone?: 'brand' | 'inverse' | 'mono';
  className?: string;
  alt?: string;
}

export function MasaratLogo({ size = 40, variant = 'icon', tone = 'brand', className, alt = 'Masarat' }: MasaratLogoProps) {
  const isArabic = alt.startsWith('مسارات');
  const markSize = variant === 'icon' ? size : Math.max(24, Math.round(size * 0.42));
  const ink = tone === 'inverse' ? '#FFFFFF' : tone === 'mono' ? '#0F172A' : 'currentColor';
  const accent = tone === 'mono' ? ink : '#BD841C';

  return (
    <span className={`${tone === 'brand' ? 'text-[#173765] dark:text-white' : ''} ${className ?? ''}`}
      role="img" aria-label={alt} dir={isArabic ? 'rtl' : 'ltr'}
      style={{ display: 'inline-flex', alignItems: 'center', gap: markSize / 5, flexShrink: 0, color: tone === 'brand' ? undefined : ink }}>
      <svg width={markSize} height={markSize} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <path d="M52 35a23 23 0 1 1-17-24" stroke={ink} strokeWidth="5.5" strokeLinecap="round" />
        <path d="M37 7 59 19l-10 4-4 10-8-26Z" fill={accent} />
      </svg>
      {variant === 'full' && <span aria-hidden="true" style={{ fontSize: Math.round(markSize * 0.64), fontWeight: 700, lineHeight: 1.2 }}>
        {isArabic ? 'مسارات' : 'Masarat'}
      </span>}
    </span>
  );
}
