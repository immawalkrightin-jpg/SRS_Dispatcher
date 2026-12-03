// Copies the minimum Three.js files the dispatcher needs into wwwroot/js/vendor/three.
//
//   cd tools/vendor-three
//   npm install
//   npm run vendor
//
// Run this once with network access. The copied files are committed, so the running
// application never needs a CDN or npm. Three.js is pinned in package.json (0.170.0 is a
// single-file module build; later releases split out three.core.js and need extra copies).
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'node_modules', 'three');
const target = resolve(here, '..', '..', 'src', 'SkynetDispatch.Server', 'wwwroot', 'js', 'vendor', 'three');

// Paths are relative to the three package. Relative imports inside the examples
// (GLTFLoader -> ../utils/BufferGeometryUtils.js) are preserved by keeping the layout.
const files = [
    'build/three.module.min.js',
    'examples/jsm/loaders/GLTFLoader.js',
    'examples/jsm/utils/BufferGeometryUtils.js',
    'examples/jsm/controls/OrbitControls.js',
    'LICENSE'
];

if (!existsSync(source)) {
    console.error('three is not installed. Run "npm install" in tools/vendor-three first.');
    process.exit(1);
}

for (const file of files) {
    const from = join(source, file);
    if (!existsSync(from)) {
        console.error(`Missing ${file} in the installed three package.`);
        process.exit(1);
    }
    // The minified build lands at the folder root; the examples keep their subfolders.
    const relative = file.startsWith('build/') ? file.replace('build/', '') : file;
    const to = join(target, relative);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    console.log(`copied ${relative}`);
}

const version = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version;
console.log(`Vendored three@${version} into ${target}`);
