// The kit's additions for »Tilføj opskrift«: LinkField, Sheet's `placement`, RecipeCard's `badge` and QrCode. Each is
// opt-in: without the new prop the piece renders as before.
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {LinkField, RecipeCard, Sheet} from '.';
import {QrCode, qrMatrix} from './QrCode';

const VECTOR = [
  '11111110111101110100001111111', '10000010100100010100101000001', '10111010010001000110001011101',
  '10111010000110010111001011101', '10111010100110011110001011101', '10000010111011100110001000001',
  '11111110101010101010101111111', '00000000110001001011100000000', '11100110110111010010111110011',
  '01111000100010011101001000011', '11100011111011110001000011101', '01111000001110101010101111000',
  '10010010011001110001101100001', '10000101101001111001101100011', '01001111000100010111101010001',
  '01100001000001010010110100000', '10100010001111011010101100001', '01001000111010011101111100111',
  '11101111101011111001110101001', '00110100111110101000000010000', '11011110100001110001111111010',
  '00000000110001111011100011101', '11111110000100011010101010001', '10000010110001010011100010011',
  '10111010001111010001111111011', '10111010001010011101010011101', '10111010101011110110010010011',
  '10000010111110111000100001000', '11111110101001101000101101001',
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

  it('QrCode: the known matrix (read back by OpenCV), drawn with a 4-module quiet zone', () => {
    const value = 'https://hjem.example.org/a.shortcut';
    expect(qrMatrix(value).map(row => row.map(dark => (dark ? '1' : '0')).join(''))).toEqual(VECTOR);
    render(<QrCode value={value} aria-label="QR-kode" />);
    const svg = screen.getByRole('img', {name: 'QR-kode'});
    expect(svg.getAttribute('viewBox')).toBe('0 0 37 37');
    expect(svg.getAttribute('data-qr')).toBe(value);
    expect(svg.getAttribute('width')).toBe('200');
    render(<QrCode value={value} quiet={1} aria-label="Stor kode" />);
    expect(screen.getByRole('img', {name: 'Stor kode'}).getAttribute('viewBox')).toBe('0 0 31 31');
  });
});
