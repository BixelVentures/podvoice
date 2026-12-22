// A photo flies between two screens (docs/MOTION.md §1, P1): the photo a card shows on the lower screen and the same
// photo at the top of the page it opens are one picture on its way, there and back. It follows the upper screen's
// `p` (stack.tsx), so it is that screen's own spring: a tap mid-flight turns it from where it is. Only transform and
// opacity are written per frame. Both photos carry `data-flight`, the same key; while the picture is out, both their
// places are empty.
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Flight {
  key: string;
  update: (p: number) => void;
  remove: () => void;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const px = (value: number) => `${value.toFixed(2)}px`;

// Where a photo rests on its screen, before scrolling: its layout place, whatever press or move still draws.
function placeOf(photo: HTMLElement, screen: HTMLElement): Rect | null {
  let x = 0, y = 0;
  for (let node: HTMLElement | null = photo; node !== screen; node = node.offsetParent as HTMLElement | null) {
    if (!node) return null;
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return photo.offsetWidth && photo.offsetHeight ? {x, y, w: photo.offsetWidth, h: photo.offsetHeight} : null;
}

const pictureOf = (photo: HTMLElement) => {
  const image = photo.querySelector('img');
  return image?.complete && image.naturalWidth > 0 ? image : null;
};

/** Starts the flight between the lower screen's photo and the upper screen's, built in the upper screen's clip box;
 *  null when either is missing, out of sight or not loaded (the screens then only cross-fade). */
export function flyPhoto(box: HTMLElement, upper: HTMLElement, lower: HTMLElement): Flight | null {
  const target = upper.querySelector<HTMLElement>('[data-flight]');
  const key = target?.dataset.flight;
  if (!target || !key) return null;
  const card = lower.querySelector<HTMLElement>(`[data-flight="${CSS.escape(key)}"]`);
  const picture = card && (pictureOf(target) ?? pictureOf(card));
  const from = card && placeOf(card, lower), to = placeOf(target, upper);
  if (!card || !picture || !from || !to) return null;
  const inSight = (place: Rect, screen: HTMLElement) =>
    place.y + place.h > screen.scrollTop && place.y < screen.scrollTop + screen.clientHeight;
  if (!inSight(from, lower) || !inSight(to, upper)) return null;

  // Drawn at the larger of its two sizes, so it is never blown up on the way.
  const size = {w: Math.max(from.w, to.w), h: Math.max(from.h, to.h)};
  // The picture whole, in its own proportions, as large as it covers that size.
  const fill = Math.max(size.w / picture.naturalWidth, size.h / picture.naturalHeight);
  const whole = {w: picture.naturalWidth * fill, h: picture.naturalHeight * fill};
  const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 16;
  const place = (node: HTMLElement, style: Record<string, string>) => {
    node.setAttribute('aria-hidden', 'true');
    Object.assign(node.style, {position: 'absolute', left: '0', top: '0', margin: '0', transformOrigin: '0 0',
      pointerEvents: 'none', willChange: 'transform, opacity'}, style);
  };
  const frame = document.createElement('div');
  place(frame, {width: px(size.w), height: px(size.h), overflow: 'hidden'});
  frame.dataset.morph = 'photo';
  const image = picture.cloneNode() as HTMLImageElement;
  image.removeAttribute('class');
  image.decoding = 'sync';
  place(image, {width: px(whole.w), height: px(whole.h), maxWidth: 'none', opacity: '1'});
  frame.append(image);
  // The labels on the photos ride its edges at their own size: the card's gives way to the page's.
  const labels = [card, target].flatMap(photo => [...photo.children].filter(node => !node.querySelector('img') &&
    node.textContent.trim() && node instanceof HTMLElement).map(node => {
    const label = node as HTMLElement;
    const below = label.offsetTop > photo.offsetHeight / 2;
    const copy = label.cloneNode(true) as HTMLElement;
    place(copy, {right: 'auto', bottom: 'auto', maxWidth: 'none', width: px(label.offsetWidth + .5)});
    return {copy, own: photo === card, x: label.offsetLeft,
      y: below ? label.offsetTop - photo.offsetHeight : label.offsetTop, below};
  }));
  box.append(frame, ...labels.map(label => label.copy));
  const photos = [card, target];
  for (const photo of photos) photo.style.opacity = '0';

  let out = true;
  const remove = () => {
    if (!out) return;
    out = false;
    frame.remove();
    for (const label of labels) label.copy.remove();
    for (const photo of photos) photo.style.opacity = '';
  };
  return {
    key,
    update: value => {
      // The page turned into something else on the way (»Start opskrift«): nowhere to land.
      if (!out || !card.isConnected || !target.isConnected) {
        remove();
        return;
      }
      const p = clamp(value);
      // The list may already be scrolled by a finger on the way back.
      const x = lerp(from.x, to.x, p), y = lerp(from.y - lower.scrollTop, to.y - upper.scrollTop, p);
      const w = lerp(from.w, to.w, p), h = lerp(from.h, to.h, p);
      const sx = w / size.w, sy = h / size.h;
      frame.style.transform = `translate(${px(x)}, ${px(y)}) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
      frame.style.borderRadius = `${px(radius / sx)} / ${px(radius / sy)}`;
      // The picture covers the frame as object-fit does, never stretched: its own scale undoes the frame's.
      const s = Math.max(w / whole.w, h / whole.h);
      image.style.transform = `translate(${px((w - whole.w * s) / 2 / sx)}, ${px((h - whole.h * s) / 2 / sy)}) ` +
        `scale(${(s / sx).toFixed(5)}, ${(s / sy).toFixed(5)})`;
      for (const label of labels) {
        label.copy.style.transform = `translate(${px(x + label.x)}, ${px(y + label.y + (label.below ? h : 0))})`;
        // The page's label is whole before the card's starts to go: the pair never dips.
        label.copy.style.opacity = String(label.own ? clamp(2 - 2 * p) : clamp(2 * p));
      }
    },
    remove,
  };
}
