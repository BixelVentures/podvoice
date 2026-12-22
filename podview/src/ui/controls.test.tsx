// Kit-Kontroller's controls and A-Lys's surfaces: what each shows and how it answers a tap, a key and a drag.
import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  Button, ChoiceTile, Dialog, freshAgo, freshText, HeroBig, HeroCar, HeroFooter, HeroMetrics, IconKey, resetTapGuard,
  Segment, segmentSlots, segmentWidth, Sheet, Slider, StatusHero, Stepper, StickyLine, SwitchKey, ToggleCard, wasDrag,
} from '.';

describe('Kit-Kontroller', () => {
  beforeEach(() => {
    resetTapGuard();
  });

  it('Segment: a radiogroup; a tap or an arrow key chooses, the chosen one stays chosen', async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<Segment aria-label="Sædevarme" value="lav" onChange={change}
      options={[{id: 'fra', label: 'Fra'}, {id: 'lav', label: 'Lav'}, {id: 'hoej', label: 'Høj'}]} />);
    expect(screen.getByRole('radiogroup', {name: 'Sædevarme'})).toBeTruthy();
    expect(screen.getByRole('radio', {name: 'Lav'}).getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('radio', {name: 'Høj'}));
    expect(change).toHaveBeenLastCalledWith('hoej');
    await user.click(screen.getByRole('radio', {name: 'Lav'}));
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('Segment: one width rule on every screen: a row of N takes N/slots, left-aligned; alone it is the width', () => {
    // Tesla's Klima card: the seats' four levels are the longest row, so Afrim's Fra/Til take half.
    const slots = segmentSlots(4, 2);
    render(<Segment aria-label="Afrim ruder" value="off" onChange={() => undefined} slots={slots}
      options={[{id: 'off', label: 'Fra'}, {id: 'on', label: 'Til'}]} />);
    const row = screen.getByRole('radiogroup', {name: 'Afrim ruder'});
    expect(row.getAttribute('data-slots')).toBe('2/4');
    expect(row.style.width).toBe(segmentWidth(2, 4));
    // Half the track: two segments and their gap are two of the four equal slots.
    const track = 310;
    expect((track - 4) * 2 / 4 + 4).toBe(2 * ((track - 8 - 3 * 4) / 4) + 4 + 8);
    expect(segmentWidth(3, 3)).toBe('100%');
  });

  it('Slider (kit): the level in mono, »—« when unknown; a key sends once', () => {
    const commit = vi.fn();
    const {rerender} = render(<Slider variant="kit" tone="lys" showLabel label="Lysstyrke" value={60}
      format={value => `${String(value)} %`} onCommit={commit} />);
    expect(screen.getByText('60 %')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('slider', {name: 'Lysstyrke'}), {key: 'ArrowRight'});
    expect(commit).toHaveBeenCalledWith(61);
    rerender(<Slider variant="kit" tone="lys" showLabel label="Lysstyrke" value={null}
      format={value => `${String(value)} %`} onCommit={commit} />);
    expect(screen.getByText('—')).toBeTruthy();
  });

  it.each([false, true])('Kit slider: the white knob contrasts with the white card (compact %s)', compact => {
    const {container} = render(<Slider variant="kit" tone="lys" compact={compact} label="Lysstyrke"
      value={50} format={String} onCommit={vi.fn()} />);
    const knob = container.querySelector('[aria-hidden="true"].bg-pv-surface');
    expect(knob?.classList.contains('inset-ring-2')).toBe(true);
    expect(knob?.classList.contains('inset-ring-pv-ink-3')).toBe(true);
  });

  it('SwitchKey: off is the light track with its own edge, and an unavailable one fades as a whole', () => {
    const props = {'aria-label': 'Tænd Pendler', isSelected: false, onChange: vi.fn()};
    const {container, rerender} = render(<SwitchKey {...props} />);
    const track = () => container.querySelector('i')?.parentElement?.classList;
    expect(track()?.contains('bg-pv-switch-off')).toBe(true);
    expect(container.querySelector('label')?.hasAttribute('data-disabled')).toBe(false);
    rerender(<SwitchKey {...props} isDisabled />);
    expect(track()?.contains('bg-pv-switch-off')).toBe(true);
    expect(container.querySelector('label')?.hasAttribute('data-disabled')).toBe(true);
  });

  it('IconKey and SwitchKey name themselves; a drag’s release is no press', async () => {
    const user = userEvent.setup();
    const press = vi.fn();
    const change = vi.fn();
    render(<><IconKey icon="close" aria-label="Luk" onPress={press} />
      <SwitchKey aria-label="Tænd Pendler" isSelected={false} onChange={change} /></>);
    await user.click(screen.getByRole('button', {name: 'Luk'}));
    expect(press).toHaveBeenCalledTimes(1);
    const label = screen.getByRole('switch', {name: 'Tænd Pendler'}).closest('label');
    if (!label) throw Error('no label');
    await user.pointer([
      {keys: '[MouseLeft>]', target: label, coords: {clientX: 10, clientY: 10}},
      {target: label, coords: {clientX: 80, clientY: 12}},
      {keys: '[/MouseLeft]', target: label, coords: {clientX: 80, clientY: 12}},
    ]);
    expect(wasDrag()).toBe(true);
    expect(change).not.toHaveBeenCalled();
    await user.click(label);
    expect(change).toHaveBeenCalledWith(true);
  });

  it('Dialog: an alertdialog with Annullér and the action; Escape cancels', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn();
    const cancel = vi.fn();
    render(<Dialog isOpen title="Kør til basen?" description="Rengøringen stopper, og robotten kører tilbage."
      cancelLabel="Annullér" confirmLabel="Kør til basen" onConfirm={confirm} onCancel={cancel} />);
    const dialog = screen.getByRole('alertdialog', {name: 'Kør til basen?'});
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Kør til basen'}));
    expect(confirm).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(cancel).toHaveBeenCalled();
  });

  it('Sheet: a dialog with its own round »Luk«', async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<Sheet isOpen title="Skærm og enhed" description="iPad" onClose={close}><p>Indhold</p></Sheet>);
    expect(screen.getByRole('dialog', {name: 'Skærm og enhed'})).toBeTruthy();
    const [luk] = screen.getAllByRole('button', {name: 'Luk'});
    if (!luk) throw Error('no Luk');
    await user.click(luk);
    expect(close).toHaveBeenCalled();
  });

  it('ToggleCard and ChoiceTile: the card chooses, its switch powers; a tile says chosen', async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    const power = vi.fn();
    const pick = vi.fn();
    render(<>
      <ToggleCard tone="lys" tag="Rum" name="Stue" status="Slukket" on={false} isSelected={false} onSelect={select}
        power={{'aria-label': 'Tænd alle lys i Stue', isSelected: false, onChange: power}} />
      <ChoiceTile tone="lys" title="Morgen" meta="60 %" isSelected onPress={pick} />
    </>);
    await user.click(screen.getByRole('button', {name: /Stue/}));
    expect(select).toHaveBeenCalledTimes(1);
    expect(power).not.toHaveBeenCalled();
    await user.click(screen.getByRole('switch', {name: 'Tænd alle lys i Stue'}));
    expect(power).toHaveBeenCalledWith(true);
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', {name: /Morgen/}).getAttribute('aria-pressed')).toBe('true');
  });
});

