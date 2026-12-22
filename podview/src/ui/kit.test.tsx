// The kit's stories: each component of the design canvas's kit with the canvas's own sample content (gallery/
// samples.ts), checked for what it shows and how it answers. The pictures are the gallery's (/podview/_kit), laid
// next to the canvas boards.
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {
  ActionTile, Button, Fresh, freshText, Notice, NoticeSlot, Player, SvarCard, SvarMini, SvarScore,
  SvarToday, SwitchMark, Topbar, Widget, WIDGET_KINDS, WIDGET_STATES,
} from '.';
import type {WidgetState, SVAR_PILL} from '.';
import {CheckMaterial, NotesMaterial} from './NotesMaterial';
import {Shown} from '../lib/motion/shown';
import {CarMaterial, DOT_COUNTS, HeroArcs} from './DotMaterial';
import {KitGallery} from './gallery/KitGallery';
import {WIDGET_SAMPLES} from './gallery/samples';

describe('the kit', () => {
  it('K-Widget: every domain in every state draws its anatomy, and the whole widget is one press', async () => {
    for (const kind of WIDGET_KINDS) {
      for (const state of WIDGET_STATES[kind] as readonly string[]) {
        const sample = WIDGET_SAMPLES[kind][state] ?? {prim: ''};
        const press = vi.fn();
        const {unmount} = render(<Widget kind={kind} state={state as WidgetState} {...sample} onPress={press} />);
        const widget = screen.getByRole('button', {name: new RegExp(`, ${sample.prim.replace(/[()]/g, '.')}`)});
        expect(widget.dataset.kind).toBe(kind);
        expect(widget.dataset.state).toBe(state);
        expect(widget.textContent).toContain(sample.prim);
        await userEvent.click(widget);
        expect(press).toHaveBeenCalledTimes(1);
        unmount();
      }
    }
  });

  it('the dot materials are the canvas algorithm: the same dots every time', () => {
    expect(DOT_COUNTS).toEqual({cloud: 602, arcs: 365, arcsBroken: 244, bulb: 141, car: 170});
    const {container} = render(<Widget kind="vejr" state="frisk" {...WIDGET_SAMPLES.vejr.frisk} prim="Skyet" />);
    const cloud = (root: HTMLElement) => root.querySelector('svg[width="270"] path')?.getAttribute('d');
    const first = cloud(container);
    expect(first?.match(/M/g)).toHaveLength(DOT_COUNTS.cloud);
    const again = render(<Widget kind="vejr" state="frisk" prim="Skyet" />).container;
    expect(cloud(again)).toBe(first);
  });

  it('K-Widget: only independently moving cells need individual elements during navigation', () => {
    const {container, rerender} = render(<><NotesMaterial /><CheckMaterial />
      <CarMaterial level={.71} tone="parked" /></>);
    const count = (selector: string) => container.querySelectorAll(selector).length;
    expect(count('[data-material="notes"] path')).toBe(2);
    expect(count('[data-material="check"] path')).toBe(1);
    expect(count('ellipse,rect')).toBe(0);
    const cells = (selector: string) => [...container.querySelectorAll(selector)]
      .reduce((n, node) => n + (node.getAttribute('d')?.match(/M/g)?.length ?? 0), 0);
    expect(cells('[data-material] path')).toBe(603);
    const car = 'svg[width="151"] path';
    expect(cells(car)).toBe(DOT_COUNTS.car);
    rerender(<CarMaterial level={.71} tone="charging" />);
    const moving = count('ellipse.animate-pv-flow');
    expect(moving).toBeGreaterThan(0);
    expect(cells(car) + moving).toBe(DOT_COUNTS.car);
  });

  it('a static state never moves; a running one breathes (and reduced motion stills it)', () => {
    const resting = render(<Widget kind="robot" state="oplader" prim="Oplader" />).container;
    expect(resting.querySelector('[class*="animate-pv"]')).toBeNull();
    const tile = <Widget kind="robot" state="rengoer" prim="Rengør" />;
    const running = render(<Shown value>{tile}</Shown>);
    const bands = [...running.container.querySelectorAll('svg[data-breathing="true"] path')];
    expect(bands.length).toBeLessThanOrEqual(16);
    const cells = bands.reduce((n, node) => n + (node.getAttribute('d')?.match(/M/g)?.length ?? 0), 0);
    expect(cells).toBe(DOT_COUNTS.arcs);
    running.rerender(<Shown value={false}>{tile}</Shown>);
    expect(running.container.querySelector('[data-breathing="false"]')).toBeTruthy();
  });

  it('the robot hero’s ~600 cells are a few band paths, still at rest and the same paths running', () => {
    const scene = render(<HeroArcs height={300} />);
    const rest = scene.container;
    expect(rest.querySelectorAll('rect')).toHaveLength(0);
    const paths = [...rest.querySelectorAll('path')];
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.length).toBeLessThanOrEqual(16);
    const cells = paths.reduce((sum, path) => sum + (path.getAttribute('d')?.match(/M/g)?.length ?? 0), 0);
    expect(cells).toBeGreaterThan(400);
    const geometry = paths.map(path => path.getAttribute('d'));
    scene.rerender(<HeroArcs height={300} running />);
    const moving = [...scene.container.querySelectorAll('path')];
    expect(moving.map(path => path.getAttribute('d'))).toEqual(geometry);
    moving.forEach((path, i) => { expect(path).toBe(paths[i]); });
  });

  it('»+N« counts what the widget does not show, and a direct action is its own press', async () => {
    const open = vi.fn();
    const pause = vi.fn();
    render(<Widget kind="robot" state="rengoer" prim="Rengør" more={1} onPress={open}
      action={{label: 'Pause', onPress: pause}} />);
    expect(screen.getByRole('button', {name: 'Robotstøvsuger, Rengør, 1 robot mere'})).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Pause'}));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it('K-Btn: seven looks, 56 and 44, an optional glyph; an icon alone is a round key', () => {
    render(
      <>
        <Button variant="primaer" size={56} icon="play">Afspil</Button>
        <Button variant="fare" size={44}>Lås op</Button>
        <Button variant="sekundaer" size={44} icon="pause" aria-label="Pause" />
      </>,
    );
    expect(screen.getByRole('button', {name: 'Afspil'}).className).toContain('h-14');
    expect(screen.getByRole('button', {name: 'Lås op'}).className).toContain('text-pv-danger');
    expect(screen.getByRole('button', {name: 'Pause'}).className).toContain('px-0');
  });

  it('K-Switch, K-Notice and K-Fresh say only the product’s own words', async () => {
    const close = vi.fn();
    const {container} = render(<SwitchMark on />);
    expect(container.querySelector('i')?.style.transform).toContain('22px');
    render(<Notice level="fejl" title="Robotfejl" text="Hovedbørsten sidder fast" />);
    render(<Notice level="info" title="Vejret er ikke opdateret" onClose={close} />);
    expect(screen.getAllByRole('status')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', {name: 'Luk besked'}));
    expect(close).toHaveBeenCalledTimes(1);
    render(<Fresh text="Opdateret 9. nov., 11.02" />);
    expect(screen.getByText('Opdateret 9. nov., 11.02')).toBeTruthy();
  });

  it('K-Fresh speaks only after 30 minutes, with the time, never »Sidst kendt«', () => {
    const at = Date.parse('2026-11-09T11:02:00+01:00');
    expect(freshText(at, at + 29 * 60_000)).toBeNull();
    // One wording everywhere (G7 #8): »Opdateret hh.mm« today, »i går« and a date further back.
    expect(freshText(at, at + 31 * 60_000)).toBe('Opdateret 11.02');
    expect(freshText(at, at + 24 * 3_600_000)).toBe('Opdateret i går 11.02');
    expect(freshText(at, at + 72 * 3_600_000)).toBe('Opdateret 9. nov. 11.02');
  });

  it('NoticeSlot shows one notice at a time; a confirmation goes by itself after 3 s', () => {
    vi.useFakeTimers();
    const close = vi.fn();
    render(<NoticeSlot notice={{id: 'ok', level: 'ok', title: 'Robotten er sendt til basen'}} onClose={close} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    vi.advanceTimersByTime(3000);
    expect(close).toHaveBeenCalledWith('ok');
    vi.useRealTimers();
  });

  it('A-Topbar: the mini replaces only weather and aligns with Svar and the running timer', async () => {
    const open = vi.fn();
    const timer = vi.fn();
    const svar = vi.fn();
    render(<Topbar heading="Hjem" onRest={() => undefined} clock="14.30" date="Man. 9. nov."
      svar={{onPress: svar, current: false}} weather={{temperature: '7°', condition: 'Let skyet', glyph: 'cloud'}}
      timer={{count: '3:42', name: 'Pasta', left: 0.5, onPress: timer}}
      mini={<button onClick={open}>Musik</button>} />);
    expect(screen.queryByRole('button', {name: /^Vejr:/})).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Musik'}));
    for (const name of ['Timer 3:42, Pasta', 'Se tidligere svar']) {
      const button = screen.getByRole('button', {name});
      expect(button.classList.contains('h-12')).toBe(true);
      await userEvent.click(button);
    }
    expect([open.mock.calls.length, timer.mock.calls.length, svar.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it('A-Topbar: one chip in the first third (a fault before the timer), each with its own press', async () => {
    const timer = vi.fn();
    const alert = vi.fn();
    const props = {heading: 'Tesla', back: {onPress: () => undefined}, onRest: () => undefined,
      svar: {onPress: () => undefined, current: false}, voice: 'ripple' as const, clock: '14.30', date: 'Man. 9. nov.',
      timer: {count: '3:42', name: 'Pasta', left: 0.5, onPress: timer}};
    const {rerender} = render(<Topbar {...props} />);
    await userEvent.click(screen.getByRole('button', {name: 'Timer 3:42, Pasta'}));
    rerender(<Topbar {...props} alert={{text: 'Robotfejl', domain: 'Robot', onPress: alert}} />);
    await userEvent.click(screen.getByRole('button', {name: 'Robotfejl. Gå til Robot'}));
    expect([timer.mock.calls.length, alert.mock.calls.length]).toEqual([1, 1]);
    await waitFor(() => {
      expect(screen.queryByRole('button', {name: 'Timer 3:42, Pasta'})).toBeNull();
    });
    expect(screen.getByText('Lytter…')).toBeTruthy();
  });

  it('A-Topbar: the whole left side is the back key, the weather is the way to Vejr, the right side is 3 thirds',
    async () => {
      const back = vi.fn();
      const weather = vi.fn();
      render(<Topbar heading="Robotstøvsuger" back={{onPress: back}} onRest={() => undefined}
        svar={{onPress: () => undefined, current: false}} clock="14.30" date="Man. 9. nov."
        weather={{temperature: '7°', condition: 'Let skyet', glyph: 'cloud'}} onWeather={weather} />);
      const key = screen.getByRole('button', {name: 'Tilbage'});
      // The title is inside the key (and the page's heading for assistive tech).
      expect(key.textContent).toContain('Robotstøvsuger');
      expect(screen.getByRole('heading', {level: 1, name: 'Robotstøvsuger'})).toBeTruthy();
      await userEvent.click(key);
      await userEvent.click(screen.getByRole('button', {name: 'Vejr: 7°, Let skyet'}));
      expect([back.mock.calls.length, weather.mock.calls.length]).toEqual([1, 1]);
      const right = document.querySelector('[data-topbar="right"]');
      expect(right?.children).toHaveLength(3);
      expect(right?.className).toContain('w-[372px]');
    });

  it('K-ActionTile: busy marks itself and never locks', async () => {
    const press = vi.fn();
    render(<ActionTile tone="busy" label="Døre" value="Ulåst" hint="Låser…" icon="unlock" onPress={press} />);
    const tile = screen.getByRole('button', {name: 'Døre: Ulåst. Låser…'});
    expect(tile.dataset.busy).toBe('true');
    await userEvent.click(tile);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it('Kit-SvarKnap: the Svar key\'s six states, each with its own label, no dot and no footnote', async () => {
    const svar = vi.fn();
    const labels: Record<string, string> = {hvile: 'Svar', lytter: 'Lytter…', taenker: 'Tænker…', svarer: 'Svarer…',
      fejl: 'Svar kom ikke', offline: 'Forbinder til Home Assistant …'};
    for (const [state, label] of Object.entries(labels)) {
      const {unmount} = render(<Topbar heading="Hjem" onRest={() => undefined} svar={{onPress: svar, current: false}}
        svarState={state as keyof typeof SVAR_PILL} clock="14.30" date="Man. 9. nov." />);
      const key = screen.getByRole('button', {name: /^Se tidligere svar/});
      expect([key.dataset.svarState, key.textContent]).toEqual([state, label]);
      expect(key.querySelectorAll('[data-svar-dot]')).toHaveLength(0);
      expect(key.querySelector('[data-svar-footnote]')).toBeNull();
      await userEvent.click(key);
      unmount();
    }
    expect(svar).toHaveBeenCalledTimes(6);
  });

  it('A-SvarKort: the card\'s anatomy, follow-ups on top, »bygges« in the same places, and »I dag«', async () => {
    const open = vi.fn();
    const newer = vi.fn();
    render(
      <div>
        <SvarCard icon="ball" kind="Resultat · 8. nov." time="11.32" title="Atlético 1–2 Barcelona"
          question="Hvordan gik Atlético mod Barcelona?"
          followUps={[{id: 'f', question: 'Hvem lavede assist?', answer: 'Assist: Pedri', time: '11.34'}]}>
          <SvarScore home={{name: 'Atlético', tag: 'ATM', score: 1}} away={{name: 'Barcelona', tag: 'FCB', score: 2}} />
        </SvarCard>
        <SvarCard icon="rain" kind="Vejr" time="11.32" title="" building />
        <SvarToday title="Tidligere svar" newer="1 nyt svar" onNewer={newer}>
          <SvarMini id="a" time="I dag 08.30" title="Skal vi gå en tur?" count={3} current onPress={open} />
          <SvarMini id="b" time="I går" title="Hvad er klokken i Tokyo?" current={false} onPress={open} />
        </SvarToday>
      </div>,
    );
    const card = screen.getByRole('article', {name: 'Resultat · 8. nov.'});
    expect(within(card).getByRole('heading', {level: 2}).textContent).toBe('Atlético 1–2 Barcelona');
    expect(within(card).getByRole('group', {name: 'Atlético 1, Barcelona 2'})).toBeTruthy();
    expect(card.querySelector('[data-follow-up]')?.textContent).toContain('Assist: Pedri');
    expect(screen.getByRole('status', {name: 'Svaret bygges'})).toBeTruthy();
    // A row is one line: the title, »· 3« only for a conversation of several answers, and the time.
    const row = screen.getByRole('button', {name: 'Skal vi gå en tur? · 3 svar · I dag 08.30'});
    expect(row.textContent).toBe('Skal vi gå en tur?· 3I dag 08.30');
    expect(screen.getByRole('button', {name: 'Hvad er klokken i Tokyo? · I går'}).textContent)
      .toBe('Hvad er klokken i Tokyo?I går');
    await userEvent.click(row);
    await userEvent.click(screen.getByRole('button', {name: 'Vis nyeste svar · 1 nyt svar'}));
    expect([open.mock.calls.length, newer.mock.calls.length]).toEqual([1, 1]);
  });

  it('A-Topbar: Ro on Hjem, the back key and the title elsewhere; Svar always', async () => {
    const rest = vi.fn();
    const svar = vi.fn();
    const {rerender} = render(<Topbar heading="Hjem" onRest={rest} svar={{onPress: svar, current: false}}
      weather={{temperature: '8°', condition: 'Skyet', glyph: 'sun'}} clock="14.30" date="Man. 9. nov." />);
    await userEvent.click(screen.getByRole('button', {name: 'Gå til Ro'}));
    await userEvent.click(screen.getByRole('button', {name: 'Se tidligere svar'}));
    expect([rest.mock.calls.length, svar.mock.calls.length]).toEqual([1, 1]);
    expect(document.querySelector('[data-clock-time]')?.textContent).toBe('14.30');
    rerender(<Topbar heading="Lys" back={{onPress: () => undefined}} onRest={rest}
      svar={{onPress: svar, current: false}} clock="14.30" date="Man. 9. nov." />);
    expect(screen.queryByRole('button', {name: 'Gå til Ro'})).toBeNull();
    expect(screen.getByRole('button', {name: 'Tilbage'})).toBeTruthy();
    expect(screen.getByRole('heading', {level: 1, name: 'Lys'})).toBeTruthy();
  });

  it('A-Player: each mode has its own way on; another account is shown, never controlled', async () => {
    const pick = vi.fn();
    const toggle = vi.fn();
    const picker = {label: 'Køkkenalrum', 'aria-label': 'Rum: Køkkenalrum · Vælg rum', onPress: pick};
    const {rerender} = render(<Player mode="mine" picker={picker} title="Fast Car" artist="Y.V.E. 48" playing
      onToggle={toggle} volume={{value: 35, disabled: false, onCommit: () => undefined}} />);
    await userEvent.click(screen.getByRole('button', {name: 'Rum: Køkkenalrum · Vælg rum'}));
    await userEvent.click(screen.getByRole('button', {name: 'Pause'}));
    expect([pick.mock.calls.length, toggle.mock.calls.length]).toEqual([1, 1]);
    expect(screen.getByRole('slider', {name: 'Lydstyrke'})).toBeTruthy();
    rerender(<Player mode="other" picker={picker} title="Heartless" artist="Kanye West" />);
    expect(screen.getByText('Bruges af en anden')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Pause'})).toBeNull();
    // The room key is always active (G7 ruling), also while another account plays here.
    expect(screen.getByRole<HTMLButtonElement>('button', {name: 'Rum: Køkkenalrum · Vælg rum'}).disabled).toBe(false);
    rerender(<Player mode="idle" picker={picker} />);
    expect(screen.getByRole('button', {name: 'Find musik'})).toBeTruthy();
    rerender(<Player mode="offline" picker={picker}
      offline={{note: 'PodView kan ikke nå musikken lige nu.', retryLabel: 'Prøv igen', onRetry: toggle}} />);
    await userEvent.click(screen.getByRole('button', {name: 'Prøv igen'}));
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it('the gallery shows every K-Widget state', () => {
    render(<KitGallery />);
    // The section by its label (a role query would compute the accessible tree of the whole, large gallery).
    const section = document.querySelector<HTMLElement>('section[aria-label="Widgets"]');
    if (!section) throw new Error('no Widgets section');
    const widgets = within(section);
    const count = WIDGET_KINDS.reduce((sum, kind) => sum + WIDGET_STATES[kind].length, 0);
    // + Robot's two direct actions, + Musik's longest AI pick (48 characters: two lines as its siblings, the context
    // line »Dagens valg« with the AI tag always standing; the owner, 6 Dec).
    // Musik L's seven shortcuts are two presses each: open, and start.
    expect(widgets.getAllByRole('button').length).toBe(count + 3 + 14);
    const library = widgets.getByRole('button', {name: /^Musik, Playlister/});
    expect(library.querySelector('[data-material="notes"]')).toBeTruthy();
    expect(library.closest('[data-widget]')?.textContent).toContain('Søndagsmorgen i køkkenet');
    const suggestions = widgets.getByRole('button', {name: /^Musik, Forslag/});
    expect(suggestions.closest('[data-widget]')?.querySelectorAll('[data-cover="art"]')).toHaveLength(3);
    const tasks = widgets.getByRole('button', {name: /^Pligter, 5 tilbage/});
    expect(tasks.querySelector('[data-material="check"]')).toBeTruthy();
    const pick = widgets.getByRole('button', {name: /^Musik, Regnvejrsjazz til en stille torsdag eftermiddag$/});
    expect(pick.querySelector('[data-widget-prim="two"]')?.className).toMatch(/line-clamp-2/);
    const ctx = pick.querySelector<HTMLElement>('[data-widget-ctx]');
    expect(ctx?.hidden).toBe(false);
    expect(ctx?.textContent).toBe('Dagens valg\u2060AI');
    // The whole gallery (every widget, the player modes, the controls and the Svar cards) is one big render.
  }, 15_000);
});
