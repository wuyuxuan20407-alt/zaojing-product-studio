export const MAX_BYTES = 3_000_000;

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally { URL.revokeObjectURL(url); }
}

// Always re-encode before uploading: honor orientation and remove camera metadata.
export async function compressImage(file, onStatus = () => {}) {
  if (!file || file.size === 0) throw new Error('这张图片是空文件，请重新选择。');
  if (file.size > 80_000_000) throw new Error('原图超过 80 MB，请先缩小图片后上传。');
  let blob = file;
  const signature = new TextDecoder().decode(await file.slice(0, 32).arrayBuffer());
  const heic = /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name) || /ftyp(?:heic|heix|hevc|hevx|mif1|msf1)/.test(signature);
  if (heic) {
    onStatus('正在转换手机 HEIC 照片…');
    try {
      const { heicTo } = await import('/vendor/heic-to.js');
      blob = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 });
    } catch { throw new Error('HEIC 转换失败，请重新选择照片，或导出为 JPG 后上传。'); }
  } else if (!/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(file.type) && !/\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.name)) {
    throw new Error('请选择 JPG、PNG、WebP 或 HEIC 商品照片。');
  }
  onStatus('正在优化图片大小…');
  let image;
  try { image = await loadImage(blob); } catch { throw new Error('无法读取这张照片，请选择有效的图片文件。'); }
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片尺寸无效，请换一张照片。');
  let maxEdge = 2560;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('当前浏览器无法压缩图片，请使用新版浏览器。');
  let result;
  for (let resize = 0; resize < 5; resize++) {
    const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.82, 0.72, 0.6, 0.48]) {
      result = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (result && result.size <= MAX_BYTES) {
        const name = (file.name || 'product').replace(/\.[^.]+$/, '').replace(/[\\/]/g, '-') + '.jpg';
        const width = canvas.width, height = canvas.height;
        canvas.width = canvas.height = 1;
        return { file: new File([result], name, { type: 'image/jpeg' }), originalSize: file.size, width, height, converted: heic };
      }
    }
    maxEdge = Math.round(maxEdge * 0.75);
  }
  canvas.width = canvas.height = 1;
  throw new Error('图片压缩失败，请尝试另一张照片。');
}
