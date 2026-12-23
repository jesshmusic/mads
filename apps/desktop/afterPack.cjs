// Runs inside electron-builder, before the installer is made. A Free app must not contain Pro code
// (docs/distribution/FREE_PRO_SPLIT.md): this removes the broker's pro folder and stops the build if any Pro code is left.
const fs = require('node:fs');
const path = require('node:path');

const MARK = 'mads-pro-screens';   // apps/web/src/pro/index.tsx
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(f => f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]);

/** Throws unless the unpacked resources hold exactly what this edition should have. */
exports.check = (resources, free) => {
  const broker = path.join(resources, 'broker', 'apps', 'broker', 'src'), hasPro = fs.existsSync(path.join(broker, 'pro'));
  const screens = files(path.join(resources, 'web')).some(f => f.endsWith('.js') && fs.readFileSync(f, 'utf8').includes(MARK));
  if (free && (hasPro || screens)) throw Error(`This Free build contains Pro code (${hasPro ? 'broker/src/pro' : 'web screens'}). Build the web files with MADS_EDITION=free.`);
  if (!free && !(hasPro && screens)) throw Error(`This Pro build is missing Pro code (${hasPro ? 'web screens' : 'broker/src/pro'}).`);
};

exports.default = async context => {
  const free = context.packager.info.metadata.madsEdition === 'free';
  const resources = path.join(context.appOutDir, 'resources');
  if (free) fs.rmSync(path.join(resources, 'broker', 'apps', 'broker', 'src', 'pro'), { recursive: true, force: true });
  exports.check(resources, free);
};
