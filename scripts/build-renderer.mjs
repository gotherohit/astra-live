import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';

const rootDir = process.cwd();
const rendererRoot = path.join(rootDir, 'src', 'renderer');
const distRendererRoot = path.join(rootDir, 'dist', 'renderer');

const entries = [
  {
    name: 'orb',
    entryPoint: path.join(rendererRoot, 'orb', 'orb.ts'),
    outFile: path.join(distRendererRoot, 'orb', 'orb.js'),
    staticFiles: ['index.html', 'orb.css']
  },
  {
    name: 'orb',
    entryPoint: path.join(rendererRoot, 'orb', 'mic-worklet.ts'),
    outFile: path.join(distRendererRoot, 'orb', 'mic-worklet.js'),
    staticFiles: []
  },
  {
    name: 'eye',
    entryPoint: path.join(rendererRoot, 'eye', 'eye.ts'),
    outFile: path.join(distRendererRoot, 'eye', 'eye.js'),
    staticFiles: ['index.html']
  },
  {
    name: 'overlay',
    entryPoint: path.join(rendererRoot, 'overlay', 'overlay.ts'),
    outFile: path.join(distRendererRoot, 'overlay', 'overlay.js'),
    staticFiles: ['index.html', 'overlay.css']
  },
  {
    name: 'history',
    entryPoint: path.join(rendererRoot, 'history', 'history.ts'),
    outFile: path.join(distRendererRoot, 'history', 'history.js'),
    staticFiles: ['index.html', 'history.css']
  },
  {
    name: 'welcome',
    entryPoint: path.join(rendererRoot, 'welcome', 'welcome.ts'),
    outFile: path.join(distRendererRoot, 'welcome', 'welcome.js'),
    staticFiles: ['index.html', 'welcome.css']
  }
];

async function build() {
  for (const entry of entries) {
    const outDir = path.dirname(entry.outFile);
    fs.mkdirSync(outDir, { recursive: true });

    await esbuild.build({
      entryPoints: [entry.entryPoint],
      outfile: entry.outFile,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['chrome130'],
      sourcemap: true
    });

    for (const file of entry.staticFiles) {
      fs.copyFileSync(
        path.join(rendererRoot, entry.name, file),
        path.join(outDir, file)
      );
    }
  }
  console.log('Built renderer bundles.');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