// The Tesla redesign v2's kit extensions (2 Dec): the key's busy pulse, a pending segment, the hero's foot, its
// metrics that roll and carry the amber dot, and the car that rides above the foot's keys.
describe('Tesla v2 kit extensions', () => {
  it('a busy key breathes (the kit pulse, still under reduced motion) and stays a key', () => {
    render(<Button variant="lys" size={56} busy>Låser op…</Button>);
    const key = screen.getByRole('button', {name: 'Låser op…'});
    expect(key.getAttribute('data-busy')).toBe('true');
    expect(key.className).toContain('data-[busy]:animate-pv-pulse');
    expect(key.className).toContain('motion-reduce:data-[busy]:animate-none');
    expect(key.hasAttribute('disabled')).toBe(false);
  });

  it('Segment isPending: the chosen pill pulses while the device has not shown the choice', () => {
    render(<Segment aria-label="Klima" value="off" isPending onChange={() => undefined}
      options={[{id: 'off', label: 'Fra'}, {id: 'on', label: 'Til'}]} />);
    const group = screen.getByRole('radiogroup', {name: 'Klima'});
    expect(group.getAttribute('data-pending')).toBe('true');
    expect(group.querySelector('.animate-pv-pulse')).toBeTruthy();
  });

  it('HeroFooter: the lead at the left, the keys at the right; HeroMetrics roll and carry the amber dot', () => {
    render(<HeroFooter lead={<HeroMetrics stacked items={[{value: 'Ulåst', label: 'adgang', rolling: true,
      alert: true}, {value: 'Lukket', label: 'bagagerum'}]} />}
    actions={<Button variant="primaer" size={56}>Lås</Button>} />);
    const foot = document.querySelector('[data-hero-footer]');
    expect(foot?.firstElementChild?.querySelector('dl')?.className).toContain('flex-col');
    expect(foot?.lastElementChild?.textContent).toBe('Lås');
    expect(document.querySelector('[data-metric=adgang] [data-alert]')).toBeTruthy();
    expect(document.querySelector('[data-metric=bagagerum] [data-alert]')).toBeNull();
    expect(document.querySelector('[data-metric=adgang] dd')?.textContent).toBe('Ulåst');
  });

  it('Stepper 44 is a Segment 44\'s twin: its track, 44 keys, the words\' 16/600 and two of the card\'s slots', () => {
    render(
      <>
        <Stepper size={44} slots={4} value={19.5} format={value => `${String(value).replace('.', ',')}°`}
          decrementLabel="Sænk" incrementLabel="Hæv" onDecrement={() => undefined} onIncrement={() => undefined} />
        <Segment aria-label="Afrim ruder" slots={4} value="off" onChange={() => undefined}
          options={[{id: 'off', label: 'Fra'}, {id: 'on', label: 'Til'}]} />
      </>,
    );
    const stepper = document.querySelector<HTMLElement>('[data-stepper-size="44"]');
    const segment = screen.getByRole('radiogroup', {name: 'Afrim ruder'});
    // One width rule: the same calc as the two-option segment in four slots, on the same grey track.
    expect(stepper?.style.width).toBe(segment.style.width);
    expect(stepper?.className).toContain('bg-pv-line');
    expect(stepper?.className).toContain('p-1');
    for (const key of [screen.getByRole('button', {name: 'Sænk'}), screen.getByRole('button', {name: 'Hæv'})]) {
      expect(key.className).toContain('size-11');
    }
    const value = stepper?.querySelector('[aria-hidden="true"]');
    expect(value?.className).toContain('text-base');
    expect(value?.className).toContain('font-semibold');
    expect(value?.className).toContain('h-11');
    expect(screen.getByText('19,5°', {selector: '.sr-only'})).toBeTruthy();
  });

  it('SwitchKey isPending pulses the mark while the device has not shown it', () => {
    render(<SwitchKey aria-label="Tænd klima" isSelected={false} isPending onChange={() => undefined} />);
    const pulsing = document.querySelector('[data-pending="true"]');
    expect(pulsing?.className).toContain('animate-pv-pulse');
    expect(screen.getByRole<HTMLInputElement>('switch').checked).toBe(false);
  });

  it('StatusHero says Tesla\'s status lines one under the other', () => {
    render(<StatusHero variant="tesla" surface="tesla" eyebrow="Model Y" title="Parkeret"
      sub={['Låst · bagagerum lukket', 'Ikke tilsluttet · 320 km']} />);
    expect([...document.querySelectorAll('[data-hero-sub]')].map(line => line.textContent)).toEqual([
      'Låst · bagagerum lukket', 'Ikke tilsluttet · 320 km']);
  });

  it('the Robot hero\'s sub line never gives way to its foot (it was clipped on the wall, 6 Dec)', () => {
    render(<StatusHero variant="robot" surface="robot" eyebrow="Ved basen" title="I basen" sub="Senest: 25,9 m²" />);
    expect(document.querySelector('[data-hero-sub]')?.className).toContain('shrink-0');
  });

  it('StickyLine keeps the hero\'s key order: »Mere« first, the primary at the right', () => {
    render(<StickyLine isShown surface="robot" dot="robot" title="I basen" label="Robot"
      primary={<button type="button">Start</button>} more={<button type="button">Mere</button>} />);
    expect(screen.getAllByRole('button').map(key => key.textContent)).toEqual(['Mere', 'Start']);
  });

  it('HeroCar clearFoot rides above the hero foot’s keys', () => {
    const {container} = render(<HeroCar level={0.5} tone="parked" clearFoot />);
    expect((container.firstElementChild as HTMLElement).className).toContain('bottom-24');
  });
});

