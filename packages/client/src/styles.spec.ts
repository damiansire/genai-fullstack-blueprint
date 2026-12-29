import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = import.meta.dirname;

const definedIn = (text: string) =>
  [...text.matchAll(/(?:^|[;{'"])\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]);

const usedIn = (text: string) =>
  [...text.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((match) => match[1]);

const read = (file: string) =>
  readFileSync(join(SRC, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');

describe('CSS variables', () => {
  // A variable that nobody defines is not an error for the browser or for the build:
  // the property is dropped, and the text or the border just loses its color.
  it('are all defined, or have a fallback where they are used', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.(scss|html|ts)$/.test(file) && !file.endsWith('.spec.ts'),
    );
    // The ones that a component defines exist only inside of it.
    const everywhere = definedIn(read('styles.scss'));

    const missing = files.flatMap((file) => {
      const text = read(file);
      const known = new Set([...everywhere, ...definedIn(text)]);
      return usedIn(text)
        .filter((variable) => !known.has(variable))
        .map((variable) => `${variable} in ${file}`);
    });

    expect([...new Set(missing)]).toEqual([]);
  });
});
