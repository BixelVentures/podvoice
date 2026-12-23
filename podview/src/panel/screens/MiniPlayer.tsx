// The top bar and Chad panel read the same speaker, start, radio and command wishes as Musik. Only the transport key
// acts on a speaker. The title stays navigable even if the state is stale or belongs to someone else.
import {motion, useIsPresent, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {OUTCOME} from '../../lib/ha/outcome';
import {TRANSITION} from '../../lib/motion/tokens';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {enginePlaying, isMuted, media, playKey, wishedPlay} from '../../lib/ha/media';
import {accountOf, hasTrack, isActive, MOVE_KEY, movingTo, ownMusic, sourceOf, useSpeakers} from '../../lib/ha/podconnect';
import {spotifyOf, useSoundProfile} from '../../lib/ha/profile';
import {radio, RADIO_KEY} from '../../lib/ha/radio';
import {useEntity, useLink} from '../../lib/ha/transport';
import {Button, cx, GlideGroup, GlideText, Glyph, pressable, TapButton} from '../../ui';
import {MusicArtwork} from '../../ui/Cover';
import {currentScreen, useNav} from '../nav';
import {stopWallTalk} from '../wall-talk';
import {useRoomName, useRoomPlayer, useShownPlayer} from './Music';
import {useRadioNow} from './radio-now';

const waiting = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

export function MiniPlayer({inPanel = false, activeOnly = false, openPlayer, children}: {
  openPlayer?: (() => void) | undefined;
  inPanel?: boolean; activeOnly?: boolean; children?: ReactNode;
}) {
  const home = useNav(state => currentScreen(state) === 'home');
  const reduced = useReducedMotion();
  // The one on its way out of the bar is no longer the page's mini player.
  const present = useIsPresent();
  const {speaker} = useRoomPlayer();
  const {connected} = useLink();
  const pending = useSpeakers(state => state.pending);
  const failed = useSpeakers(state => state.failed);
  const queued = useSpeakers(state => state.queued);
  const selected = useSpeakers(state => state.following ?? state.nextDestination);
  const target = pending?.to ?? speaker ?? selected;
  const room = useRoomName(target);
  const entity = useEntity(target);
  const {model, lastKnown} = useShownPlayer(entity, target ?? '');
  const borrowed = useSoundProfile(entity);
  const play = useStore(commands.store, state => target ? state.wishes[playKey(target)] : undefined);
  const move = useStore(commands.store, state => state.wishes[MOVE_KEY]);
  const radioWish = useStore(commands.store, state => state.wishes[RADIO_KEY]);
  const moving = movingTo(move);
  const movingRoom = useRoomName(moving);
  const playing = enginePlaying(wishedPlay(play) ?? model?.state);
  const other = accountOf(entity) === 'other' && isActive(entity);
  const offline = !speaker || !connected || lastKnown || !model?.available || model.state === 'unavailable';

  // Only offer Stop when both the station's owner and this speaker confirm the broadcast in this room.
  const live = useRadioNow();
  const starting = live.phase === 'starter' && live.destination?.entity_id === target;
  const onRadio = sourceOf(entity) === 'radio';
  const here = live.current?.entity_id === target;
  const broadcast = onRadio && here && live.phase === 'spiller' && entity?.state === 'playing';
  const canStop = broadcast && live.current?.available && live.live?.actions.includes('stop');
  const radioHere = !pending && (onRadio || starting || (here && (live.phase === 'spiller' || live.stopping)));
  const radioBusy = radioHere && (live.stopping || waiting(radioWish));
  const station = radioHere && (broadcast || starting) ? live.station : null;
  // Reading an answer: keep the weather slot when music is idle, even if HA retains an old title.
  // The same last-known model keeps a playing track in place across a brief disconnect.
  const loadedPause = model?.state === 'paused' && (model.title || hasTrack(entity) || station);
  if (activeOnly && !pending && !starting && !radioBusy && !enginePlaying(model?.state) && !loadedPause) {
    return children ?? null;
  }
  const track = pending?.title ?? (radioHere ? station?.name ?? 'Radio' : model?.title);
  const title = track || (activeOnly ? 'Musik' : '');
  const picture = pending ? pending.artwork : radioHere ? station?.logo : model?.artwork;

  const error = failed?.to === target ? failed.outcome : move ? move.phase
    : radioHere && radioWish?.entityId === target ? radioWish.phase : play?.phase;
  const notice = error === 'unknown' || error === 'not_sent' || error === 'rejected' ? OUTCOME[error] : '';
  const volume = model?.volume;
  const sound = isMuted(model) ? 'Lydløs' : volume == null ? 'Ukendt lydstyrke'
    : volume <= 0.1 ? String(Math.round(volume * 100)) + ' %' : '';
  let status = '';
  // Without a destination the chip is just the shortcut to Find musik.
  if (!target) status = '';
  else if (offline) status = 'Offline';
  else if (other) status = 'Anden konto';
  else if (pending) status = 'Starter…';
  else if (moving) status = `Flytter til ${movingRoom} …`;
  else if (queued) status = 'Skifter rum…';
  else if (starting) status = 'Starter radio…';
  else if (radioBusy) status = live.stopping ? 'Stopper…' : 'Skifter…';
  else if (notice) status = notice;
  else if (radioHere && !broadcast) status = 'Radio uafklaret';
  else if (waiting(play)) status = 'Venter…';
  else if (model.state === 'buffering') status = 'Henter…';
  else if (isActive(entity)) status = sound;
  else if (model.state === 'off') status = 'Slukket';

  // Whose Spotify plays, where nothing else has to be said: »Køkkenalrum · Nora«, »Bon Iver · Noras Spotify«.
  const lent = !status && !radioHere && title && target ? borrowed : null;
  const line = [status, moving ? '' : room, inPanel ? '' : lent?.name].filter(Boolean).join(' · ');
  const subtitle = !inPanel || status || radioHere ? line
    : title ? [model?.artist || room, spotifyOf(lent)].filter(Boolean).join(' · ') : '';
  const allowed = target && target === speaker && !offline && !other && !pending && !queued &&
    !radioBusy && (!notice || playing) &&
    (radioHere ? canStop : ownMusic(entity) && (playing ? model.can.pause : model.can.play));
  const showPlayer = !title && inPanel ? openPlayer : undefined;
  const emptyLabel = showPlayer ? 'Åbn afspiller' : 'Vælg musik';
  const label = title ? 'Åbn afspiller · ' + title : emptyLabel;
  const route = radioHere ? 'radio' : title ? 'music' : 'find';
  return (
    <div id={inPanel ? 'panel-mini-player' : present ? 'mini-player' : undefined} className={cx('flex w-full items-center',
      inPanel ? 'h-[72px] gap-3 rounded-[20px] bg-pv-surface-2 px-3'
        : 'h-12 gap-1 rounded-pv-pill bg-pv-surface pr-0.5 pl-1.5 shadow-pv-key')}>
      <TapButton aria-label={status ? label + ' · ' + line : label} data-opens={showPlayer ? 'player' : route}
        className={cx(pressable, 'flex h-full min-w-0 flex-1 items-center text-left',
          inPanel ? 'gap-3 rounded-pv-s' : 'gap-2 rounded-pv-pill')}
        onPress={() => {
          if (inPanel) stopWallTalk();
          if (showPlayer) showPlayer();
          else useNav.getState().push(route);
        }}>
        <span className={cx('relative grid shrink-0 place-items-center overflow-hidden',
          inPanel ? 'size-11 rounded-xl' : 'size-9 rounded-full', (!inPanel || title) && 'bg-pv-music')}>
          {title && !radioHere ? <MusicArtwork title={title} src={picture} />
            : picture ? <img className="size-full object-cover" src={picture} alt="" />
              : <Glyph name="music" size={inPanel ? 26 : 22} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <GlideGroup key={title} resting={!playing}>
            <GlideText className={cx('font-bold', inPanel ? 'text-xl leading-6' : 'text-base leading-[18px]')}>
              {title || emptyLabel}
            </GlideText>
            {subtitle ? <GlideText className={cx('font-medium text-pv-ink-3',
              inPanel ? 'text-[15px] leading-5' : 'text-[14px] leading-4')}>{subtitle}</GlideText> : null}
          </GlideGroup>
        </span>
        {inPanel && home && !title ? (
          <motion.span data-music-chevron="" aria-hidden="true" className="mr-2 text-pv-ink-2"
            initial={reduced ? false : {x: -6, opacity: 0}} animate={{x: 0, opacity: 1}}
            transition={{...TRANSITION.quick, opacity: TRANSITION.fade}}>
            <Glyph name="chevron" size={24} stroke={2} />
          </motion.span>
        ) : null}
      </TapButton>
      {title && allowed ? (
        <Button size={44} variant="primaer" className={inPanel ? '' : 'border-4 border-transparent bg-clip-padding'}
          icon={broadcast ? 'stop' : playing ? 'pause' : 'play'} busy={waiting(play)}
          aria-label={broadcast ? 'Stop radio' : playing ? 'Pause' : 'Afspil'}
          onPress={() => {
            if (broadcast) radio.stop(live.current);
            else if (speaker) media.playPause(speaker, !playing);
          }} />
      ) : null}
    </div>
  );
}
