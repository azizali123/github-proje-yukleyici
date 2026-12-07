import { describe, it, expect } from 'vitest';
import { insertVerifiedWebLinkIntoReadme } from '../../src/main/pages-service/readme-updater';

describe('insertVerifiedWebLinkIntoReadme', () => {
  it('inserts clickable URL directly beneath the first ## heading (matching screenshot layout)', () => {
    const readme = [
      '# 🦖 DinoRun — HTML & CSS Dinozor Oyunu ve Rehber Arayüzü',
      '',
      'Modern ve akıcı bir tarayıcı tabanlı Dinozor Koşu Oyunu.',
      '',
      '---',
      '',
      '## ✨ Öne Çıkan Özellikler',
      '',
      '### 🎮 Oyun Özellikleri',
      '- Saf HTML & CSS Karakter ve Sahne Tasarımı'
    ].join('\n');

    const url = 'https://meteorolojitest.github.io/dino-run-game/';
    const res = insertVerifiedWebLinkIntoReadme(readme, 'dino-run-game', url);

    expect(res.changed).toBe(true);
    const expectedLine = `[${url}](${url})`;
    expect(res.content).toContain(`## ✨ Öne Çıkan Özellikler\n\n${expectedLine}\n\n### 🎮 Oyun Özellikleri`);

    // Idempotency check
    const second = insertVerifiedWebLinkIntoReadme(res.content, 'dino-run-game', url);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(res.content);
  });

  it('inserts directly below horizontal rule when no ## heading exists', () => {
    const readme = '# Proje\n\nKısa açıklama.\n\n---\n\nDetaylar.\n';
    const url = 'https://user.github.io/proje/';
    const res = insertVerifiedWebLinkIntoReadme(readme, 'proje', url);

    expect(res.changed).toBe(true);
    expect(res.content).toContain(`---\n\n[${url}](${url})\n\nDetaylar.`);
  });

  it('creates a new README.md when existing content is null or empty', () => {
    const url = 'https://user.github.io/demo/';
    const res = insertVerifiedWebLinkIntoReadme(null, 'demo', url);

    expect(res.changed).toBe(true);
    expect(res.content).toBe(`# demo\n\n[${url}](${url})\n`);
  });
});
