export interface ReadmeUpdateResult {
  content: string;
  changed: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function alreadyContainsUrl(existing: string, url: string): boolean {
  const withoutTrailingSlash = url.replace(/\/+$/, '');
  const pattern = new RegExp(`${escapeRegExp(withoutTrailingSlash)}\\/?(?![A-Za-z0-9_\\-])`, 'i');
  return pattern.test(existing);
}

/**
 * Inserts a prominent clickable web UI URL ([https://...](https://...)) into README.md.
 * Placement matches the expected top-level layout:
 * 1. Immediately beneath the first level-2 heading (`## ...`, e.g. `## ✨ Öne Çıkan Özellikler`).
 * 2. Otherwise immediately beneath the first horizontal rule (`---`).
 * 3. Otherwise immediately after the `# Title` and introductory paragraph block.
 * Idempotent: returns `changed: false` if the URL is already present.
 */
export function insertVerifiedWebLinkIntoReadme(
  existingContent: string | null,
  repoName: string,
  verifiedPagesUrl: string
): ReadmeUpdateResult {
  const url = verifiedPagesUrl.trim();
  const clickableLine = `[${url}](${url})`;

  if (!existingContent || existingContent.trim().length === 0) {
    return {
      content: `# ${repoName}\n\n${clickableLine}\n`,
      changed: true
    };
  }

  if (alreadyContainsUrl(existingContent, url)) {
    return { content: existingContent, changed: false };
  }

  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingContent.split(/\r?\n/);

  // 1. First level-2 heading (`## ...`)
  const firstH2Idx = lines.findIndex((line) => /^##\s+/.test(line.trim()));
  if (firstH2Idx >= 0) {
    let insertAt = firstH2Idx + 1;
    while (insertAt < lines.length && lines[insertAt]!.trim() === '') {
      insertAt++;
    }
    const before = lines.slice(0, firstH2Idx + 1);
    const after = lines.slice(insertAt);
    const merged = [...before, '', clickableLine, ...(after.length > 0 ? ['', ...after] : [''])];
    return { content: merged.join(eol), changed: true };
  }

  // 2. First horizontal rule (`---`)
  const firstHrIdx = lines.findIndex((line) => /^-{3,}$/.test(line.trim()));
  if (firstHrIdx >= 0) {
    let insertAt = firstHrIdx + 1;
    while (insertAt < lines.length && lines[insertAt]!.trim() === '') {
      insertAt++;
    }
    const before = lines.slice(0, firstHrIdx + 1);
    const after = lines.slice(insertAt);
    const merged = [...before, '', clickableLine, ...(after.length > 0 ? ['', ...after] : [''])];
    return { content: merged.join(eol), changed: true };
  }

  // 3. After top title & intro block
  let insertAfter = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (i > 0 && /^#{1,6}\s+/.test(trimmed)) {
      break;
    }
    insertAfter = i + 1;
  }

  const before = lines.slice(0, insertAfter);
  while (before.length > 0 && before[before.length - 1]!.trim() === '') {
    before.pop();
  }
  const after = lines.slice(insertAfter);
  while (after.length > 0 && after[0]!.trim() === '') {
    after.shift();
  }

  const merged = [...before, '', clickableLine, ...(after.length > 0 ? ['', ...after] : [''])];
  return { content: merged.join(eol), changed: true };
}
