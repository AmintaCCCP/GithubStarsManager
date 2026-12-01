import { registerPlugin } from '@capacitor/core';
import { isAndroidApp } from './appPlatform';

const AndroidFiles = registerPlugin<{
  save(options: { name: string; mimeType: string; text: string }): Promise<{ saved: boolean }>;
}>('AndroidFiles');

export async function saveTextFile(name: string, mimeType: string, text: string): Promise<boolean> {
  if (isAndroidApp()) {
    const { saved } = await AndroidFiles.save({ name, mimeType, text });
    return saved;
  }

  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}
