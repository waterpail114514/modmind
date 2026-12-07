import { defaultCanvasSettings, type CanvasProviderSettings } from "./settings";
import { scannedImageModel } from "../../../../../../src/shared/imageStudio";

let settings = defaultCanvasSettings();
export function setCanvasCatalog(value: CanvasProviderSettings) { settings = value; }
export function canvasCatalogSettings() { return settings; }
export function canvasImageModels() {
  return settings.catalogs[settings.route];
}
export function canvasImageModel(preferred?: string, catalog = settings) {
  return scannedImageModel(catalog.catalogs[catalog.route], preferred, catalog.models[catalog.route]);
}
export function canvasTextModels() { return settings.textModel ? [settings.textModel] : []; }
export function canvasVideoModels() { return settings.videoModel ? [settings.videoModel] : []; }
