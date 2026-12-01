/**
 * Delimiter for text that is not written in this repo (topic instructions, search results,
 * article text, model output) before it goes into a prompt (AGENTS.md security rule 9). The
 * system prompt of each call says that the tagged content is reference data.
 */

const TAG_NAME = /^[a-z_]+$/;

/**
 * Wraps `text` in `<tag>` and `</tag>`. Every copy of the tag inside the text is removed first
 * (`<tag>` or `</tag>`, any case, optional spaces), so the text cannot close the block early.
 * The removal repeats until nothing is left, so `<<tag>tag>` cannot rebuild a tag.
 */
export function wrapData(tag: string, text: string): string {
  if (!TAG_NAME.test(tag)) throw new Error(`Invalid data tag: ${tag}`);
  const pattern = new RegExp(`<\\s*\\/?\\s*${tag}\\s*>`, 'gi');
  let clean = text;
  let previous: string;
  do {
    previous = clean;
    clean = clean.replace(pattern, '');
  } while (clean !== previous);
  return `<${tag}>\n${clean}\n</${tag}>`;
}
