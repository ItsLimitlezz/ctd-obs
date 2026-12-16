// Lane W4: Settings window, Profiles, Scene Collections. The checks live in ../settings.mjs, which mounts each panel on
// its own page and also opens all three in the real shell (and runs on its own: node test/settings.mjs).
import { settingsTests } from '../settings.mjs';

export default async function ({ browser, check, until }) {
  await settingsTests(browser, { check, until });
}
