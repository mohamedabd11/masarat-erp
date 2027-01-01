/** Keep transparent logos transparent; limit stored dimensions without upscaling. */
export function prepareAgencyLogo(file: File, mode: 'fit' | 'square'): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      try {
        let sx = 0, sy = 0, sw = image.naturalWidth, sh = image.naturalHeight;
        if (!sw || !sh) throw new Error('تعذر قراءة أبعاد الصورة');
        if (mode === 'square') {
          const side = Math.min(sw, sh);
          sx = Math.floor((sw - side) / 2); sy = Math.floor((sh - side) / 2);
          sw = sh = side;
        }
        const scale = Math.min(1, 400 / sw, 400 / sh);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(sw * scale));
        canvas.height = Math.max(1, Math.round(sh * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('تعذرت معالجة الصورة في المتصفح');
        context.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/png'));
      } catch (error) { reject(error); }
      finally { URL.revokeObjectURL(url); }
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذر قراءة ملف الصورة')); };
    image.src = url;
  });
}
