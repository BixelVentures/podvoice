// The photo that flies between a recipe's card and its page (photo-flight.ts). jsdom has no layout: each element's
// place is given here. The motion itself is the screen stack's.
import {afterEach, describe, expect, it} from 'vitest';
import {flyPhoto} from './photo-flight';

const place = (node: HTMLElement, x: number, y: number, w: number, h: number, parent: HTMLElement | null = null) => {
  for (const [name, value] of Object.entries({offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h,
    clientHeight: h, offsetParent: parent})) Object.defineProperty(node, name, {configurable: true, value});
};

function screens({key = 'a', loaded = true, cardY = 100} = {}) {
  document.body.innerHTML = '<div id="box"></div><div id="lower"><button><span id="card" data-flight="a">' +
    '<span><img src="a.jpg"></span><small>Meyers</small></span></button></div>' +
    `<div id="upper"><section><span id="page" data-flight="${key}"><span><img src="a.jpg"></span>` +
    '<small>Meyers</small></span></section></div>';
  const get = (id: string) => {
    const node = document.getElementById(id);
    if (!node) throw new Error(id);
    return node;
  };
  const box = get('box'), lower = get('lower'), upper = get('upper'), card = get('card'), page = get('page');
  place(lower, 0, 0, 1132, 700);
  place(upper, 0, 0, 1132, 700);
  place(card, 900, cardY, 200, 150, lower);
  place(page, 24, 40, 160, 160, upper);
  for (const photo of [card, page]) {
    const label = photo.querySelector('small');
    if (label) place(label, 8, photo.offsetHeight - 36, 80, 28, photo);
  }
  for (const image of document.querySelectorAll('img')) {
    Object.defineProperty(image, 'complete', {value: loaded});
    Object.defineProperty(image, 'naturalWidth', {value: 400});
    Object.defineProperty(image, 'naturalHeight', {value: 300});
  }
  const photo = () => box.querySelector<HTMLElement>('[data-morph="photo"]');
  return {box, lower, upper, card, page, photo};
}

// The frame's drawn rect, from its transform and its own size.
function drawn(node: HTMLElement | null) {
  const [x, y, sx, sy] = [...(node?.style.transform ?? '').matchAll(/-?[\d.]+/g)].map(Number);
  return [x, y, (sx ?? 0) * parseFloat(node?.style.width ?? ''), (sy ?? 0) * parseFloat(node?.style.height ?? '')]
    .map(value => Math.round((value ?? NaN) * 10) / 10);
}

afterEach(() => { document.body.innerHTML = ''; });

describe('a recipe’s photo flies', () => {
  it('from the card’s own place to the page’s, with both places empty, and gives them back', () => {
    const {box, lower, upper, card, page, photo} = screens();
    const flight = flyPhoto(box, upper, lower);
    flight?.update(0);
    expect(drawn(photo())).toEqual([900, 100, 200, 150]);
    expect([card.style.opacity, page.style.opacity]).toEqual(['0', '0']);
    flight?.update(0.5);
    expect(drawn(photo())).toEqual([462, 70, 180, 155]);
    // The source's label rides along, one of the two always whole.
    expect([...box.querySelectorAll('small')].map(label => label.style.opacity)).toEqual(['1', '1']);
    flight?.update(1);
    expect(drawn(photo())).toEqual([24, 40, 160, 160]);
    flight?.remove();
    expect(box.childElementCount).toBe(0);
    expect([card.style.opacity, page.style.opacity]).toEqual(['', '']);
  });

  it('lands on the card where a scrolled list has it, also when it is scrolled on the way back', () => {
    const {box, lower, upper, photo} = screens({cardY: 700});
    lower.scrollTop = 300;
    const flight = flyPhoto(box, upper, lower);
    flight?.update(0);
    expect(drawn(photo())).toEqual([900, 400, 200, 150]);
    lower.scrollTop = 350;
    flight?.update(0);
    expect(drawn(photo())).toEqual([900, 350, 200, 150]);
  });

  it('never flies without the same loaded photo in sight on both screens', () => {
    for (const {box, lower, upper} of [screens({key: 'b'}), screens({loaded: false}), screens({cardY: 800})]) {
      expect(flyPhoto(box, upper, lower)).toBeNull();
      expect(box.childElementCount).toBe(0);
    }
    const {box, lower, upper} = screens();
    upper.scrollTop = 600;
    expect(flyPhoto(box, upper, lower)).toBeNull();
  });

  it('is let go when its page turns into something else on the way (»Start opskrift«)', () => {
    const {box, lower, upper, card, page} = screens();
    const flight = flyPhoto(box, upper, lower);
    flight?.update(0.6);
    page.remove();
    flight?.update(0.7);
    expect(box.childElementCount).toBe(0);
    expect(card.style.opacity).toBe('');
  });
});
