const ONES_AR = [
  '', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة',
  'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر',
  'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر',
];
const TENS_AR  = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const HUNDREDS_AR = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

function intToArabic(n: number, feminine = false): string {
  if (n === 0) return 'صفر';
  let r = '';
  if (n >= 1000000) {
    const m = Math.floor(n / 1000000); n %= 1000000;
    r += m === 1 ? 'مليون' : m === 2 ? 'مليونان' : m <= 10 ? ONES_AR[m] + ' ملايين' : intToArabic(m) + ' مليون';
    if (n > 0) r += ' و';
  }
  if (n >= 1000) {
    const t = Math.floor(n / 1000); n %= 1000;
    r += t === 1 ? 'ألف' : t === 2 ? 'ألفان' : t <= 10 ? ONES_AR[t] + ' آلاف' : intToArabic(t) + ' ألف';
    if (n > 0) r += ' و';
  }
  if (n >= 100) {
    r += HUNDREDS_AR[Math.floor(n / 100)] + ' '; n %= 100;
    if (n > 0) r += 'و';
  }
  const ones = feminine ? ['', 'إحدى', 'اثنتان', 'ثلاث', 'أربع', 'خمس', 'ست', 'سبع', 'ثمان', 'تسع', 'عشر', 'إحدى عشرة', 'اثنتا عشرة', 'ثلاث عشرة', 'أربع عشرة', 'خمس عشرة', 'ست عشرة', 'سبع عشرة', 'ثماني عشرة', 'تسع عشرة'] : ONES_AR;
  if (n >= 20) {
    const ten = TENS_AR[Math.floor(n / 10)], one = n % 10;
    r += one ? `${ones[one]} و${ten}` : ten;
  } else if (n > 0) r += ones[n];
  return r.trim();
}

export function amountInArabicWords(halalas: number): string {
  const amount = Math.abs(halalas), sr = Math.floor(amount / 100), hal = amount % 100;
  function unit(n: number, fraction: boolean): string {
    if (n === 1) return fraction ? 'هللة واحدة' : 'ريال سعودي واحد';
    if (n === 2) return fraction ? 'هللتان' : 'ريالان سعوديان';
    if (n >= 3 && n <= 10) return fraction ? `${['','','','ثلاث','أربع','خمس','ست','سبع','ثماني','تسع','عشر'][n]} هللات` : `${intToArabic(n)} ريالات سعودية`;
    return `${intToArabic(n, fraction)} ${n % 100 === 0 ? (fraction ? 'هللة' : 'ريال سعودي') : (fraction ? 'هللة' : 'ريالًا سعوديًا')}`;
  }
  const parts = [sr || !hal ? unit(sr, false) : '', hal ? unit(hal, true) : ''].filter(Boolean);
  return `فقط ${parts.join(' و')} لا غير`;
}
