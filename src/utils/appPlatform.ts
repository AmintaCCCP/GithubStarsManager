import { Capacitor } from '@capacitor/core';

export const isAndroidApp = (): boolean => Capacitor.getPlatform() === 'android';
