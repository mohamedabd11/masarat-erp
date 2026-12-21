import { Input } from '@/components/ui/Input';
import { BUYER_ADDRESS_FIELDS, type BuyerAddress } from '@/lib/buyer-address';

export function NationalAddressInputs({ isAr, address }: { isAr: boolean; address?: BuyerAddress | null }) {
  return <fieldset className="space-y-3 sm:col-span-2">
    <legend className="text-sm font-semibold">{isAr ? 'العنوان الوطني' : 'National address'}</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      {BUYER_ADDRESS_FIELDS.map(([key, ar, en]) => {
        const digitCount = key === 'buildingNumber' ? 4 : key === 'postalCode' ? 5 : undefined;
        return <Input key={key} name={key} label={isAr ? ar : en} defaultValue={address?.[key]}
          inputMode={digitCount ? 'numeric' : 'text'} dir={digitCount ? 'ltr' : undefined} maxLength={digitCount ?? 120} />;
      })}
    </div>
  </fieldset>;
}
