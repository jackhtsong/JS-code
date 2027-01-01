import { ipcMain } from 'electron';
import { readImage } from '../images';

export function registerImagesIpc(): void {
  ipcMain.handle('image:read', (_event, filePath: string) => readImage(filePath));
}
