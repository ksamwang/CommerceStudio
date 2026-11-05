import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function checkCopy(listing) {
  const errors = [];
  const counts = {};
  if (!listing || typeof listing !== 'object' || Array.isArray(listing)) {
    return { valid: false, counts, errors: ['Input must be a Listing object.'] };
  }

  for (const name of ['itemName', 'itemHighlights', 'productDescription', 'searchTerms']) {
    const value = listing[name];
    if (typeof value !== 'string' || !value.trim()) {
      errors.push(`${name} must be a nonempty string.`);
      continue;
    }
    counts[name] = { characters: [...value].length, utf8Bytes: Buffer.byteLength(value, 'utf8') };
  }

  if (!Array.isArray(listing.bulletPoints) || listing.bulletPoints.length !== 5) {
    errors.push('bulletPoints must contain exactly five strings.');
  }
  if (Array.isArray(listing.bulletPoints)) {
    counts.bulletPoints = listing.bulletPoints.map((value, index) => {
      if (typeof value !== 'string' || !value.trim()) {
        errors.push(`bulletPoints[${index}] must be a nonempty string.`);
        return null;
      }
      return { characters: [...value].length, utf8Bytes: Buffer.byteLength(value, 'utf8') };
    });
  }

  if (counts.itemName?.characters > 75) errors.push('itemName exceeds 75 characters.');
  if (counts.itemHighlights?.characters > 125) {
    errors.push('itemHighlights exceeds 125 characters.');
  }
  if (counts.searchTerms?.utf8Bytes >= 250) {
    errors.push('searchTerms must be fewer than 250 UTF-8 bytes, including spaces.');
  }

  if (typeof listing.searchTerms === 'string' && listing.searchTerms.trim()) {
    const terms = listing.searchTerms;
    if (!/^[a-z0-9]+(?: [a-z0-9]+)*$/.test(terms)) {
      errors.push('searchTerms must use lowercase English words or numbers with single spaces.');
    }
    const words = terms.toLowerCase().split(/\s+/);
    const duplicates = [...new Set(words.filter((word, index) => words.indexOf(word) < index))];
    if (duplicates.length) errors.push(`searchTerms repeats words: ${duplicates.join(', ')}.`);
  }

  return { valid: errors.length === 0, counts, errors };
}

export function renderCopy(listing) {
  const result = checkCopy(listing);
  if (!result.valid) throw new Error(result.errors.join('\n'));
  const block = (label, value) => `${label}\n\n\`\`\`text\n${value}\n\`\`\``;
  return [
    block(`商品名称（${result.counts.itemName.characters}/75 字符）`, listing.itemName),
    block(
      `商品亮点（${result.counts.itemHighlights.characters}/125 字符）`,
      listing.itemHighlights,
    ),
    block('产品描述', listing.productDescription),
    ...listing.bulletPoints.map((value, index) => block(`要点 ${index + 1}`, value)),
    block(
      `搜索关键字（${result.counts.searchTerms.utf8Bytes}/250 字节，须少于 250）`,
      listing.searchTerms,
    ),
  ].join('\n\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const render = process.argv[3] === '--render';
    const output = render && process.argv[4] === '--output' ? process.argv[5] : undefined;
    if (process.argv.length !== (output ? 6 : render ? 4 : 3)) {
      throw new Error(
        'Usage: node check-copy.mjs <listing.json> [--render [--output <listing.md>]]',
      );
    }
    if (output && resolve(output) === resolve(process.argv[2])) {
      throw new Error('Output must differ from the input JSON file.');
    }
    const listing = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const result = checkCopy(listing);
    const text = render ? renderCopy(listing) : JSON.stringify(result, null, 2);
    if (output) {
      await mkdir(dirname(resolve(output)), { recursive: true });
      await writeFile(resolve(output), `${text}\n`, 'utf8');
    }
    console.log(text);
    process.exitCode = result.valid ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
