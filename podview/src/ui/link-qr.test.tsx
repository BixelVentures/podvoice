// The kit's additions for »Tilføj opskrift«: LinkField, Sheet's `placement`, RecipeCard's `badge` and QrCode. Each is
// opt-in: without the new prop the piece renders as before.
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {LinkField, RecipeCard, Sheet} from '.';
import {QrCode, qrMatrix} from './QrCode';

const VECTOR = [
  '11111110111000011001101111111', '10000010101100110000001000001', '10111010000001110000101011101',
  '10111010100100000101001011101', '10111010011001000101001011101', '10000010011000101111001000001',
  '11111110101010101010101111111', '00000000111011101111000000000', '10110111000001100100001001011',
  '10011101001110001111011010001', '10111110100110101010011000110', '00100101001101100011100110001',
  '00100110000000011100000001100', '11110000101011011101001000111', '00101111011010100001011100111',
  '01001101010011000000100110010', '11000111000010000001110111010', '00111101110001010100110101110',
  '10101111010010010100011000100', '00110001100100001100100110100', '01101110011101000111111111100',
  '00000000110101101001100011111', '11111110100011000001101011010', '10000010101110011010100011010',
  '10111010011000111100111110110', '10111010100010111001110111001', '10111010101011100000100100101',
  '10000010001011101010110011010', '11111110110101110011110110010',
];

function Field({start = ''}: {start?: string}) {
  const [value, setValue] = useState(start);
  return <LinkField label="Opskriftens link" placeholder="https://…" value={value} onChange={setValue} />;
}

describe('Kit additions for Tilføj opskrift', () => {
  it('LinkField: a url field the keyboard treats as a link, with »Ryd« once it has text', async () => {
    const user = userEvent.setup();
    render(<Field />);
    const input = screen.getByRole('textbox', {name: 'Opskriftens link'});
    expect(input.getAttribute('type')).toBe('url');
    expect(input.getAttribute('inputmode')).toBe('url');
    expect(input.getAttribute('autocapitalize')).toBe('none');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.getAttribute('enterkeyhint')).toBe('go');
    expect(input.getAttribute('maxlength')).toBe('2048');
    expect(screen.queryByRole('button', {name: 'Ryd'})).toBeNull();
    await user.click(input);
    await user.paste('https://x.dk/kage');
    expect((input as HTMLInputElement).value).toBe('https://x.dk/kage');
    await user.click(screen.getByRole('button', {name: 'Ryd'}));
    expect((input as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(input);
  });

  it('LinkField: read-only shows the link without »Ryd«', () => {
    render(<LinkField label="Link" value="https://x.dk" onChange={vi.fn()} isReadOnly />);
    expect(screen.queryByRole('button', {name: 'Ryd'})).toBeNull();
    expect(screen.getByRole('textbox', {name: 'Link'}).hasAttribute('readonly')).toBe(true);
  });

  it('Sheet: centred by default as before; placement="top" puts it at the top', () => {
    const {unmount} = render(<Sheet isOpen title="Midt" onClose={vi.fn()}><p>Indhold</p></Sheet>);
    const centred = screen.getByRole('dialog').closest('.fixed');
    expect(centred?.className).toContain('place-items-center');
    expect(centred?.className).not.toContain('items-start');
    unmount();
    render(<Sheet isOpen title="Top" placement="top" onClose={vi.fn()}><p>Indhold</p></Sheet>);
    const top = screen.getByRole('dialog').closest('.fixed');
    expect(top?.className).toContain('items-start');
    expect(top?.className).not.toContain('place-items-center');
  });

  it('RecipeCard: »Ny« as the pill and in the label; »I gang« wins; none without either', () => {
    const {rerender} = render(<RecipeCard title="Kage" meta="4 pers." onPress={vi.fn()} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Kage, 4 pers.');
    expect(screen.queryByText('Ny')).toBeNull();
    rerender(<RecipeCard title="Kage" meta="4 pers." badge="Ny" onPress={vi.fn()} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Kage, ny, 4 pers.');
    expect(screen.getByText('Ny')).toBeTruthy();
    rerender(<RecipeCard title="Kage" meta="4 pers." badge="Ny" active onPress={vi.fn()} />);
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Kage, i gang, 4 pers.');
    expect(screen.getByText('I gang')).toBeTruthy();
    expect(screen.queryByText('Ny')).toBeNull();
  });

  it('QrCode: the known matrix (decoded by a phone camera), drawn with a 4-module quiet zone', () => {
    const value = 'https://hjem.example.org/a.shortcut';
    expect(qrMatrix(value).map(row => row.map(dark => (dark ? '1' : '0')).join(''))).toEqual(VECTOR);
    render(<QrCode value={value} aria-label="QR-kode" />);
    const svg = screen.getByRole('img', {name: 'QR-kode'});
    expect(svg.getAttribute('viewBox')).toBe('0 0 37 37');
    expect(svg.getAttribute('data-qr')).toBe(value);
    expect(svg.getAttribute('width')).toBe('200');
  });
});
