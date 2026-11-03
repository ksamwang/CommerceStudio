import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node check-copy.mjs <listing.json>');
    const result = checkCopy(JSON.parse(await readFile(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.valid ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