// The Tesla redesign v4's kit extensions: additive, each default renders as before.
describe('Tesla v4 kit extensions', () => {
  const dots = (container: HTMLElement) => [...container.querySelectorAll('circle')];
  const classes = (container: HTMLElement) => dots(container).map(dot => (dot.getAttribute('class') ?? '')
    + `@${dot.getAttribute('r') ?? ''}`);

  it('HeroBig: S and ink by default (as before); L stands on the robot L anatomy, danger is red', () => {
    const plain = render(<HeroBig value="71" />).container.firstElementChild as HTMLElement;
    expect(plain.className).toContain('top-[60px]');
    expect(plain.className).toContain('right-7');
    expect(plain.className).toContain('text-pv-ink');
    expect(plain.getAttribute('data-hero-big')).toBe('S');
    const large = render(<HeroBig value="7" size="L" tone="danger" />).container.firstElementChild as HTMLElement;
    expect(large.className).toContain('top-[70px]');
    expect(large.className).toContain('right-8');
    expect(large.className).toContain('text-pv-danger');
    expect(large.className).not.toContain('top-[60px]');
    expect(large.textContent).toBe('7 %');
  });

  it('HeroCar: no silhouette by default (the drawing as before); a silhouette is whole at any level', () => {
    const before = render(<HeroCar level={0.07} tone="parked" />).container;
    const empty = dots(before).filter(dot => dot.getAttribute('class')?.includes('fill-pv-ink/10'));
    expect(empty.length).toBeGreaterThan(0);
    expect(empty.every(dot => dot.getAttribute('r') === '2.75')).toBe(true);
    // The same level, as a silhouette: the empty body in full-size dots at ink 20 %.
    const shape = render(<HeroCar level={0.07} tone="critical" silhouette />).container;
    const hollow = dots(shape).filter(dot => dot.getAttribute('class')?.includes('fill-pv-ink/20'));
    expect(hollow.length).toBeGreaterThan(0);
    expect(hollow.every(dot => dot.getAttribute('r') === '3.5')).toBe(true);
    expect(dots(shape).length).toBe(dots(before).length);
    // Any level above 0 fills at least the body's first two columns; 0 fills none.
    const columns = (container: HTMLElement, fill: string) => new Set(dots(container)
      .filter(dot => dot.getAttribute('class')?.includes(fill)).map(dot => dot.getAttribute('cx'))).size;
    expect(columns(render(<HeroCar level={0.01} tone="critical" silhouette />).container, 'fill-pv-danger'))
      .toBeGreaterThanOrEqual(2);
    expect(columns(render(<HeroCar level={0} tone="critical" silhouette />).container, 'fill-pv-danger')).toBe(0);
    // The two new tones: amber low, red critical; the old ones unchanged.
    expect(classes(render(<HeroCar level={0.5} tone="low" />).container).some(item => item.includes('fill-pv-alert')))
      .toBe(true);
    expect(classes(render(<HeroCar level={0.5} tone="parked" />).container)
      .some(item => item.includes('fill-pv-car-parked'))).toBe(true);
  });

  it('freshAgo: the time under an hour, then the hours the same day, another day as freshText; freshText as '
    + 'before', () => {
    const at = Date.parse('2026-11-19T14:24:00+01:00');
    expect(freshAgo(at, at + 10 * 60_000)).toBe('Opdateret 14.24');
    expect(freshAgo(at, at + 59 * 60_000)).toBe('Opdateret 14.24');
    expect(freshAgo(at, at + 60 * 60_000)).toBe('Opdateret for 1 time siden');
    expect(freshAgo(at, at + 2 * 3_600_000)).toBe('Opdateret for 2 timer siden');
    expect(freshAgo(at, at + 9.5 * 3_600_000)).toBe('Opdateret for 9 timer siden');
    expect(freshAgo(at, at + 24 * 3_600_000)).toBe('Opdateret i går 14.24');
    expect(freshAgo(at, at + 72 * 3_600_000)).toBe('Opdateret 19. nov. 14.24');
    expect(freshText(at, at + 2 * 3_600_000)).toBe('Opdateret 14.24');
    expect(freshText(at, at + 10 * 60_000)).toBeNull();
  });
});
