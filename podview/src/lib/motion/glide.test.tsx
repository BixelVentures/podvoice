import {render} from '@testing-library/react';
import {MotionGlobalConfig, prefersReducedMotion} from 'motion/react';
import {useRef} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {Stays, useGlide} from './glide';

const initialMotion = prefersReducedMotion.current;
afterEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  prefersReducedMotion.current = initialMotion;
  vi.restoreAllMocks();
});

function Part() {
  const part = useRef<HTMLDivElement>(null);
  useGlide(part);
  return <div ref={part} />;
}

function laidOut() {
  let left = 610;
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(() => left);
  const animate = vi.spyOn(Element.prototype, 'animate');
  /** Where each glide so far set out from. */
  const glides = () => animate.mock.calls.flatMap(([frames]) => {
    const from = (frames as {transform?: unknown} | null)?.transform;
    return Array.isArray(from) ? [String(from[0])] : [];
  });
  return {glides, at(next: number) { left = next; }};
}

it('starts where the part stood when its place changes, and lets a part that stays alone', () => {
  MotionGlobalConfig.skipAnimations = false;
  const page = laidOut();
  const view = render(<Part />);
  view.rerender(<Part />);
  expect(page.glides()).toEqual([]);
  page.at(540);
  view.rerender(<Part />);
  expect(page.glides()).toEqual(['translateX(70px)']);
});

it('goes on from where a running glide has it', () => {
  MotionGlobalConfig.skipAnimations = false;
  const page = laidOut();
  const view = render(<Part />);
  page.at(540);
  view.rerender(<Part />);
  const style = vi.spyOn(window, 'getComputedStyle');
  style.mockReturnValue({transform: 'matrix(1, 0, 0, 1, 30, 0)'} as CSSStyleDeclaration);
  page.at(610);
  view.rerender(<Part />);
  expect(page.glides().at(-1)).toBe('translateX(-40px)');
});

it('is simply in its new place with reduced motion', () => {
  MotionGlobalConfig.skipAnimations = false;
  prefersReducedMotion.current = true;
  const page = laidOut();
  const view = render(<Part />);
  page.at(540);
  view.rerender(<Part />);
  expect(page.glides()).toEqual([]);
});

it('keeps a part on its way out where it stood just before the page changed, and lets go when it comes back', () => {
  const page = laidOut();
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(120);
  function Key({present}: {present: boolean}) {
    const part = useRef<HTMLDivElement>(null);
    return <div ref={part} data-testid="key"><Stays part={part} present={present} /></div>;
  }
  const view = render(<Key present />);
  // The page moved it without drawing it again (a font came).
  page.at(604);
  view.rerender(<Key present={false} />);
  const {style} = view.getByTestId('key');
  expect([style.position, style.left, style.width]).toEqual(['absolute', '604px', '120px']);
  view.rerender(<Key present />);
  expect([style.position, style.left, style.width]).toEqual(['', '', '']);
});
