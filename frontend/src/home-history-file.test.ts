import { describe, expect, it } from 'vitest';
import { defaultHomeTemplates } from './home-layout';
import { checkedHomeFile, decryptHomes, encryptHomes, MAX_HOME_FILE_BYTES } from './home-history-file';

const homes = defaultHomeTemplates.map((template) => ({ ...template, name: 'Private layout 🍵' }));
const phrase = 'example passphrase for a disposable test';

describe('encrypted Home files', () => {
  it('round-trips private notes and uses fresh randomness for each copy', async () => {
    const first = await encryptHomes(homes, phrase);
    const second = await encryptHomes(homes, phrase);
    expect(await first.text()).not.toContain('Private layout');
    const a = new Uint8Array(await first.arrayBuffer());
    const b = new Uint8Array(await second.arrayBuffer());
    expect(a.some((byte, i) => byte !== b[i])).toBe(true);
    expect(await decryptHomes(first, phrase)).toEqual(homes);
  });

  it('rejects tampering and the wrong passphrase', async () => {
    const file = await encryptHomes(homes, phrase);
    const bytes = new Uint8Array(await file.arrayBuffer());
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    await expect(decryptHomes(new Blob([bytes]), phrase)).rejects.toThrow();
    await expect(decryptHomes(file, 'different example passphrase')).rejects.toThrow();
  });

  it('bounds allocations and rejects unknown file formats', async () => {
    await expect(encryptHomes(homes, 'tiny')).rejects.toThrow();
    await expect(decryptHomes(new Blob([new Uint8Array(80)]), phrase)).rejects.toThrow('Unknown');
    await expect(decryptHomes(new Blob([new Uint8Array(MAX_HOME_FILE_BYTES + 1)]), phrase)).rejects.toThrow('size');
  });

  it('never silently drops invalid Homes, notes or unsafe shortcut schemes', () => {
    const home = homes[0]!;
    const note = home.widgets.find((widget) => widget.kind === 'note')!;
    expect(() => checkedHomeFile([home, home])).toThrow();
    expect(() => checkedHomeFile([{ ...home, widgets: [{ ...note, content: 'A'.repeat(8001) }] }])).toThrow();
    expect(() => checkedHomeFile([{ ...home, widgets: [{ ...note, kind: 'shortcut', url: 'file:///test' }] }])).toThrow();
    expect(() => checkedHomeFile([{ ...home, widgets: [{ ...note, kind: 'mystery' }] }])).toThrow();
  });
});
