// The panel's one overlay: React Aria Components' ModalOverlay, Modal and Dialog in their single portal, so focus
// stays in the dialog, the page behind is hidden from assistive technology, and Escape or a tap outside closes it.
// Every dialog and sheet is a centred form sheet (iPad, owner 29 Nov): centred both ways over a dimmed stage, it scales
// and fades in and out on the navigation spring (opacity as a fade; reduced motion: a fade only). While it
// leaves it is already closed: it takes no taps, holds no focus and leaves the page behind usable. A description
// under the title describes the dialog (aria-describedby), as an alertdialog's question needs.
// A dismissable dialog can be pulled down to close, as an iPad sheet: a finger on its surface (not on a control)
// drags it 1:1 (it barely gives upwards); let go far enough down or fast enough, it is thrown out with the finger's
// velocity, else it springs back (motion/react drag). An alertdialog must be answered, so it never drags.
import {AnimatePresence, motion, useDragControls, useIsPresent, useReducedMotion} from 'motion/react';
import type {PanInfo} from 'motion/react';
import {useEffect, useId, useState} from 'react';
import type {ReactNode} from 'react';
import {Dialog as AriaDialog, Heading, Modal as AriaModal, ModalOverlay} from 'react-aria-components';
import {SPRING, springParams, TRANSITION} from '../lib/motion/tokens';
import {Button} from './Button';
import {IconKey} from './Controls';
import {cx} from './tv';

const MotionOverlay = motion.create(ModalOverlay);
const MotionModal = motion.create(AriaModal);

// How far down (px), or how fast (px/s), a pulled dialog must be let go to close.
const THROW_DISTANCE = 120;
const THROW_VELOCITY = 600;
// Let go short of that, it springs back on the flick spring (the reward for a gesture with momentum).
const FLICK = springParams(SPRING.flick);
// A finger on a control works the control; only the dialog's own surface drags it.
const CONTROLS = 'button, a, input, textarea, select, label, [role=slider], [role=switch], [role=radio], ' +
  '[role=checkbox], [role=button], [data-no-drag]';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  /** An alertdialog asks before something happens; a dialog shows a choice. */
  role?: 'dialog' | 'alertdialog';
  /** Tap outside closes (not for an alertdialog). */
  isDismissable?: boolean;
  /** Next to the title (a close button). */
  action?: ReactNode;
  /** Before the title: a sheet's »Tilbage« key while it shows a pushed view (there is no swipe back). */
  back?: ReactNode;
  /** Under the title: what the dialog asks or says (the dialog's description). */
  description?: ReactNode;
  className?: string;
  children: ReactNode;
  'aria-describedby'?: string;
  /** The dialog's id (a hook for tests and the wall's regression check). */
  id?: string;
  /** `dialog` (Kit-Kontroller: 480 wide, radius 26, a 24/800 title) or `sheet` (A-Skaerm, »Afspil på«: 560 wide,
   * a 28/800 title and a quieter line under it). Both are centred in the stage. */
  variant?: 'dialog' | 'sheet';
  /** `center` (the default: centred both ways) or `top` (pinned 24 px from the stage's top, centred across): a sheet
   *  with a field the keyboard would cover (Opskrifter's »Tilføj opskrift«); the layout then never depends on it. */
  placement?: 'center' | 'top';
}

const SURFACE = {dialog: 'w-[480px] p-7', sheet: 'w-[560px] p-8'} as const;
const GAP = {dialog: 'gap-5', sheet: 'gap-6'} as const;
const TITLE = {
  dialog: 'text-2xl leading-[30px] font-extrabold tracking-[-0.01em] [word-spacing:.08em]',
  sheet: 'text-[28px] leading-[34px] font-extrabold tracking-[-0.02em] [word-spacing:.08em]',
} as const;
const DESCRIPTION = {
  dialog: 'text-[17px] leading-6 text-pv-ink-2',
  sheet: 'text-base leading-[22px] text-pv-ink-3',
} as const;

// Whether the sheet's content is taller than the sheet (it scrolls), measured as it changes.
function useOverflow(node: HTMLElement | null): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      setOverflows(node.scrollHeight > node.clientHeight + 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    measure();
    return () => {
      observer.disconnect();
    };
  }, [node]);
  return overflows;
}

const PLACEMENT = {center: 'place-items-center', top: 'items-start justify-items-center'} as const;

