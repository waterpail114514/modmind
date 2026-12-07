import { checkReferenceBudget } from "../../../../../../src/shared/imageStudioRequest";
import { canvasCatalogSettings } from "./catalog";
import type { CanvasProviderSettings } from "./settings";
import type { CanvasImageNodeData } from "../../components/open-canvas/upstream/shared/lib/canvas/types";
import { tracedImageStudio } from "../../../../src/renderer/src/lib/imageStudioTrace";
export async function checkedResponse(response:Response) { if (!response.ok) throw new Error('无法读取图片'); return response; }
const maxImageBytes = 20 * 1024 * 1024;
const imageData = /^data:(image\/(?:png|jpeg|webp|gif|bmp|avif));base64,([A-Za-z0-9+/]+={0,2})$/i;

function readImageData(url: string) {
  if (url.length > Math.ceil(maxImageBytes / 3) * 4 + 64) throw new Error('图片超过 20 MB');
  const match = imageData.exec(url);
  if (!match) throw new Error('参考图必须是有效的本地图片');
  return match;
}

async function pngFromImage(url: string, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const image = new Image();
  image.src = url;
  await image.decode().catch(() => { throw new Error('参考图解码失败，请重新导入图片'); });
  signal?.throwIfAborted();
  if (image.naturalWidth * image.naturalHeight > 32_000_000) throw new Error('参考图像素过多，请缩小图片后导入');
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('参考图转换失败');
    context.drawImage(image, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('参考图转换失败')), 'image/png'));
    if (png.size > maxImageBytes) throw new Error('转换后的参考图超过 20 MB');
    return png;
  } finally { canvas.width = canvas.height = 0; }
}

export async function imageBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  if (url.startsWith('blob:')) return pngFromImage(url, signal);
  const [, mime, encoded] = readImageData(url);
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  if (!bytes.length || bytes.length > maxImageBytes) throw new Error('图片为空或超过 20 MB');
  return new Blob([bytes], { type: mime });
}

export async function normalizeUploadedImage(file: Blob): Promise<Blob> {
  if (file.type !== 'image/avif') return file;
  const url = URL.createObjectURL(file);
  try { return await pngFromImage(url); } finally { URL.revokeObjectURL(url); }
}

async function referenceDataUrl(url: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (url.startsWith('blob:') || url.startsWith('data:image/avif;')) return blobDataUrl(await pngFromImage(url, signal));
  readImageData(url);
  return url;
}
export async function blobDataUrl(blob:Blob):Promise<string> { return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('读取图片失败'));reader.readAsDataURL(blob);}); }
export async function referenceBlob(url:string,signal?:AbortSignal) { return imageBlob(url,signal); }
export function canvasImageSize(node: Pick<CanvasImageNodeData,'aspectRatio'|'resolution'> & { model?: string }, settings = canvasCatalogSettings()) {
  const sizes = (node.model && settings.modelSizes?.[node.model]) || settings.sizes;
  const choices = sizes?.length ? sizes : ['auto', '1024x1024', '1536x1024', '1024x1536'];
  if (node.aspectRatio === 'auto' && choices.includes('auto')) return 'auto';
  const [w, h] = node.aspectRatio.split(':').map(Number);
  const ratio = w > 0 && h > 0 ? w / h : 1;
  const base = node.resolution === '4K' ? 3840 : node.resolution === '2K' ? 2048 : 1024;
  const explicitSizes = node.model && settings.modelSizes?.[node.model]?.length;
  const flexible = node.model && (settings.flexibleSizeModels?.includes(node.model) || /^gpt-image-(?:2|2\.5-(?:sunburst|flare))(?:-\d{4}-\d{2}-\d{2})?$/.test(node.model));
  if (!explicitSizes && flexible) {
    const aspect = Math.min(3, Math.max(1 / 3, ratio));
    const area = Math.min(base * base, 8_294_400, 3840 ** 2 / Math.max(aspect, 1 / aspect));
    const align = (value: number) => Math.max(16, Math.floor(value / 16) * 16);
    const width = align(Math.sqrt(area * aspect));
    const height = align(Math.sqrt(area / aspect));
    return `${Math.min(width, height * 3)}x${Math.min(height, width * 3)}`;
  }
  const dimensions = choices.filter(size => /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size)).map(size => {
    const [width, height] = size.split('x').map(Number);
    return { size, aspect: Math.abs(Math.log(width / height / ratio)), area: Math.abs(Math.log(width * height / (base * base))) };
  });
  dimensions.sort((a, b) => Math.abs(a.aspect - b.aspect) > 1e-6 ? a.aspect - b.aspect : a.area - b.area);
  return dimensions[0]?.size ?? 'auto';
}
export async function readCanvasModels(_settings?:CanvasProviderSettings) { const capability=await tracedImageStudio().capabilities(); return {models:capability.models,provider:'modmind',message:''}; }
export async function generateCanvasImages({settings,node,prompt,references,signal}:{settings:CanvasProviderSettings;node:CanvasImageNodeData;prompt:string;references:string[];signal:AbortSignal}) {
  signal.throwIfAborted();
  checkReferenceBudget(references);
  const referenceImages: string[] = [];
  for (const url of references) {
    referenceImages.push(await referenceDataUrl(url, signal));
    checkReferenceBudget(referenceImages);
  }
  signal.throwIfAborted();
  const api = tracedImageStudio();
  const manualRequestId = crypto.randomUUID();
  const cancel = () => {
    const task = api.cancelGeneration?.(manualRequestId) ?? window.modmind.featurePlugins?.invoke('image-studio', 'image-studio:generate', { args: [{ cancelRequestId: manualRequestId }] });
    void task?.catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await api.generate({
      manualRequestId, prompt, model: node.model, imageConnection: settings.route === 'custom' ? 'custom' : 'hosted',
      ...(settings.route === 'official' && settings.hostedProvider ? { imageProvider: settings.hostedProvider } : {}), style: node.style ?? 'free',
      size: canvasImageSize(node, settings), quality: node.quality ?? 'medium', moderation: node.moderation ?? 'auto',
      count: node.count ?? 1, background: 'auto', backgroundColor: '#ffffff', removeBackground: false, source: 'manual',
      ...(referenceImages.length ? { referenceImages } : {}),
      ...(node.presetId ? { presetId: node.presetId, presetPrompt: node.presetPrompt } : {})
    });
  } finally { signal.removeEventListener('abort', cancel); }
}
