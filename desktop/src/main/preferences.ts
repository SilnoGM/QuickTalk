import { promises as fs } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export type LocalPreferences = {
  showBall: boolean;
  showTray: boolean;
  autoPaste: boolean;
  clickOutsideClose: boolean;
};

const defaults: LocalPreferences = {
  showBall: true,
  showTray: true,
  autoPaste: true,
  clickOutsideClose: false
};

let cache: LocalPreferences | null = null;

function preferencesPath() {
  return path.join(app.getPath('userData'), 'preferences.json');
}

function sanitize(value: unknown): LocalPreferences {
  if (!value || typeof value !== 'object') return { ...defaults };
  const source = value as Partial<LocalPreferences>;
  return {
    showBall: typeof source.showBall === 'boolean' ? source.showBall : defaults.showBall,
    showTray: typeof source.showTray === 'boolean' ? source.showTray : defaults.showTray,
    autoPaste: typeof source.autoPaste === 'boolean' ? source.autoPaste : defaults.autoPaste,
    clickOutsideClose:
      typeof source.clickOutsideClose === 'boolean'
        ? source.clickOutsideClose
        : defaults.clickOutsideClose
  };
}

export async function loadPreferences(): Promise<LocalPreferences> {
  if (cache) return cache;
  try {
    cache = sanitize(JSON.parse(await fs.readFile(preferencesPath(), 'utf8')));
  } catch {
    cache = { ...defaults };
  }
  return cache;
}

export function getPreferences(): LocalPreferences {
  return cache ?? { ...defaults };
}

export async function updatePreferences(
  patch: Partial<LocalPreferences>
): Promise<LocalPreferences> {
  const next = sanitize({ ...getPreferences(), ...patch });
  cache = next;
  await fs
    .writeFile(preferencesPath(), JSON.stringify(next, null, 2), 'utf8')
    .catch(() => undefined);
  return next;
}