function Overlay({onClose, title, role = 'dialog', isDismissable = true, action, back, description, className,
  children, variant = 'dialog', placement = 'center', ...rest}: Omit<ModalProps, 'isOpen'>) {
  const present = useIsPresent();
  const descriptionId = useId();
  const reduced = useReducedMotion() ?? false;
  const transition = reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.fade};
  const pullable = isDismissable && role === 'dialog';
  const drag = useDragControls();
  // React Aria hides a new overlay until it is ready (react-aria's useEnterAnimation) and then puts back the inline
  // opacity it found: motion's 0. A fade that ended before that (a busy main thread) was undone, and the dialog stayed
  // invisible over a blocked page. So motion starts only once React Aria is done (onEnter). jsdom never calls onEnter.
  const [entered, setEntered] = useState(() => !('getAnimations' in Element.prototype));
  // A sheet taller than the stage scrolls: then only its heading row is the pull (touch-none there), and the rest of
  // it scrolls natively; a sheet that fits is pulled anywhere outside its controls.
  const [head, setHead] = useState<HTMLElement | null>(null);
  const overflows = useOverflow(head?.closest<HTMLElement>('[data-pv-sheet]') ?? null);
  // Thrown down by a finger: it leaves downwards with the finger's velocity instead of shrinking in place.
  const [thrown, setThrown] = useState(false);
  const release = (_: PointerEvent, info: PanInfo) => {
    if (info.offset.y < THROW_DISTANCE && info.velocity.y < THROW_VELOCITY) return;
    setThrown(true);
    onClose();
  };
  return (
    <MotionOverlay
      // Leaving, it is closed for React Aria (the page behind is no longer inert, Escape and focus are released)
      // and only kept on screen for the fade.
      isOpen={present}
      isExiting={!present}
      onOpenChange={open => {
        if (!open && present) onClose();
      }}
      isDismissable={isDismissable && role === 'dialog'}
      className={cx('fixed inset-0 z-20 grid bg-pv-scrim p-6', PLACEMENT[placement])}
      style={{pointerEvents: present ? 'auto' : 'none'}}
      onEnter={() => { setEntered(true); }}
      initial={{opacity: 0}}
      animate={{opacity: entered ? 1 : 0}}
      exit={{opacity: 0}}
      transition={transition}
    >
      <MotionModal
        className={cx('max-h-full max-w-full overflow-y-auto overscroll-contain rounded-pv-dialog bg-pv-surface',
          'font-pv text-pv-ink outline-none',
          'shadow-pv-overlay', SURFACE[variant],
          pullable && !overflows && 'touch-none', className)}
        data-pv-sheet=""
        data-pv-overflows={overflows ? '' : undefined}
        initial={reduced ? {opacity: 0} : {opacity: 0, scale: 0.96}}
        animate={!entered ? false : reduced ? {opacity: 1} : {opacity: 1, scale: 1, y: 0}}
        exit={reduced ? {opacity: 0} : thrown ? {opacity: 0, y: 480} : {opacity: 0, scale: 0.98}}
        transition={thrown ? {...TRANSITION.page, opacity: TRANSITION.fade} : transition}
        {...(pullable
          ? {
              drag: 'y' as const,
              dragListener: false,
              dragControls: drag,
              dragConstraints: {top: 0, bottom: 0},
              dragElastic: {top: 0.05, bottom: 1},
              dragTransition: {bounceStiffness: FLICK.k, bounceDamping: FLICK.c},
              onPointerDown: (event: React.PointerEvent) => {
                if (!(event.target instanceof Element) || event.target.closest(CONTROLS)) return;
                if (overflows && !head?.contains(event.target)) return;
                drag.start(event);
              },
              onDragEnd: release,
            }
          : {})}
      >
        <AriaDialog
          role={role}
          className={cx('flex flex-col outline-none', GAP[variant])}
          {...rest}
          {...(description ? {'aria-describedby': descriptionId} : {})}
        >
          <div ref={setHead} className={cx('flex justify-between gap-pv-s2', back ? 'items-center' : 'items-start',
            pullable && overflows && 'touch-none')}>
            {back}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Heading slot="title" className={cx('m-0', TITLE[variant])}>{title}</Heading>
              {description && variant === 'sheet' ? (
                <p id={descriptionId} className={cx('m-0', DESCRIPTION.sheet)}>{description}</p>
              ) : null}
            </div>
            {action}
          </div>
          {description && variant === 'dialog' ? (
            <p id={descriptionId} className={cx('m-0', DESCRIPTION.dialog)}>{description}</p>
          ) : null}
          {children}
        </AriaDialog>
      </MotionModal>
    </MotionOverlay>
  );
}

export function Modal({isOpen, ...props}: ModalProps) {
  return <AnimatePresence>{isOpen ? <Overlay {...props} /> : null}</AnimatePresence>;
}

export interface DialogProps {
  isOpen: boolean;
  /** The question (»Kør til basen?«). */
  title: ReactNode;
  /** What happens if it is answered yes, in the product's words. */
  description?: ReactNode;
  cancelLabel: string;
  confirmLabel: string;
  /** `fare` for an action that ends something (Afslut), else the dark primary key. */
  confirmVariant?: 'primaer' | 'fare';
  /** The action cannot be sent now (no link to Home Assistant): the key is dimmed; cancel still answers. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  id?: string;
}

/** Kit-Kontroller's confirmation: an alertdialog (it must be answered: no tap outside, no pull) with K-Btn 56 keys,
 * Annullér first and the action last, right-aligned. Escape cancels. */
export function Dialog({isOpen, title, description, cancelLabel, confirmLabel, confirmVariant = 'primaer',
  confirmDisabled = false, onConfirm, onCancel, id}: DialogProps) {
  return (
    <Modal isOpen={isOpen} onClose={onCancel} title={title} role="alertdialog" isDismissable={false}
      {...(description ? {description} : {})} {...(id ? {id} : {})}>
      <div className="flex justify-end gap-3">
        <Button variant="sekundaer" size={56} onPress={onCancel}>{cancelLabel}</Button>
        <Button variant={confirmVariant} size={56} isDisabled={confirmDisabled} onPress={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export interface SheetProps extends Omit<ModalProps, 'variant' | 'action' | 'role'> {
  /** The close key's name (default »Luk«). */
  closeLabel?: string;
  /** A quiet key beside the close key (Pligter's »Ret«). */
  extra?: ReactNode;
}

/** A sheet over the page (A-Skaerm, »Afspil på«, the sticky line's »Mere ▾«): a centred form sheet 560 wide, a 28/800
 * title (a quiet line under it only for a state), a round 44 close key; a tap outside or a pull down closes it. */
export function Sheet({closeLabel = 'Luk', extra, onClose, ...props}: SheetProps) {
  const close = <IconKey icon="close" aria-label={closeLabel} onPress={onClose} />;
  return (
    <Modal {...props} onClose={onClose} variant="sheet"
      action={extra ? <div className="flex shrink-0 items-center gap-1">{extra}{close}</div> : close} />
  );
}
