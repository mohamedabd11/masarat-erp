import { formatCount } from './utils';
export function reportCount(value:number,noun:'booking'|'document',isAr:boolean) {
  const number=formatCount(value,isAr?'ar-SA':'en-SA');
  if(!isAr)return `${number} ${noun}${value===1?'':'s'}`;
  const word=noun==='booking'?'حجز':'مستند';
  if(value===1)return `${word} واحد`;
  if(value===2)return noun==='booking'?'حجزان':'مستندان';
  const category=new Intl.PluralRules('ar').select(value);
  const form=category==='few'?(noun==='booking'?'حجوزات':'مستندات'):category==='many'?`${word}ًا`:word;
  return `${number} ${form}`;
}
