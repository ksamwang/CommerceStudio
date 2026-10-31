// Deterministic high-entropy pixels produce a real PNG larger than the default
// 256 KiB Gateway inbox. A plain form screenshot does not exercise that boundary.
export const screenshotNoiseExpression = `(() => {
  const canvas = document.createElement('canvas');
  canvas.id = 'screenshot-noise';
  canvas.width = 900; canvas.height = 450;
  canvas.style.cssText = 'position:fixed;left:0;bottom:0;width:900px;height:450px;pointer-events:none';
  document.body.append(canvas);
  const context = canvas.getContext('2d'), pixels = context.createImageData(900,450);
  let seed = 123456789;
  for (let i=0; i<pixels.data.length; i+=4) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    pixels.data[i] = seed & 255;
    pixels.data[i+1] = (seed >>> 8) & 255;
    pixels.data[i+2] = (seed >>> 16) & 255;
    pixels.data[i+3] = 255;
  }
  context.putImageData(pixels,0,0);
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
})()`;
