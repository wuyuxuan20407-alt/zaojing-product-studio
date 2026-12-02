import sharp from 'sharp';

// Some Dify image tools ignore the workflow ratio input. Preserve the full
// photograph and add a blurred extension; never crop away the product itself.
export async function adaptToRatio(buffer, ratio) {
  const metadata = await sharp(buffer).metadata();
  const sourceWidth = metadata.width, sourceHeight = metadata.height;
  if (!sourceWidth || !sourceHeight) throw new Error('无法读取生成图片的尺寸。');
  const [horizontal, vertical] = ratio.split(':').map(Number);
  if (!horizontal || !vertical) throw new Error('无效的输出比例。');
  if (Math.abs(sourceWidth / sourceHeight - horizontal / vertical) < 0.001) {
    return { buffer, width: sourceWidth, height: sourceHeight, sourceWidth, sourceHeight, adapted: false };
  }
  const unit = Math.floor(Math.min(2048, Math.max(sourceWidth, sourceHeight)) / Math.max(horizontal, vertical));
  const width = horizontal * unit, height = vertical * unit;
  const foreground = await sharp(buffer).rotate().resize({ width, height, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  const background = await sharp(buffer).rotate().resize({ width, height, fit: 'cover' }).blur(48).modulate({ brightness: 0.92 }).png().toBuffer();
  const output = await sharp(background).composite([{
    input: foreground.data,
    left: Math.floor((width - foreground.info.width) / 2),
    top: Math.floor((height - foreground.info.height) / 2),
  }]).png().toBuffer();
  return { buffer: output, width, height, sourceWidth, sourceHeight, adapted: true };
}
