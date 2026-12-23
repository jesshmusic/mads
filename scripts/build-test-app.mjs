// Builds a test copy of the desktop app into <target>\app, beside and never over an installed MADS.
//   node scripts/build-test-app.mjs free|pro D:\MADS-Free-Test [folder with electron and electron-builder in node_modules]
// It has its own name, Windows identity, data folder and lock. Then run scripts/e2e-app.mjs on the same folder.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '..'), desktop = path.join(repo, 'apps', 'desktop');
const [edition, target, tools = desktop] = process.argv.slice(2);
if (!['free', 'pro'].includes(edition)) throw Error('Say which edition to build: free or pro.');
const Edition = edition === 'free' ? 'Free' : 'Pro', name = `MADS ${Edition} Test`;
if (!target || !path.isAbsolute(target)) throw Error('Give the full path of the test folder.');
const app = path.join(target, 'app'), marker = path.join(target, `${edition}-test.txt`);
if (fs.existsSync(target) && fs.readdirSync(target).length && !fs.existsSync(marker)) throw Error(`${target} is not a ${Edition} test folder. Nothing was changed.`);
const modules = path.join(tools, 'node_modules'), electron = path.join(modules, 'electron');
const run = (exe, args, cwd = repo) => execFileSync(exe, args, { cwd, stdio: 'inherit', env: { ...process.env, MADS_EDITION: edition } });

run(process.execPath, [path.join(repo, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], path.join(repo, 'apps', 'web'));
run(process.execPath, ['prepare-runtime.cjs'], desktop);
const out = path.join(repo, `dist-${edition}-test`);
fs.rmSync(out, { recursive: true, force: true });
run(process.execPath, [path.join(modules, 'electron-builder', 'cli.js'), '--projectDir', desktop, '--dir', '--win', '--x64', '--publish', 'never',
  `-c.appId=dev.multiagentstudio.${edition}test`, `-c.productName=${name}`, `-c.extraMetadata.productName=${name}`,
  `-c.extraMetadata.madsEdition=${edition}`, '-c.extraMetadata.madsTest=true', '-c.npmRebuild=false', `-c.directories.output=${out}`,
  `-c.electronVersion=${JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8')).version}`, `-c.electronDist=${path.join(electron, 'dist')}`], desktop);
fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(marker, `A ${name} copy with made-up projects. Safe to delete.\n`);
fs.rmSync(app, { recursive: true, force: true });   // the program only: test data stays in <target>\data
fs.cpSync(path.join(out, 'win-unpacked'), app, { recursive: true });
fs.rmSync(out, { recursive: true, force: true });
console.log(`Test app: ${path.join(app, `${name}.exe`)}`);
