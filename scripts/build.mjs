import {readdir, readFile, mkdir, cp} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {build} from 'esbuild';

const publicRoot = resolve('public');
const paths = (await readdir(publicRoot, {recursive: true, withFileTypes: true}))
  .filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name))
  .sort();
const files = await Promise.all(paths.map(async file => {
  const data = await readFile(file);
  return ['/' + relative(publicRoot, file).split(sep).join('/'), data.toString('base64')];
}));
const assets = Object.fromEntries(files);

await build({
  entryPoints: ['src/worker.js'],
  outfile: 'dist/server/index.js',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  plugins: [{
    name: 'site-assets',
    setup(builder) {
      builder.onResolve({filter: /^site-assets$/}, () => ({path: 'site-assets', namespace: 'bundled-assets'}));
      builder.onLoad({filter: /.*/, namespace: 'bundled-assets'}, () => ({
        contents: JSON.stringify({assets}),
        loader: 'json',
      }));
    },
  }],
});
await mkdir('dist/.openai', {recursive: true});
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', {recursive: true});